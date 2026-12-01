import { AxiError } from "axi-sdk-js";
import type { Resource } from "./config.js";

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
];

export const SECRET_PARAMETER_ACTIONS: readonly string[] = ["createQueryKey", "regenerateAdminKey"];

/** POST actions that destroy or disrupt a resource (final path segment, case-insensitive). */
export const DESTRUCTIVE_ACTIONS: readonly string[] = [
  "delete",
  "purge",
  "regenerateKey",
  "regenerateKeys",
  "regeneratePrimaryKey",
  "regenerateSecondaryKey",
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
const SECRET_PARAMETER_SET = lower(SECRET_PARAMETER_ACTIONS);
const DESTRUCTIVE_SET = lower(DESTRUCTIVE_ACTIONS);
const PROTECTED_SET = lower(PROTECTED_AUTHORIZATION_TYPES);
const GUID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Lower-cased, percent-decoded, non-empty path segments; ARM decodes segments before routing. */
function segmentsOf(path: string): string[] {
  const bare = path.split(/[?#]/, 1)[0] ?? "";
  return bare
    .split("/")
    .filter(Boolean)
    .map((segment) => {
      try {
        return decodeURIComponent(segment).toLowerCase();
      } catch {
        return segment.toLowerCase();
      }
    });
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

const KEY_ROTATION_TYPES = new Set([
  "microsoft.appconfiguration/configurationstores",
  "microsoft.storage/storageaccounts",
  "microsoft.cache/redis",
  "microsoft.cache/redisenterprise",
  "microsoft.cognitiveservices/accounts",
  "microsoft.eventgrid/domains",
  "microsoft.eventgrid/topics",
  "microsoft.maps/accounts",
  "microsoft.signalrservice/signalr",
  "microsoft.signalrservice/webpubsub",
]);
const KEY_ROTATION_NAMESPACES = new Set([
  "microsoft.eventhub", "microsoft.notificationhubs", "microsoft.relay", "microsoft.servicebus",
]);

function isCredentialAction(s: string[], verb: "POST" | "PUT"): boolean {
  const last = s.at(-1);
  if (s[0] !== "subscriptions" || s[2] !== "resourcegroups" || s[4] !== "providers") return false;
  const provider = s[5];
  const type = s[6];
  if (verb === "POST") {
    if (last === "regeneratekey") return KEY_ROTATION_TYPES.has(`${provider}/${type}`);
    if (last === "regeneratekeys") {
      return type === "namespaces" && KEY_ROTATION_NAMESPACES.has(provider ?? "") && s.at(-3) === "authorizationrules";
    }
  }
  if (provider !== "microsoft.web" || type !== "sites") return false;
  const route = s.slice(s[8] === "slots" ? 10 : 8);
  if (verb === "POST") {
    return route.length === 3 && route[0] === "config" && route[2] === "list" &&
      (route[1] === "appsettings" || route[1] === "connectionstrings" || route[1] === "publishingcredentials");
  }
  return route.length === 4 && ((route[0] === "functions" && route[2] === "keys") ||
    (route[0] === "host" && route[1] === "default"));
}

export function classifyRequest({ resource, method, path }: RequestShape): RequestClass {
  const verb = method.toUpperCase();
  if (verb === "GET" || verb === "HEAD") return "read";
  const s = segmentsOf(path);
  const last = s[s.length - 1] ?? "";
  if (verb === "POST") {
    if (isQueryPost(resource, s)) return "query";
    if (resource === "arm" && isSentinelIncidentRelatedRead(s)) return "query";
    if (resource === "arm" && isPolicyStateQueryRead(s)) return "query";
    if (SECRET_SET.has(last) || (resource === "arm" && isCredentialAction(s, verb))) return "secret";
    if (s[s.length - 6] === "providers" && s[s.length - 5] === "microsoft.search" &&
        s[s.length - 4] === "searchservices" && SECRET_PARAMETER_SET.has(s[s.length - 2] ?? "")) return "secret";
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
 * Boundaries no profile or flag can move: credential-returning actions are never
 * sent, and az-axi writes to ARM only. Hints never mention how writes are enabled.
 */
export function assertReadOnlyBoundary(request: RequestShape, cls: RequestClass): void {
  if (cls === "secret") {
    throw new AxiError(
      `blocked: ${request.method.toUpperCase()} ${segmentsOf(request.path).at(-1)} returns credentials`,
      "READ_ONLY",
      [
        "az-axi never calls actions that return keys, secrets or credentials",
        "Use the Azure portal or the Azure CLI for these",
      ],
    );
  }
  if (request.resource !== "arm" && cls !== "read" && cls !== "query") {
    throw new AxiError(
      `blocked: ${request.method.toUpperCase()} requests to ${request.resource} are not supported`,
      "READ_ONLY",
      [
        `az-axi only reads from ${request.resource}`,
        "Writes are limited to Azure Resource Manager (--resource arm)",
      ],
    );
  }
}
