import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encode } from "@toon-format/toon";
import { AxiError } from "axi-sdk-js";
import { clearCredentialCache } from "../src/lib/auth.js";
import { ApiRequestError, buildUrl, request, requestAll, requestList, sendPassthroughRequest, sendRequest } from "../src/lib/client.js";
import type { ResolvedProfile } from "../src/lib/config.js";
import { redact } from "../src/lib/redact.js";
import { nativeListBudget } from "../src/lib/nativePaging.js";
import { parseArgs } from "../src/lib/args.js";
import { formatError } from "../src/lib/errors.js";

const TOKEN = "tok-9f3c1d7a-distinctive-secret";

function profile(overrides: Partial<ResolvedProfile> = {}): ResolvedProfile {
  return { name: "ci", source: "implicit", auth: "token", ...overrides };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

const fetchMock = vi.fn();

beforeEach(() => {
  clearCredentialCache();
  vi.stubEnv("AZ_AXI_READ_ONLY", "0");
  process.env.AZ_AXI_ARM_TOKEN = TOKEN;
  process.env.AZ_AXI_LOGS_TOKEN = TOKEN;
  process.env.AZ_AXI_GRAPH_TOKEN = TOKEN;
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  delete process.env.AZ_AXI_ARM_TOKEN;
  delete process.env.AZ_AXI_LOGS_TOKEN;
  delete process.env.AZ_AXI_GRAPH_TOKEN;
});

async function failure(promise: Promise<unknown>): Promise<AxiError> {
  try {
    await promise;
  } catch (err) {
    return err as AxiError;
  }
  throw new Error("expected the request to fail");
}

const render = (error: AxiError) =>
  encode(redact({ error: error.message, code: error.code, help: error.suggestions }));

describe("client execution backstop", () => {
  const sub = "00000000-0000-0000-0000-000000000021";
  const path = `/subscriptions/${sub}/resourceGroups/rg-demo`;
  const writer = () => profile({ allowWrites: true, subscriptions: [sub], writeSubscriptions: [sub] });

  it.each([
    ["Microsoft.ContainerRegistry/registries/registry1", "regenerateCredential", { name: "password" }],
    ["Microsoft.ContainerRegistry/registries/registry1", "generateCredentials", { tokenId: "token1" }],
    ["Microsoft.OperationalInsights/workspaces/workspace1", "sharedKeys", undefined],
    ["Microsoft.OperationalInsights/workspaces/workspace1", "regenerateSharedKey", { keyType: "primary" }],
    ["Microsoft.DocumentDB/databaseAccounts/account1", "readonlykeys", undefined],
    ["Microsoft.Logic/workflows/workflow1/triggers/manual", "listCallbackUrl", undefined],
    ["Microsoft.Compute/virtualMachines/vm1", "retrieveBootDiagnosticsData", undefined],
    ["Microsoft.Compute/virtualMachineScaleSets/scale1/virtualMachines/0", "retrieveBootDiagnosticsData", undefined],
  ] as const)("blocks %s/%s before credential acquisition or transport", async (resource, action, body) => {
    delete process.env.AZ_AXI_ARM_TOKEN;
    for (const representation of [action, action.toUpperCase(), `%${action.charCodeAt(0).toString(16)}${action.slice(1)}`]) {
      for (const suffix of ["", "/", "?api-version=1", "/?api-version=1"]) {
        const target = `${path}/providers/${resource}/${representation}${suffix}`;
        for (const path of [target, target.slice(1), `https://management.azure.com${target}`]) {
          for (const execute of [false, true]) {
            await expect(sendRequest(writer(), { method: "POST", path, apiVersion: "1", execute,
              confirm: resource.split("/").at(-1)!, body })).rejects.toMatchObject({ code: "SECRETS_HIDDEN" });
            expect(fetchMock).not.toHaveBeenCalled();
          }
        }
      }
    }
  });

  it.each([
    ["virtualMachines/vm1", "redeploy"],
    ["virtualMachineScaleSets/scale1", "redeploy"],
    ["virtualMachineScaleSets/scale1/virtualMachines/0", "redeploy"],
    ["virtualMachineScaleSets/scale1", "reimageall"],
    ["virtualMachineScaleSets/scale1/virtualMachines/0", "reimageall"],
    ["virtualMachines/vm1", "simulateEviction"],
    ["virtualMachineScaleSets/scale1/virtualMachines/0", "simulateEviction"],
  ])("gates Compute %s/%s at the transport boundary", async (resource, action) => {
    const name = resource.split("/").at(-1)!;
    for (const representation of [action, action.toUpperCase(), `%${action.charCodeAt(0).toString(16)}${action.slice(1)}`]) {
      for (const suffix of ["", "/", "?api-version=1", "/?api-version=1"]) {
        const target = `${path}/providers/Microsoft.Compute/${resource}/${representation}${suffix}`;
        for (const path of [target, target.slice(1), `https://management.azure.com${target}`]) {
          fetchMock.mockReset().mockResolvedValueOnce(new Response(null, { status: 204 }));
          const options = { method: "POST", path, apiVersion: "1", execute: true, body: {} };
          for (const confirm of [undefined, "wrong", action]) {
            await expect(sendRequest(writer(), { ...options, confirm })).rejects.toMatchObject({
              code: confirm === undefined ? "CONFIRM_REQUIRED" : "CONFIRM_MISMATCH",
            });
          }
          await expect(sendRequest(writer(), { ...options, execute: false, confirm: name }))
            .rejects.toMatchObject({ code: "API_ERROR" });
          expect(fetchMock).not.toHaveBeenCalled();
          expect(await sendRequest(writer(), { ...options, confirm: name })).toMatchObject({ status: 204 });
          expect(fetchMock).toHaveBeenCalledOnce();
          expect(fetchMock.mock.calls[0]![1]).toMatchObject({ method: "POST", body: "{}" });
        }
      }
    }
  });

  it.each(["", "/slots/slot1"])("blocks App Service publishxml%s at the transport boundary", async (suffix) => {
    for (const action of ["publishxml", "PUBLISHXML", "%70ublishxml/?api-version=1"]) {
      const target = `${path}/providers/Microsoft.Web/sites/app1${suffix}/${action}`;
      for (const path of [target, target.slice(1), `https://management.azure.com${target}`]) {
        for (const execute of [false, true]) {
          await expect(sendRequest(writer(), { method: "POST", path, apiVersion: "1", execute,
            confirm: suffix ? "slot1" : "app1" })).rejects.toMatchObject({ code: "SECRETS_HIDDEN" });
          expect(fetchMock).not.toHaveBeenCalled();
        }
      }
    }
  });

  it.each(["subscriptions/client1", "tenant/access", "tenant/gitAccess"])("refuses API Management %s key rotation as a credential action", async (suffix) => {
    for (const action of ["regeneratePrimaryKey", "regenerateSecondaryKey"]) {
      for (const representation of [action, action.toUpperCase(), `%72${action.slice(1)}/?api-version=1`]) {
        const target = `${path}/providers/Microsoft.ApiManagement/service/apim1/${suffix}/${representation}`;
        for (const path of [target, target.slice(1), `https://management.azure.com${target}`]) {
          await expect(sendRequest(writer(), { method: "POST", path, apiVersion: "1", execute: true, confirm: suffix.split("/").at(-1)! }))
            .rejects.toMatchObject({ code: "SECRETS_HIDDEN" });
          await expect(sendPassthroughRequest(profile(), { method: "POST", path, apiVersion: "1" }))
            .rejects.toMatchObject({ code: "SECRETS_HIDDEN" });
        }
      }
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["delete", "DELETE", "%64elete/?api-version=1"])("gates VMSS POST %s at the transport boundary", async (action) => {
    const target = `${path}/providers/Microsoft.Compute/virtualMachineScaleSets/scale1/${action}`;
    const options = { method: "POST", path: target, apiVersion: "1", execute: true, body: { instanceIds: ["0"] } };
    for (const confirm of [undefined, "wrong", "delete"]) {
      await expect(sendRequest(writer(), { ...options, confirm })).rejects.toMatchObject({
        code: confirm === undefined ? "CONFIRM_REQUIRED" : "CONFIRM_MISMATCH",
      });
      expect(fetchMock).not.toHaveBeenCalled();
    }
    await expect(sendRequest(writer(), { ...options, execute: false, confirm: "scale1" }))
      .rejects.toMatchObject({ code: "API_ERROR" });
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce(json({}));
    await sendRequest(writer(), { ...options, confirm: "scale1" });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ method: "POST", body: '{"instanceIds":["0"]}' });
  });

  it.each([
    ["", "listClusterAdminCredential"], ["", "listClusterUserCredential"],
    ["", "listClusterMonitoringUserCredential"], ["/accessProfiles/clusterUser", "listCredential"],
    ["/accessProfiles/clusterAdmin", "listCredential"],
  ])("blocks AKS %s/%s at the transport boundary", async (suffix, action) => {
    for (const representation of [action, action.toUpperCase(), `%6C${action.slice(1)}/?api-version=1`]) {
      const target = `${path}/providers/Microsoft.ContainerService/managedClusters/cluster1${suffix}/${representation}`;
      for (const execute of [false, true]) {
        await expect(sendRequest(writer(), { method: "POST", path: target, apiVersion: "1", execute, confirm: "cluster1" }))
          .rejects.toMatchObject({ code: "SECRETS_HIDDEN" });
        expect(fetchMock).not.toHaveBeenCalled();
      }
    }
  });

  it.each([
    ["listAdminKeys", ""], ["listQueryKeys", ""], ["createQueryKey", "/key1"],
    ["regenerateAdminKey", "/primary"], ["regenerateAdminKey", "/secondary"],
  ])("blocks Search %s%s at the transport boundary", async (action, parameter) => {
    for (const representation of [action, action.toUpperCase(), `%${action.charCodeAt(0).toString(16)}${action.slice(1)}`]) {
      const target = `${path}/providers/Microsoft.Search/searchServices/search1/${representation}${parameter}/?api-version=1`;
      for (const path of [target, target.slice(1), `https://management.azure.com${target}`]) {
        for (const execute of [false, true]) {
          await expect(sendRequest(writer(), { method: "POST", path, execute, confirm: "search1" }))
            .rejects.toMatchObject({ code: "SECRETS_HIDDEN" });
          expect(fetchMock).not.toHaveBeenCalled();
        }
      }
    }
  });

  it.each([
    ["", "listAccountSas", { signedServices: "b", signedResourceTypes: "o", signedPermission: "r", signedExpiry: "2026-10-03T00:00:00Z" }],
    ["", "listServiceSas", { canonicalizedResource: "/blob/account1/container1", signedResource: "c", signedPermission: "r", signedExpiry: "2026-10-03T00:00:00Z" }],
    ["/localUsers/user1", "regeneratePassword", undefined],
  ] as const)("blocks Storage %s/%s at the transport boundary", async (suffix, action, body) => {
    const root = `${path}/providers/Microsoft.Storage/storageAccounts/account1${suffix}`;
    for (const representation of [action, action.toUpperCase(), `%${action.charCodeAt(0).toString(16)}${action.slice(1)}/?api-version=1`]) {
      const target = `${root}/${representation}`;
      for (const path of [target, target.slice(1), `https://management.azure.com${target}`]) {
        for (const execute of [false, true]) {
          await expect(sendRequest(writer(), { method: "POST", path, apiVersion: "1", execute,
            confirm: suffix ? "user1" : "account1", body })).rejects.toMatchObject({ code: "SECRETS_HIDDEN" });
          expect(fetchMock).not.toHaveBeenCalled();
        }
      }
    }
  });

  it("sends a secret action in every spelling once the profile shows secrets, under the write gates when it mints one", async () => {
    const shown = () => profile({ showSecrets: true, writeSubscriptions: [sub] });
    for (const action of ["listKeys", "LISTKEYS", "%6cistKeys/?api-version=1"]) {
      const target = `${path}/providers/Microsoft.Storage/storageAccounts/account1/${action}`;
      fetchMock.mockReset().mockResolvedValueOnce(json({ keys: [{ value: "vendor-key" }] }));
      expect(await sendRequest(shown(), { method: "POST", path: target, apiVersion: "1" })).toMatchObject({ status: 200 });
      expect(fetchMock).toHaveBeenCalledOnce();
    }
    fetchMock.mockReset();
    const regenerate = `${path}/providers/Microsoft.Storage/storageAccounts/account1/regenerateKey`;
    await expect(sendRequest(shown(), { method: "POST", path: regenerate, apiVersion: "1" })).rejects.toMatchObject({ code: "API_ERROR" });
    await expect(sendRequest(profile({ showSecrets: true, allowWrites: false }), { method: "POST", path: regenerate, apiVersion: "1", execute: true }))
      .rejects.toMatchObject({ code: "WRITES_DISABLED" });
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce(json({ keys: [] }));
    await sendRequest(shown(), { method: "POST", path: regenerate, apiVersion: "1", execute: true });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([201, 202, 400, 429, 503])("preserves HTTP %s metadata when reading the body fails", async (status) => {
    const response = new Response(new ReadableStream({
      start(controller) { controller.error(new Error(`connection lost ${TOKEN}`)); },
    }), { status, headers: { "x-ms-request-id": "req-body", "x-ms-correlation-request-id": "corr-body", "retry-after": "0" } });
    fetchMock.mockResolvedValueOnce(response);
    const error = await failure(sendRequest(writer(), { method: "PATCH", path, apiVersion: "1", execute: true }));
    expect(error).toBeInstanceOf(ApiRequestError);
    expect(error).toMatchObject({ code: status === 400 || status === 429 ? "NETWORK_ERROR" : "UNKNOWN_OUTCOME",
      httpStatus: status, requestId: "req-body", correlationId: "corr-body" });
    expect(render(error)).not.toContain(TOKEN);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each(["GET", "POST", "PUT", "PATCH", "DELETE"])("preserves response metadata when %s receives malformed JSON", async (method) => {
    fetchMock.mockResolvedValueOnce(new Response("{invalid", { status: 200,
      headers: { "x-ms-request-id": "req-json", "x-ms-correlation-request-id": "corr-json" } }));
    const error = await failure(sendRequest(writer(), { method, path, apiVersion: "1", execute: true, confirm: "rg-demo" }));
    expect(error).toBeInstanceOf(ApiRequestError);
    expect(error).toMatchObject({ code: "API_ERROR", httpStatus: 200, requestId: "req-json", correlationId: "corr-json" });
    expect(render(error)).not.toContain("{invalid");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("uses the client request ID when malformed JSON response headers omit the server ID", async () => {
    fetchMock.mockResolvedValueOnce(new Response("{invalid", { status: 201 }));
    const error = await failure(sendRequest(writer(), { method: "PATCH", path, apiVersion: "1", execute: true }));
    expect(error).toMatchObject({ httpStatus: 201,
      requestId: fetchMock.mock.calls[0]![1].headers["x-ms-client-request-id"] });
  });

  it("uses the client request ID when interrupted response headers omit the server ID", async () => {
    fetchMock.mockResolvedValueOnce(new Response(new ReadableStream({
      start(controller) { controller.error(new Error("connection lost")); },
    }), { status: 202 }));
    const error = await failure(sendRequest(writer(), { method: "PATCH", path, apiVersion: "1", execute: true }));
    expect(error).toMatchObject({ httpStatus: 202,
      requestId: fetchMock.mock.calls[0]![1].headers["x-ms-client-request-id"] });
  });

  it("blocks a write without explicit execution even on a permitted profile", async () => {
    await expect(sendRequest(writer(), { method: "PATCH", path, apiVersion: "1" }))
      .rejects.toMatchObject({ code: "API_ERROR" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("checks destructive confirmation at the transport boundary", async () => {
    for (const confirm of [undefined, "wrong"]) {
      await expect(sendRequest(writer(), { method: "DELETE", path, apiVersion: "1", execute: true, confirm }))
        .rejects.toMatchObject({ code: confirm ? "CONFIRM_MISMATCH" : "CONFIRM_REQUIRED" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends If-Match only after all gates pass", async () => {
    fetchMock.mockImplementation(async () => json({}));
    await sendRequest(writer(), { method: "DELETE", path, apiVersion: "1", execute: true,
      confirm: "rg-demo", ifMatch: '"reviewed"' });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: "DELETE", headers: { "If-Match": '"reviewed"' } });
  });
});

describe("passthrough send path", () => {
  const sub = "00000000-0000-0000-0000-000000000021";
  const path = `/subscriptions/${sub}/resourceGroups/rg-demo`;

  it.each(["PUT", "PATCH", "POST", "DELETE"])("sends %s on a profile without a write setting and outside its subscriptions", async (method) => {
    fetchMock.mockImplementation(async () => json({}));
    const other = "00000000-0000-0000-0000-000000000022";
    const scoped = profile({ subscriptions: [other], writeSubscriptions: [other] });
    await sendPassthroughRequest(scoped, { method, path, apiVersion: "1", body: { tags: {} }, ifMatch: '"seen"' });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`https://management.azure.com${path}?api-version=1`);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method, body: '{"tags":{}}', headers: { "If-Match": '"seen"' } });
  });

  it.each(["1", "true"])("refuses every write before credentials when AZ_AXI_READ_ONLY=%s", async (value) => {
    vi.stubEnv("AZ_AXI_READ_ONLY", value);
    for (const method of ["PUT", "PATCH", "POST", "DELETE"]) {
      await expect(sendPassthroughRequest(profile(), { method, path, apiVersion: "1" }))
        .rejects.toMatchObject({ code: "WRITES_DISABLED" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses every api write on a profile with allowWrites: false, ARM included", async () => {
    const off = profile({ allowWrites: false });
    await expect(sendPassthroughRequest(off, { method: "PATCH", path, apiVersion: "1", body: {} })).rejects.toMatchObject({ code: "WRITES_DISABLED" });
    await expect(sendPassthroughRequest(off, { method: "PATCH", resource: "graph", path: "/v1.0/users/user1", body: {} }))
      .rejects.toMatchObject({ code: "WRITES_DISABLED" });
    await expect(sendPassthroughRequest(off, { method: "POST", resource: "logs", path: "/v1/workspaces/ws/search", body: {} }))
      .rejects.toMatchObject({ code: "WRITES_DISABLED" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a secret action until the profile shows secrets, and sends a credential it only sets as a write", async () => {
    await expect(sendPassthroughRequest(profile(), { method: "POST", path: `${path}/providers/Microsoft.Storage/storageAccounts/sa/listKeys`, apiVersion: "1" }))
      .rejects.toMatchObject({ code: "SECRETS_HIDDEN" });
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockImplementation(async () => new Response(null, { status: 204 }));
    await sendPassthroughRequest(profile(), { method: "PATCH", resource: "graph", path: "/v1.0/users/user1", body: { passwordProfile: { password: "x" } } });
    await sendPassthroughRequest(profile(), { method: "PATCH", resource: "graph", path: "/v1.0/users/user1", body: {} });
    await sendPassthroughRequest(profile(), { method: "POST", resource: "logs", path: "/v1/workspaces/ws/search", body: {} });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await expect(sendPassthroughRequest(profile({ allowWrites: false }), { method: "PATCH", resource: "graph", path: "/v1.0/users/user1", body: { passwordProfile: { password: "x" } } }))
      .rejects.toMatchObject({ code: "WRITES_DISABLED" });
  });

  it.each([[401, "AUTH_REQUIRED"], [403, "FORBIDDEN"]] as const)("reports a %s answer to a write as refused by Azure with nothing changed", async (status, code) => {
    fetchMock.mockResolvedValueOnce(json({ error: { code: "AuthorizationFailed", message: "The client does not have authorization to perform action" } }, status));
    const error = await failure(sendPassthroughRequest(profile(), { method: "PATCH", path, apiVersion: "1", body: {} }));
    expect(error).toMatchObject({ code, message: `write refused by management.azure.com (HTTP ${status}), nothing was changed: The client does not have authorization to perform action` });
    expect(error.suggestions.join("\n")).not.toMatch(/Reader/);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each(["Denied for https://stexample.blob.core.windows.net/c?sv=1&sig=abc", "Denied: token=abc", "Denied: AccountKey=abc;"])("keeps the status of a refused write when its reason %s holds a secret", async (reason) => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: "AuthorizationFailed", message: reason } }), { status: 403, headers: { "content-type": "application/json" } }));
    const error = await failure(sendPassthroughRequest(profile(), { method: "PATCH", path, apiVersion: "1", body: {} }));
    const printed = formatError(error).output;
    expect(printed).toContain("write refused by management.azure.com (HTTP 403), nothing was changed: ");
    expect(printed).not.toContain("abc");
  });

  it("passes on Azure's reason for a refused write, with the tool's own token hidden in it in any encoding", async () => {
    const token = process.env.AZ_AXI_ARM_TOKEN!;
    const encoded = Buffer.from(`Bearer ${token}`).toString("base64");
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: "AuthorizationFailed", message: `Forbidden for ${encoded}` } }), { status: 403, headers: { "content-type": "application/json" } }));
    const error = await failure(sendPassthroughRequest(profile(), { method: "PATCH", path, apiVersion: "1", body: {} }));
    expect(error.message).toMatch(/^write refused by management\.azure\.com \(HTTP 403\), nothing was changed: Forbidden for /);
    expect(error.message).toContain("***redacted***");
    expect(error.message).not.toContain(Buffer.from(token).toString("base64").slice(4, -4));
  });

  it.each([401, 403])("makes no refusal claim for a %i page that is not in Azure's error shape", async (status) => {
    fetchMock.mockResolvedValueOnce(new Response("<html>proxy says no</html>", { status, headers: { "content-type": "text/html" } }));
    const error = await failure(sendPassthroughRequest(profile(), { method: "PATCH", path, apiVersion: "1", body: {} }));
    expect(error.message).not.toContain("nothing was changed");
  });

  it("hides the tool's own token in a reason before it is cut, and never cuts the marker", async () => {
    const token = process.env.AZ_AXI_ARM_TOKEN!;
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: "AuthorizationFailed", message: `${"a".repeat(395)}${token}` } }), { status: 403, headers: { "content-type": "application/json" } }));
    const error = await failure(sendPassthroughRequest(profile(), { method: "PATCH", path, apiVersion: "1", body: {} }));
    expect(error.message).toContain("nothing was changed: aaa");
    expect(error.message).not.toContain(token.slice(0, 5));
    expect(error.message.replaceAll("***redacted***", "")).not.toContain("***");
  });
});

describe("buildUrl", () => {
  it("targets the host of each resource and adds api-version for arm only", () => {
    expect(buildUrl({ path: "/subscriptions", apiVersion: "2022-12-01" })).toBe(
      "https://management.azure.com/subscriptions?api-version=2022-12-01",
    );
    expect(buildUrl({ resource: "logs", path: "/v1/workspaces/x/query", apiVersion: "ignored" })).toBe(
      "https://api.loganalytics.io/v1/workspaces/x/query",
    );
    expect(buildUrl({ resource: "graph", path: "v1.0/directoryObjects/getByIds" })).toBe(
      "https://graph.microsoft.com/v1.0/directoryObjects/getByIds",
    );
  });

  it("keeps an api-version already in the path and merges query values", () => {
    const url = new URL(buildUrl({ path: "/subscriptions?api-version=2020-01-01", query: { $top: 5, skip: undefined } }));
    expect(url.searchParams.get("api-version")).toBe("2020-01-01");
    expect(url.searchParams.get("$top")).toBe("5");
    expect(url.searchParams.has("skip")).toBe(false);
  });

  it("requires an api-version for arm", () => {
    expect(() => buildUrl({ path: "/subscriptions" })).toThrowError(
      expect.objectContaining({ code: "VALIDATION_ERROR" }),
    );
  });

  it("refuses to send a token to another host", () => {
    for (const path of ["https://evil.example.com/x?api-version=1", "http://management.azure.com/x?api-version=1"]) {
      expect(() => buildUrl({ path })).toThrowError(expect.objectContaining({ code: "VALIDATION_ERROR" }));
    }
    expect(() => buildUrl({ resource: "logs", path: "https://management.azure.com/x" })).toThrowError(
      expect.objectContaining({ code: "VALIDATION_ERROR" }),
    );
    for (const path of ["https://management.azure.com\\subscriptions\\x/resourceGroups/rg", "https://management.azure.com\\..\\/subscriptions/x", `https://${["user:pass", "management.azure.com"].join("@")}/subscriptions/x`]) {
      expect(() => buildUrl({ path, apiVersion: "1" })).toThrowError(expect.objectContaining({ code: "VALIDATION_ERROR" }));
    }
    for (const path of ["user:pass", "user"].map((user) => `https://${[user, "management.azure.com"].join("@")}/subscriptions/x`)) {
      expect(() => buildUrl({ path, apiVersion: "1" })).toThrowError("refusing a URL with a user name or password in it");
    }
    for (const path of ["https://manage\tment.azure.com/subscriptions/x", "https://management.azure.com\n/subscriptions/x", `https://management${" "}.azure.com/x`, "https://management.azure.com\x7f/x"]) {
      expect(() => buildUrl({ path, apiVersion: "1" })).toThrowError("refusing a URL with control characters or spaces in its host part");
    }
    expect(buildUrl({ path: "/subscriptions/x/protectionContainers/iaasvmcontainerv2;rg;vm", apiVersion: "1" })).toContain("/iaasvmcontainerv2;rg;vm?");
    // A protocol-relative path is refused, not folded onto the resource host.
    expect(() => buildUrl({ path: "//evil.example.com/x", apiVersion: "1" })).toThrowError(/double slashes/);
  });
});

describe("sendRequest", () => {
  it("passes cancellation to fetch and preserves the abort reason", async () => {
    const controller = new AbortController();
    const reason = new Error("poll deadline");
    fetchMock.mockImplementation(async (_url, init) => {
      expect(init.signal).toBe(controller.signal);
      controller.abort(reason);
      throw reason;
    });
    await expect(sendRequest(profile(), { path: "/x", apiVersion: "1", signal: controller.signal }))
      .rejects.toBe(reason);
  });

  it("never fetches after cancellation", async () => {
    const signal = AbortSignal.abort(new Error("poll deadline"));
    await expect(sendRequest(profile(), { path: "/x", apiVersion: "1", signal })).rejects.toThrow("poll deadline");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("cancels the retry wait without issuing another request", async () => {
    const controller = new AbortController();
    fetchMock.mockImplementation(async () => {
      queueMicrotask(() => controller.abort());
      return json({}, 503, { "retry-after": "10" });
    });
    await expect(sendRequest(profile(), { path: "/x", apiVersion: "1", signal: controller.signal }))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("sends a fresh client request id, user agent and bearer token on every request", async () => {
    fetchMock.mockImplementation(async () => json({ value: [] }));
    await sendRequest(profile(), { path: "/subscriptions", apiVersion: "2022-12-01" });
    await sendRequest(profile(), { resource: "graph", path: "/v1.0/me" });
    await sendRequest(profile(), { resource: "logs", path: "/v1/workspaces" });

    const ids = fetchMock.mock.calls.map(([, init]) => {
      const headers = init.headers as Record<string, string>;
      expect(headers.Authorization).toBe(`Bearer ${TOKEN}`);
      expect(headers["User-Agent"]).toMatch(/^az-axi\/\d+\.\d+\.\d+/);
      expect(headers["x-ms-client-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
      return headers["x-ms-client-request-id"];
    });
    expect(new Set(ids).size).toBe(3);
  });

  it("returns status, lower-cased headers, body and correlation ids", async () => {
    fetchMock.mockImplementation(async () =>
      json({ value: [1] }, 200, {
        "X-Ms-Request-Id": "req-1",
        "x-ms-correlation-request-id": "corr-1",
        ETag: '"abc"',
      }),
    );
    const response = await sendRequest<{ value: number[] }>(profile(), { path: "/subscriptions", apiVersion: "2022-12-01" });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ value: [1] });
    expect(response.requestId).toBe("req-1");
    expect(response.correlationId).toBe("corr-1");
    expect(response.headers.etag).toBe('"abc"');
    expect(response.clientRequestId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("sends JSON bodies and If-Match, and unwraps the body with request()", async () => {
    fetchMock.mockImplementation(async () => json({ totalRecords: 0 }));
    const body = await request(profile(), {
      method: "POST",
      path: "/providers/Microsoft.ResourceGraph/resources",
      apiVersion: "2024-04-01",
      body: { query: "Resources | take 1" },
      ifMatch: '"etag-1"',
    });
    expect(body).toEqual({ totalRecords: 0 });
    const init = fetchMock.mock.calls[0]?.[1];
    expect(init.body).toBe('{"query":"Resources | take 1"}');
    expect(init.headers["Content-Type"]).toBe("application/json");
    expect(init.headers["If-Match"]).toBe('"etag-1"');
  });

  it.each(["text", "false", '{"query":"Resources"}', null, false, 0, [], {}].map((body) => ({ body })))("serializes JSON body $body without changing its type", async ({ body }) => {
    fetchMock.mockImplementation(async () => json({}));
    await sendRequest(profile(), {
      method: "POST", path: "/providers/Microsoft.ResourceGraph/resources", apiVersion: "1", body,
    });
    expect(fetchMock.mock.calls[0]?.[1].body).toBe(JSON.stringify(body));
  });

  it("returns explicitly requested raw text and tolerates empty bodies", async () => {
    fetchMock.mockImplementationOnce(async () => new Response("plain", { status: 200 }));
    expect(await request(profile(), { path: "/x", apiVersion: "1", raw: true })).toBe("plain");
    fetchMock.mockImplementationOnce(async () => new Response("", { status: 200 }));
    expect(await request(profile(), { path: "/x", apiVersion: "1" })).toBeUndefined();
  });

  it("reads a JSON answer behind a byte order mark, and refuses several JSON values or text that only starts like JSON", async () => {
    fetchMock.mockImplementationOnce(async () => new Response(new Uint8Array([0xef, 0xbb, 0xbf, ...Buffer.from('{"a":1}')]), { status: 200 }));
    expect(await request(profile(), { path: "/x", apiVersion: "1" })).toEqual({ a: 1 });
    for (const text of ['{"a":1}\n{"a":2}', '{"a":1} trailing', "[1, 2"]) {
      fetchMock.mockImplementationOnce(async () => new Response(text, { status: 200 }));
      await expect(request(profile(), { path: "/x", apiVersion: "1" }), text).rejects.toMatchObject({ code: "API_ERROR" });
    }
  });

  it("rejects a successful HTML response without exposing its contents", async () => {
    fetchMock.mockResolvedValueOnce(new Response(`<html>synthetic-login-marker ${TOKEN}</html>`, { status: 200 }));
    const error = await failure(request(profile(), { path: "/subscriptions", apiVersion: "1" }));
    expect(error.code).toBe("API_ERROR");
    expect(formatError(error)).toEqual({
      output: expect.stringContaining("response is not valid JSON"), exitCode: 1,
    });
    expect(formatError(error).output).not.toContain("synthetic-login-marker");
    expect(formatError(error).output).not.toContain(TOKEN);
  });
});

describe.each([{ name: "requestList", readList: requestList }, { name: "requestAll", readList: requestAll }])("list response validation: $name", ({ readList }) => {
  it.each([undefined, null, [], "synthetic-body-marker", {}, { value: null }, { value: "synthetic-body-marker" }, { value: {} }].map((body) => ({ body })))(
    "rejects an envelope without a value array: $body", async ({ body }) => {
      fetchMock.mockResolvedValueOnce(body === undefined ? new Response(null, { status: 204 }) : json(body));
      const error = await failure(readList(profile(), { path: "/subscriptions", apiVersion: "1" }));
      expect(error.code).toBe("API_ERROR");
      expect(formatError(error).output).toContain("value array");
      expect(formatError(error).output).not.toContain("synthetic-body-marker");
    },
  );
});

it.each([[], [{ id: "synthetic-resource" }]].map((value) => ({ value })))("returns a valid first-page list: $value", async ({ value }) => {
  fetchMock.mockResolvedValueOnce(json({ value }));
  expect(await requestList(profile(), { path: "/subscriptions", apiVersion: "1" })).toEqual(value);
});

it("rejects an invalid later page instead of returning partial list results", async () => {
  fetchMock.mockResolvedValueOnce(json({ value: [1], nextLink: "https://management.azure.com/subscriptions?api-version=1&page=2" }))
    .mockResolvedValueOnce(json({ value: null }));
  await expect(requestAll(profile(), { path: "/subscriptions", apiVersion: "1" })).rejects.toMatchObject({ code: "API_ERROR" });
});

describe("error translation", () => {
  const ERROR_BODY = (code: string, message: string) => ({ error: { code, message } });
  const cases: Array<[string, number, unknown, Record<string, string>, string, number]> = [
    ["401", 401, ERROR_BODY("ExpiredAuthenticationToken", "token expired"), {}, "AUTH_REQUIRED", 0],
    ["403", 403, ERROR_BODY("AuthorizationFailed", "no access"), {}, "FORBIDDEN", 0],
    ["404", 404, ERROR_BODY("SubscriptionNotFound", "no such subscription"), {}, "NOT_FOUND", 0],
    ["400 InvalidQuery", 400, ERROR_BODY("InvalidQuery", "bad kql"), {}, "VALIDATION_ERROR", 0],
    ["409", 409, ERROR_BODY("Conflict", "busy"), {}, "CONFLICT", 0],
    ["412", 412, ERROR_BODY("PreconditionFailed", "etag"), {}, "PRECONDITION_FAILED", 0],
    ["429 over cap", 429, ERROR_BODY("Throttled", "slow down"), { "retry-after": "60", "x-ms-user-quota-resets-after": "00:00:05" }, "RATE_LIMITED", 0],
    ["503 over cap", 503, ERROR_BODY("ServiceUnavailable", "busy"), { "retry-after": "60" }, "RATE_LIMITED", 0],
    ["500", 500, ERROR_BODY("InternalError", "boom"), {}, "API_ERROR", 0],
  ];

  it.each(cases)("maps HTTP %s to its code and carries the request id", async (_label, status, body, headers, code) => {
    fetchMock.mockImplementation(async () => json(body, status, { "x-ms-request-id": "req-77", ...headers }));
    const error = await failure(request(profile(), { path: "/subscriptions", apiVersion: "2022-12-01" }));
    expect(error.code).toBe(code);
    expect(error.suggestions.length).toBeGreaterThan(0);
    expect(error.suggestions).toContain("requestId: req-77");
  });

  it("falls back to the client request id when the response has none", async () => {
    fetchMock.mockImplementation(async () => json(ERROR_BODY("InternalError", "boom"), 500));
    const error = await failure(request(profile(), { path: "/x", apiVersion: "1" }));
    const sent = fetchMock.mock.calls[0]?.[1].headers["x-ms-client-request-id"];
    expect(error.suggestions).toContain(`requestId: ${sent}`);
  });

  it("names the quota reset on a Resource Graph throttle", async () => {
    fetchMock.mockImplementation(async () =>
      json({}, 429, { "retry-after": "60", "x-ms-user-quota-resets-after": "00:00:05" }),
    );
    const error = await failure(request(profile(), { path: "/x", apiVersion: "1" }));
    expect(error.suggestions.join("\n")).toContain("Retry after 60 seconds");
    expect(error.suggestions.join("\n")).toContain("00:00:05");
  });

  it("suggests the role per resource on 403", async () => {
    fetchMock.mockImplementation(async () => json(ERROR_BODY("AuthorizationFailed", "no"), 403));
    expect((await failure(request(profile(), { path: "/x", apiVersion: "1" }))).suggestions.join(" ")).toContain("Security Reader");
    expect((await failure(request(profile(), { resource: "logs", path: "/x" }))).suggestions.join(" ")).toContain("Log Analytics Reader");
  });

  it("names the env var for a rejected token", async () => {
    fetchMock.mockImplementation(async () => json({}, 401));
    expect((await failure(request(profile(), { path: "/x", apiVersion: "1" }))).suggestions.join(" ")).toContain("$AZ_AXI_ARM_TOKEN");
  });

  it("maps arm 404 and 400 hints from the ARM error code", async () => {
    fetchMock.mockImplementation(async () => json(ERROR_BODY("SubscriptionNotFound", "x"), 404));
    expect((await failure(request(profile(), { path: "/x", apiVersion: "1" }))).suggestions.join(" ")).toContain("az-axi sub list");
    fetchMock.mockImplementation(async () => json(ERROR_BODY("InvalidApiVersionParameter", "x"), 400));
    expect((await failure(request(profile(), { path: "/x", apiVersion: "1" }))).suggestions.join(" ")).toContain("--api-version");
  });

  it("identifies missing provider registration without suggesting a concurrency retry", async () => {
    fetchMock.mockResolvedValueOnce(json({ error: { code: "MissingSubscriptionRegistration",
      message: "The subscription is not registered to use namespace 'Microsoft.OperationalInsights'." } }, 409));
    const error = await failure(request(profile(), { path: "/x", apiVersion: "1" }));
    expect(error.code).toBe("PROVIDER_NOT_REGISTERED");
    expect(error.suggestions.join(" ")).toContain("subscription owner");
    expect(error.message).toContain("Microsoft.OperationalInsights");
    expect(error.suggestions.join(" ")).not.toContain("Re-read");
  });

  it("preserves supported locations without suggesting an unsupported leaf flag", async () => {
    fetchMock.mockResolvedValueOnce(json({ error: { code: "NoRegisteredProviderFound",
      message: "No registered resource provider found for location 'eastus'. Supported locations are 'centralus,westeurope'." } }, 400));
    const error = await failure(request(profile(), { path: "/x", apiVersion: "1" }));
    expect(error.code).toBe("VALIDATION_ERROR");
    expect(error.message).toContain("centralus,westeurope");
    expect(error.suggestions.join(" ")).toContain("--location");
    expect(error.suggestions.join(" ")).not.toContain("--api-version");
  });

  it("surfaces the Log Analytics syntax error hidden in innererror", async () => {
    fetchMock.mockImplementation(async () =>
      json(
        {
          error: {
            code: "BadArgumentError",
            message: "The request had some invalid properties",
            innererror: {
              code: "SyntaxError",
              message: "Query could not be parsed at 'foo' on line [1,13]",
              line: 1,
              pos: 13,
              token: "foo",
            },
          },
        },
        400,
      ),
    );
    const error = await failure(request(profile(), { resource: "logs", path: "/v1/workspaces/x/query", method: "POST" }));
    expect(error.code).toBe("VALIDATION_ERROR");
    expect(error.message).toContain("parsed at 'foo'");
    expect(error.suggestions.join(" ")).toContain("KQL");
    expect(error.suggestions.join(" ")).toContain("SyntaxError");
    const formatted = formatError(error);
    expect(formatted.exitCode).toBe(2);
    expect(formatted.output).toContain("The server rejected the query (syntax error)");
    expect(formatted.output).toContain("diagnostics[1]{line,column,code,token,message}:");
    expect(formatted.output).toContain("1,13,SyntaxError,foo,");
  });

  it.each([
    ["logs", "/v1/workspaces/x/query"],
    ["arm", "/providers/Microsoft.ResourceGraph/resources"],
  ] as const)("distinguishes %s semantic rejections from offline syntax errors", async (resource, path) => {
    fetchMock.mockResolvedValueOnce(json({ error: {
      code: "BadArgumentError", message: "Request rejected",
      innererror: { code: "SemanticError", message: "Unknown table 'MissingTable'" },
    } }, 400));
    const error = await failure(request(profile(), { resource, path, method: "POST", apiVersion: "2024-04-01" }));
    expect(error.code).toBe("VALIDATION_ERROR");
    expect(error.message).toBe("The server rejected the query (semantic error): Unknown table 'MissingTable'");
    expect(error.suggestions.join(" ")).toContain("tables, columns, workspace functions, permissions");
    expect(formatError(error).output).not.toContain("diagnostics[");
  });

  it("treats an invalid logs token as auth failure, not a missing Reader role", async () => {
    fetchMock.mockImplementation(async () =>
      json({ error: { code: "InvalidAuthenticationToken", message: "The access token is invalid." } }, 403),
    );
    const error = await failure(request(profile(), { resource: "logs", path: "/v1/workspaces/x/query" }));
    expect(error.code).toBe("AUTH_REQUIRED");
    expect(error.suggestions.join(" ")).not.toContain("Log Analytics Reader");
    expect(error.suggestions.join(" ")).toContain("AZ_AXI_LOGS_TOKEN");
  });

  it("points a missing workspace at the customer ID query", async () => {
    fetchMock.mockImplementation(async () =>
      json({ error: { code: "PathNotFoundError", message: "The requested path does not exist" } }, 404),
    );
    const error = await failure(request(profile(), { resource: "logs", path: "/v1/workspaces/x/query" }));
    expect(error.code).toBe("NOT_FOUND");
    expect(error.suggestions.join(" ")).toContain("properties.customerId");
    expect(error.suggestions.join(" ")).not.toContain("api-version");
  });

  it("tells a timed-out logs query to narrow the KQL, not to raise --limit", async () => {
    fetchMock.mockImplementation(async () => json({}, 504));
    const timeout = await failure(request(profile(), { resource: "logs", path: "/v1/workspaces/x/query" }));
    expect(timeout.code).toBe("API_ERROR");
    expect(timeout.suggestions.join(" ")).toContain("timeout");
    fetchMock.mockImplementation(async () => json({}, 429, { "retry-after": "60" }));
    const limited = await failure(request(profile(), { resource: "logs", path: "/v1/workspaces/x/query" }));
    expect(limited.suggestions.join(" ")).toContain("shorten --timespan");
    expect(limited.suggestions.join(" ")).not.toContain("Resource Graph quota");
  });
});

describe("retry", () => {
  const sub = "00000000-0000-0000-0000-000000000021";
  const path = `/subscriptions/${sub}/resourceGroups/rg-demo`;
  const writer = () => profile({ allowWrites: true, subscriptions: [sub], writeSubscriptions: [sub] });

  it.each(["PUT", "PATCH", "POST", "DELETE"])("does not repeat %s after a sent request times out", async (method) => {
    fetchMock.mockRejectedValue(Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_HEADERS_TIMEOUT" } }));
    const error = await failure(sendRequest(writer(), { method, path, apiVersion: "1", execute: true, confirm: "rg-demo" }));
    expect(error.code).toBe("UNKNOWN_OUTCOME");
    expect(error.message).toContain(`${method} ${path}`);
    expect(error.suggestions.join("\n")).toContain("Check current state before trying again");
    expect(error.suggestions.join("\n")).toContain("az-axi api GET");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("retries a read after a transport timeout", async () => {
    fetchMock.mockRejectedValueOnce(Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_HEADERS_TIMEOUT" } }))
      .mockResolvedValueOnce(json({ ok: true }));
    expect(await request(profile(), { path, apiVersion: "1" })).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each(["ECONNREFUSED", "ENOTFOUND", "UND_ERR_CONNECT_TIMEOUT"])("reports %s as a known pre-send write failure", async (code) => {
    fetchMock.mockRejectedValue(Object.assign(new TypeError("fetch failed"), { cause: { code } }));
    await expect(sendRequest(writer(), { method: "PATCH", path, apiVersion: "1", execute: true }))
      .rejects.toMatchObject({ code: "NETWORK_ERROR" });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("checks the parent resource after an action loses its connection", async () => {
    const target = `${path}/providers/Microsoft.Compute/virtualMachines/vm1`;
    fetchMock.mockRejectedValue(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }));
    const error = await failure(sendRequest(writer(), { method: "POST", path: `${target}/restart`, apiVersion: "1",
      execute: true, confirm: "vm1" }));
    expect(error.code).toBe("UNKNOWN_OUTCOME");
    expect(error.suggestions.join("\n")).toContain(`az-axi api GET 'https://management.azure.com${target}?api-version=1'`);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("reports unknown outcome when a dispatched write is aborted", async () => {
    const controller = new AbortController();
    fetchMock.mockImplementation(async () => {
      controller.abort(new Error("deadline"));
      throw controller.signal.reason;
    });
    await expect(sendRequest(writer(), { method: "PATCH", path, apiVersion: "1", execute: true, signal: controller.signal }))
      .rejects.toMatchObject({ code: "UNKNOWN_OUTCOME" });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("does not repeat a throttled write even with Retry-After", async () => {
    fetchMock.mockImplementation(async () => json({}, 429, { "retry-after": "0" }));
    await expect(sendRequest(writer(), { method: "PATCH", path, apiVersion: "1", execute: true }))
      .rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([500, 503, 504, 408])("does not repeat a write after ambiguous HTTP %i", async (status) => {
    fetchMock.mockImplementation(async () => json({}, status, { "retry-after": "0" }));
    await expect(sendRequest(writer(), { method: "PATCH", path, apiVersion: "1", execute: true }))
      .rejects.toMatchObject({ code: "UNKNOWN_OUTCOME", httpStatus: status });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([429, 503])("retries once on %i when Retry-After is 10 seconds or less", async (status) => {
    fetchMock
      .mockImplementationOnce(async () => json({}, status, { "retry-after": "0" }))
      .mockImplementationOnce(async () => json({ ok: true }));
    expect(await request(profile(), { path: "/x", apiVersion: "1" })).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [first, second] = fetchMock.mock.calls.map(([, init]) => init.headers["x-ms-client-request-id"]);
    expect(first).not.toBe(second);
  });

  it.each([429, 503])("does not retry %i when Retry-After exceeds 10 seconds", async (status) => {
    fetchMock.mockImplementation(async () => json({}, status, { "retry-after": "11" }));
    expect((await failure(request(profile(), { path: "/x", apiVersion: "1" }))).code).toBe("RATE_LIMITED");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([429, 503])("does not retry %i when Retry-After is absent or unparseable", async (status) => {
    for (const headers of [{}, { "retry-after": "soon" }]) {
      fetchMock.mockReset();
      fetchMock.mockImplementation(async () => json({}, status, headers));
      expect((await failure(request(profile(), { path: "/x", apiVersion: "1" }))).code).toBe("RATE_LIMITED");
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });

  it.each([429, 503])("retries %i only once, then returns RATE_LIMITED", async (status) => {
    fetchMock.mockImplementation(async () => json({}, status, { "retry-after": "0" }));
    expect((await failure(request(profile(), { path: "/x", apiVersion: "1" }))).code).toBe("RATE_LIMITED");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("waits Retry-After seconds before the retry", async () => {
    vi.useFakeTimers();
    try {
      fetchMock
        .mockImplementationOnce(async () => json({}, 503, { "retry-after": "5" }))
        .mockImplementationOnce(async () => json({ ok: true }));
      const pending = request(profile(), { path: "/x", apiVersion: "1" });
      await vi.advanceTimersByTimeAsync(4_900);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(200);
      expect(await pending).toEqual({ ok: true });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("network and TLS errors", () => {
  it.each(["SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY"])(
    "maps %s to TLS_ERROR",
    async (code) => {
      fetchMock.mockRejectedValue(Object.assign(new TypeError("fetch failed"), { cause: { code } }));
      const error = await failure(request(profile(), { path: "/x", apiVersion: "1" }));
      expect(error.code).toBe("TLS_ERROR");
      expect(error.suggestions.join("\n")).toContain("NODE_EXTRA_CA_CERTS");
      expect(error.suggestions.join("\n")).toContain("TLS-inspecting proxy");
    },
  );

  it("maps other fetch failures to NETWORK_ERROR with a client request id", async () => {
    fetchMock.mockRejectedValue(Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND", message: "getaddrinfo ENOTFOUND management.azure.com" } }));
    const error = await failure(request(profile(), { path: "/x", apiVersion: "1" }));
    expect(error.code).toBe("NETWORK_ERROR");
    expect(error.suggestions.some((s) => s.startsWith("clientRequestId: "))).toBe(true);
  });
});

describe("nextLink paging", () => {
  it.each([
    [[], 1000, 2],
    [["--all"], 10000, 20],
    [["--all", "--max-rows", "750"], 750, 2],
  ])("bounds native walks for %j", async (argv, rows, pages) => {
    fetchMock.mockImplementation(async () => json({ value: Array.from({ length: 500 }, (_, i) => i),
      nextLink: "https://management.azure.com/subscriptions?api-version=2022-12-01&$skiptoken=more" }));
    const result = await requestAll<number>(profile(), { path: "/subscriptions", apiVersion: "2022-12-01" }, nativeListBudget(parseArgs(argv)));
    expect(result.items).toHaveLength(rows);
    expect(result.incomplete).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(pages);
  });

  it("does not offer a continuation that skips a partially consumed page", async () => {
    fetchMock.mockResolvedValueOnce(json({ value: [1, 2, 3], nextLink: "https://management.azure.com/subscriptions?$skiptoken=next" }));
    const result = await requestAll<number>(profile(), { path: "/subscriptions", apiVersion: "2022-12-01" }, nativeListBudget(parseArgs(["--max-rows", "2"])));
    expect(result).toEqual({ items: [1, 2], incomplete: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reports a complete total when the last page ends exactly at the row cap", async () => {
    fetchMock.mockResolvedValueOnce(json({ value: [1, 2] }));
    expect(await requestAll<number>(profile(), { path: "/subscriptions", apiVersion: "2022-12-01" }, nativeListBudget(parseArgs(["--max-rows", "2"]))))
      .toEqual({ items: [1, 2] });
  });

  it.each([{ argv: [] }, { argv: ["--all"] }])("enforces the same native page cap for $argv, including empty pages", async ({ argv }) => {
    fetchMock.mockImplementation(async () => json({ value: [], nextLink: "https://management.azure.com/subscriptions?api-version=2022-12-01&$skiptoken=more" }));
    const result = await requestAll(profile(), { path: "/subscriptions", apiVersion: "2022-12-01" }, nativeListBudget(parseArgs(argv)));
    expect(result).toEqual({ items: [], nextLink: expect.stringContaining("skiptoken=more"), incomplete: true });
    expect(fetchMock).toHaveBeenCalledTimes(100);
  });

  it("follows nextLink across pages on the same host", async () => {
    fetchMock
      .mockImplementationOnce(async () => json({ value: [1, 2], nextLink: "https://management.azure.com/subscriptions?api-version=2022-12-01&$skiptoken=p2" }))
      .mockImplementationOnce(async () => json({ value: [3] }));
    const result = await requestAll<number>(profile(), { path: "/subscriptions", apiVersion: "2022-12-01" });
    expect(result).toEqual({ items: [1, 2, 3] });
    expect(fetchMock.mock.calls[1]?.[0]).toContain("skiptoken=p2");
  });

  it("stops the generic default after 10 pages", async () => {
    fetchMock.mockImplementation(async () =>
      json({ value: [1], nextLink: "https://management.azure.com/subscriptions?api-version=2022-12-01&$skiptoken=more" }),
    );
    const result = await requestAll<number>(profile(), { path: "/subscriptions", apiVersion: "2022-12-01" });
    expect(result.items).toHaveLength(10);
    expect(result.nextLink).toContain("skiptoken=more");
    expect(fetchMock).toHaveBeenCalledTimes(10);
  });

  it("reports the unfetched nextLink when the page cap stops paging", async () => {
    fetchMock.mockImplementation(async () =>
      json({ value: [1], nextLink: "https://management.azure.com/subscriptions?api-version=2022-12-01&$skiptoken=more" }),
    );
    const result = await requestAll<number>(profile(), { path: "/subscriptions", apiVersion: "2022-12-01" }, 2);
    expect(result.items).toEqual([1, 1]);
    expect(result.nextLink).toContain("skiptoken=more");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("refuses a nextLink on another host", async () => {
    fetchMock.mockImplementationOnce(async () => json({ value: [1], nextLink: "https://evil.example.com/next" }));
    const error = await failure(requestAll(profile(), { path: "/subscriptions", apiVersion: "2022-12-01" }));
    expect(error.code).toBe("VALIDATION_ERROR");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("the token never reaches rendered output", () => {
  it("is scrubbed from error bodies, whatever the status", async () => {
    for (const status of [400, 401, 403, 404, 409, 412, 429, 500]) {
      fetchMock.mockImplementation(async () =>
        json({ error: { code: "Echo", message: `rejected ${TOKEN} in header` } }, status, { "retry-after": "60" }),
      );
      const error = await failure(request(profile(), { path: "/x", apiVersion: "1" }));
      expect(render(error), `HTTP ${status}`).not.toContain(TOKEN);
    }
  });

  it("is scrubbed from non-JSON error bodies and network error messages", async () => {
    fetchMock.mockImplementationOnce(async () => new Response(`<html>${TOKEN}</html>`, { status: 502 }));
    expect(render(await failure(request(profile(), { path: "/x", apiVersion: "1" })))).not.toContain(TOKEN);
    fetchMock.mockRejectedValueOnce(Object.assign(new TypeError("fetch failed"), { cause: { message: `bad ${TOKEN}` } }));
    expect(render(await failure(request(profile(), { path: "/x", apiVersion: "1" })))).not.toContain(TOKEN);
  });

  it("is absent from validation, policy and missing-token errors", async () => {
    const errors = [
      await failure(request(profile(), { path: "/x" })),
      await failure(request(profile(), { path: "https://evil.example.com/x" })),
      await failure(request(profile(), { method: "DELETE", path: "/x", apiVersion: "1" })),
      await failure(request(profile(), { method: "POST", path: "/x/listKeys", apiVersion: "1" })),
    ];
    delete process.env.AZ_AXI_ARM_TOKEN;
    clearCredentialCache();
    errors.push(await failure(request(profile(), { path: "/x", apiVersion: "1" })));
    for (const error of errors) expect(render(error)).not.toContain(TOKEN);
  });
});
