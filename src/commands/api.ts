import { readFileSync } from "node:fs";
import { AxiError } from "axi-sdk-js";
import { assertKnownFlags, flagBool, flagList, flagNumber, flagString, flagText, parseArgs } from "../lib/args.js";
import { buildUrl, sendPassthroughRequest, type ApiResponse } from "../lib/client.js";
import { profileFromArgs } from "../lib/context.js";
import { assertOperationUrl, LRO_HOST, operationUrls, opStatusCommand } from "../lib/lro.js";
import { formatFlagValue, quoteFlagValue } from "../lib/shell.js";
import { readStdinIfPiped } from "../lib/stdin.js";
import { countLine, pickFields, truncate, truncateRaw } from "../lib/format.js";
import { hideRawText } from "../lib/redact.js";
import { assertHostedResource } from "../lib/gates.js";
import { inspectRequest } from "../lib/policy.js";
import { API_METHOD_EFFECTS, commandFlags, commandMeta } from "../lib/registry.js";
import type { Resource, ResolvedProfile } from "../lib/config.js";

export const meta = commandMeta("api");

const METHODS = Object.keys(API_METHOD_EFFECTS);
const KNOWN_FLAGS = commandFlags("api");
const STRING_TRUNCATE = 4000;
const MAX_PAGES = 10;

function morePagesHint(options: {
  method: string;
  path: string;
  resource: Resource;
  apiVersion?: string;
  query?: string;
  body?: string;
  bodyFile?: string;
}): string {
  const parts = ["az-axi api"];
  if (options.method !== "GET") parts.push(options.method);
  parts.push(quoteFlagValue(options.path));
  if (options.resource !== "arm") parts.push(formatFlagValue("resource", options.resource));
  if (options.apiVersion) parts.push(formatFlagValue("api-version", options.apiVersion));
  if (options.query) parts.push(formatFlagValue("query", options.query));
  if (options.bodyFile) parts.push(formatFlagValue("body-file", options.bodyFile));
  else if (options.body) parts.push(formatFlagValue("body", options.body));
  parts.push("--all");
  return `More pages exist: re-run with --all (up to ${MAX_PAGES} pages): \`${parts.join(" ")}\``;
}

function parseQueryString(raw: string | undefined): Record<string, string> {
  if (!raw) return {};
  const text = raw.startsWith("?") ? raw.slice(1) : raw;
  const params = new URLSearchParams(text);
  const out: Record<string, string> = {};
  for (const [key, value] of params) out[key] = value;
  if (Object.keys(out).length === 0 && text.trim() !== "") {
    throw new AxiError(`invalid --query '${raw}'`, "VALIDATION_ERROR", ["Example: --query 'k=v&k2=v2'"]);
  }
  return out;
}

function truncateDeep(value: unknown, full: boolean): unknown {
  if (typeof value === "string") return full ? value : truncate(value, STRING_TRUNCATE).text;
  if (Array.isArray(value)) return value.map((item) => truncateDeep(item, full));
  if (value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) out[key] = truncateDeep(child, full);
    return out;
  }
  return value;
}

function operationFields(response: ApiResponse<unknown>, profile: ResolvedProfile, requestUrl: URL) {
  const urls = operationUrls(response);
  const candidates = [
    [urls.asyncOperationUrl, false],
    [urls.locationUrl, false],
    [response.headers["operation-location"], true],
  ] as const;
  for (const [candidate, allowsRootedPath] of candidates) {
    if (!candidate) continue;
    const rooted = allowsRootedPath && /^\/(?![/\\\t\r\n])/.test(candidate);
    const path = rooted ? `https://${LRO_HOST}${candidate}` : candidate;
    try {
      const validated = buildUrl({
        path: assertOperationUrl(path),
        apiVersion: rooted ? requestUrl.searchParams.get("api-version") ?? undefined : undefined,
      }, profile);
      const operationUrl = rooted ? validated : candidate;
      return { operationUrl, help: [`\`${opStatusCommand(operationUrl, profile)}\``] };
    } catch (error) {
      if (!(error instanceof AxiError && error.code === "VALIDATION_ERROR")) throw error;
    }
  }
  return undefined;
}

export async function run(argv: string[]): Promise<Record<string, unknown>> {
  const args = parseArgs(argv);
  assertKnownFlags(args, KNOWN_FLAGS, "api");

  let method = "GET";
  let path: string | undefined;
  const upper0 = args.positionals[0]?.toUpperCase();
  if (upper0 && (METHODS as readonly string[]).includes(upper0)) {
    method = upper0;
    path = args.positionals[1];
    if (!path) {
      throw new AxiError(`missing path for \`api ${method}\``, "VALIDATION_ERROR", [
        'Example: `az-axi api GET "/subscriptions?api-version=2022-12-01"`',
        "Or: `az-axi api /subscriptions --api-version 2022-12-01`",
      ]);
    }
    if (args.positionals.length > 2) {
      throw new AxiError(`unexpected argument \`${args.positionals[2]}\` for \`api\``, "VALIDATION_ERROR", [
        "Pass one method and one path",
      ]);
    }
  } else {
    path = args.positionals[0];
    if (!path) {
      throw new AxiError("missing path for `api`", "VALIDATION_ERROR", [
        "Example: `az-axi api /subscriptions --api-version 2022-12-01`",
        "Example: `az-axi api POST /providers/Microsoft.ResourceGraph/resources --api-version 2024-04-01 --body '{\"query\":\"Resources | take 1\"}'`",
      ]);
    }
    if (args.positionals.length > 1) {
      throw new AxiError(`unexpected argument \`${args.positionals[1]}\` for \`api\``, "VALIDATION_ERROR", [
        "Pass an optional method before the path: `az-axi api GET <path>`",
      ]);
    }
  }

  const resource = (flagString(args, "resource") ?? "arm") as Resource;
  if (resource !== "arm" && resource !== "logs" && resource !== "graph") {
    throw new AxiError(`--resource must be arm, logs or graph, got '${resource}'`, "VALIDATION_ERROR", [
      "Example: --resource arm",
    ]);
  }
  const apiVersion = flagString(args, "api-version");
  const query = parseQueryString(flagString(args, "query"));
  const rawFlag = flagBool(args, "raw");
  const all = flagBool(args, "all");
  const full = flagBool(args, "full");
  const fields = flagList(args, "fields");
  const limit = flagNumber(args, "limit");
  if (limit !== undefined && !(limit > 0)) {
    throw new AxiError("flag --limit must be greater than 0", "VALIDATION_ERROR", ["Example: --limit 20"]);
  }

  let body: unknown;
  let bodyRaw = flagString(args, "body");
  const bodyFile = flagString(args, "body-file");
  if ("body-file" in args.flags && (bodyFile === undefined || bodyFile.trim() === "")) {
    throw new AxiError("flag --body-file needs a non-empty value", "VALIDATION_ERROR", [
      "Example: --body-file <value>",
    ]);
  }
  if ("body" in args.flags && bodyRaw === undefined) {
    throw new AxiError("flag --body needs a JSON value", "VALIDATION_ERROR", ["Use --body-file body.json"]);
  }
  if (bodyRaw !== undefined && bodyFile !== undefined) {
    throw new AxiError("pass either --body or --body-file, not both", "VALIDATION_ERROR", ["Use --body-file body.json"]);
  }
  const piped = await readStdinIfPiped();
  if (piped !== undefined && (bodyRaw !== undefined || bodyFile !== undefined)) {
    throw new AxiError("pass exactly one JSON body source: --body, --body-file or stdin", "VALIDATION_ERROR", [
      "Use --body-file body.json without piped stdin",
    ]);
  }
  if (bodyFile !== undefined) {
    try {
      bodyRaw = readFileSync(bodyFile, "utf8");
    } catch {
      throw new AxiError("could not read --body-file", "VALIDATION_ERROR", ["Use --body-file <readable-json-file>"]);
    }
  } else if (piped !== undefined) {
    bodyRaw = piped.toString("utf8");
  }
  if (bodyRaw !== undefined) {
    try {
      body = JSON.parse(bodyRaw);
    } catch {
      const source = bodyFile !== undefined ? "--body-file" : piped !== undefined ? "stdin body" : "flag --body";
      throw new AxiError(`${source} must be valid JSON`, "VALIDATION_ERROR", [
        "Use --body-file <valid-json-file>",
      ]);
    }
  }

  const profile = profileFromArgs(args);
  const url = buildUrl({ resource, method, path, query, apiVersion }, profile);
  const requestUrl = new URL(url);
  const shape = { resource, method, path: requestUrl.pathname, body };
  assertHostedResource(profile, shape);
  const { cls } = inspectRequest(shape);
  const classifiedWrite = cls === "write" || cls === "destructive";
  const isWrite = resource === "arm" && classifiedWrite;

  const first = await sendPassthroughRequest<unknown>(profile, {
    method,
    resource,
    path: url,
    body,
    ifMatch: classifiedWrite ? flagText(args, "if-match") : undefined,
    raw: rawFlag,
  });
  const acceptedWrite = isWrite && (first.status === 201 || first.status === 202);
  const operation = acceptedWrite ? operationFields(first, profile, requestUrl) : undefined;

  if (rawFlag || typeof first.body === "string") {
    const text = typeof first.body === "string" ? first.body : JSON.stringify(first.body) ?? "";
    return {
      status: first.status,
      body: full ? hideRawText(text) : truncateRaw(text, STRING_TRUNCATE).text,
      ...operation,
    };
  }

  const asRecord =
    first.body !== null && typeof first.body === "object" && Object.getPrototypeOf(first.body) === Object.prototype
      ? (first.body as Record<string, unknown>)
      : undefined;
  const value = asRecord?.["value"];

  if (!Array.isArray(value)) {
    return {
      status: first.status,
      ...(asRecord ? (truncateDeep(asRecord, full) as Record<string, unknown>) : { body: first.body }),
      ...(isWrite ? { status: first.status } : {}),
      ...operation,
    };
  }

  let rows: unknown[] = [...value];
  let nextLink: string | undefined =
    typeof asRecord?.["nextLink"] === "string" ? (asRecord?.["nextLink"] as string) : undefined;
  if (all && nextLink && !acceptedWrite) {
    for (let page = 1; page < MAX_PAGES && nextLink; page++) {
      const link: string = nextLink;
      const pageBody = await sendPassthroughRequest<{ value?: unknown[]; nextLink?: string }>(profile, {
        method: "GET",
        resource,
        path: link,
      });
      rows.push(...(pageBody.body?.value ?? []));
      nextLink = pageBody.body?.nextLink;
    }
  }

  const capped = limit !== undefined ? rows.slice(0, limit) : rows;
  const shaped = full ? capped : (truncateDeep(capped, false) as unknown[]);
  const picked = Array.isArray(shaped) && shaped.every((row) => row !== null && typeof row === "object")
    ? pickFields(shaped as Array<Record<string, unknown>>, fields)
    : shaped;

  const help: string[] = operation?.help ?? [];
  if (nextLink && !all && !acceptedWrite) {
    help.push(
      morePagesHint({
        method,
        path: path as string,
        resource,
        apiVersion,
        query: flagString(args, "query"),
        body: bodyRaw,
        bodyFile: bodyFile ?? (piped !== undefined ? "<body-file>" : undefined),
      }),
    );
  } else if (nextLink && !acceptedWrite) {
    help.push("More pages exist but paging stopped at the page cap");
  }

  const count = nextLink
    ? picked.length < rows.length
      ? `${picked.length} of ${rows.length}+ items`
      : `${picked.length}+ items`
    : countLine(picked.length, rows.length, "items");

  return {
    status: first.status,
    count,
    value: picked,
    ...(operation ? { operationUrl: operation.operationUrl } : {}),
    ...(help.length > 0 ? { help } : {}),
  };
}
