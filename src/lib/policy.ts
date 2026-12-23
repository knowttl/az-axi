import { AxiError } from "axi-sdk-js";
import type { Resource } from "./config.js";
import { actionName, canonicalSegments } from "./requestPath.js";

/**
 * The only place requests are classified (PLAN.md Section 6.13.1).
 * Anything the rules do not recognize falls through to `write`, never to `read`.
 */
export type RequestClass = "read" | "query" | "secret" | "destructive" | "write";

export interface RequestShape {
  resource: Resource;
  method: string;
  /** Path, optionally with a query string. */
  path: string;
  /** Parsed JSON body. Graph and Log Analytics bodies are checked for credential fields and `$batch` parts. */
  body?: unknown;
}

/** POST actions that return credentials (final path segment, case-insensitive). */
export const SECRET_ACTIONS: readonly string[] = [
  "listKeys",
  "listKey",
  "listCredentials",
  "listConnectionStrings",
  "listSecrets",
  "listAdminCredentials",
  "listPublishingCredentials",
  "publishxml",
  "listClusterAdminCredential",
  "listClusterUserCredential",
  "listClusterMonitoringUserCredential",
  "listCredential",
  "listAdminKeys",
  "listQueryKeys",
  "listAccountSas",
  "listServiceSas",
  "regeneratePassword",
  "regenerateCredential",
  "generateCredentials",
  "sharedKeys",
  "regenerateSharedKey",
  "readonlykeys",
  "listCallbackUrl",
  "retrieveBootDiagnosticsData",
  "listValue",
  "pnsCredentials",
  "beginGetAccess",
  "getConnectionInfo",
];

export const SECRET_PARAMETER_ACTIONS: readonly string[] = ["createQueryKey", "regenerateAdminKey"];

/**
 * Microsoft Graph writes that create, store or return a credential: app and
 * service principal passwords, keys and signing certificates, federated
 * identity credentials, password single sign-on credentials, provisioning
 * secrets and Temporary Access Passes. Matched on any path segment.
 */
export const GRAPH_CREDENTIAL_SEGMENTS: readonly string[] = [
  "addPassword",
  "addKey",
  "addTokenSigningCertificate",
  "federatedIdentityCredentials",
  "createPasswordSingleSignOnCredentials",
  "updatePasswordSingleSignOnCredentials",
  "temporaryAccessPassMethods",
  "secrets",
  "uploadSecret",
  "uploadPkcs12",
  "uploadCertificate",
  "changePassword",
];

/**
 * Graph and Log Analytics body fields that carry a credential, matched without
 * case at any depth, so a credential cannot be set through an ordinary PATCH or
 * POST of the object that holds it.
 */
export const CREDENTIAL_BODY_FIELDS: readonly string[] = [
  "passwordCredentials",
  "passwordCredential",
  "keyCredentials",
  "keyCredential",
  "passwordProfile",
  "federatedIdentityCredentials",
];

/** POST actions that destroy or disrupt a resource (final path segment, case-insensitive). */
export const DESTRUCTIVE_ACTIONS: readonly string[] = [
  "delete",
  "purge",
  "revoke",
  "deallocate",
  "powerOff",
  "stop",
  "restart",
  "failover",
  "reimage",
  "redeploy",
  "reimageall",
  "simulateEviction",
];

/**
 * Security-sensitive Microsoft.Authorization types: any PUT, PATCH or DELETE on
 * them is destructive, even when it only creates.
 */
export const PROTECTED_AUTHORIZATION_TYPES: readonly string[] = [
  "roleAssignments",
  "roleDefinitions",
  "locks",
  "policyAssignments",
  "denyAssignments",
];

const lower = (values: readonly string[]) => new Set(values.map((v) => v.toLowerCase()));
const SECRET_SET = lower(SECRET_ACTIONS);
const GRAPH_CREDENTIAL_SET = lower(GRAPH_CREDENTIAL_SEGMENTS);
const CREDENTIAL_FIELD_SET = lower(CREDENTIAL_BODY_FIELDS);
const SECRET_PARAMETER_SET = lower(SECRET_PARAMETER_ACTIONS);
const DESTRUCTIVE_SET = lower(DESTRUCTIVE_ACTIONS);
const PROTECTED_SET = lower(PROTECTED_AUTHORIZATION_TYPES);
const GUID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Canonical path segments (see requestPath.ts), refused when a spelling could reach another scope. */
function segmentsOf(path: string): string[] {
  return canonicalSegments(path);
}

function isQueryPost(resource: Resource, s: string[]): boolean {
  if (resource === "logs") {
    return s.length === 4 && s[0] === "v1" && s[1] === "workspaces" && s[3] === "query";
  }
  if (resource === "graph") {
    return s.length === 3 && s[0] === "v1.0" && s[1] === "directoryobjects" && s[2] === "getbyids";
  }
  if (s.length === 3 && s[0] === "providers" && s[1] === "microsoft.resourcegraph" && s[2] === "resources") {
    return true;
  }
  // Deployment what-if at subscription and resource group scope.
  const scoped = s[0] === "subscriptions" && s.length >= 2 ? s.slice(2) : undefined;
  if (!scoped) return false;
  const rest = scoped[0] === "resourcegroups" ? scoped.slice(2) : scoped;
  return (
    rest.length === 5 &&
    rest[0] === "providers" &&
    rest[1] === "microsoft.resources" &&
    rest[2] === "deployments" &&
    rest[4] === "whatif"
  );
}

/**
 * Reviewed read POSTs: policy compliance state queries. The operation is a
 * bodyless management-plane POST that only returns data
 * (`PolicyStates_ListQueryResultsForSubscription` and
 * `..._ListQueryResultsForResourceGroup` on
 * `.../policyStates/latest/queryResults`, api-version 2024-10-01; OData
 * `$top`/`$filter`/`$skiptoken` travel as query parameters, never a body).
 * The rule names the exact action, never a generic POST-is-read shape: the
 * provider, the `policyStates` collection, the `latest` virtual resource and
 * the terminal action must all match, so sibling actions (summarize, scan
 * triggers, remediations, attestations) stay writes.
 */
function isPolicyStateQueryRead(s: string[]): boolean {
  if (s.length < 5) return false;
  if (s[s.length - 1] !== "queryresults") return false;
  if (s[s.length - 2] !== "latest") return false;
  if (s[s.length - 3] !== "policystates") return false;
  return s.includes("microsoft.policyinsights");
}

/**
 * Reviewed read POSTs: Sentinel incident related alerts and entities.
 * Both operations are bodyless management-plane POSTs that only return data
 * (`Incidents_ListAlerts` on `.../incidents/{id}/alerts`, `Incidents_ListEntities`
 * on `.../incidents/{id}/entities`, api-version 2025-09-01). The rule names the
 * exact actions, never a generic POST-is-read shape: the provider, the
 * `incidents` collection, one GUID incident and the terminal action must all
 * match, so sibling actions (comments, relations, bookmarks) stay writes.
 */
function isSentinelIncidentRelatedRead(s: string[]): boolean {
  if (s.length < 5) return false;
  const action = s[s.length - 1];
  if (action !== "alerts" && action !== "entities") return false;
  if (s[s.length - 3] !== "incidents") return false;
  if (!GUID_SEGMENT.test(s[s.length - 2] ?? "")) return false;
  return s.includes("microsoft.securityinsights");
}

function touchesProtectedAuthorizationType(s: string[]): boolean {
  return s.some((segment, i) => segment === "microsoft.authorization" && PROTECTED_SET.has(s[i + 1] ?? ""));
}

/**
 * NSG security-rule writes can cut live traffic, so they are destructive even
 * though they only add or change one rule. Matches
 * `.../providers/Microsoft.Network/networkSecurityGroups/{nsg}/securityRules[/{rule}]`;
 * sibling collections under the NSG (subnets are not addressable here) and
 * other Microsoft.Network types stay on their default class.
 */
function touchesNsgSecurityRule(s: string[]): boolean {
  return s.some((segment, i) => i % 2 === 0 && segment === "providers" &&
    s[i + 1] === "microsoft.network" && s[i + 2] === "networksecuritygroups" && s[i + 4] === "securityrules");
}

const CREDENTIAL_ACTION = /^(?:list|regenerate|generate|get|retrieve|rotate|reset)\w*(?:keys?|secrets?|credentials?|passwords?|tokens?|sas)$/;

function isCredentialAction(s: string[], verb: "POST" | "PUT"): boolean {
  if (s[0] !== "subscriptions" || s[2] !== "resourcegroups" || s[4] !== "providers") return false;
  const provider = s[5];
  const type = s[6];
  if (provider !== "microsoft.web" || type !== "sites") return false;
  const routeStart = s[8] === "slots" ? 10 : 8;
  if (verb === "POST") return s.length > routeStart && s.at(-1) === "list";
  const route = s.slice(routeStart);
  return route.length === 4 && ((route[0] === "functions" && route[2] === "keys") ||
    (route[0] === "host" && route[1] === "default"));
}

const SEVERITY: readonly RequestClass[] = ["read", "query", "write", "destructive", "secret"];
const BATCH_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);

function batchUnreadable(reason: string): never {
  throw new AxiError(`refusing $batch: ${reason}`, "VALIDATION_ERROR", [
    "Each part needs a method, a relative url (Graph) or path (Log Analytics) and, if any, a JSON object body",
    "Send the parts as separate requests when a batch cannot be read completely",
  ]);
}

const BATCH_PART_KEYS = new Set(["method", "url", "path", "workspace", "body"]);

/** A key in another case could be the one the service reads, so it is refused instead of ignored. */
function assertExactKeys(value: object, names: ReadonlySet<string>): void {
  const odd = Object.keys(value).find((key) => !names.has(key) && names.has(key.toLowerCase()));
  if (odd !== undefined) batchUnreadable(`the key '${odd}' must be written in lower case`);
}

/** Any object key, at any depth, that names a credential field. */
function hasCredentialField(body: unknown): boolean {
  const stack: unknown[] = [body];
  while (stack.length) {
    const value = stack.pop();
    if (Array.isArray(value)) stack.push(...value);
    else if (value !== null && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) {
        if (CREDENTIAL_FIELD_SET.has(key.split("@", 1)[0]!.toLowerCase())) return true;
        stack.push(child);
      }
    }
  }
  return false;
}

/**
 * A Graph or Log Analytics `$batch` is as severe as its most severe part. Every
 * part goes through classifyRequest itself, and a batch that cannot be read
 * completely is refused.
 */
function classifyBatch(resource: Resource, s: string[], body: unknown): RequestClass {
  if (body !== null && typeof body === "object") assertExactKeys(body, new Set(["requests"]));
  const requests = body !== null && typeof body === "object" && !Array.isArray(body)
    ? (body as { requests?: unknown }).requests : undefined;
  if (!Array.isArray(requests) || requests.length === 0) batchUnreadable("the body needs a non-empty requests array");
  let worst: RequestClass = "query";
  for (const part of requests) {
    if (part === null || typeof part !== "object" || Array.isArray(part)) batchUnreadable("every part must be an object");
    assertExactKeys(part, BATCH_PART_KEYS);
    const { method, url, path, workspace, body: partBody } = part as Record<string, unknown>;
    if (typeof method !== "string" || !BATCH_METHODS.has(method.toUpperCase())) batchUnreadable("every part needs a known method");
    if (partBody !== undefined && partBody !== null && typeof partBody !== "object") batchUnreadable("a part body must be a JSON object or array");
    const target = resource === "graph" ? url : path;
    if (typeof target !== "string" || target === "" || /^[a-z][a-z0-9+.-]*:/i.test(target)) {
      batchUnreadable(`every part needs a relative ${resource === "graph" ? "url" : "path"}`);
    }
    const relativePath = target.split(/[?#]/, 1)[0]!;
    const query = target.slice(relativePath.length);
    const root = resource === "graph"
      ? `/${s[0]}`
      : typeof workspace === "string" ? `/${s[0]}/workspaces/${encodeURIComponent(workspace)}` : `/${s[0]}`;
    const partPath = `${root}/${relativePath.replace(/^\//, "")}`;
    canonicalSegments(partPath);
    const cls = classifyRequest({ resource, method, path: `${partPath}${query}`, body: partBody });
    if (SEVERITY.indexOf(cls) > SEVERITY.indexOf(worst)) worst = cls;
  }
  return worst;
}

export function classifyRequest({ resource, method, path, body }: RequestShape): RequestClass {
  const verb = method.toUpperCase();
  if (verb === "GET" || verb === "HEAD") return "read";
  const s = segmentsOf(path);
  const actions = s.map(actionName);
  const last = actions[actions.length - 1] ?? "";
  if (resource !== "arm") {
    if (actions.some((action) => GRAPH_CREDENTIAL_SET.has(action) || SECRET_SET.has(action) || CREDENTIAL_ACTION.test(action))) return "secret";
    if (hasCredentialField(body)) return "secret";
    if (verb === "POST" && last === "$batch") return classifyBatch(resource, s, body);
  }
  if (verb === "POST") {
    if (isQueryPost(resource, s)) return "query";
    if (resource === "arm" && isSentinelIncidentRelatedRead(s)) return "query";
    if (resource === "arm" && isPolicyStateQueryRead(s)) return "query";
    if (SECRET_SET.has(last) || CREDENTIAL_ACTION.test(last) || (resource === "arm" && isCredentialAction(s, verb))) return "secret";
    if (s[s.length - 6] === "providers" && s[s.length - 5] === "microsoft.search" &&
        s[s.length - 4] === "searchservices" && SECRET_PARAMETER_SET.has(actions[actions.length - 2] ?? "")) return "secret";
    if (DESTRUCTIVE_SET.has(last)) return "destructive";
    return "write";
  }
  if (verb === "DELETE") return "destructive";
  if (verb === "PUT" && resource === "arm" && isCredentialAction(s, verb)) return "secret";
  if ((verb === "PUT" || verb === "PATCH") && (touchesProtectedAuthorizationType(s) || touchesNsgSecurityRule(s))) {
    return "destructive";
  }
  return "write";
}

/**
 * The boundary no profile or flag can move: actions that create or return
 * credentials are never sent. Hints never mention how writes are enabled.
 */
export function assertReadOnlyBoundary(request: RequestShape, cls: RequestClass): void {
  if (cls === "secret") {
    throw new AxiError(
      `blocked: ${request.method.toUpperCase()} ${segmentsOf(request.path).at(-1)} creates or returns credentials`,
      "READ_ONLY",
      [
        "az-axi never calls actions that create or return keys, secrets or credentials",
        "Use the Azure portal or the Azure CLI for these",
      ],
    );
  }
}
