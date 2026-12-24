import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearCredentialCache } from "../src/lib/auth.js";
import type { ResolvedProfile } from "../src/lib/config.js";
import { dryRun, type DryRunRequest } from "../src/lib/dryRun.js";
import { finishRedaction, showVendorSecrets } from "../src/lib/redact.js";

const SUB = "00000000-0000-0000-0000-000000000021";
const RG = `/subscriptions/${SUB}/resourceGroups/rg-demo`;
const STORAGE = `${RG}/providers/Microsoft.Storage/storageAccounts/stdemo`;
const ALERT_ACTION = `/subscriptions/${SUB}/providers/Microsoft.Security/locations/westus/alerts/alert1/resolve`;
const ETAG = 'W/"etag-1"';
const STORAGE_CURRENT = { name: "stdemo", location: "westus", tags: { env: "dev", team: "a" } };

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const missing = () => json({ error: { code: "ResourceNotFound", message: "not here" } }, 404);

const profile: ResolvedProfile = { name: "writer", source: "implicit", auth: "token", allowWrites: true,
  subscriptions: [SUB], writeSubscriptions: [SUB] };
const fetchMock = vi.fn();

const preview = async (overrides: Partial<DryRunRequest>) => finishRedaction(await dryRun({ profile, resource: "arm", method: "PATCH",
  path: STORAGE, cls: "write", body: undefined, apiVersion: "1", ...overrides })).value;

function onlyGets(): void {
  for (const [, init] of fetchMock.mock.calls as Array<[string, { method?: string } | undefined]>) {
    expect(init?.method ?? "GET").toBe("GET");
  }
}

beforeEach(() => {
  vi.stubEnv("AZ_AXI_ARM_TOKEN", "dryrun-test-token");
  vi.stubEnv("AZ_AXI_READ_ONLY", "0");
  clearCredentialCache();
  fetchMock.mockReset().mockImplementation(async () => json(STORAGE_CURRENT, 200, { etag: ETAG }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  onlyGets();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("dedicated write dry runs", () => {
  it("previews a PATCH diff with the current ETag", async () => {
    const result = await preview({ body: { tags: { env: "prod", team: "a" } } });
    expect(result).toMatchObject({ dryRun: true, class: "write", method: "PATCH", subscription: SUB, etag: ETAG,
      changes: [{ path: "tags.env", from: "dev", to: "prod" }] });
    expect(result.help).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("reports a no-op when the PATCH body matches the current state", async () => {
    expect(await preview({ body: { tags: { env: "dev", team: "a" } } })).toMatchObject({ changes: [], noop: true });
  });

  it("reports creates for a PUT to a missing resource", async () => {
    fetchMock.mockImplementation(async () => missing());
    expect(await preview({ method: "PUT", body: { location: "westus" } })).toMatchObject({ creates: true });
  });

  it("refuses a missing merge target instead of reporting a create", async () => {
    fetchMock.mockImplementation(async () => missing());
    await expect(preview({ method: "PUT", mergeBody: (current) => current })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("lists removed fields for a PUT", async () => {
    const result = await preview({ method: "PUT", body: { name: "stdemo", location: "westus", tags: { env: "dev" } } });
    expect(result.changes).toEqual([{ path: "tags.team", from: "a" }]);
  });

  it("diffs a merged body built from the current state", async () => {
    const result = await preview({ method: "PUT",
      mergeBody: (current) => ({ ...(current as object), tags: { env: "prod", team: "a" } }) });
    expect(result).toMatchObject({ body: { tags: { env: "prod", team: "a" } }, changes: [{ path: "tags.env", from: "dev", to: "prod" }] });
  });

  it("diffs a POST action's desired state against its parent resource", async () => {
    fetchMock.mockImplementation(async () => json({ properties: { status: "Active" } }));
    const result = await preview({ method: "POST", path: ALERT_ACTION, desiredState: { properties: { status: "Resolved" } } });
    expect(result).toMatchObject({ method: "POST", changes: [{ path: "properties.status", from: "Active", to: "Resolved" }] });
    expect(new URL(fetchMock.mock.calls[0]![0] as string).pathname).toBe(ALERT_ACTION.slice(0, ALERT_ACTION.lastIndexOf("/")));
  });

  it("reports a POST action already in its desired state as a no-op", async () => {
    fetchMock.mockImplementation(async () => json({ properties: { status: "Resolved" } }));
    expect(await preview({ method: "POST", path: ALERT_ACTION, desiredState: { properties: { status: "Resolved" } } }))
      .toMatchObject({ noop: true });
  });

  it("redacts the previewed body and truncates it unless full", async () => {
    const short = await preview({ body: { adminPassword: "hunter2" } });
    expect(JSON.stringify(short)).not.toContain("hunter2");
    expect(short.changes).toEqual([{ path: "adminPassword", to: "***redacted***" }]);
    const big = { adminPassword: "hunter2", blob: "x".repeat(5000) };
    const truncated = await preview({ body: big });
    expect(typeof truncated.body).toBe("string");
    expect(String(truncated.body)).toContain("truncated");
    const full = await preview({ body: big, full: true });
    expect(typeof full.body).toBe("object");
    expect(JSON.stringify(full)).not.toContain("hunter2");
  });

  it.each(["PUT", "PATCH"])("redacts %s changes without hiding secret replacements", async (method) => {
    fetchMock.mockImplementation(async () => json({ properties: { adminPassword: "old-password", nested: { clientSecret: "old-secret" } } }));
    const result = await preview({ method, body: { properties: { adminPassword: "new-password", nested: { clientSecret: "new-secret" } } } });
    expect(result.noop).toBeUndefined();
    expect(result.changes).toEqual([
      { path: "properties.adminPassword", from: "***redacted***", to: "***redacted***" },
      { path: "properties.nested.clientSecret", from: "***redacted***", to: "***redacted***" },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/old-password|new-password|old-secret|new-secret/);
  });

  it("keeps hiding secret values in a preview when the profile shows secrets", async () => {
    fetchMock.mockImplementation(async () => json({ properties: { adminPassword: "old-password" } }));
    try {
      showVendorSecrets(true);
      const result = await preview({ method: "PUT", body: { properties: { adminPassword: "new-password" } } });
      expect(JSON.stringify(result)).not.toMatch(/old-password|new-password/);
      expect(result.changes).toEqual([{ path: "properties.adminPassword", from: "***redacted***", to: "***redacted***" }]);
    } finally {
      showVendorSecrets(false);
    }
  });

  it("redacts removed PUT secrets", async () => {
    fetchMock.mockImplementation(async () => json({ properties: { adminPassword: "removed-password" } }));
    const result = await preview({ method: "PUT", body: {} });
    expect(result.changes).toEqual([{ path: "properties.adminPassword", from: "***redacted***" }]);
    expect(JSON.stringify(result)).not.toContain("removed-password");
  });
});
