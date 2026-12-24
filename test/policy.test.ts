// Policy and effect snapshot (PLAN.md Sections 6.13.1, 6.13.9, 7.1). Changing any table here
// changes what az-axi may send, so CODEOWNERS routes this file to the owner.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AxiError } from "axi-sdk-js";
import { sendRequest } from "../src/lib/client.js";
import { clearCredentialCache } from "../src/lib/auth.js";
import type { Resource, ResolvedProfile } from "../src/lib/config.js";
import { enforceGates } from "../src/lib/gates.js";
import {
  DESTRUCTIVE_ACTIONS,
  PROTECTED_AUTHORIZATION_TYPES,
  SECRET_ACTIONS,
  SECRET_PARAMETER_ACTIONS,
  assertReadOnlyBoundary,
  classifyRequest,
  inspectRequest,
  type RequestClass,
  type RequestInspection,
} from "../src/lib/policy.js";
import { COMMANDS, assertEffectAllows, runWithEffect, type Effect } from "../src/lib/registry.js";

const SUB = "/subscriptions/00000000-0000-0000-0000-000000000020";
const RG = `${SUB}/resourceGroups/rg-demo`;
const STORAGE = `${RG}/providers/Microsoft.Storage/storageAccounts/stdemo`;

type Row = [Resource, string, string, RequestClass];

const CLASSIFICATION: Row[] = [
  // read: GET and HEAD, always
  ["arm", "GET", "/subscriptions", "read"],
  ["arm", "HEAD", STORAGE, "read"],
  ["arm", "GET", `${RG}/providers/Microsoft.OperationalInsights/workspaces/logs-demo/providers/Microsoft.SecurityInsights/incidents`, "read"],
  ["arm", "GET", `${RG}/providers/Microsoft.OperationalInsights/workspaces/logs-demo/providers/Microsoft.SecurityInsights/incidents/00000000-0000-0000-0000-000000000090`, "read"],
  ["arm", "GET", `${RG}/providers/Microsoft.OperationalInsights/workspaces/logs-demo/providers/Microsoft.SecurityInsights/alertRules`, "read"],
  ["arm", "GET", `${RG}/providers/Microsoft.OperationalInsights/workspaces/logs-demo/providers/Microsoft.SecurityInsights/alertRules/00000000-0000-0000-0000-000000000096`, "read"],
  ["arm", "GET", `${RG}/providers/Microsoft.OperationalInsights/workspaces/logs-demo/providers/Microsoft.SecurityInsights/dataConnectors`, "read"],
  ["arm", "GET", `${RG}/providers/Microsoft.OperationalInsights/workspaces/logs-demo/providers/Microsoft.SecurityInsights/dataConnectors/00000000-0000-0000-0000-000000000098`, "read"],
  ["logs", "GET", "/v1/workspaces", "read"],
  ["graph", "GET", "/v1.0/me", "read"],
  // query: exactly the listed POST paths
  ["arm", "POST", "/providers/Microsoft.ResourceGraph/resources?api-version=2024-04-01", "query"],
  ["arm", "POST", `${SUB}/providers/Microsoft.Resources/deployments/d1/whatIf`, "query"],
  ["arm", "POST", `${RG}/providers/Microsoft.Resources/deployments/d1/whatIf`, "query"],
  ["logs", "POST", "/v1/workspaces/00000000-0000-0000-0000-000000000010/query", "query"],
  ["graph", "POST", "/v1.0/directoryObjects/getByIds", "query"],
  // query paths are per host: the logs path on arm is just an unknown POST
  ["arm", "POST", "/v1/workspaces/00000000-0000-0000-0000-000000000010/query", "write"],
  ["arm", "POST", `${SUB}/providers/Microsoft.Resources/deployments/d1/whatIf/extra`, "write"],
  ["arm", "POST", "/providers/Microsoft.Management/managementGroups/mg/providers/Microsoft.Resources/deployments/d1/whatIf", "write"],
  // reviewed Sentinel incident related reads: exact bodyless POST actions only
  ["arm", "POST", `${RG}/providers/Microsoft.OperationalInsights/workspaces/logs-demo/providers/Microsoft.SecurityInsights/incidents/00000000-0000-0000-0000-000000000090/alerts`, "query"],
  ["arm", "POST", `${RG}/providers/Microsoft.OperationalInsights/workspaces/logs-demo/providers/Microsoft.SecurityInsights/incidents/00000000-0000-0000-0000-000000000090/entities`, "query"],
  ["arm", "POST", `${RG}/providers/Microsoft.OperationalInsights/workspaces/logs-demo/providers/Microsoft.SecurityInsights/incidents/00000000-0000-0000-0000-000000000090/ALERTS`, "query"],
  ["arm", "POST", `${RG}/providers/Microsoft.OperationalInsights/workspaces/logs-demo/providers/Microsoft.SecurityInsights/incidents/00000000-0000-0000-0000-000000000090/alerts/?api-version=2025-09-01`, "query"],
  // reviewed policy compliance state queries: the exact bodyless queryResults
  // POST on the latest virtual resource only
  ["arm", "POST", `${SUB}/providers/Microsoft.PolicyInsights/policyStates/latest/queryResults`, "query"],
  ["arm", "POST", `${RG}/providers/Microsoft.PolicyInsights/policyStates/latest/queryResults`, "query"],
  ["arm", "POST", `${SUB}/providers/Microsoft.PolicyInsights/policyStates/latest/QUERYRESULTS`, "query"],
  ["arm", "POST", `${SUB}/providers/Microsoft.PolicyInsights/policyStates/latest/queryResults?$top=100`, "query"],
  // every neighboring policy-states POST shape stays a write: summaries, scan
  // triggers, other virtual resources, other providers, child paths and non-POST verbs
  ["arm", "POST", `${SUB}/providers/Microsoft.PolicyInsights/policyStates/latest/summarize`, "write"],
  ["arm", "POST", `${SUB}/providers/Microsoft.PolicyInsights/policyStates/latest/triggerEvaluation`, "write"],
  ["arm", "POST", `${SUB}/providers/Microsoft.PolicyInsights/policyStates/default/queryResults`, "write"],
  ["arm", "POST", `${SUB}/providers/Microsoft.PolicyInsights/policyStates/latest/queryResults/extra`, "write"],
  ["arm", "POST", `${SUB}/providers/Microsoft.Authorization/policyStates/latest/queryResults`, "write"],
  ["logs", "POST", `${SUB}/providers/Microsoft.PolicyInsights/policyStates/latest/queryResults`, "write"],
  ["arm", "GET", `${SUB}/providers/Microsoft.PolicyInsights/policyStates/latest/queryResults`, "read"],
  ["arm", "PUT", `${SUB}/providers/Microsoft.PolicyInsights/policyStates/latest/queryResults`, "write"],
  // every neighboring POST shape stays a write: sibling actions, non-GUID
  // incidents, other providers, child paths and non-POST verbs
  ["arm", "POST", `${RG}/providers/Microsoft.OperationalInsights/workspaces/logs-demo/providers/Microsoft.SecurityInsights/incidents/00000000-0000-0000-0000-000000000090/comments`, "write"],
  ["arm", "POST", `${RG}/providers/Microsoft.OperationalInsights/workspaces/logs-demo/providers/Microsoft.SecurityInsights/incidents/00000000-0000-0000-0000-000000000090/relations`, "write"],
  ["arm", "POST", `${RG}/providers/Microsoft.OperationalInsights/workspaces/logs-demo/providers/Microsoft.SecurityInsights/incidents/00000000-0000-0000-0000-000000000090/bookmarks`, "write"],
  ["arm", "POST", `${RG}/providers/Microsoft.OperationalInsights/workspaces/logs-demo/providers/Microsoft.SecurityInsights/incidents/3177/alerts`, "write"],
  ["arm", "POST", `${RG}/providers/Microsoft.OperationalInsights/workspaces/logs-demo/providers/Microsoft.SecurityInsights/incidents/not-a-guid/entities`, "write"],
  ["arm", "POST", `${RG}/providers/Microsoft.OperationalInsights/workspaces/logs-demo/providers/Microsoft.Security/alerts`, "write"],
  ["arm", "POST", `${RG}/providers/Microsoft.OperationalInsights/workspaces/logs-demo/providers/Microsoft.SecurityInsights/incidents/00000000-0000-0000-0000-000000000090/alerts/extra`, "write"],
  ["arm", "GET", `${RG}/providers/Microsoft.OperationalInsights/workspaces/logs-demo/providers/Microsoft.SecurityInsights/incidents/00000000-0000-0000-0000-000000000090/alerts`, "read"],
  ["arm", "PUT", `${RG}/providers/Microsoft.OperationalInsights/workspaces/logs-demo/providers/Microsoft.SecurityInsights/incidents/00000000-0000-0000-0000-000000000090/alerts`, "write"],
  ["logs", "POST", `${RG}/providers/Microsoft.OperationalInsights/workspaces/logs-demo/providers/Microsoft.SecurityInsights/incidents/00000000-0000-0000-0000-000000000090/alerts`, "write"],
  ...SECRET_ACTIONS.map((action): Row => ["arm", "POST", `${STORAGE}/${action}`, "secret"]),
  ["arm", "POST", `${RG}/providers/Microsoft.Storage/storageAccounts/account1/regenerateKey`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.ServiceBus/namespaces/bus1/authorizationRules/rule1/regenerateKeys`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.ServiceBus/namespaces/bus1/queues/queue1/authorizationRules/rule1/regenerateKeys`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.ServiceBus/namespaces/bus1/topics/topic1/authorizationRules/rule1/regenerateKeys`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.EventHub/namespaces/hub1/authorizationRules/rule1/regenerateKeys`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.EventHub/namespaces/hub1/eventhubs/events1/authorizationRules/rule1/regenerateKeys`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Relay/namespaces/relay1/hybridConnections/conn1/authorizationRules/rule1/regenerateKeys`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Relay/namespaces/relay1/wcfRelays/relay2/authorizationRules/rule1/regenerateKeys`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Relay/namespaces/relay1/authorizationRules/rule1/regenerateKeys`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Cache/Redis/cache1/regenerateKey`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Cache/redisEnterprise/cache1/databases/default/regenerateKey`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.CognitiveServices/accounts/account1/regenerateKey`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.EventGrid/domains/domain1/regenerateKey`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.EventGrid/topics/topic1/regenerateKey`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Maps/accounts/account1/regenerateKey`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.NotificationHubs/namespaces/notify1/authorizationRules/rule1/regenerateKeys`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.NotificationHubs/namespaces/notify1/notificationHubs/hub1/authorizationRules/rule1/regenerateKeys`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.SignalRService/signalR/service1/regenerateKey`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.SignalRService/webPubSub/service1/regenerateKey`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Web/sites/app1/config/appsettings/list`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Web/sites/app1/config/connectionstrings/list`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Web/sites/app1/slots/staging/config/appsettings/list`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Web/sites/app1/slots/staging/config/connectionstrings/list`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Web/sites/app1/config/publishingcredentials/list`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Web/sites/app1/slots/staging/config/publishingcredentials/list`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Web/sites/app1/config/azurestorageaccounts/list`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Web/sites/app1/slots/staging/config/azurestorageaccounts/list`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Web/sites/app1/config/authsettings/list`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Web/sites/app1/slots/staging/config/authsettings/list`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Web/sites/app1/config/backup/list`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Web/sites/app1/slots/staging/config/backup/list`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Web/sites/app1/backups/1/list`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Web/sites/app1/slots/staging/backups/1/list`, "secret"],
  ["arm", "PUT", `${RG}/providers/Microsoft.Web/sites/app1/functions/work/keys/key1`, "secret"],
  ["arm", "PUT", `${RG}/providers/Microsoft.Web/sites/app1/slots/staging/functions/work/keys/key1`, "secret"],
  ["arm", "PUT", `${RG}/providers/Microsoft.Web/sites/app1/host/default/functionKeys/key1`, "secret"],
  ["arm", "PUT", `${RG}/providers/Microsoft.Web/sites/app1/slots/staging/host/default/systemKeys/key1`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.AppConfiguration/configurationStores/store1/regenerateKey`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.ApiManagement/service/apim1/namedValues/value1/listValue`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.ApiManagement/service/apim1/workspaces/workspace1/namedValues/value1/listValue`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.NotificationHubs/namespaces/notify1/pnsCredentials`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.NotificationHubs/namespaces/notify1/notificationHubs/hub1/pnsCredentials`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Compute/disks/disk1/beginGetAccess`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Compute/snapshots/snapshot1/beginGetAccess`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.DocumentDB/databaseAccounts/account1/regenerateKey`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.EventGrid/namespaces/namespace1/regenerateKey`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.EventGrid/partnerNamespaces/partner1/regenerateKey`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Batch/batchAccounts/batch1/regenerateKeys`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Communication/communicationServices/comms1/regenerateKey`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.DataFactory/factories/factory1/integrationRuntimes/runtime1/listAuthKeys`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.DataFactory/factories/factory1/integrationRuntimes/runtime1/regenerateAuthKey`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Synapse/workspaces/workspace1/integrationRuntimes/runtime1/listAuthKeys`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.DataFactory/factories/factory1/integrationRuntimes/runtime1/getConnectionInfo`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Synapse/workspaces/workspace1/integrationRuntimes/runtime1/getConnectionInfo`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.ApiManagement/service/apim1/subscriptions/client1/regeneratePrimaryKey`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Compute/virtualMachines/vm1/powerOff`, "destructive"],
  ["arm", "PUT", `${RG}/providers/Microsoft.Web/sites/app1/config/appsettings`, "write"],
  ["arm", "POST", `${RG}/providers/Microsoft.Web/sites/app1/config/web/list`, "secret"],
  ["arm", "POST", `${STORAGE}/LISTKEYS`, "secret"],
  ["arm", "POST", `${STORAGE}/list%4Beys`, "secret"],
  ["arm", "POST", `${STORAGE}/listKeys/?api-version=2023-01-01`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.ContainerService/managedClusters/cluster1/listClusterAdminCredential`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.ContainerService/managedClusters/cluster1/listClusterUserCredential`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.ContainerService/managedClusters/cluster1/listClusterMonitoringUserCredential`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.ContainerService/managedClusters/cluster1/accessProfiles/clusterUser/listCredential`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Search/searchServices/search1/listAdminKeys`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Search/searchServices/search1/listQueryKeys`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Search/searchServices/search1/createQueryKey/key1`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Search/searchServices/search1/regenerateAdminKey/primary`, "secret"],
  ["arm", "POST", `${RG}/providers/Microsoft.Search/searchServices/search1/regenerateAdminKey/secondary`, "secret"],
  ["arm", "POST", `${STORAGE}/listAccountSas`, "secret"],
  ["arm", "POST", `${STORAGE}/listServiceSas`, "secret"],
  ["arm", "POST", `${STORAGE}/localUsers/user1/regeneratePassword`, "secret"],
  // destructive: DELETE, destructive POST actions, protected Microsoft.Authorization types
  ["arm", "DELETE", STORAGE, "destructive"],
  ["arm", "delete", STORAGE, "destructive"],
  ["arm", "POST", `${RG}/providers/Microsoft.Compute/virtualMachineScaleSets/scale1/delete`, "destructive"],
  ...DESTRUCTIVE_ACTIONS.map((action): Row => ["arm", "POST", `${RG}/providers/Microsoft.Compute/virtualMachines/vm1/${action}`, "destructive"]),
  ...PROTECTED_AUTHORIZATION_TYPES.flatMap((type): Row[] =>
    ["PUT", "PATCH", "DELETE"].map((method): Row => [
      "arm",
      method,
      `${SUB}/providers/Microsoft.Authorization/${type}/name1`,
      "destructive",
    ]),
  ),
  ["arm", "PUT", `${STORAGE}/providers/Microsoft.Authorization/locks/lock1`, "destructive"],
  ["arm", "PUT", `${SUB}/providers/microsoft.authorization/ROLEASSIGNMENTS/ra1`, "destructive"],
  // NSG security-rule writes can cut live traffic, so PUT and PATCH on the
  // securityRules collection are destructive; neighboring NSG shapes stay writes
  ["arm", "PUT", `${RG}/providers/Microsoft.Network/networkSecurityGroups/nsg-web/securityRules/deny-telnet`, "destructive"],
  ["arm", "PATCH", `${RG}/providers/Microsoft.Network/networkSecurityGroups/nsg-web/securityRules/deny-telnet`, "destructive"],
  ["arm", "PUT", `${RG}/providers/Microsoft.Network/NETWORKSECURITYGROUPS/nsg-web/SECURITYRULES/deny-telnet`, "destructive"],
  ["arm", "PUT", `${RG}/providers/Microsoft.Network/networkSecurityGroups/nsg-web`, "write"],
  ["arm", "PUT", `${RG}/providers/Microsoft.Network/networkSecurityGroups/nsg-web/defaultSecurityRules/AllowVnetInBound`, "write"],
  ["arm", "PUT", `${RG}/providers/Microsoft.Compute/virtualMachines/vm1/securityRules/deny-telnet`, "write"],
  ...["PUT", "PATCH"].flatMap((method): Array<["arm", string, string, RequestClass]> => [
    ["arm", method, `${SUB}/resourceGroups/Microsoft.Network/providers/Microsoft.Network/networkSecurityGroups/nsg/securityRules/deny`, "destructive"],
    ["arm", method, `${SUB}/resourceGroups/providers/providers/Microsoft.Network/networkSecurityGroups/nsg/securityRules/deny`, "destructive"],
    ["arm", method, `${RG}/providers/Microsoft.Network/networkSecurityGroups/securityRules`, "write"],
    ["arm", method, `${RG}/providers/Microsoft.Network/networkSecurityGroups/securityRules/securityRules/deny`, "destructive"],
    ["arm", method, `${RG}/providers/Microsoft.Network/networkSecurityGroups/nsg/defaultSecurityRules/securityRules`, "write"],
    ["arm", method, `${RG}/providers/Microsoft.Network/networkSecurityGroups/nsg/securityRules`, "destructive"],
  ]),
  // write: any other PUT, PATCH or POST on arm, and anything unrecognized
  ["arm", "PUT", STORAGE, "write"],
  ["arm", "PATCH", RG, "write"],
  ["arm", "POST", `${RG}/providers/Microsoft.Compute/virtualMachines/vm1/start`, "write"],
  ["arm", "POST", `${RG}/providers/Microsoft.Compute/virtualMachines/createQueryKey/start`, "write"],
  ["arm", "POST", `${RG}/providers/Microsoft.Compute/virtualMachines/regenerateAdminKey/start`, "write"],
  ["arm", "POST", "/providers/Microsoft.Authorization/checkAccess", "write"],
  ["arm", "PUT", `${SUB}/providers/Microsoft.Authorization/policyDefinitions/pd1`, "write"],
  ["arm", "OPTIONS", STORAGE, "write"],
  ["arm", "TRACE", STORAGE, "write"],
  // graph and logs never reach read-only classes through non-query requests
  ["graph", "POST", "/v1.0/users", "write"],
  ["graph", "DELETE", "/v1.0/users/x", "destructive"],
  ["logs", "PUT", "/v1/workspaces/x", "write"],
];

describe("classifyRequest", () => {
  it.each(CLASSIFICATION)("%s %s %s -> %s", (resource, method, path, expected) => {
    expect(classifyRequest({ resource, method, path })).toBe(expected);
  });
});

describe("classifyRequest canonical spellings and bodies", () => {
  it.each([
    ["graph", "POST", "/v1.0/applications/a/microsoft.graph.addPassword"],
    ["graph", "POST", "/v1.0/applications/a/addPassword()"],
    ["logs", "POST", "/v1/workspaces/w/microsoft.operationalinsights.listKeys"],
    ["arm", "POST", "/subscriptions/s/resourceGroups/rg/providers/Microsoft.Storage/storageAccounts/a/LISTKEYS/"],
    ["arm", "POST", "/subscriptions/s/resourceGroups/rg/providers/Microsoft.Storage/storageAccounts/a/list%4Beys"],
    ["arm", "POST", "/subscriptions/s/resourceGroups/rg/providers/Microsoft.Storage/storageAccounts/a/listKeys."],
    ["arm", "POST", "/subscriptions/s/resourceGroups/rg/providers/Microsoft.Storage/storageAccounts/a/listKeys,"],
    ["arm", "POST", "/subscriptions/s/resourceGroups/rg/providers/Microsoft.Storage/storageAccounts/a/listKeys%20"],
    ["arm", "POST", "/subscriptions/s/resourceGroups/rg/providers/Microsoft.Storage/storageAccounts/a/listKeys%2C%20."],
  ] as const)("%s %s %s returns a secret", (resource, method, path) => {
    expect(classifyRequest({ resource, method, path })).toBe("secret");
  });

  it.each(["list,", "list.", "list()", "list%2c", "list%2C", "list;a=1"])("counts a Web App %s action as a credential route", (action) => {
    expect(classifyRequest({ resource: "arm", method: "POST", path: `/subscriptions/s/resourceGroups/rg/providers/Microsoft.Web/sites/app1/config/appsettings/${action}` })).toBe("secret");
  });

  it("counts a Function key PUT spelled keys, as a credential route", () => {
    expect(inspectRequest({ resource: "arm", method: "PUT", path: "/subscriptions/s/resourceGroups/rg/providers/Microsoft.Web/sites/app1/functions/f1/keys,/k1" }))
      .toEqual({ cls: "write", credential: "returns" });
  });

  it("reads a Graph or Log Analytics secret only as the last segment with no credential in the body", () => {
    expect(inspectRequest({ resource: "logs", method: "POST", path: "/v1/workspaces/w/listKeys" })).toEqual({ cls: "read", credential: "returns" });
    expect(inspectRequest({ resource: "graph", method: "POST", path: "/v1.0/users/listKeys/someWriteAction" })).toEqual({ cls: "write", credential: "returns" });
    expect(inspectRequest({ resource: "graph", method: "POST", path: "/v1.0/users/u1/listKeys", body: { passwordCredentials: [{}] } }))
      .toEqual({ cls: "write", credential: "returns" });
  });

  it.each([
    ["graph", "POST", "/v1.0/applications/a/MICROSOFT.GRAPH.ADDKEY()"],
    ["graph", "POST", "/beta/trustFramework/keySets/k/uploadPkcs12"],
  ] as const)("%s %s %s only sets a credential", (resource, method, path) => {
    expect(inspectRequest({ resource, method, path })).toEqual({ cls: "write", credential: "sets" });
    expect(classifyRequest({ resource, method, path })).toBe("write");
  });

  it("finds Graph credential fields at any depth and leaves ARM bodies as they were", () => {
    const body = { properties: [{ osProfile: { passwordProfile: {} } }] };
    expect(inspectRequest({ resource: "graph", method: "PATCH", path: "/v1.0/users/u", body })).toEqual({ cls: "write", credential: "sets" });
    expect(inspectRequest({ resource: "logs", method: "POST", path: "/v1/workspaces/w/x", body })).toEqual({ cls: "write", credential: "sets" });
    expect(inspectRequest({ resource: "arm", method: "PATCH", path: "/subscriptions/s/resourceGroups/rg", body })).toEqual({ cls: "write" });
  });

  it("classifies a Graph batch by its most severe part", () => {
    const batch = (...parts: unknown[]) => ({ resource: "graph" as const, method: "POST", path: "/v1.0/$batch", body: { requests: parts } });
    expect(classifyRequest(batch({ id: "1", method: "GET", url: "/me" }))).toBe("query");
    expect(classifyRequest(batch({ id: "1", method: "GET", url: "/me" }, { id: "2", method: "PATCH", url: "/users/u", body: {} }))).toBe("write");
    expect(classifyRequest(batch({ id: "1", method: "DELETE", url: "/groups/g" }))).toBe("destructive");
    expect(classifyRequest(batch({ id: "1", method: "POST", url: "/applications/a/addPassword" }))).toBe("secret");
  });

  it("marks a batch that returns a secret in any part, else one that sets a credential", () => {
    const batch = (...parts: unknown[]) => inspectRequest({ resource: "graph", method: "POST", path: "/v1.0/$batch", body: { requests: parts } });
    const sets = { id: "1", method: "POST", url: "/users/u/changePassword", body: {} };
    const returns = { id: "2", method: "POST", url: "/applications/a/addPassword", body: {} };
    expect(batch(sets)).toEqual({ cls: "write", credential: "sets" });
    expect(batch(sets, returns)).toEqual({ cls: "write", credential: "returns" });
    expect(batch(returns, sets)).toEqual({ cls: "write", credential: "returns" });
    expect(batch({ id: "3", method: "DELETE", url: "/groups/g" }, sets)).toEqual({ cls: "destructive", credential: "sets" });
  });

  it("accepts only the documented batch fields, in their exact spelling", () => {
    const graph = (body: unknown) => () => inspectRequest({ resource: "graph", method: "POST", path: "/v1.0/$batch", body });
    const logs = (body: unknown) => () => inspectRequest({ resource: "logs", method: "POST", path: "/v1/$batch", body });
    const part = { id: "1", method: "GET", url: "/me", headers: { accept: "application/json" }, dependsOn: [] };
    expect(graph({ requests: [part] })).not.toThrow();
    expect(logs({ requests: [{ id: "1", method: "POST", path: "/query", workspace: "w", headers: {}, body: {} }] })).not.toThrow();
    for (const body of [
      { requests: [part], passwordProfile: {} },
      { Requests: [part] },
      { requests: [{ ...part, URL: "/applications/a/addPassword" }] },
      { requests: [{ ...part, passwordProfile: {} }] },
      { requests: [{ ...part, path: "/me" }] },
    ]) {
      expect(graph(body)).toThrowError(expect.objectContaining({ code: "VALIDATION_ERROR" }));
    }
    expect(logs({ requests: [{ id: "1", method: "GET", url: "/x", path: "/query" }] })).toThrowError(expect.objectContaining({ code: "VALIDATION_ERROR" }));
  });
});

describe("inspectRequest sorts every credential action", () => {
  const FUNCTION_KEY = `${RG}/providers/Microsoft.Web/sites/app1/host/default/functionKeys/key1`;
  it.each<[Resource, string, string, RequestInspection]>([
    // existing secrets: reading them changes nothing
    ["arm", "POST", `${STORAGE}/listKeys`, { cls: "read", credential: "returns" }],
    ["arm", "POST", `${STORAGE}/listAccountSas`, { cls: "read", credential: "returns" }],
    ["arm", "POST", `${RG}/providers/Microsoft.Web/sites/app1/config/appsettings/list`, { cls: "read", credential: "returns" }],
    ["arm", "POST", `${RG}/providers/Microsoft.OperationalInsights/workspaces/w/sharedKeys`, { cls: "read", credential: "returns" }],
    ["arm", "POST", `${RG}/providers/Microsoft.Web/sites/app1/publishxml`, { cls: "read", credential: "returns" }],
    ["graph", "POST", "/v1.0/servicePrincipals/s/getPasswordSingleSignOnCredentials", { cls: "read", credential: "returns" }],
    // new secrets: minting one changes state
    ["arm", "POST", `${STORAGE}/regenerateKey`, { cls: "write", credential: "returns" }],
    ["arm", "POST", `${STORAGE}/localUsers/user1/regeneratePassword`, { cls: "write", credential: "returns" }],
    ["arm", "POST", `${RG}/providers/Microsoft.Compute/disks/disk1/beginGetAccess`, { cls: "write", credential: "returns" }],
    ["arm", "POST", `${RG}/providers/Microsoft.Search/searchServices/search1/createQueryKey/key1`, { cls: "write", credential: "returns" }],
    ["arm", "PUT", FUNCTION_KEY, { cls: "write", credential: "returns" }],
    ["graph", "POST", "/v1.0/applications/a/addPassword", { cls: "write", credential: "returns" }],
    ["graph", "POST", "/v1.0/users/u/authentication/temporaryAccessPassMethods", { cls: "write", credential: "returns" }],
    ["graph", "POST", "/v1.0/users/u/authentication/methods/m/resetPassword", { cls: "write", credential: "returns" }],
    // set or remove a credential and return none
    ["graph", "DELETE", "/v1.0/users/u/authentication/temporaryAccessPassMethods/t", { cls: "destructive", credential: "sets" }],
    ["graph", "POST", "/v1.0/me/changePassword", { cls: "write", credential: "sets" }],
    ["graph", "POST", "/v1.0/applications/a/federatedIdentityCredentials", { cls: "write", credential: "sets" }],
    ["graph", "DELETE", "/v1.0/applications/a/federatedIdentityCredentials/f", { cls: "destructive", credential: "sets" }],
    ["graph", "POST", "/v1.0/applications/a/addKey", { cls: "write", credential: "sets" }],
    ["graph", "POST", "/v1.0/servicePrincipals/s/addTokenSigningCertificate", { cls: "write", credential: "sets" }],
    ["graph", "POST", "/v1.0/servicePrincipals/s/createPasswordSingleSignOnCredentials", { cls: "write", credential: "sets" }],
    ["graph", "PUT", "/v1.0/servicePrincipals/s/synchronization/secrets", { cls: "write", credential: "sets" }],
    ["graph", "POST", "/beta/trustFramework/keySets/k/uploadSecret", { cls: "write", credential: "sets" }],
    ["graph", "POST", "/beta/trustFramework/keySets/k/uploadCertificate", { cls: "write", credential: "sets" }],
  ])("%s %s %s", (resource, method, path, expected) => {
    expect(inspectRequest({ resource, method, path })).toEqual(expected);
  });

  it("finds an inline federated identity credential in a body as a credential it sets", () => {
    const body = { displayName: "app", federatedIdentityCredentials: [{ issuer: "x" }] };
    expect(inspectRequest({ resource: "graph", method: "POST", path: "/v1.0/applications", body })).toEqual({ cls: "write", credential: "sets" });
  });
});

describe("policy rule lists", () => {
  it("snapshots the credential, destructive and protected lists", () => {
    expect(SECRET_ACTIONS).toEqual([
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
    ]);
    expect(SECRET_PARAMETER_ACTIONS).toEqual(["createQueryKey", "regenerateAdminKey"]);
    expect(DESTRUCTIVE_ACTIONS).toEqual([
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
    ]);
    expect(PROTECTED_AUTHORIZATION_TYPES).toEqual([
      "roleAssignments",
      "roleDefinitions",
      "locks",
      "policyAssignments",
      "denyAssignments",
    ]);
  });
});

describe("command effect registry", () => {
  it("snapshots every command's declared effect", async () => {
    const effects: Record<string, string> = {};
    for (const [name, load] of Object.entries(COMMANDS)) {
      const { meta } = await load();
      expect(meta.name).toBe(name);
      effects[name] = meta.effect;
    }
    expect(effects).toEqual({
      auth: "read",
      group: "read", resource: "read",
      account: "read", monitor: "read",
      home: "read",
      setup: "read",
      doctor: "read",
      config: "read",
      sub: "read",
      rg: "read",
      rbac: "read",
      activity: "read",
      defender: "read",
      security: "read",
      role: "read",
      sentinel: "read",
      exposure: "read",
      logs: "read",
      op: "read",
      api: "dynamic",
      az: "read",
      storage: "read",
      keyvault: "read",
      acr: "read",
      tag: "write",
      network: "read",
      policy: "read",
      lock: "read",
      "deny-assignment": "read",
      vm: "read",
      vmss: "read",
      disk: "read",
    });
  });

  it.each<[Effect, RequestClass, boolean]>([
    ["read", "read", true],
    ["read", "query", true],
    ["read", "write", false],
    ["read", "destructive", false],
    ["write", "write", true],
    ["write", "destructive", false],
    ["destructive", "destructive", true],
    ["dynamic", "destructive", true],
  ])("a command declared %s sending a %s request: allowed=%s", async (effect, cls, allowed) => {
    const attempt = runWithEffect(effect, async () => assertEffectAllows(cls));
    if (allowed) await expect(attempt).resolves.toBeUndefined();
    else await expect(attempt).rejects.toMatchObject({ code: "READ_ONLY" });
  });

  it("does not restrict requests outside a command", () => {
    expect(() => assertEffectAllows("write")).not.toThrow();
  });
});

function profile(overrides: Partial<ResolvedProfile> = {}): ResolvedProfile {
  return { name: "test", source: "implicit", auth: "token", ...overrides };
}

describe("read-only boundary and gates", () => {
  it.each(CLASSIFICATION.filter(([, , , cls]) => cls === "secret"))(
    "blocks secret request %s %s with READ_ONLY",
    (resource, method, path) => {
      const request = { resource, method, path };
      expect(() => assertReadOnlyBoundary(request, "secret")).toThrowError(
        expect.objectContaining({ code: "READ_ONLY" }),
      );
    },
  );

  it.each(CLASSIFICATION.filter(([resource, , , cls]) => resource !== "arm" && (cls === "write" || cls === "destructive")))(
    "lets non-arm write %s %s %s through to the service",
    (resource, method, path, cls) => {
      expect(() => assertReadOnlyBoundary({ resource, method, path }, cls)).not.toThrow();
    },
  );

  it.each(CLASSIFICATION.filter(([, , , cls]) => cls === "write" || cls === "destructive"))(
    "the gates block %s %s %s on a profile with allowWrites: false, and a default profile reaches the dry run",
    (resource, method, path, cls) => {
      expect(() => enforceGates(profile({ allowWrites: false }), { resource, method, path }, cls)).toThrowError(
        expect.objectContaining({ code: "WRITES_DISABLED" }),
      );
      expect(enforceGates(profile(), { resource, method, path }, cls)).toBe(false);
    },
  );

  it("lets a write-enabled profile reach the dry run without --execute", () => {
    const enabled = profile({
      allowWrites: true,
      subscriptions: ["00000000-0000-0000-0000-000000000020"],
      writeSubscriptions: ["00000000-0000-0000-0000-000000000020"],
    });
    expect(() =>
      enforceGates(enabled, { resource: "arm", method: "PATCH", path: SUB }, "write"),
    ).not.toThrow();
  });

  it("lets read and query requests through the gates", () => {
    for (const cls of ["read", "query"] as const) {
      expect(() => enforceGates(profile(), { resource: "arm", method: "GET", path: "/subscriptions" }, cls)).not.toThrow();
    }
  });

  it("names the setting that refuses writes", () => {
    let error: AxiError | undefined;
    try {
      enforceGates(profile({ allowWrites: false }), { resource: "arm", method: "DELETE", path: STORAGE }, "destructive");
    } catch (err) {
      error = err as AxiError;
    }
    const text = [error?.message, ...(error?.suggestions ?? [])].join("\n");
    expect(text).toContain("README.md#writes");
    expect(text).toContain("allowWrites: false");
  });
});

describe("client enforces policy before anything is sent", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    clearCredentialCache();
    process.env.AZ_AXI_ARM_TOKEN = "policy-test-token";
    process.env.AZ_AXI_GRAPH_TOKEN = "policy-test-token";
    process.env.AZ_AXI_LOGS_TOKEN = "policy-test-token";
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.AZ_AXI_ARM_TOKEN;
    delete process.env.AZ_AXI_GRAPH_TOKEN;
    delete process.env.AZ_AXI_LOGS_TOKEN;
  });

  const BLOCKED = CLASSIFICATION.filter(([, , , cls]) => cls !== "read" && cls !== "query");

  it.each(BLOCKED)("%s %s %s sends nothing", async (resource, method, path) => {
    await expect(
      sendRequest(profile(), { resource, method, path, apiVersion: "2022-12-01" }),
    ).rejects.toBeInstanceOf(AxiError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends read and query requests", async () => {
    await sendRequest(profile(), { path: "/subscriptions", apiVersion: "2022-12-01" });
    await sendRequest(profile(), {
      method: "POST",
      path: "/providers/Microsoft.ResourceGraph/resources",
      apiVersion: "2024-04-01",
      body: { query: "Resources | take 1" },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each(["PUT", "PATCH"])("requires confirmation for %s on NSG rules in a group named Microsoft.Network", async (method) => {
    await expect(sendRequest(profile({ allowWrites: true, writeSubscriptions: [SUB.slice("/subscriptions/".length)] }), {
      method,
      path: `${SUB}/resourceGroups/Microsoft.Network/providers/Microsoft.Network/networkSecurityGroups/nsg/securityRules/deny`,
      apiVersion: "2024-05-01",
      execute: true,
    })).rejects.toMatchObject({ code: "CONFIRM_REQUIRED" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("blocks a command declared read that sends a write, before the gates", async () => {
    await expect(
      runWithEffect("read", () =>
        sendRequest(profile(), { method: "PATCH", path: RG, apiVersion: "2022-12-01" }),
      ),
    ).rejects.toMatchObject({ code: "READ_ONLY" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
