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
  type RequestClass,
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
    ["graph", "POST", "/v1.0/applications/a/MICROSOFT.GRAPH.ADDKEY()"],
    ["graph", "POST", "/beta/trustFramework/keySets/k/uploadPkcs12"],
    ["logs", "POST", "/v1/workspaces/w/microsoft.operationalinsights.listKeys"],
  ] as const)("%s %s %s is a credential action", (resource, method, path) => {
    expect(classifyRequest({ resource, method, path })).toBe("secret");
  });

  it("finds Graph credential fields at any depth and leaves ARM bodies as they were", () => {
    const body = { properties: [{ osProfile: { passwordProfile: {} } }] };
    expect(classifyRequest({ resource: "graph", method: "PATCH", path: "/v1.0/users/u", body })).toBe("secret");
    expect(classifyRequest({ resource: "logs", method: "POST", path: "/v1/workspaces/w/x", body })).toBe("secret");
    expect(classifyRequest({ resource: "arm", method: "PATCH", path: "/subscriptions/s/resourceGroups/rg", body })).toBe("write");
  });

  it("classifies a Graph batch by its most severe part", () => {
    const batch = (...parts: unknown[]) => ({ resource: "graph" as const, method: "POST", path: "/v1.0/$batch", body: { requests: parts } });
    expect(classifyRequest(batch({ id: "1", method: "GET", url: "/me" }))).toBe("query");
    expect(classifyRequest(batch({ id: "1", method: "GET", url: "/me" }, { id: "2", method: "PATCH", url: "/users/u", body: {} }))).toBe("write");
    expect(classifyRequest(batch({ id: "1", method: "DELETE", url: "/groups/g" }))).toBe("destructive");
    expect(classifyRequest(batch({ id: "1", method: "POST", url: "/applications/a/addPassword" }))).toBe("secret");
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
  return { name: "test", source: "implicit", auth: "token", writeSubscriptions: [], ...overrides };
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
    "the gates block %s %s %s on a default profile with WRITES_DISABLED",
    (resource, method, path, cls) => {
      expect(() => enforceGates(profile(), { resource, method, path }, cls)).toThrowError(
        expect.objectContaining({ code: "WRITES_DISABLED" }),
      );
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

  it("never tells an agent how to enable writes", () => {
    let error: AxiError | undefined;
    try {
      enforceGates(profile(), { resource: "arm", method: "DELETE", path: STORAGE }, "destructive");
    } catch (err) {
      error = err as AxiError;
    }
    const text = [error?.message, ...(error?.suggestions ?? [])].join("\n");
    expect(text).toContain("README.md#writes");
    expect(text).not.toMatch(/allowWrites|AZ_AXI_READ_ONLY|config file|--execute/i);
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
