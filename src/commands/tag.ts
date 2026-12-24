import { AxiError } from "axi-sdk-js";
import { RESOURCE_TAGS } from "../lib/apiVersions.js";
import {
  flagBool,
  flagList,
  flagText,
  GLOBAL_FLAG_SCHEMA,
  parseLeafArgs,
  type ParsedArgs,
} from "../lib/args.js";
import { buildUrl, sendRequest } from "../lib/client.js";
import { profileAllowsWrites, writeScopeConfigured } from "../lib/config.js";
import { profileFromArgs } from "../lib/context.js";
import { diffResource } from "../lib/diff.js";
import { executeWrite } from "../lib/execute.js";
import { enforceGates } from "../lib/gates.js";
import { parseTimeoutFlag } from "../lib/lro.js";
import { assertReadOnlyBoundary, classifyRequest } from "../lib/policy.js";
import { canonicalSegments } from "../lib/requestPath.js";
import { REDACTED, callerSecrets, hideCallerValues, hideCallerWords, hideSecrets } from "../lib/redact.js";
import { commandMeta, TAG_UPDATE_FLAGS } from "../lib/registry.js";
import { shortenResourceId } from "../lib/scope.js";
import { formatFlagValue, quoteFlagValue } from "../lib/shell.js";

export const meta = commandMeta("tag");

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const OPERATIONS = { merge: "Merge", delete: "Delete" } as const;
type Operation = (typeof OPERATIONS)[keyof typeof OPERATIONS];
const PROTECTION =
  "re-read before send with If-Match compare-and-swap when the service returns an ETag; " +
  "--if-match pins a reviewed value (the Tags API documents no ETag guarantee)";

interface TagsResource {
  id?: string;
  name?: string;
  type?: string;
  etag?: string;
  properties?: { tags?: Record<string, unknown> };
}

function invalid(message: string): never {
  throw new AxiError(message, "VALIDATION_ERROR", ["Run `az-axi tag update --help`"]);
}

type TagParent = { kind: "subscription" | "management-group"; id: string };

/**
 * Exactly one explicit parent: a subscription GUID, or a management group
 * name for a scope under that management group. Names, batches and implicit
 * env/profile scope are refused.
 */
function explicitParent(args: ParsedArgs): TagParent {
  const managementGroup = flagText(args, "management-group");
  if (managementGroup !== undefined) {
    const profile = profileFromArgs(args);
    const limited = !profileAllowsWrites(profile) || writeScopeConfigured(profile);
    if (profile.hosted && limited && !profile.writeManagementGroups?.length) {
      throw new AxiError("tag updates require one subscription, not a management group", "VALIDATION_ERROR", ["Pass --subscription <id>"]);
    }
    if (flagList(args, "subscription") !== undefined) {
      throw new AxiError("pass either --subscription or --management-group, not both", "VALIDATION_ERROR", ["Run `az-axi tag update --help`"]);
    }
    if (!/^[A-Za-z0-9_().-]{1,90}$/.test(managementGroup)) invalid("--management-group must be one management group name");
    return { kind: "management-group", id: managementGroup };
  }
  return { kind: "subscription", id: explicitSubscription(args) };
}

function explicitSubscription(args: ParsedArgs): string {
  const subs = flagList(args, "subscription");
  if (subs?.length !== 1 || !GUID.test(subs[0]!)) {
    throw new AxiError("tag updates require exactly one explicit subscription ID", "VALIDATION_ERROR", [
      "Pass --subscription <id> from `az-axi sub list`; names and batches are not supported",
      "Run `az-axi tag update --help`",
    ]);
  }
  return subs[0]!;
}

/**
 * One exact ARM scope: a resource or resource group under the subscription,
 * or the management group itself or a scope under it.
 * The parent segment must agree with --subscription or --management-group;
 * the tags wrapper, query strings and bare subscription scopes are refused.
 */
function parseScope(raw: string | undefined, parent: TagParent): string {
  if (raw === undefined) invalid("tag update needs --resource-id <ARM-id>");
  const id = raw.trim();
  if (!id.startsWith("/")) invalid("--resource-id must be the full ARM ID from the leading slash");
  if (/[?#]/.test(id)) invalid("--resource-id takes a bare ARM ID without query or fragment");
  const scope = id.replace(/\/$/, "");
  if (!scope) invalid("--resource-id must be the full ARM ID from the leading slash");
  // The same canonical reading the client and gates use: double slashes, dot
  // segments and double encoding are refused, so the checked parent is the sent one.
  let segments: string[];
  try {
    segments = canonicalSegments(scope);
  } catch (error) {
    invalid(`--resource-id is not one plain ARM ID: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (segments.some((segment, i) => segment === "providers" && segments[i + 1] === "microsoft.resources" && segments[i + 2] === "tags")) {
    invalid("--resource-id takes the tagged scope, not its Microsoft.Resources/tags wrapper");
  }
  if (parent.kind === "management-group") {
    if (segments[0] !== "providers" || segments[1] !== "microsoft.management" || segments[2] !== "managementgroups" || segments[3] === undefined) {
      invalid("--resource-id must start with /providers/Microsoft.Management/managementGroups/<name> with --management-group");
    }
    if (segments[3] !== parent.id.toLowerCase()) invalid("--resource-id conflicts with --management-group <name>");
    return scope;
  }
  if (segments[0] !== "subscriptions" || !GUID.test(segments[1] ?? "")) {
    invalid("--resource-id must start with /subscriptions/<id>, or with a management group and --management-group");
  }
  if (segments[1] !== parent.id.toLowerCase()) {
    invalid("--resource-id conflicts with --subscription <id>");
  }
  if (segments.length === 2) {
    invalid("--resource-id must identify a resource or resource group; subscription-only scopes are not supported");
  }
  return scope;
}

function parseOperation(raw: string | undefined): Operation {
  if (raw === undefined) invalid("tag update needs --operation merge|delete");
  const operation = OPERATIONS[raw.trim().toLowerCase() as keyof typeof OPERATIONS];
  if (!operation) {
    invalid("--operation must be merge or delete (replace rewrites the whole tag set and is not supported)");
  }
  return operation;
}

interface TagEntry {
  key: string;
  value: string;
}

/** One k=v pair per entry; duplicate keys with conflicting values are refused. */
function parseTags(raw: string[] | undefined, operation: Operation): TagEntry[] {
  if (!raw?.length) invalid("tag update needs --tags <k=v> [k=v ...]");
  const seen = new Map<string, TagEntry>();
  for (const entry of raw) {
    const at = entry.indexOf("=");
    const key = (at < 0 ? entry : entry.slice(0, at)).trim();
    if (at < 0 || !key) invalid(`--tags entry '${entry}' must be k=v`);
    const value = entry.slice(at + 1);
    if (value === REDACTED) invalid(`--tags value for tag '${key}' must be the real value, not ${REDACTED}`);
    if (operation === "Merge" && value.includes(REDACTED)) {
      invalid(`--tags value for tag '${key}' must be the real value and cannot contain ${REDACTED}`);
    }
    const name = key.toLowerCase();
    const prior = seen.get(name);
    if (prior !== undefined && prior.value !== value) invalid(`conflicting values for tag '${key}'`);
    seen.set(name, { key: prior?.key ?? key, value });
  }
  return [...seen.values()];
}

function tagsOf(body: unknown): Record<string, string> {
  if (body === null || typeof body !== "object") return {};
  const tags = (body as TagsResource).properties?.tags;
  if (tags === null || typeof tags !== "object" || Array.isArray(tags)) return {};
  return Object.fromEntries(
    Object.entries(tags).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}

function tagDiff(body: unknown, entries: TagEntry[], operation: Operation) {
  const currentTags = tagsOf(body);
  const currentNames = new Map(Object.keys(currentTags).map((key) => [key.toLowerCase(), key]));
  const selectedNames = new Set(entries.map((entry) => entry.key.toLowerCase()));
  const effective =
    operation === "Merge"
      ? Object.fromEntries([
        ...Object.entries(currentTags),
        ...entries.map(({ key, value }) => [currentNames.get(key.toLowerCase()) ?? key, value]),
      ])
      : Object.fromEntries(Object.entries(currentTags).filter(([key]) => !selectedNames.has(key.toLowerCase())));
  return diffResource({ tags: currentTags }, { tags: effective }, "PATCH");
}

function gateSelectorFlags(args: ParsedArgs): string {
  return ["profile", "tenant", "config"]
    .map((key) => (flagText(args, key) === undefined ? "" : formatFlagValue(key, flagText(args, key)!)))
    .filter(Boolean)
    .join(" ");
}

export async function run(argv: string[]): Promise<Record<string, unknown>> {
  const args = parseLeafArgs(argv, { ...GLOBAL_FLAG_SCHEMA, ...TAG_UPDATE_FLAGS }, "tag update", "Run `az-axi tag update --help`");
  if (args.positionals.join(" ") !== "update") {
    throw new AxiError("expected `tag update` with no other positional arguments", "VALIDATION_ERROR", [
      "Run `az-axi tag update --help`",
    ]);
  }
  const parent = explicitParent(args);
  const scope = parseScope(flagText(args, "resource-id"), parent);
  const operation = parseOperation(flagText(args, "operation"));
  const entries = parseTags(Array.isArray(args.flags.tags) ? args.flags.tags : undefined, operation);
  const ifMatch = flagText(args, "if-match");
  const timeoutMs = parseTimeoutFlag(flagText(args, "timeout"));
  const noWait = flagBool(args, "no-wait");
  const timeoutRaw = flagText(args, "timeout");
  const profile = profileFromArgs(args);

  const tagsPath = `${scope}/providers/Microsoft.Resources/tags/default`;
  const shape = { resource: "arm" as const, method: "PATCH", path: tagsPath };
  const cls = classifyRequest(shape);
  assertReadOnlyBoundary(shape, cls);
  // Refuse before any transport: gates need only the subscription scope, so a
  // refused write never sends even the preview GET. The exact request is
  // re-gated by the client backstop at send time.
  const execute = enforceGates(profile, shape, cls, { execute: flagBool(args, "execute") });

  const started = Date.now();
  const selectors = gateSelectorFlags(args);
  const inputTags = Object.fromEntries(entries.map((entry) => [entry.key, entry.value]));
  const sentTags = operation === "Delete"
    ? Object.fromEntries(entries.map((entry) => [entry.key, null]))
    : inputTags;
  const tagFlags = Object.entries(hideSecrets(inputTags))
    .map(([key, value]) => formatFlagValue("tags", `${key}=${value}`));
  const command = (etag: string | undefined) =>
    [
      "az-axi tag update",
      selectors,
      formatFlagValue(parent.kind, parent.id),
      formatFlagValue("resource-id", scope),
      formatFlagValue("operation", operation.toLowerCase()),
      ...tagFlags,
      ...(etag === undefined ? [] : [formatFlagValue("if-match", etag)]),
      ...(timeoutRaw === undefined ? [] : [formatFlagValue("timeout", timeoutRaw)]),
      ...(noWait ? ["--no-wait"] : []),
      "--execute",
    ]
      .filter(Boolean)
      .join(" ");
  const verifyUrl = new URL(buildUrl({ path: tagsPath, apiVersion: RESOURCE_TAGS }));
  const verify = `Verify with \`az-axi api GET ${quoteFlagValue(verifyUrl.pathname + verifyUrl.search)}${selectors ? ` ${selectors}` : ""}\``;

  // Current-state probe. A missing tags wrapper means no tags yet: merge
  // creates it, delete is already satisfied. Anything else surfaces.
  let probed: Awaited<ReturnType<typeof sendRequest<TagsResource>>> | undefined;
  try {
    probed = await sendRequest<TagsResource>(profile, {
      method: "GET",
      path: tagsPath,
      apiVersion: RESOURCE_TAGS,
    });
  } catch (error) {
    if (!(error instanceof AxiError) || error.code !== "NOT_FOUND") throw error;
    probed = undefined;
  }
  const etag =
    probed?.headers["etag"] ??
    (typeof probed?.body === "object" && probed?.body !== null && typeof (probed.body as TagsResource).etag === "string"
      ? (probed.body as TagsResource).etag
      : undefined);
  // The Tags PATCH carries an operation envelope, which a generic resource diff
  // would misread, so the preview diffs the tag map itself: exact per-tag
  // from/to rows with removals for delete, in dry-run output shape.
  const diff = tagDiff(probed?.body, entries, operation);
  const creates = probed === undefined && operation === "Merge";
  const base = {
    dryRun: true,
    class: cls,
    method: "PATCH",
    target: shortenResourceId(scope),
    ...(parent.kind === "subscription" ? { subscription: parent.id } : { managementGroup: parent.id }),
    operation,
  };
  if (diff.noop) {
    const help = ["No field would change: executing would do nothing", `\`${command(ifMatch ?? etag)}\``];
    if (!execute) {
      return { ...base, changes: [], noop: true, ...(etag ? { etag } : {}), help };
    }
    return {
      target: shortenResourceId(scope),
      protection: PROTECTION,
      result: "already in desired state (no-op)",
      status: probed?.status ?? 404,
      requestId: probed?.requestId,
      correlationId: probed?.correlationId,
      durationSec: (Date.now() - started) / 1000,
      help: [verify],
    };
  }
  if (!execute) {
    return {
      ...base,
      changes: diff.changes,
      ...(diff.remaining > 0 ? { remaining: diff.remaining } : {}),
      ...(etag ? { etag } : {}),
      ...(creates ? { creates: true } : {}),
      protection: PROTECTION,
      help: [`\`${command(ifMatch ?? etag)}\``],
    };
  }
  const ownSecrets = callerSecrets(inputTags);
  const written = executeWrite({
    profile,
    method: "PATCH",
    path: buildUrl({ path: tagsPath, apiVersion: RESOURCE_TAGS }),
    cls: "write",
    body: { operation, properties: { tags: sentTags } },
    isNoop: (current) => tagDiff(current, entries, operation).noop,
    protection: PROTECTION,
    ifMatch,
    selectors,
    timeoutMs,
    noWait,
    // The tags wrapper 404s until the first merge creates it; a missing probe
    // then means empty current state, not a missing target.
    allowMissing: true,
    callerSecrets: ownSecrets,
  });
  return written.then((result) => hideCallerValues(result, ownSecrets), (error: unknown) => {
    if (error instanceof AxiError) error.message = hideCallerWords(error.message, ownSecrets);
    throw error;
  });
}
