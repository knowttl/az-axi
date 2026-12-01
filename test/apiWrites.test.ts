import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "../src/commands/api.js";
import { json, useOfflineHttp } from "./offlineHttp.js";

const SUB = "00000000-0000-0000-0000-000000000021";
const TARGET = `/subscriptions/${SUB}/resourceGroups/rg-demo`;
const OPERATION = `https://management.azure.com/subscriptions/${SUB}/operations/op1?api-version=1`;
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
    ["Microsoft.ApiManagement/service/apim1/subscriptions/client1", "regeneratePrimaryKey"],
    ["Microsoft.Authorization/locks", "lock1"],
  ])("sends destructive %s/%s without confirmation", async (resource, action) => {
    const method = resource.endsWith("locks") ? "DELETE" : "POST";
    const path = `${TARGET}/providers/${resource}/${action}`;
    await run([method, path, "--api-version", "1"]);
    expect(requests()).toEqual([{ method, url: `https://management.azure.com${path}?api-version=1` }]);
  });

  it.each([201, 202])("returns the operation URL of an accepted %s write without polling", async (status) => {
    fetchMock.mockImplementation(async () => json({}, status, { "azure-asyncoperation": OPERATION }));
    const result = await run(["PUT", TARGET, "--api-version", "1", "--body", "{}"]);
    expect(result).toMatchObject({ status, operationUrl: OPERATION, help: [expect.stringContaining("az-axi op status")] });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([
    { status: 201, body: { status: "Running" }, header: "azure-asyncoperation", flags: [] },
    { status: 202, body: { status: "Running" }, header: "location", flags: ["--raw"] },
    { status: 202, body: { value: [{ name: "row" }], nextLink: OPERATION }, header: "location", flags: ["--all"] },
  ])("preserves HTTP $status and valid tracking with flags $flags", async ({ status, body, header, flags }) => {
    fetchMock.mockResolvedValueOnce(json(body, status, { [header]: OPERATION }));
    const result = await run(["PUT", TARGET, "--api-version", "1", ...flags]);
    expect(result).toMatchObject({ status, operationUrl: OPERATION, help: [expect.stringContaining("az-axi op status")] });
    if (flags.includes("--raw")) expect(result.body).toBe(JSON.stringify(body));
    if ("value" in body) expect(result.value).toEqual(body.value);
    expect(requests()).toEqual([{ method: "PUT", url: `https://management.azure.com${TARGET}?api-version=1` }]);
  });

  it.each([
    "http://management.azure.com/operations/op1?api-version=1", "/operations/op1?api-version=1",
    "https://example.com/operations/op1?api-version=1", "https://management.azure.com/operations/op1",
  ])("omits tracking for an unusable URL %s", async (url) => {
    fetchMock.mockResolvedValueOnce(json({ status: "Running" }, 202, {
      "azure-asyncoperation": url, "operation-location": OPERATION,
    }));
    const result = await run(["PATCH", TARGET, "--api-version", "1"]);
    expect(result).toEqual({ status: 202 });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("returns the HTTP status for a synchronous 201 without a tracking URL", async () => {
    fetchMock.mockResolvedValueOnce(json({ name: "rg-demo", status: "Created" }, 201));
    expect(await run(["PUT", TARGET, "--api-version", "1"])).toEqual({ status: 201, name: "rg-demo" });
  });

  it.each([{ flags: [] }, { flags: ["--raw"] }])("omits write metadata from a read-only what-if query with $flags", async ({ flags }) => {
    const path = `${TARGET}/providers/Microsoft.Resources/deployments/demo/whatIf`;
    vi.stubEnv("AZ_AXI_READ_ONLY", "1");
    fetchMock.mockResolvedValueOnce(json({}, 202, { location: OPERATION }));
    const result = await run(["POST", path, "--api-version", "1", "--if-match", '"old"', ...flags]);
    expect(result).toEqual(flags.length ? { status: 202, body: "{}" } : { status: 202 });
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
    ["Microsoft.NotificationHubs/namespaces/notify1/authorizationRules/rule1", "regenerateKeys"],
    ["Microsoft.NotificationHubs/namespaces/notify1/notificationHubs/hub1/authorizationRules/rule1", "regenerateKeys"],
    ["Microsoft.SignalRService/signalR/service1", "regenerateKey"],
    ["Microsoft.SignalRService/webPubSub/service1", "regenerateKey"],
    ["Microsoft.Web/sites/app1/config/appsettings", "list"],
    ["Microsoft.Web/sites/app1/config/connectionstrings", "list"],
    ["Microsoft.Web/sites/app1/slots/staging/config/appsettings", "list"],
    ["Microsoft.Web/sites/app1/slots/staging/config/connectionstrings", "list"],
    ["Microsoft.AppConfiguration/configurationStores/store1", "regenerateKey"],
    ["Microsoft.ApiManagement/service/apim1/namedValues/value1", "listValue"],
    ["Microsoft.ApiManagement/service/apim1/workspaces/workspace1/namedValues/value1", "listValue"],
    ["Microsoft.NotificationHubs/namespaces/notify1", "pnsCredentials"],
    ["Microsoft.NotificationHubs/namespaces/notify1/notificationHubs/hub1", "pnsCredentials"],
    ["Microsoft.Compute/disks/disk1", "beginGetAccess"],
    ["Microsoft.Compute/snapshots/snapshot1", "beginGetAccess"],
  ])("never sends the credential action %s/%s", async (resource, action) => {
    vi.stubEnv("AZ_AXI_ARM_TOKEN", undefined);
    const representations = [action, action.toUpperCase(), `%${action.charCodeAt(0).toString(16)}${action.slice(1)}`];
    for (const representation of representations) {
      for (const suffix of ["", "/", "?api-version=1", "/?api-version=1"]) {
        const path = `${TARGET}/providers/${resource}/${representation}${suffix}`;
        for (const target of [path, path.slice(1), `https://management.azure.com${path}`]) {
          await expect(run(["POST", target, "--api-version", "1", "--body", "{}"])).rejects.toMatchObject({ code: "READ_ONLY" });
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

  it.each([["graph", "/v1.0/users/user1"], ["logs", "/v1/workspaces/w1"]])("keeps %s writes blocked", async (resource, path) => {
    for (const method of ["PUT", "PATCH", "POST", "DELETE"]) {
      await expect(run([method, path, "--resource", resource, "--body", "{}"])).rejects.toMatchObject({ code: "READ_ONLY" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
