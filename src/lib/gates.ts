import { AxiError } from "axi-sdk-js";
import { profileAllowsWrites, readOnlyForced, secretsShown, writeScopeConfigured, type ResolvedProfile } from "./config.js";
import { DESTRUCTIVE_ACTIONS, onlyReads, type RequestClass, type RequestInspection, type RequestShape } from "./policy.js";
import { SHOW_SECRETS_HINT } from "./redact.js";
import { canonicalSegments } from "./requestPath.js";
import { formatFlagValue } from "./shell.js";

export interface GateOptions {
  /** `--execute`: required by both the command and the client backstop. */
  execute?: boolean;
  /** `--confirm <resource-name>` for destructive requests. */
  confirm?: string;
}


/** Strips a trailing query string or fragment so gates see the path only. */
function barePath(path: string): string {
  return path.split(/[?#]/, 1)[0] ?? "";
}

/** Percent-decoded, non-empty path segments, preserving case for display, after the canonical check. */
function rawSegments(path: string): string[] {
  canonicalSegments(path);
  return barePath(path)
    .split("/")
    .filter(Boolean)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });
}

const DESTRUCTIVE_SET = new Set(DESTRUCTIVE_ACTIONS.map((action) => action.toLowerCase()));

/**
 * The resource name a destructive `--confirm` must match (PLAN.md Section 6.13.2
 * gate 5): the final name segment of the path, except for destructive POST
 * actions (`.../vm1/restart`), where the action is the final segment and the
 * resource name is the one before it.
 */
export function targetResourceName(path: string, method: string): string {
  const segments = rawSegments(path);
  const last = segments[segments.length - 1] ?? "";
  if (method.toUpperCase() === "POST" && DESTRUCTIVE_SET.has(last.toLowerCase())) {
    return segments[segments.length - 2] ?? last;
  }
  return last;
}

/**
 * The subscription ID from a leading `/subscriptions/{id}` pair, if the path has one,
 * read from the same canonical segments the client builds the URL from.
 */
export function subscriptionOfPath(path: string): string | undefined {
  const segments = canonicalSegments(path);
  return segments[0] === "subscriptions" ? segments[1] : undefined;
}

/** The management group from a leading `/providers/Microsoft.Management/managementGroups/{name}`, if any. */
export function managementGroupOfPath(path: string): string | undefined {
  const segments = canonicalSegments(path);
  return segments[0] === "providers" && segments[1] === "microsoft.management" &&
    segments[2] === "managementgroups" ? segments[3] : undefined;
}

/**
 * Gate 2 on its own: `allowWrites: false` refuses writes. A hosted profile
 * keeps the 0.1 rule that writes need `allowWrites: true`.
 */
export function assertProfileAllowsWrites(profile: ResolvedProfile, method: string): void {
  if (!profileAllowsWrites(profile)) {
    throw new AxiError(
      `blocked: writes are disabled for profile '${profile.name}' (${method.toUpperCase()} request)`,
      "WRITES_DISABLED",
      [
        profile.hosted ? "Writes are disabled for this profile" : "The profile sets allowWrites: false",
        "A human can find the details in README.md#writes",
      ],
    );
  }
}

export function assertNotReadOnlyForced(method: string): void {
  if (readOnlyForced()) {
    throw new AxiError(
      `blocked: AZ_AXI_READ_ONLY=1 forces read-only mode (${method.toUpperCase()} request)`,
      "WRITES_DISABLED",
      ["Writes are forced read-only by the environment", "A human can find the details in README.md#writes"],
    );
  }
}

/**
 * The `api` write gate: the same read/write setting as named writes, without
 * their scope lists. A hosted profile keeps the 0.1 rule, where ARM writes
 * ignore `allowWrites` and nothing else is written to.
 */
export function assertPassthroughWriteAllowed(profile: ResolvedProfile, request: RequestShape): void {
  assertNotReadOnlyForced(request.method);
  if (!profile.hosted) assertProfileAllowsWrites(profile, request.method);
}

/** A hosted profile only reads from Graph and Log Analytics, as in 0.1. A `$batch` counts as a write there. */
export function assertHostedResource(profile: ResolvedProfile, request: RequestShape): void {
  if (!profile.hosted || request.resource === "arm" || onlyReads(request)) return;
  throw new AxiError(`blocked: ${request.method.toUpperCase()} requests to ${request.resource} are not supported`, "READ_ONLY", [
    `az-axi only reads from ${request.resource}`,
    "Writes are limited to Azure Resource Manager (--resource arm)",
  ]);
}

/**
 * A request whose answer carries a secret needs showSecrets. Setting or
 * removing a credential is an ordinary write. A hosted profile without
 * showSecrets keeps the 0.1 rule that refuses both.
 */
export function assertCredentialAllowed(profile: ResolvedProfile, request: RequestShape, inspected: RequestInspection): void {
  if (inspected.credential === undefined) return;
  const action = `${request.method.toUpperCase()} ${canonicalSegments(request.path).at(-1)}`;
  if (profile.hosted && profile.showSecrets === undefined) {
    throw new AxiError(`blocked: ${action} creates or returns credentials`, "READ_ONLY", [
      "az-axi never calls actions that create or return keys, secrets or credentials",
      "Use the Azure portal or the Azure CLI for these",
    ]);
  }
  if (inspected.credential === "returns" && !secretsShown(profile)) {
    throw new AxiError(`blocked: ${action} returns a secret, and profile '${profile.name}' hides secrets`, "SECRETS_HIDDEN", [
      "Nothing was sent",
      SHOW_SECRETS_HINT,
    ]);
  }
}

/**
 * A scope list restricts named writes only when present. A hosted profile that sets any of them keeps the 0.1
 * lists, where absent names nothing and the path must spell the subscription without percent-encoding.
 */
function writeScopeAllowed(profile: ResolvedProfile, path: string, subscription: string | undefined, managementGroup: string | undefined): boolean {
  const legacy = profile.hosted && writeScopeConfigured(profile);
  const names = (list: readonly string[] | undefined, value: string) =>
    list === undefined ? !legacy : list.some((item) => item.toLowerCase() === value);
  if (legacy && subscription !== undefined && !`${barePath(path).toLowerCase()}/`.startsWith(`/subscriptions/${subscription}/`)) return false;
  if (subscription !== undefined) return names(profile.writeSubscriptions, subscription);
  if (managementGroup !== undefined) return names(profile.writeManagementGroups, managementGroup);
  return legacy ? profile.writeTenant === true : profile.writeTenant !== false;
}

/**
 * Applies named-command gates to `write` and `destructive` requests in order,
 * stopping at the first failure:
 * READ_ONLY env, profile allowWrites, scope lists, then (when the caller
 * passes `execute`) the destructive confirm and the execute step. Without
 * `execute` the caller runs the dry run (Section 6.13.3). Returns true only
 * when execution is permitted; the client refuses writes otherwise.
 */
export function enforceGates(
  profile: ResolvedProfile,
  request: RequestShape,
  cls: RequestClass,
  options: GateOptions = {},
): boolean {
  if (cls !== "write" && cls !== "destructive") return false;
  const method = request.method.toUpperCase();

  // Gate 1: $AZ_AXI_READ_ONLY=1 overrides every profile.
  assertNotReadOnlyForced(method);

  // Gate 2: `allowWrites: false` refuses writes.
  assertProfileAllowsWrites(profile, method);

  // Gate 3: a scope list the profile itself names restricts the target:
  // `subscriptions` (copied to `writeSubscriptions` before any flag override,
  // so a flag cannot widen it), `writeManagementGroups`, or `writeTenant: false`.
  const subscription = subscriptionOfPath(request.path);
  const managementGroup = subscription === undefined ? managementGroupOfPath(request.path) : undefined;
  if (!writeScopeAllowed(profile, request.path, subscription, managementGroup)) {
    throw new AxiError(
      subscription !== undefined
        ? `blocked: writes to subscription '${subscription}' are disabled for profile '${profile.name}' (${method} request)`
        : managementGroup !== undefined
          ? `blocked: writes to management group '${managementGroup}' are disabled for profile '${profile.name}' (${method} request)`
          : `blocked: tenant-scope writes are disabled for profile '${profile.name}' (${method} request)`,
      "SUBSCRIPTION_NOT_WRITABLE",
      ["Writes are limited to the scopes this profile names", "A human can find the details in README.md#writes"],
    );
  }

  // Gate 4: no --execute means the caller shows the dry run instead.
  if (!options.execute) return false;

  // Gate 5: destructive requests need the target resource name back.
  if (cls === "destructive") {
    const target = targetResourceName(request.path, method);
    if (options.confirm === undefined) {
      throw new AxiError(
        `blocked: destructive ${method} needs --confirm '${target}' (profile '${profile.name}')`,
        "CONFIRM_REQUIRED",
        [`Re-run with ${formatFlagValue("confirm", target)}`],
      );
    }
    if (options.confirm !== target) {
      throw new AxiError(
        `blocked: --confirm '${options.confirm}' does not match target resource '${target}' (profile '${profile.name}')`,
        "CONFIRM_MISMATCH",
        [`Re-run with ${formatFlagValue("confirm", target)}`],
      );
    }
  }

  // Gate 6: the caller may execute only after every preceding gate passes.
  return true;
}
