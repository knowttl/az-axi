import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "../src/commands/api.js";
import { deploymentOperationUrl, deploymentBody, deploymentRecord, fluxTracking, TRACKING_VERSION } from "./fixtures/armTracking.js";
import { json, useOfflineHttp } from "./offlineHttp.js";

const SUB = "00000000-0000-0000-0000-000000000021";
const TARGET = `/subscriptions/${SUB}/resourceGroups/rg-demo`;
const DEPLOYMENT = `/subscriptions/${SUB}/providers/Microsoft.Resources/deployments/dep1`;
const OPERATION = deploymentOperationUrl(DEPLOYMENT);
const FLUX = fluxTracking(TARGET);
const http = useOfflineHttp();
const { fetchMock, requests } = http;

beforeEach(() => {
  writeFileSync(join(http.dir, "config.json"), JSON.stringify({ version: 1, profiles: { reader: { auth: "token" } } }), { mode: 0o600 });
  vi.stubEnv("AZ_AXI_PROFILE", "reader");
  fetchMock.mockImplementation(() => Promise.resolve(json()));
});

describe("api passthrough writes", () => {
  it.each(["PUT", "PATCH", "POST", "DELETE"])("sends %s with its path and body in one request and no audit entry", async (method) => {
    const body = { tags: { env: "prod" } };
    expect(await run([method, TARGET, "--api-version", "1", "--body", JSON.stringify(body)])).toEqual({ status: 200 });
    expect(requests()).toEqual([{ method, url: `https://management.azure.com${TARGET}?api-version=1`, body }]);
    expect(existsSync(http.journalPath)).toBe(false);
  });

  it("forwards --if-match on a write", async () => {
    await run(["PATCH", TARGET, "--api-version", "1", "--body", "{}", "--if-match", '"reviewed"']);
    expect(requests()).toEqual([{ method: "PATCH", url: `https://management.azure.com${TARGET}?api-version=1`, body: {}, ifMatch: '"reviewed"' }]);
  });

  it("tells a stale If-Match write to read the resource again, not to re-run a dry run", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(json({ error: { code: "PreconditionFailed", message: "etag" } }, 412)));
    await expect(run(["PATCH", TARGET, "--api-version", "1", "--body", "{}", "--if-match", '"stale"'])).rejects.toMatchObject({
      code: "PRECONDITION_FAILED", suggestions: expect.arrayContaining([expect.stringContaining("For api, GET the resource again for a fresh ETag")]),
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([
    ["Microsoft.Compute/virtualMachines/vm1", "redeploy"],
    ["Microsoft.Compute/virtualMachineScaleSets/scale1", "delete"],
    ["Microsoft.Compute/virtualMachines/vm1", "powerOff"],
    ["Microsoft.Authorization/locks", "lock1"],
  ])("sends destructive %s/%s without confirmation", async (resource, action) => {
    const method = resource.endsWith("locks") ? "DELETE" : "POST";
    const path = `${TARGET}/providers/${resource}/${action}`;
    await run([method, path, "--api-version", "1"]);
    expect(requests()).toEqual([{ method, url: `https://management.azure.com${path}?api-version=1` }]);
  });

  it.each([
    { location: OPERATION },
    { location: OPERATION, "azure-asyncoperation": "http://management.azure.com/operations/other" },
  ])("keeps a deployment's HTTP 201 and Location in raw output with headers %j", async (headers) => {
    const body = deploymentRecord(DEPLOYMENT);
    fetchMock.mockResolvedValueOnce(json(body, 201, headers));
    const result = await run(["PUT", DEPLOYMENT, "--api-version", TRACKING_VERSION, "--body", JSON.stringify(deploymentBody), "--raw"]);
    expect(result).toMatchObject({ status: 201, operationUrl: OPERATION, body: JSON.stringify(body),
      help: [expect.stringContaining(`az-axi op status '${OPERATION}'`)] });
    expect(requests()).toEqual([{
      method: "PUT", url: `https://management.azure.com${DEPLOYMENT}?api-version=${TRACKING_VERSION}`, body: deploymentBody,
    }]);
  });

  it.each([
    { "azure-asyncoperation": FLUX.operationUrl, location: OPERATION, "operation-location": FLUX.operationPath },
    { "azure-asyncoperation": FLUX.operationUrl.replace("https:", "http:"), "operation-location": FLUX.operationPath },
  ])("selects the first usable tracking URL from a Flux 202 with headers %j", async (headers) => {
    fetchMock.mockResolvedValueOnce(json(FLUX.record, 202, headers));
    const result = await run(["PATCH", FLUX.path, "--api-version", TRACKING_VERSION, "--body", JSON.stringify(FLUX.body)]);
    expect(result).toMatchObject({ status: 202, id: FLUX.path, operationUrl: FLUX.operationUrl,
      help: [expect.stringContaining(`az-axi op status '${FLUX.operationUrl}'`)] });
    expect(requests()).toEqual([{
      method: "PATCH", url: `https://management.azure.com${FLUX.path}?api-version=${TRACKING_VERSION}`, body: FLUX.body,
    }]);
  });

  it("uses the effective request URL version for a raw Flux DELETE", async () => {
    const path = `${FLUX.path}?api-version=${TRACKING_VERSION}`;
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 202, headers: {
      "azure-asyncoperation": FLUX.operationUrl.replace("https:", "http:").replace("/fluxConfigurations/config1/", "/extensions/ClusterMonitor/"),
      "operation-location": FLUX.operationPath,
    } }));
    const result = await run(["DELETE", path, "--api-version", "1", "--raw"]);
    expect(result).toMatchObject({ status: 202, body: "", operationUrl: FLUX.operationUrl,
      help: [expect.stringContaining(`az-axi op status '${FLUX.operationUrl}'`)] });
    expect(requests()).toEqual([{ method: "DELETE", url: `https://management.azure.com${path}` }]);
  });

  it.each([
    { "azure-asyncoperation": "http://management.azure.com/operations/op1?api-version=1" },
    { "azure-asyncoperation": "https://[malformed" },
    { "azure-asyncoperation": "https://example.com/operations/op1?api-version=1" },
    { "azure-asyncoperation": "https://management.azure.com/operations/op1" },
    { "operation-location": "https://management.azure.com/operations/op1" },
    { "operation-location": "operations/op1?api-version=1" },
    { "operation-location": "//management.azure.com/operations/op1?api-version=1" },
    { "azure-asyncoperation": `${FLUX.operationPath}?api-version=${TRACKING_VERSION}` },
    { location: `${FLUX.operationPath}?api-version=${TRACKING_VERSION}` },
  ])("omits tracking for unusable headers %j", async (headers) => {
    fetchMock.mockResolvedValueOnce(json(FLUX.record, 202, headers));
    const result = await run(["PATCH", FLUX.path, "--api-version", TRACKING_VERSION, "--body", JSON.stringify(FLUX.body)]);
    expect(result).toMatchObject({ status: 202, id: FLUX.path });
    expect(result).not.toHaveProperty("operationUrl");
    expect(result).not.toHaveProperty("help");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("returns the HTTP status for a synchronous 201 without a tracking URL", async () => {
    fetchMock.mockResolvedValueOnce(json({ id: TARGET, name: "rg-demo", location: "eastus", properties: { provisioningState: "Succeeded" } }, 201));
    const result = await run(["PUT", TARGET, "--api-version", "2021-04-01", "--body", '{"location":"eastus"}']);
    expect(result).toMatchObject({ status: 201, name: "rg-demo" });
    expect(result).not.toHaveProperty("operationUrl");
  });

  it.each([{ flags: [] }, { flags: ["--raw"] }])("omits write metadata from a read-only what-if query with $flags", async ({ flags }) => {
    const path = `${TARGET}/providers/Microsoft.Resources/deployments/demo/whatIf`;
    vi.stubEnv("AZ_AXI_READ_ONLY", "1");
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 202, headers: { location: OPERATION } }));
    const result = await run(["POST", path, "--api-version", "1", "--if-match", '"old"', ...flags]);
    expect(result).toEqual({ status: 202, body: flags.length ? "" : undefined });
    expect(requests()).toEqual([{ method: "POST", url: `https://management.azure.com${path}?api-version=1` }]);
  });

  it("ignores If-Match on GET and preserves the existing record shape", async () => {
    fetchMock.mockResolvedValueOnce(json({ status: "Ready" }));
    expect(await run(["GET", TARGET, "--api-version", "1", "--if-match", '"old"'])).toEqual({ status: "Ready" });
    expect(requests()).toEqual([{ method: "GET", url: `https://management.azure.com${TARGET}?api-version=1` }]);
  });

  it.each(["1", "true", "TRUE"])("refuses every write method before any fetch when AZ_AXI_READ_ONLY=%s", async (value) => {
    vi.stubEnv("AZ_AXI_READ_ONLY", value);
    for (const method of ["PUT", "PATCH", "POST", "DELETE"]) {
      await expect(run([method, TARGET, "--api-version", "1", "--body", "{}"])).rejects.toMatchObject({ code: "WRITES_DISABLED" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
    await run(["GET", TARGET, "--api-version", "1"]);
    expect(requests()).toEqual([{ method: "GET", url: `https://management.azure.com${TARGET}?api-version=1` }]);
  });

  it.each(["0", "false"])("sends writes when AZ_AXI_READ_ONLY=%s", async (value) => {
    vi.stubEnv("AZ_AXI_READ_ONLY", value);
    await run(["PATCH", TARGET, "--api-version", "1", "--body", "{}"]);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([
    ["Microsoft.ContainerRegistry/registries/registry1", "regenerateCredential"],
    ["Microsoft.ContainerRegistry/registries/registry1", "generateCredentials"],
    ["Microsoft.OperationalInsights/workspaces/workspace1", "sharedKeys"],
    ["Microsoft.OperationalInsights/workspaces/workspace1", "regenerateSharedKey"],
    ["Microsoft.DocumentDB/databaseAccounts/account1", "readonlykeys"],
    ["Microsoft.Logic/workflows/workflow1/triggers/manual", "listCallbackUrl"],
    ["Microsoft.Compute/virtualMachines/vm1", "retrieveBootDiagnosticsData"],
    ["Microsoft.Web/sites/app1", "publishxml"],
    ["Microsoft.Web/sites/app1/slots/slot1", "publishxml"],
    ["Microsoft.ContainerService/managedClusters/cluster1", "listClusterAdminCredential"],
    ["Microsoft.ContainerService/managedClusters/cluster1/accessProfiles/clusterUser", "listCredential"],
    ["Microsoft.Search/searchServices/search1", "listAdminKeys"],
    ["Microsoft.Search/searchServices/search1/createQueryKey", "key1"],
    ["Microsoft.Storage/storageAccounts/account1", "listAccountSas"],
    ["Microsoft.Storage/storageAccounts/account1", "listServiceSas"],
    ["Microsoft.Storage/storageAccounts/account1/localUsers/user1", "regeneratePassword"],
    ["Microsoft.Storage/storageAccounts/account1", "regenerateKey"],
    ["Microsoft.ServiceBus/namespaces/bus1/authorizationRules/rule1", "regenerateKeys"],
    ["Microsoft.ServiceBus/namespaces/bus1/queues/queue1/authorizationRules/rule1", "regenerateKeys"],
    ["Microsoft.ServiceBus/namespaces/bus1/topics/topic1/authorizationRules/rule1", "regenerateKeys"],
    ["Microsoft.EventHub/namespaces/hub1/authorizationRules/rule1", "regenerateKeys"],
    ["Microsoft.EventHub/namespaces/hub1/eventhubs/events1/authorizationRules/rule1", "regenerateKeys"],
    ["Microsoft.Relay/namespaces/relay1/hybridConnections/conn1/authorizationRules/rule1", "regenerateKeys"],
    ["Microsoft.Relay/namespaces/relay1/wcfRelays/relay2/authorizationRules/rule1", "regenerateKeys"],
    ["Microsoft.Relay/namespaces/relay1/authorizationRules/rule1", "regenerateKeys"],
    ["Microsoft.Cache/Redis/cache1", "regenerateKey"],
    ["Microsoft.Cache/redisEnterprise/cache1/databases/default", "regenerateKey"],
    ["Microsoft.CognitiveServices/accounts/account1", "regenerateKey"],
    ["Microsoft.EventGrid/domains/domain1", "regenerateKey"],
    ["Microsoft.EventGrid/topics/topic1", "regenerateKey"],
    ["Microsoft.Maps/accounts/account1", "regenerateKey"],
    ["Microsoft.EventGrid/namespaces/namespace1", "regenerateKey"],
    ["Microsoft.EventGrid/namespaces/namespace1/topics/topic1", "regenerateKey"],
    ["Microsoft.EventGrid/partnerNamespaces/partner1", "regenerateKey"],
    ["Microsoft.Batch/batchAccounts/batch1", "regenerateKeys"],
    ["Microsoft.Communication/communicationServices/comms1", "regenerateKey"],
    ["Microsoft.DataFactory/factories/factory1/integrationRuntimes/runtime1", "listAuthKeys"],
    ["Microsoft.DataFactory/factories/factory1/integrationRuntimes/runtime1", "regenerateAuthKey"],
    ["Microsoft.Synapse/workspaces/workspace1/integrationRuntimes/runtime1", "listAuthKeys"],
    ["Microsoft.DataFactory/factories/factory1/integrationRuntimes/runtime1", "getConnectionInfo"],
    ["Microsoft.Synapse/workspaces/workspace1/integrationRuntimes/runtime1", "getConnectionInfo"],
    ["Microsoft.DocumentDB/databaseAccounts/account1", "regenerateKey"],
    ["Microsoft.NotificationHubs/namespaces/notify1/authorizationRules/rule1", "regenerateKeys"],
    ["Microsoft.NotificationHubs/namespaces/notify1/notificationHubs/hub1/authorizationRules/rule1", "regenerateKeys"],
    ["Microsoft.SignalRService/signalR/service1", "regenerateKey"],
    ["Microsoft.SignalRService/webPubSub/service1", "regenerateKey"],
    ["Microsoft.Web/sites/app1/config/appsettings", "list"],
    ["Microsoft.Web/sites/app1/config/connectionstrings", "list"],
    ["Microsoft.Web/sites/app1/slots/staging/config/appsettings", "list"],
    ["Microsoft.Web/sites/app1/slots/staging/config/connectionstrings", "list"],
    ["Microsoft.Web/sites/app1/config/publishingcredentials", "list"],
    ["Microsoft.Web/sites/app1/slots/staging/config/publishingcredentials", "list"],
    ["Microsoft.Web/sites/app1/config/azurestorageaccounts", "list"],
    ["Microsoft.Web/sites/app1/slots/staging/config/azurestorageaccounts", "list"],
    ["Microsoft.Web/sites/app1/config/authsettings", "list"],
    ["Microsoft.Web/sites/app1/slots/staging/config/authsettings", "list"],
    ["Microsoft.Web/sites/app1/config/backup", "list"],
    ["Microsoft.Web/sites/app1/slots/staging/config/backup", "list"],
    ["Microsoft.Web/sites/app1/backups/1", "list"],
    ["Microsoft.Web/sites/app1/slots/staging/backups/1", "list"],
    ["Microsoft.Web/sites/app1/functions/work/keys", "key1", "PUT"],
    ["Microsoft.Web/sites/app1/slots/staging/functions/work/keys", "key1", "PUT"],
    ["Microsoft.Web/sites/app1/host/default/functionKeys", "key1", "PUT"],
    ["Microsoft.Web/sites/app1/slots/staging/host/default/systemKeys", "key1", "PUT"],
    ["Microsoft.AppConfiguration/configurationStores/store1", "regenerateKey"],
    ["Microsoft.ApiManagement/service/apim1/namedValues/value1", "listValue"],
    ["Microsoft.ApiManagement/service/apim1/workspaces/workspace1/namedValues/value1", "listValue"],
    ["Microsoft.NotificationHubs/namespaces/notify1", "pnsCredentials"],
    ["Microsoft.NotificationHubs/namespaces/notify1/notificationHubs/hub1", "pnsCredentials"],
    ["Microsoft.Compute/disks/disk1", "beginGetAccess"],
    ["Microsoft.Compute/snapshots/snapshot1", "beginGetAccess"],
  ])("never sends the credential action %s/%s", async (resource, action, method = "POST") => {
    vi.stubEnv("AZ_AXI_ARM_TOKEN", undefined);
    const representations = [action, action.toUpperCase(), `%${action.charCodeAt(0).toString(16)}${action.slice(1)}`];
    for (const representation of representations) {
      for (const suffix of ["", "/", "?api-version=1", "/?api-version=1"]) {
        const path = `${TARGET}/providers/${resource}/${representation}${suffix}`;
        for (const target of [path, path.slice(1), `https://management.azure.com${path}`]) {
          await expect(run([method, target, "--api-version", "1", "--body", "{}"])).rejects.toMatchObject({ code: "SECRETS_HIDDEN" });
        }
      }
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["sites/app1", "appsettings"], ["sites/app1", "connectionstrings"],
    ["sites/app1/slots/staging", "appsettings"], ["sites/app1/slots/staging", "connectionstrings"],
  ])("keeps App Service PUT to %s/config/%s writable", async (site, kind) => {
    const path = `${TARGET}/providers/Microsoft.Web/${site}/config/${kind}`;
    await run(["PUT", path, "--api-version", "1", "--body", '{"properties":{}}']);
    expect(requests()).toEqual([{ method: "PUT", url: `https://management.azure.com${path}?api-version=1`, body: { properties: {} } }]);
  });

  const writer = (settings: Record<string, unknown> = { allowWrites: true, subscriptions: [SUB] }) => {
    writeFileSync(join(http.dir, "config.json"), JSON.stringify({ version: 1, profiles: {
      reader: { auth: "token", ...settings } } }), { mode: 0o600 });
  };
  const sent = () => requests().map((request) => `${request.method} ${request.url}`);

  it.each([["graph", "/v1.0/users/user1", "https://graph.microsoft.com"], ["logs", "/v1/workspaces/w1", "https://api.loganalytics.io"]])("sends %s writes to the service on a profile with allowWrites", async (resource, path, host) => {
    writer();
    for (const method of ["PUT", "PATCH", "POST", "DELETE"]) {
      await run([method, path, "--resource", resource, "--body", "{}"]);
    }
    expect(requests().map((request) => `${request.method} ${request.url}`)).toEqual(["PUT", "PATCH", "POST", "DELETE"].map((method) => `${method} ${host}${path}`));
  });

  it.each([["graph", "/v1.0/users/user1"], ["logs", "/v1/workspaces/w1"]])("sends %s writes on a profile without a write setting", async (resource, path) => {
    for (const method of ["PUT", "PATCH", "POST", "DELETE"]) await run([method, path, "--resource", resource, "--body", "{}"]);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it.each([["arm", TARGET], ["graph", "/v1.0/users/user1"], ["logs", "/v1/workspaces/w1"]])("refuses %s writes on a profile with allowWrites: false before any fetch", async (resource, path) => {
    writer({ allowWrites: false });
    for (const method of ["PUT", "PATCH", "POST", "DELETE"]) {
      await expect(run([method, path, "--resource", resource, "--api-version", "1", "--body", "{}"])).rejects.toMatchObject({ code: "WRITES_DISABLED" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    "/v1.0/applications/app1/microsoft.graph.addPassword", "/v1.0/applications/app1/Microsoft.Graph.AddPassword",
    "/v1.0/applications/app1/addPassword()", "/v1.0/applications/app1/%61ddPassword",
    "/v1.0/applications/app1/addPassword;v=1", "/v1.0/applications/app1/addPassword.", "/v1.0/applications/app1/addPassword%20",
    "/v1.0/users/user1/authentication/temporaryAccessPassMethods", "/v1.0/users/user1/authentication/passwordMethods/p1/resetPassword",
  ])("refuses the Graph secret action spelling %s until the profile shows secrets", async (path) => {
    writer();
    await expect(run(["POST", path, "--resource", "graph", "--body", "{}"])).rejects.toMatchObject({ code: "SECRETS_HIDDEN" });
    expect(fetchMock).not.toHaveBeenCalled();
    writer({ showSecrets: true });
    await run(["POST", path, "--resource", "graph", "--body", "{}"]);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([
    "/v1/workspaces/w1/microsoft.operationalinsights.listKeys", "/v1/workspaces/w1/listKeys()", "/v1/workspaces/w1/sharedKeys",
  ])("refuses the Log Analytics secret action spelling %s until the profile shows secrets", async (path) => {
    writer();
    await expect(run(["POST", path, "--resource", "logs", "--body", "{}"])).rejects.toMatchObject({ code: "SECRETS_HIDDEN" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["POST", "/v1.0/applications/app1/microsoft.graph.addKey()", {}],
    ["POST", "/beta/trustFramework/keySets/k1/uploadSecret", {}],
    ["POST", "/beta/trustFramework/keySets/k1/uploadPkcs12", {}],
    ["POST", "/beta/trustFramework/keySets/k1/uploadCertificate", {}],
    ["POST", "/v1.0/servicePrincipals/sp1/microsoft.graph.addTokenSigningCertificate()", {}],
    ["POST", "/v1.0/applications/app1/federatedIdentityCredentials", {}],
    ["POST", "/v1.0/servicePrincipals/sp1/createPasswordSingleSignOnCredentials", {}],
    ["PUT", "/v1.0/servicePrincipals/sp1/synchronization/secrets", {}],
    ["DELETE", "/v1.0/users/user1/authentication/temporaryAccessPassMethods/t1", {}],
    ["PATCH", "/v1.0/applications/app1", { passwordCredentials: [{ displayName: "x" }] }],
    ["PATCH", "/v1.0/applications/app1", { keyCredentials: [] }],
    ["PATCH", "/v1.0/users/user1", { passwordProfile: { forceChangePasswordNextSignIn: true } }],
    ["POST", "/v1.0/users", { displayName: "a", nested: [{ deeper: { PasswordProfile: {} } }] }],
    ["POST", "/v1.0/applications", { api: { x: { [["keyCredentials", "odata.type"].join("@")]: "#Collection" } } }],
    ["POST", "/v1.0/applications", { displayName: "a", federatedIdentityCredentials: [{ name: "x" }] }],
    ["POST", "/v1.0/me/changePassword", { currentPassword: "x", newPassword: "y" }],
  ])("sends a Graph %s %s that only sets or removes a credential as an ordinary write", async (method, path, body) => {
    await run([method, path, "--resource", "graph", "--body", JSON.stringify(body)]);
    expect(fetchMock).toHaveBeenCalledOnce();
    fetchMock.mockClear();
    writer({ allowWrites: false });
    await expect(run([method, path, "--resource", "graph", "--body", JSON.stringify(body)])).rejects.toMatchObject({ code: "WRITES_DISABLED" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    { requests: [{ id: "1", method: "POST", url: "/applications/app1/addPassword", body: {} }] },
    { requests: [{ id: "1", method: "GET", url: "/me" }, { id: "2", method: "POST", url: "applications/app1/microsoft.graph.addPassword()", body: {} }] },
    { requests: [{ id: "1", method: "PATCH", url: "/users/user1", body: {} }, { id: "2", method: "POST", url: "/users/user1/authentication/temporaryAccessPassMethods", body: {} }] },
    { requests: [{ id: "1", method: "POST", url: "/$batch", body: { requests: [{ id: "a", method: "POST", url: "/applications/app1/%61ddPassword", body: {} }] } }] },
  ])("refuses a Graph batch with a secret part until the profile shows secrets %j", async (body) => {
    for (const version of ["v1.0", "beta"]) {
      await expect(run(["POST", `/${version}/$batch`, "--resource", "graph", "--body", JSON.stringify(body)])).rejects.toMatchObject({ code: "SECRETS_HIDDEN" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
    writer({ showSecrets: true });
    await run(["POST", "/v1.0/$batch", "--resource", "graph", "--body", JSON.stringify(body)]);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([
    { requests: [{ id: "1", method: "GET", url: "/me" }, { id: "2", method: "POST", url: "applications/app1/microsoft.graph.addKey()", body: {} }] },
    { requests: [{ id: "1", method: "PATCH", url: "/users/user1", body: { passwordProfile: { password: "x" } }, headers: { "Content-Type": "application/json" } }] },
  ])("sends a Graph batch whose parts only set a credential as a write %j", async (body) => {
    await run(["POST", "/v1.0/$batch", "--resource", "graph", "--body", JSON.stringify(body)]);
    expect(fetchMock).toHaveBeenCalledOnce();
    writer({ allowWrites: false });
    await expect(run(["POST", "/v1.0/$batch", "--resource", "graph", "--body", JSON.stringify(body)])).rejects.toMatchObject({ code: "WRITES_DISABLED" });
  });

  it.each([
    {}, { requests: [] }, { requests: "x" }, { requests: [null] }, { requests: [{ id: "1", url: "/me" }] },
    { requests: [{ id: "1", method: "TRACE", url: "/me" }] }, { requests: [{ id: "1", method: "GET" }] },
    { requests: [{ id: "1", method: "GET", url: "https://graph.microsoft.com/v1.0/me" }] },
    { requests: [{ id: "1", method: "POST", url: "/users", body: "eyJwYXNzd29yZFByb2ZpbGUiOnt9fQ==" }] },
    { requests: [{ id: "1", method: "GET", url: "/users/../applications/app1/addPassword" }] },
    { requests: [{ id: "1", method: "GET", url: "/me" }], Requests: [{ id: "2", method: "POST", url: "/applications/app1/addPassword" }] },
    { requests: [{ id: "1", method: "GET", url: "/me", Url: "/applications/app1/addPassword" }] },
    { requests: [{ id: "1", method: "GET", Method: "POST", url: "/me" }] },
    { requests: [{ id: "1", method: "PATCH", url: "/users/user1", BODY: { displayName: "x" } }] },
    { requests: [{ id: "1", method: "PATCH", url: "/users/user1", body: {} }], passwordProfile: {} },
    { requests: [{ id: "1", method: "PATCH", url: "/users/user1", body: {}, keyCredentials: [] }] },
    { requests: [{ id: "1", method: "GET", url: "/me", path: "/applications/app1/addPassword" }] },
  ])("refuses a Graph batch that cannot be read completely %j", async (body) => {
    writer();
    await expect(run(["POST", "/v1.0/$batch", "--resource", "graph", "--body", JSON.stringify(body)])).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a Log Analytics $batch with a secret part", async () => {
    writer();
    const body = { requests: [{ id: "1", workspace: "w1", method: "POST", path: "/microsoft.operationalinsights.listKeys", body: {} }] };
    await expect(run(["POST", "/v1/$batch", "--resource", "logs", "--body", JSON.stringify(body)])).rejects.toMatchObject({ code: "SECRETS_HIDDEN" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends a Graph $batch of reads as a read, even with allowWrites: false", async () => {
    writer({ allowWrites: false });
    const body = { requests: [{ id: "1", method: "GET", url: "/me" }, { id: "2", method: "GET", url: "users/user1?$select=id", body: null }] };
    await run(["POST", "/v1.0/$batch", "--resource", "graph", "--body", JSON.stringify(body)]);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("treats a Graph $batch with a write part as a write that allowWrites: false refuses", async () => {
    writer({ allowWrites: false });
    const body = { requests: [{ id: "1", method: "GET", url: "/me" }, { id: "2", method: "PATCH", url: "/users/user1", body: { displayName: "x" } }] };
    await expect(run(["POST", "/v1.0/$batch", "--resource", "graph", "--body", JSON.stringify(body)])).rejects.toMatchObject({ code: "WRITES_DISABLED" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    `/subscriptions/${SUB}/resourceGroups/rg-demo/../rg-other`, `/subscriptions/${SUB}/resourceGroups/rg-demo/%2e%2e/rg-other`,
    `//subscriptions/${SUB}/resourceGroups/rg-demo`, `/subscriptions/${SUB}//resourceGroups/rg-demo`,
    `/subscriptions/${SUB}/resourceGroups/rg%252fdemo`, `/subscriptions/${SUB}/resourceGroups/rg%2fdemo`,
    `/subscriptions/${SUB}/resourceGroups/rg\\demo`,
  ])("refuses the ambiguous ARM path %s before any fetch", async (path) => {
    await expect(run(["PATCH", path, "--api-version", "1", "--body", "{}"])).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports a Graph 403 to a write as refused, with nothing changed and Graph's reason", async () => {
    writer();
    fetchMock.mockImplementation(() => Promise.resolve(json({ error: { code: "Authorization_RequestDenied", message: "Insufficient privileges" } }, 403)));
    await expect(run(["PATCH", "/v1.0/users/user1", "--resource", "graph", "--body", "{}"])).rejects.toMatchObject({
      code: "FORBIDDEN", message: "write refused by graph.microsoft.com (HTTP 403), nothing was changed: Insufficient privileges",
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
