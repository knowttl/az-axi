import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearCredentialCache } from "../src/lib/auth.js";
import { resolveProfile } from "../src/lib/config.js";
import { executeWrite } from "../src/lib/execute.js";
import { deploymentOperationUrl, deploymentBody, deploymentRecord, fluxTracking, TRACKING_VERSION } from "./fixtures/armTracking.js";
import { json, useOfflineHttp } from "./offlineHttp.js";

const SUB = "00000000-0000-0000-0000-000000000021";
const TARGET = `/subscriptions/${SUB}/resourceGroups/rg-demo`;
const ARM = "https://management.azure.com";
const TARGET_URL = `${ARM}${TARGET}?api-version=1`;
const RESOURCE_GROUP_URL = `${ARM}${TARGET}?api-version=2021-04-01`;
const DEPLOYMENT = `/subscriptions/${SUB}/providers/Microsoft.Resources/deployments/dep1`;
const DEPLOYMENT_OPERATION = deploymentOperationUrl(DEPLOYMENT);
const FLUX = fluxTracking(TARGET);
const BODY = { tags: { env: "prod" } };
const TRACE = { "x-ms-request-id": "req-write", "x-ms-correlation-request-id": "corr-write" };
const http = useOfflineHttp();
const { fetchMock, requests } = http;

const response = (body: unknown = {}, status = 200, headers: Record<string, string> = {}) =>
  json(body, status, { ...TRACE, ...headers });
const current = (headers: Record<string, string> = { etag: '"fresh"' }) =>
  response({ tags: { env: "dev" }, etag: '"body-etag"' }, 200, headers);
const execute = (options: Partial<Parameters<typeof executeWrite>[0]> = {}) => executeWrite({
  profile: resolveProfile({ profile: "writer" }), method: "PATCH", path: TARGET_URL, cls: "write", body: BODY,
  selectors: "", timeoutMs: 600_000, noWait: false, ...options,
});

function journal(): unknown[] {
  if (!existsSync(http.journalPath)) return [];
  return readFileSync(http.journalPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
}

beforeEach(() => {
  writeFileSync(join(http.dir, "config.json"), JSON.stringify({ version: 1, profiles: {
    writer: { auth: "token", allowWrites: true, subscriptions: [SUB] },
    operator: { auth: "az", allowWrites: true, subscriptions: [SUB] },
  } }), { mode: 0o600 });
});

describe("shared write execution", () => {
  it("finishes a synchronous PATCH with trace metadata and GET help", async () => {
    const status = 200;
    fetchMock.mockResolvedValueOnce(current()).mockResolvedValueOnce(response({
      id: TARGET, name: "rg-demo", location: "eastus", tags: BODY.tags, properties: { provisioningState: "Succeeded" },
    }, status));
    const result = await execute({ path: RESOURCE_GROUP_URL, ifMatch: '"reviewed"' });
    expect(result).toMatchObject({ result: "done", status, requestId: "req-write", correlationId: "corr-write" });
    expect(requests()).toEqual([
      { method: "GET", url: RESOURCE_GROUP_URL },
      { method: "PATCH", url: RESOURCE_GROUP_URL, body: BODY, ifMatch: '"reviewed"' },
    ]);
    expect(result.protection).toBeUndefined();
    expect(result.help).toEqual([expect.stringContaining(`az-axi api GET '${TARGET}?api-version=2021-04-01'`)]);
    expect(journal()).toEqual([{
      time: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      profile: "writer", identity: "token (identity unavailable)", class: "write", method: "PATCH",
      url: RESOURCE_GROUP_URL, requestId: "req-write", correlationId: "corr-write", httpStatus: status, outcome: "success", sent: true,
    }]);
  });

  it.each([
    [{ etag: '"fresh"' }, '"fresh"'], [{}, '"body-etag"'],
  ] as const)("uses the fresh ETag without reviewed protection (%j)", async (headers, etag) => {
    fetchMock.mockResolvedValueOnce(current(headers)).mockResolvedValueOnce(response());
    const result = await execute();
    expect(requests()[1]).toMatchObject({ method: "PATCH", ifMatch: etag });
    expect(result.protection).toBe("review-to-execute protection was not used");
  });

  it("creates a missing PUT resource without inventing an ETag", async () => {
    const body = { location: "eastus" };
    fetchMock.mockResolvedValueOnce(response({}, 404)).mockResolvedValueOnce(response({
      id: TARGET, name: "rg-demo", ...body, properties: { provisioningState: "Succeeded" },
    }, 201));
    expect(await execute({ method: "PUT", path: RESOURCE_GROUP_URL, body })).toMatchObject({ result: "done", status: 201 });
    expect(requests()).toEqual([{ method: "GET", url: RESOURCE_GROUP_URL }, { method: "PUT", url: RESOURCE_GROUP_URL, body }]);
    expect(journal()).toEqual([expect.objectContaining({ method: "PUT", outcome: "success" })]);
  });

  it("logs the account identity for az authentication", async () => {
    copyFileSync(new URL("./fixtures/az-passthrough.ts", import.meta.url), join(http.dir, "az.ts"));
    if (process.platform === "win32") {
      writeFileSync(join(http.dir, "az.cmd"), `@echo off\r\n"${process.execPath}" "%~dp0az.ts" %*\r\n`);
    } else {
      symlinkSync("az.ts", join(http.dir, "az"));
      chmodSync(join(http.dir, "az"), 0o755);
    }
    writeFileSync(join(http.dir, "responses.json"), JSON.stringify({
      "account show": { user: { name: "analyst@example.com", type: "user" } },
      "account get-access-token": { accessToken: "offline-az-token" },
    }));
    vi.stubEnv("PATH", `${http.dir}${delimiter}${process.env.PATH}`);
    vi.stubEnv("AZURE_EXTENSION_DIR", http.dir);
    clearCredentialCache();
    fetchMock.mockResolvedValueOnce(current()).mockResolvedValueOnce(response());
    await execute({ profile: resolveProfile({ profile: "operator" }) });
    expect(journal()).toEqual([expect.objectContaining({ profile: "operator", identity: "analyst@example.com" })]);
  });

  it("probes the parent of a POST action and sends with its fresh ETag", async () => {
    const path = `${ARM}${TARGET}/providers/Microsoft.Compute/virtualMachines/vm1/restart/?api-version=1`;
    const parent = `${TARGET}/providers/Microsoft.Compute/virtualMachines/vm1?api-version=1`;
    fetchMock.mockResolvedValueOnce(current()).mockResolvedValueOnce(response());
    const result = await execute({ method: "POST", path, cls: "destructive", confirm: "vm1" });
    expect(result).toMatchObject({ result: "done", help: [expect.stringContaining(`az-axi api GET '${parent}'`)] });
    expect(requests()).toEqual([
      { method: "GET", url: ARM + parent },
      { method: "POST", url: path, ifMatch: '"fresh"', body: BODY },
    ]);
    expect(journal()).toEqual([expect.objectContaining({ class: "destructive", method: "POST" })]);
  });

  it("executes a POST action after a parent 404", async () => {
    const path = `${ARM}${TARGET}/validate?api-version=1`;
    fetchMock.mockResolvedValueOnce(response({}, 404)).mockResolvedValueOnce(response());
    expect(await execute({ method: "POST", path, body: {} })).toMatchObject({ result: "done" });
    expect(requests()).toEqual([{ method: "GET", url: TARGET_URL }, { method: "POST", url: path, body: {} }]);
    expect(journal()).toEqual([expect.objectContaining({ method: "POST", outcome: "success" })]);
  });

  it.each(["PUT", "PATCH", "DELETE"])("skips a %s no-op with no write and no log", async (method) => {
    fetchMock.mockResolvedValueOnce(method === "DELETE" ? response({}, 404) : response(BODY));
    expect(await execute({ method, cls: method === "DELETE" ? "destructive" : "write", confirm: "rg-demo" }))
      .toMatchObject({ result: "already in desired state (no-op)" });
    expect(requests()).toEqual([{ method: "GET", url: TARGET_URL }]);
    expect(existsSync(http.journalPath)).toBe(false);
  });

  it("compares secret values before redaction when checking a no-op", async () => {
    fetchMock.mockResolvedValueOnce(response({ password: "before" })).mockResolvedValueOnce(response());
    expect(await execute({ body: { password: "after" } })).toMatchObject({ result: "done" });
    expect(requests()).toEqual([{ method: "GET", url: TARGET_URL }, { method: "PATCH", url: TARGET_URL, body: { password: "after" } }]);
  });

  it.each(["PATCH", "POST"])("does not send %s after a failed state read, and reports and journals it as not sent", async (method) => {
    const path = method === "POST" ? `${ARM}${TARGET}/validate?api-version=1` : TARGET_URL;
    fetchMock.mockResolvedValueOnce(response({}, 403));
    await expect(execute({ method, path })).rejects.toMatchObject({ code: "FORBIDDEN", output: { result: "write not sent", status: 0 } });
    fetchMock.mockResolvedValueOnce(response({}, 401));
    await expect(execute({ method, path })).rejects.toMatchObject({ code: "AUTH_REQUIRED", output: { result: "write not sent" } });
    fetchMock.mockRejectedValueOnce(new Error("connection refused"));
    await expect(execute({ method, path })).rejects.toMatchObject({ code: "NETWORK_ERROR", output: { result: "write not sent" } });
    expect(requests()).toEqual(Array.from({ length: 3 }, () => ({ method: "GET", url: TARGET_URL })));
    expect(journal()).toEqual(["FORBIDDEN", "AUTH_REQUIRED", "NETWORK_ERROR"].map((outcome) =>
      expect.objectContaining({ method, outcome, httpStatus: 0, sent: false })));
  });

  it("reports and journals a write the client refuses before the network as not sent", async () => {
    fetchMock.mockResolvedValueOnce(current());
    await expect(execute({ path: `${ARM}/subscriptions/00000000-0000-0000-0000-000000000099/resourceGroups/rg?api-version=1` }))
      .rejects.toMatchObject({ output: { result: "write not sent", status: 0 } });
    expect(requests().map(({ method }) => method)).toEqual(["GET"]);
    expect(journal()).toEqual([expect.objectContaining({ method: "PATCH", httpStatus: 0, sent: false })]);
  });

  it.each([
    [201, "UNKNOWN_OUTCOME"], [202, "UNKNOWN_OUTCOME"], [429, "NETWORK_ERROR"], [503, "UNKNOWN_OUTCOME"],
  ])("reports and audits HTTP %s as %s on a body failure", async (status, code) => {
    const interrupted = new Response(new ReadableStream({
      start(controller) { controller.error(new Error("body interrupted")); },
    }), { status, headers: TRACE });
    fetchMock.mockResolvedValueOnce(current()).mockResolvedValueOnce(interrupted);
    await expect(execute()).rejects.toMatchObject({ code,
      output: { result: "failed", status, requestId: "req-write", correlationId: "corr-write" } });
    expect(journal()).toEqual([expect.objectContaining({ httpStatus: status,
      requestId: "req-write", correlationId: "corr-write", outcome: code })]);
    expect(requests().map(({ method }) => method)).toEqual(["GET", "PATCH"]);
  });

  it.each([[412, "PRECONDITION_FAILED"], [409, "CONFLICT"]])("logs HTTP %s as %s once", async (status, code) => {
    fetchMock.mockResolvedValueOnce(current()).mockResolvedValueOnce(response({}, status));
    await expect(execute({ ifMatch: '"reviewed"' })).rejects.toMatchObject({ code });
    expect(journal()).toEqual([expect.objectContaining({ httpStatus: status,
      outcome: code, requestId: "req-write", correlationId: "corr-write" })]);
    expect(requests().map(({ method }) => method)).toEqual(["GET", "PATCH"]);
  });

  it("logs a connection failure without a response", async () => {
    fetchMock.mockResolvedValueOnce(current())
      .mockRejectedValueOnce(Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }));
    await expect(execute()).rejects.toMatchObject({ code: "NETWORK_ERROR", output: { result: "failed", status: 0 } });
    expect(journal()).toEqual([expect.objectContaining({ httpStatus: 0, outcome: "NETWORK_ERROR", sent: true })]);
    expect(requests().map(({ method }) => method)).toEqual(["GET", "PATCH"]);
  });

  it("reports audit failure after the write without retrying it", async () => {
    mkdirSync(http.journalPath);
    fetchMock.mockResolvedValueOnce(current()).mockResolvedValueOnce(response());
    await expect(execute()).rejects.toMatchObject({ code: "API_ERROR",
      message: "write outcome: success; could not append the write log",
      output: { result: "write log failed", status: 200, requestId: "req-write" } });
    expect(requests().map(({ method }) => method)).toEqual(["GET", "PATCH"]);
  });
});

const fluxWrite = { path: `${ARM}${FLUX.path}?api-version=${TRACKING_VERSION}`, body: FLUX.body };
const deploymentWrite = { method: "PUT" as const, path: `${ARM}${DEPLOYMENT}?api-version=${TRACKING_VERSION}`, body: deploymentBody };
const fluxCurrent = () => response({ ...FLUX.record, properties: { suspend: false, provisioningState: "Succeeded" } });
const fluxHeaders = { "azure-asyncoperation": FLUX.operationUrl, "operation-location": FLUX.operationPath };

describe("shared asynchronous execution", () => {
  it("polls Azure-AsyncOperation on Flux 202 and preserves the write's IDs in the log", async () => {
    fetchMock.mockResolvedValueOnce(fluxCurrent())
      .mockResolvedValueOnce(response(FLUX.record, 202, { ...fluxHeaders, location: DEPLOYMENT_OPERATION }))
      .mockResolvedValueOnce(json({ status: "Succeeded" }, 200, { "x-ms-request-id": "req-poll" }));
    expect(await execute(fluxWrite)).toMatchObject({ result: "done", status: 202, requestId: "req-write" });
    expect(requests()).toEqual([
      { method: "GET", url: fluxWrite.path },
      { method: "PATCH", url: fluxWrite.path, body: FLUX.body },
      { method: "GET", url: FLUX.operationUrl },
    ]);
    expect(journal()).toEqual([expect.objectContaining({ httpStatus: 202, outcome: "success", requestId: "req-write" })]);
  });

  it("polls a deployment's 201 Location until it stops returning 202", async () => {
    fetchMock.mockResolvedValueOnce(response({}, 404))
      .mockResolvedValueOnce(response(deploymentRecord(DEPLOYMENT), 201, { location: DEPLOYMENT_OPERATION }))
      .mockResolvedValueOnce(new Response(null, { status: 202, headers: { "retry-after": "0" } }))
      .mockResolvedValueOnce(json(deploymentRecord(DEPLOYMENT, "Succeeded")));
    expect(await execute(deploymentWrite)).toMatchObject({ result: "done", status: 201 });
    expect(requests()).toEqual([
      { method: "GET", url: deploymentWrite.path },
      { method: "PUT", url: deploymentWrite.path, body: deploymentBody },
      { method: "GET", url: DEPLOYMENT_OPERATION },
      { method: "GET", url: DEPLOYMENT_OPERATION },
    ]);
    expect(journal()).toEqual([expect.objectContaining({ httpStatus: 201, outcome: "success" })]);
  });

  it.each(["Failed", "Canceled"])("reports and logs an LRO %s outcome", async (status) => {
    fetchMock.mockResolvedValueOnce(fluxCurrent())
      .mockResolvedValueOnce(response(FLUX.record, 202, fluxHeaders))
      .mockResolvedValueOnce(json({ status, error: { code: "SyntheticFailure", message: "test failure" } }));
    await expect(execute(fluxWrite)).rejects.toMatchObject({ code: "OPERATION_FAILED", suggestions: expect.arrayContaining(["test failure"]) });
    expect(journal()).toEqual([expect.objectContaining({ outcome: "OPERATION_FAILED", httpStatus: 202 })]);
  });

  it("reports timeout with a resume command and logs the accepted write", async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockResolvedValueOnce(fluxCurrent())
        .mockResolvedValueOnce(response(FLUX.record, 202, { ...fluxHeaders, "retry-after": "10" }));
      const pending = expect(execute({ ...fluxWrite, timeoutMs: 1000 })).rejects.toMatchObject({
        code: "OPERATION_TIMEOUT", suggestions: expect.arrayContaining([expect.stringContaining("az-axi op status")]),
      });
      await vi.advanceTimersByTimeAsync(1000);
      await pending;
      expect(requests().map(({ method }) => method)).toEqual(["GET", "PATCH"]);
      expect(journal()).toEqual([expect.objectContaining({ outcome: "OPERATION_TIMEOUT", httpStatus: 202 })]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns immediately with no-wait and no poll", async () => {
    fetchMock.mockResolvedValueOnce(fluxCurrent()).mockResolvedValueOnce(response(FLUX.record, 202, fluxHeaders));
    expect(await execute({ ...fluxWrite, noWait: true })).toMatchObject({ result: "operation accepted", operationUrl: FLUX.operationUrl,
      help: expect.arrayContaining([expect.stringContaining("az-axi op status")]) });
    expect(requests().map(({ method }) => method)).toEqual(["GET", "PATCH"]);
    expect(journal()).toEqual([expect.objectContaining({ outcome: "success", httpStatus: 202 })]);
  });

  it("logs a missing operation URL as an error instead of claiming completion", async () => {
    fetchMock.mockResolvedValueOnce(fluxCurrent()).mockResolvedValueOnce(response(FLUX.record, 202));
    await expect(execute(fluxWrite)).rejects.toMatchObject({ code: "API_ERROR" });
    expect(journal()).toEqual([expect.objectContaining({ outcome: "API_ERROR", httpStatus: 202 })]);
  });

  it.each([
    { write: deploymentWrite, status: 201, operationUrl: DEPLOYMENT_OPERATION,
      accepted: () => response(deploymentRecord(DEPLOYMENT), 201, { location: DEPLOYMENT_OPERATION }),
      probe: () => response({}, 404), method: "PUT" },
    { write: fluxWrite, status: 202, operationUrl: FLUX.operationUrl,
      accepted: () => response(FLUX.record, 202, fluxHeaders), probe: fluxCurrent, method: "PATCH" },
  ])("preserves operation monitoring when logging an accepted $status write fails", async ({ write, status, operationUrl, accepted, probe, method }) => {
    mkdirSync(http.journalPath);
    fetchMock.mockResolvedValueOnce(probe()).mockResolvedValueOnce(accepted());
    await expect(execute({ ...write, noWait: true })).rejects.toMatchObject({
      output: { result: "write log failed", status, operationUrl },
      suggestions: expect.arrayContaining([expect.stringContaining("az-axi op status")]),
    });
    expect(requests().map(({ method }) => method)).toEqual(["GET", method]);
  });

  it("refuses an unsafe operation URL even with no-wait and audits the accepted write", async () => {
    fetchMock.mockResolvedValueOnce(fluxCurrent())
      .mockResolvedValueOnce(response(FLUX.record, 202, { "azure-asyncoperation": "https://untrusted.example.com/operation" }));
    await expect(execute({ ...fluxWrite, noWait: true })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(requests().map(({ method }) => method)).toEqual(["GET", "PATCH"]);
    expect(journal()).toEqual([expect.objectContaining({ outcome: "VALIDATION_ERROR", httpStatus: 202 })]);
  });
});
