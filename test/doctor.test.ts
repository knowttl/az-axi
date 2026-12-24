import { mkdtempSync, rmSync } from "node:fs";
import { writePrivateFile as writeFileSync } from "../src/lib/privateFile.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AxiError } from "axi-sdk-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/auth.js", () => ({
  runAz: vi.fn(),
  identityOf: vi.fn(),
  resolveCredential: vi.fn(),
}));
vi.mock("../src/lib/client.js", () => ({ requestAll: vi.fn() }));

import { run } from "../src/commands/doctor.js";
import { identityOf, resolveCredential, runAz } from "../src/lib/auth.js";
import { requestAll } from "../src/lib/client.js";
import { resolveWriteLogPath } from "../src/lib/writeLog.js";
import { collapseHomeDirectory } from "../src/lib/paths.js";

const SUB_A = "00000000-0000-0000-0000-000000000020";
const TENANT = "00000000-0000-0000-0000-000000000001";

const runAzMock = vi.mocked(runAz);
const identityMock = vi.mocked(identityOf);
const credentialMock = vi.mocked(resolveCredential);
const requestAllMock = vi.mocked(requestAll);

let dir: string;
let path: string;
const ENV_KEYS = ["AZ_AXI_CONFIG", "AZ_AXI_PROFILE", "AZ_AXI_READ_ONLY", "AZ_AXI_TENANT", "AZ_AXI_SUBSCRIPTION", "AZ_AXI_WRITE_LOG"];
let saved: Record<string, string | undefined>;

const rows = async (argv: string[] = []) => (await run(argv)).profiles as Array<Record<string, unknown>>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "az-axi-doctor-"));
  path = join(dir, "config.json");
  saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) delete process.env[key];
  process.env.AZ_AXI_CONFIG = path;
  vi.resetAllMocks();
  runAzMock.mockResolvedValue("{}");
  identityMock.mockResolvedValue({ name: "ada@contoso.com", type: "user", tenantId: TENANT });
  credentialMock.mockResolvedValue({ header: "Bearer x", mode: "az" });
  requestAllMock.mockResolvedValue({ items: [{}, {}, {}] });
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  rmSync(dir, { recursive: true, force: true });
});

describe("doctor", () => {
  it("checks the implicit az profile when there is no config", async () => {
    const result = await run([]);
    expect(result.package).toMatch(/az-axi \d+\.\d+\.\d+/);
    expect(String(result.config)).toContain("implicit az profile");
    expect(result.profiles).toEqual([
      { name: "az", auth: "az", identity: "ada@contoso.com", type: "user", subscriptions: 3, workspaces: "(none)", writes: "ENABLED (Azure decides)", writeSubscriptions: "(any)", status: "ok" },
    ]);
    expect(result.readOnly).toEqual({ set: false, forced: false });
    expect(result.writeLog).toBe(collapseHomeDirectory(resolveWriteLogPath()));
    expect(credentialMock.mock.calls.map(([, resource]) => resource)).toEqual(["arm", "logs", "graph"]);
    expect(requestAllMock).toHaveBeenCalledWith(
      expect.anything(),
      { path: "/subscriptions", apiVersion: "2022-12-01" },
      100,
    );
  });

  it("reports the identity type for service principals and managed identities", async () => {
    identityMock.mockResolvedValue({ name: "systemAssignedIdentity", type: "managedIdentity", tenantId: TENANT });
    expect((await rows())[0]).toMatchObject({ identity: "systemAssignedIdentity", type: "managedIdentity" });
  });

  it("reports every configured profile, with write status per profile", async () => {
    writeFileSync(
      path,
      JSON.stringify({
        defaultProfile: "work",
        version: 1, profiles: {
          work: { auth: "az", workspaces: { sentinel: SUB_A, audit: SUB_A } },
          sandbox: { auth: "az", subscriptions: [SUB_A], allowWrites: true },
          ci: { auth: "token", allowWrites: false },
        },
      }),
    );
    const result = await rows();
    expect(result.map((row) => [row.name, row.writes, row.status])).toEqual([
      ["work", "ENABLED (Azure decides)", "ok"],
      ["sandbox", "ENABLED, named writes limited to 1 subscription", "ok"],
      ["ci", "disabled (allowWrites: false)", "ok"],
    ]);
    expect(result[2]).toMatchObject({ identity: "(token)", type: "token" });
    expect(result.map((row) => row.writeSubscriptions)).toEqual(["(any)", SUB_A, "(none)"]);
    expect(result.map((row) => row.workspaces)).toEqual(["sentinel,audit", "(none)", "(none)"]);
    // token mode never spawns az
    expect(runAzMock).toHaveBeenCalledTimes(2);
  });

  it("shows write status forced off by $AZ_AXI_READ_ONLY", async () => {
    writeFileSync(path, JSON.stringify({ version: 1, profiles: { sandbox: { auth: "az", subscriptions: [SUB_A], allowWrites: true } } }));
    process.env.AZ_AXI_READ_ONLY = "1";
    const result = await run([]);
    expect(result.readOnly).toEqual({ set: true, forced: true });
    expect((result.profiles as Array<Record<string, unknown>>)[0]).toMatchObject({
      writes: "disabled (AZ_AXI_READ_ONLY)", writeSubscriptions: SUB_A,
    });
  });

  it("reports a set but inactive override, custom log and unchanged write scope despite read selectors", async () => {
    writeFileSync(path, JSON.stringify({ version: 1, profiles: { sandbox: { auth: "az", subscriptions: [SUB_A], allowWrites: true } } }));
    process.env.AZ_AXI_READ_ONLY = "0";
    process.env.AZ_AXI_WRITE_LOG = join(dir, "custom.log");
    process.env.AZ_AXI_SUBSCRIPTION = "00000000-0000-0000-0000-000000000021";
    const result = await run(["--subscription", "00000000-0000-0000-0000-000000000022"]);
    expect(result.readOnly).toEqual({ set: true, forced: false });
    expect(result.writeLog).toBe(join(dir, "custom.log"));
    expect((result.profiles as Array<Record<string, unknown>>)[0]?.writeSubscriptions).toBe(SUB_A);
    expect(JSON.stringify(result.help)).not.toMatch(/allowWrites/);
  });

  it("restricts the check to --profile", async () => {
    writeFileSync(path, JSON.stringify({ version: 1, profiles: { a: { auth: "az" }, b: { auth: "az" } } }));
    expect((await rows(["--profile", "b"])).map((row) => row.name)).toEqual(["b"]);
  });

  it("rejects invalid profiles before making live checks", async () => {
    writeFileSync(path, JSON.stringify({ version: 1, profiles: { bad: { auth: "az", allowWrites: "yes" }, good: { auth: "az" } } }));
    await expect(run([])).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    expect(runAzMock).not.toHaveBeenCalled();
  });

  it("fails clearly when az is not installed and skips the az-dependent checks", async () => {
    runAzMock.mockRejectedValue(new Error("az CLI is not installed or not on PATH"));
    const result = await run([]);
    expect((result.profiles as Array<Record<string, unknown>>)[0]?.status).toBe("failed: az");
    expect(identityMock).not.toHaveBeenCalled();
    expect(credentialMock).not.toHaveBeenCalled();
    const help = (result.help as string[]).join("\n");
    expect(help).toContain("[az] Azure CLI ('az') is not installed or not on PATH");
    expect(help).toContain("https://learn.microsoft.com/cli/azure/install-azure-cli");
  });

  it("records a present az CLI failure instead of diagnosing it as missing", async () => {
    runAzMock.mockRejectedValue(new Error("az exited with code 1"));
    const result = await run([]);
    const help = (result.help as string[]).join("\n");
    expect((result.profiles as Array<Record<string, unknown>>)[0]?.status).toBe("failed: az");
    expect(help).toContain("[az] az exited with code 1");
    expect(help).not.toContain("not installed");
    expect(identityMock).not.toHaveBeenCalled();
    expect(credentialMock).not.toHaveBeenCalled();
  });

  it("fails when signed out and prefixes the fix with the profile name", async () => {
    identityMock.mockRejectedValue(new AxiError("not signed in to Azure CLI (profile 'az')", "AUTH_REQUIRED", ["Run `az login`"]));
    credentialMock.mockRejectedValue(new AxiError("not signed in to Azure CLI (profile 'az')", "AUTH_REQUIRED", ["Run `az login`"]));
    const result = await run([]);
    expect((result.profiles as Array<Record<string, unknown>>)[0]).toMatchObject({
      identity: "-",
      subscriptions: "-",
      status: "failed: sign-in, arm token, logs token",
    });
    // Duplicate failures collapse to one hint line.
    expect((result.help as string[]).filter((line) => line === "[az] Run `az login`")).toHaveLength(1);
    expect(requestAllMock).not.toHaveBeenCalled();
  });

  it("treats a missing graph token as optional", async () => {
    credentialMock.mockImplementation(async (_profile, resource) => {
      if (resource === "graph") throw new AxiError("no graph token", "AUTH_REQUIRED", ["Set $AZ_AXI_GRAPH_TOKEN"]);
      return { header: "Bearer x", mode: "az" };
    });
    const result = await run([]);
    expect(result.status).toBe("ok");
    expect((result.profiles as Array<Record<string, unknown>>)[0]?.status).toBe("ok (graph token unavailable)");
  });

  it("flags a TLS failure when ARM is unreachable", async () => {
    requestAllMock.mockRejectedValue(new AxiError("TLS certificate verification failed", "TLS_ERROR", ["Set NODE_EXTRA_CA_CERTS to the path of your organization's root CA (PEM)"]));
    const result = await run([]);
    expect((result.profiles as Array<Record<string, unknown>>)[0]?.status).toBe("failed: arm reachable (tls)");
    expect((result.help as string[]).join("\n")).toContain("NODE_EXTRA_CA_CERTS");
  });

  it("marks a truncated subscription count", async () => {
    requestAllMock.mockResolvedValue({ items: [{}, {}], nextLink: "https://management.azure.com/next" });
    expect((await rows())[0]?.subscriptions).toBe("2+");
  });

  it("rejects stray arguments and unknown flags", async () => {
    await expect(run(["extra"])).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(run(["--org", "x"])).rejects.toMatchObject({ code: "UNKNOWN_FLAG" });
  });
});
