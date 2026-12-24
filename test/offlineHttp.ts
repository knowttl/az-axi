import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, vi } from "vitest";

export function json(body: unknown = {}, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status, headers: { "content-type": "application/json", ...headers },
  });
}

export function useOfflineHttp() {
  const fetchMock = vi.fn<typeof fetch>();
  let dir: string;
  let restoreStdin: () => void;

  beforeEach(() => {
    dir = mkdtempSync(join(process.cwd(), ".az-axi-test-"));
    for (const key of ["PROFILE", "SUBSCRIPTIONS", "SUBSCRIPTION", "TENANT_ID", "TENANT", "MANAGEMENT_GROUP", "READ_ONLY", "HOSTED", "SHOW_SECRETS"]) {
      vi.stubEnv(`AZ_AXI_${key}`, undefined);
    }
    vi.stubEnv("AZ_AXI_CONFIG", join(dir, "config.json"));
    vi.stubEnv("AZ_AXI_WRITE_LOG", join(dir, "writes.log"));
    vi.stubEnv("AZ_AXI_ARM_TOKEN", "offline-arm-token");
    vi.stubEnv("AZ_AXI_GRAPH_TOKEN", "offline-graph-token");
    vi.stubEnv("AZ_AXI_LOGS_TOKEN", "offline-logs-token");
    const stdin = vi.spyOn(process, "stdin", "get").mockImplementation(() => Readable.from([]) as typeof process.stdin);
    restoreStdin = () => stdin.mockRestore();
    fetchMock.mockReset().mockImplementation(async () => { throw new Error("unexpected HTTP request"); });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    restoreStdin();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  return {
    fetchMock,
    get dir() { return dir; },
    get journalPath() { return join(dir, "writes.log"); },
    requests: () => fetchMock.mock.calls.map(([url, init]) => {
      const ifMatch = new Headers(init?.headers).get("If-Match");
      return { method: init?.method, url: String(url),
        ...(typeof init?.body === "string" ? { body: JSON.parse(init.body) as unknown } : {}),
        ...(ifMatch === null ? {} : { ifMatch }) };
    }),
  };
}
