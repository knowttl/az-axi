import { AxiError } from "axi-sdk-js";

/**
 * The one reading of a request path. The client builds every URL from a path
 * this module accepts, and every policy check and gate reads the segments it
 * returns, so a spelling cannot mean one scope to a check and another to the
 * service.
 */

function refuse(path: string, reason: string): never {
  throw new AxiError(`refusing request path '${path}': ${reason}`, "VALIDATION_ERROR", [
    "Pass one plain path from the host root, for example /subscriptions/<id>/resourceGroups/<name>",
  ]);
}

/**
 * One path segment decoded once and lower-cased. Empty, `.` and `..`
 * segments, encoded slashes, control characters and a segment still
 * percent-encoded after one decode are refused.
 */
export function canonicalSegment(raw: string, path = raw): string {
  if (raw === "") refuse(path, "double slashes are not accepted");
  if (/[\x00-\x1f\x7f\\]/.test(raw)) refuse(path, "control characters and backslashes are not accepted");
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    refuse(path, "a segment has malformed percent-encoding");
  }
  if (decoded === "." || decoded === "..") refuse(path, "dot segments are not accepted");
  if (/[/\\\x00-\x1f\x7f]/.test(decoded)) refuse(path, "encoded slashes and control characters are not accepted");
  if (/%[0-9a-f]{2}/i.test(decoded)) refuse(path, "a segment is still percent-encoded after one decode");
  return decoded.toLowerCase();
}

/**
 * The action a canonical segment names: a Graph or Log Analytics namespace
 * prefix (`microsoft.graph.addPassword`), trailing parentheses
 * (`addPassword()`), `;` parameters and trailing dots, commas or spaces removed. Scope
 * names compare in canonical form, actions in this form. Resource names may hold
 * a `;`, as backup containers do, so it is not refused.
 */
export function actionName(segment: string): string {
  const bare = segment.replace(/[(;].*$/, "").replace(/[., ]+$/, "");
  const parts = bare.split(".");
  return parts.length >= 3 && parts[0] === "microsoft" ? parts.at(-1)! : bare;
}

/** The raw path of a relative path or an absolute URL, without query or fragment. */
function rawPathOf(path: string): string {
  const withoutAuthority = path.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#\\]*/i, "");
  return withoutAuthority.split(/[?#]/, 1)[0] ?? "";
}

/**
 * Canonical segments of a path from the host root or of an absolute URL. One
 * trailing slash is accepted, anything else that could resolve to another
 * scope is refused.
 */
export function canonicalSegments(path: string): string[] {
  const raw = rawPathOf(path);
  if (raw === "" || raw === "/") return [];
  if (!raw.startsWith("/")) refuse(path, "the path must start at the host root");
  const parts = raw.slice(1).split("/");
  if (parts.length > 1 && parts.at(-1) === "") parts.pop();
  return parts.map((segment) => canonicalSegment(segment, path));
}
