import { AxiError } from "axi-sdk-js";
import { readOnlyForced, type Resource, type ResolvedProfile } from "./config.js";
import { DESTRUCTIVE_ACTIONS, type RequestClass, type RequestShape } from "./policy.js";
import { canonicalSegments } from "./requestPath.js";
import { formatFlagValue } from "./shell.js";

export interface GateOptions {
  /** `--execute`: required by both the command and the client backstop. */
  execute?: boolean;
  /** `--confirm <resource-name>` for destructive requests. */
  confirm?: string;
}

/** Hints for gates 1-3 never explain how writes are enabled (PLAN.md Section 6.13.2). */
const WRITES_DISABLED_HINTS = [
  "Writes are disabled for this profile",
  "A human can find the details in README.md#writes",
];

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
 * Resources whose `api` writes need the profile's existing write setting.
 * The owner has not decided whether writes are on by default, so Graph and
 * Log Analytics writes need `allowWrites` until then, and ARM passthrough
 * stays as it was. Changing this one line changes that decision.
 */
export const API_WRITES_NEED_ALLOW_WRITES: ReadonlySet<Resource> = new Set<Resource>(["graph", "logs"]);

/** Gate 2 on its own: the profile must have opted in to writes. */
export function assertProfileAllowsWrites(profile: ResolvedProfile, method: string): void {
  if (profile.allowWrites !== true) {
    throw new AxiError(
      `blocked: writes are disabled for profile '${profile.name}' (${method.toUpperCase()} request)`,
      "WRITES_DISABLED",
      WRITES_DISABLED_HINTS,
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
 * Applies named-command gates to `write` and `destructive` requests in order,
 * stopping at the first failure:
 * READ_ONLY env, profile allowWrites, subscription scope, then (when the caller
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

  // Gate 2: the profile must opt in.
  assertProfileAllowsWrites(profile, method);

  // Gate 3: the write must target a scope the config file itself names:
  // a subscription in `subscriptions` (copied to `writeSubscriptions` before
  // any flag or env override, so neither can widen it), a management group in
  // `writeManagementGroups`, or any tenant-level scope with `writeTenant`.
  const subscription = subscriptionOfPath(request.path);
  const managementGroup = subscription === undefined ? managementGroupOfPath(request.path) : undefined;
  const allowed = subscription !== undefined
    ? profile.writeSubscriptions.some((id) => id.toLowerCase() === subscription)
    : managementGroup !== undefined
      ? (profile.writeManagementGroups ?? []).some((name) => name.toLowerCase() === managementGroup)
      : profile.writeTenant === true;
  if (!allowed) {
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
