import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run as homeRun } from "../src/commands/home.js";
import { COMMAND_LEAVES, TOP_LEVEL_HELP } from "../src/lib/registry.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TSX = join(ROOT, "node_modules/tsx/dist/cli.mjs");

function run(args: string[]) {
  return spawnSync(process.execPath, [TSX, "src/bin/az-axi.ts", ...args], {
    cwd: ROOT,
    encoding: "utf8",
  });
}

const INHERITED = ["toString", "valueOf", "hasOwnProperty", "__proto__", "constructor", "toLocaleString", "isPrototypeOf"];

describe("command dispatch", () => {
  it("prints grouped top-level help with described aliases and write gates", () => {
    const result = run(["--help"]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout.trim()).toBe(TOP_LEVEL_HELP);
    expect(result.stdout).toMatch(/^az-axi - Azure inspection/);
    expect(result.stdout).toContain("Usage: az-axi [selector flags] <command> [arguments] [flags]");
    expect(result.stdout).toContain("Subscriptions and resources:");
    expect(result.stdout).toContain("Security and Sentinel:");
    expect(result.stdout).toContain("Compute and network:");
    const aliases = result.stdout.split("Supported command aliases")[1]!;
    for (const leaf of COMMAND_LEAVES) {
      for (const alias of leaf.aliases ?? []) {
        expect(aliases).toMatch(new RegExp(`az-axi ${alias}  # alias of ${leaf.path}; [^\\n]+`));
      }
    }
    expect(result.stdout).not.toContain("undefined");
    expect(result.stdout).toContain("execution requires human approval and --execute");
    expect(result.stdout).toContain("Destructive execution also requires --confirm <name>");
    expect(result.stdout.trim()).toMatch(/Deprecated configuration aliases[^]*AZ_AXI_SUBSCRIPTION -> AZ_AXI_SUBSCRIPTIONS; AZ_AXI_TENANT -> AZ_AXI_TENANT_ID; tokenEnv -> resource Token SecretRef fields\.$/);
  });

  it("rejects inherited command names with the unknown-command exit", () => {
    for (const command of INHERITED) {
      for (const args of [[command], [command, "--help"]]) {
        const result = run(args);
        expect(result.status, args.join(" ")).toBe(2);
        expect(result.stderr, args.join(" ")).toBe("");
        expect(result.stdout, args.join(" ")).toContain(`unknown command \`${command}\``);
        expect(result.stdout, args.join(" ")).toContain("code: VALIDATION_ERROR");
      }
    }
  }, 60_000);

  it("keeps registered commands and hides the built-in update surface", async () => {
    const help = run(["--help"]);
    expect(help.status).toBe(0);
    expect(help.stdout).not.toContain("update --check");

    const homeHelp = run(["home", "--help"]);
    expect(homeHelp.status).toBe(0);
    expect(homeHelp.stdout).toContain("dashboard");

    const home = run([]);
    expect(home.status).toBe(0);
    expect(home.stdout).toContain("profile: az");
    expect(home.stdout).toContain("writes:");

    const selected = run(["--profile", "work"]);
    expect(selected.status).toBe(0);
    expect(selected.stdout).toContain("profile 'work' not found");
    expect(selected.stdout).not.toContain("unexpected argument");

    await expect(homeRun(["extra"])).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(homeRun(["--org", "x"])).rejects.toMatchObject({ code: "UNKNOWN_FLAG" });
    expect((await homeRun(["--full", "--limit", "5"])).profile).toBe("az");

    const update = run(["update"]);
    expect(update.status).toBe(2);
    expect(update.stdout).toContain("unknown command `update`");
    expect(update.stdout).toContain("code: VALIDATION_ERROR");
  }, 30_000);
});

describe("end to end with a stubbed network", () => {
  const TOKEN = "e2e-tok-7c41-distinctive-secret";
  const SUB = "00000000-0000-0000-0000-000000000020";
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "az-axi-e2e-"));
    writeFileSync(
      join(dir, "config.json"),
      JSON.stringify({ version: 1, profiles: { ci: { auth: "token", subscriptions: [SUB] } } }),
    );
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** Runs the CLI with `fetch` replaced by a canned response, via a --import preload. */
  function runStubbed(args: string[], status: number, body: unknown, env: Record<string, string> = {}) {
    const stub = `import { appendFileSync } from "node:fs";
      globalThis.fetch=async(url,init)=>{
        appendFileSync(${JSON.stringify(join(dir, "requests.jsonl"))}, JSON.stringify({method:init.method,url}) + ${JSON.stringify("\n")});
        return new Response(${JSON.stringify(JSON.stringify(body))},{status:${status},headers:{'content-type':'application/json','x-ms-request-id':'req-e2e'}});
      }`;
    return spawnSync(process.execPath, [TSX, "src/bin/az-axi.ts", ...args], {
      cwd: ROOT,
      encoding: "utf8",
      env: {
        ...process.env,
        NODE_OPTIONS: `--import data:text/javascript,${encodeURIComponent(stub)}`,
        AZ_AXI_CONFIG: join(dir, "config.json"),
        AZ_AXI_ARM_TOKEN: TOKEN,
        AZ_AXI_LOGS_TOKEN: TOKEN,
        AZ_AXI_GRAPH_TOKEN: TOKEN,
        AZ_AXI_READ_ONLY: "0",
        ...env,
      },
    });
  }

  it("lists subscriptions without ever printing the token", () => {
    const result = runStubbed(["sub", "list"], 200, {
      value: [{ subscriptionId: SUB, displayName: "Sandbox", state: "Enabled" }],
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("1 subscriptions");
    expect(result.stdout).toContain("Sandbox");
    expect(result.stdout + result.stderr).not.toContain(TOKEN);
  }, 30_000);

  it("renders a rejected token as a structured error with the request id, exit 2", () => {
    const result = runStubbed(["sub", "list"], 401, { error: { code: "InvalidAuthenticationToken", message: `rejected ${TOKEN}` } });
    expect(result.status).toBe(2);
    expect(result.stdout).toContain("code: AUTH_REQUIRED");
    expect(result.stdout).toContain("requestId: req-e2e");
    expect(result.stdout + result.stderr).not.toContain(TOKEN);
  }, 30_000);

  it("runs doctor over a token profile and reports workspace aliases and write status", () => {
    writeFileSync(join(dir, "config.json"), JSON.stringify({ version: 1, profiles: {
      ci: { auth: "token", subscriptions: [SUB], workspaces: { sentinel: SUB } },
    } }));
    const result = runStubbed(["doctor"], 200, { value: [{ subscriptionId: SUB }] });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`ci,token,(token),token,1,sentinel,"ENABLED, named writes limited to 1 subscription",ok,${SUB}`);
    expect(result.stdout).not.toContain(TOKEN);

    const forced = runStubbed(["doctor"], 200, { value: [] }, { AZ_AXI_READ_ONLY: "1" });
    expect(forced.stdout).toContain("disabled (AZ_AXI_READ_ONLY)");
  }, 30_000);

  it("warns about tokenEnv only once per process across profile validations", () => {
    writeFileSync(join(dir, "config.json"), JSON.stringify({ version: 1, profiles: {
      ci: { auth: "token", tokenEnv: { arm: "AZ_AXI_ARM_TOKEN" } },
      other: { auth: "token", tokenEnv: { arm: "AZ_AXI_ARM_TOKEN" } },
    } }));
    const first = runStubbed(["doctor"], 200, { value: [] });
    const second = runStubbed(["doctor"], 200, { value: [] });
    expect(first.status).toBe(0);
    expect(second.status).toBe(0);
    expect(first.stderr.match(/tokenEnv is deprecated/g)).toHaveLength(1);
    expect(second.stderr.match(/tokenEnv is deprecated/g)).toHaveLength(1);
  }, 30_000);

  it("exits 2 for an unknown flag, with a rename hint", () => {
    const result = runStubbed(["sub", "list", "--top", "5"], 200, {});
    expect(result.status).toBe(2);
    expect(result.stdout).toContain("code: UNKNOWN_FLAG");
    expect(result.stdout).toContain("use --limit instead");
  }, 30_000);

  it("moves a leading --profile behind the command", () => {
    const result = runStubbed(["--profile", "ci", "config", "list"], 200, {});
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("1 profiles");
  }, 30_000);

  it("accepts leading --limit, --fields and --full before the command", () => {
    const result = runStubbed(["--limit", "5", "--fields", "name", "--full", "sub", "list"], 200, {
      value: [{ subscriptionId: SUB, displayName: "Sandbox", state: "Enabled" }],
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Sandbox");
    expect(result.stdout).not.toContain("must come after the command");
  }, 30_000);

  it("queries Resource Graph without ever printing the token", () => {
    const result = runStubbed(["rg", "query", "Resources | take 1"], 200, {
      totalRecords: 1,
      count: 1,
      data: [{ name: "vm1", id: `/subscriptions/${SUB}/resourceGroups/rg-demo/providers/Microsoft.Compute/virtualMachines/vm1` }],
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("1 resources");
    expect(result.stdout).toContain("vm1");
    expect(result.stdout + result.stderr).not.toContain(TOKEN);
  }, 30_000);

  it("reads and writes through the api escape hatch unless read-only is set", () => {
    const read = runStubbed(["api", "GET", "/subscriptions?api-version=2022-12-01"], 200, {
      value: [{ subscriptionId: SUB, displayName: "Sandbox" }],
    });
    expect(read.status).toBe(0);
    expect(read.stdout).toContain("1 items");
    expect(read.stdout + read.stderr).not.toContain(TOKEN);

    const path = `/subscriptions/${SUB}/resourceGroups/rg-demo`;
    const written = runStubbed(["api", "DELETE", path, "--api-version", "1"], 200, {});
    expect(written.status, written.stdout).toBe(0);
    expect(written.stdout).toContain("status: 200");

    const blocked = runStubbed(["api", "DELETE", path, "--api-version", "1"], 200, {}, { AZ_AXI_READ_ONLY: "1" });
    expect(blocked.status).toBe(2);
    expect(blocked.stdout).toContain("WRITES_DISABLED");
    const requests = readFileSync(join(dir, "requests.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    expect(requests).toEqual([
      { method: "GET", url: "https://management.azure.com/subscriptions?api-version=2022-12-01" },
      { method: "DELETE", url: `https://management.azure.com${path}?api-version=1` },
    ]);
  }, 30_000);
});
