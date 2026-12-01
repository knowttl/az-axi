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
  ])("never sends the credential action %s/%s", async (resource, action) => {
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

  it.each([["graph", "/v1.0/users/user1"], ["logs", "/v1/workspaces/w1"]])("keeps %s writes blocked", async (resource, path) => {
    for (const method of ["PUT", "PATCH", "POST", "DELETE"]) {
      await expect(run([method, path, "--resource", resource, "--body", "{}"])).rejects.toMatchObject({ code: "READ_ONLY" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
