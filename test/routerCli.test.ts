import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SUB_A, SUB_B, WORKSPACE, activityEvents, defenderAlerts, defenderScores,
  graphNames, logsResponse, rbacAssignments, resourceGraphPage, subscriptionList,
} from "./samples.js";

const spawned = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, spawnSync: (...args: Parameters<typeof actual.spawnSync>) => {
    spawned(...args);
    return actual.spawnSync(...args);
  } };
});

vi.mock("../src/lib/privateFile.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/privateFile.js")>();
  const acl = () => undefined;
  return {
    ...actual,
    ensurePrivateDirectory: (path: string, options = {}) => actual.ensurePrivateDirectory(path, { acl, ...options }),
    readPrivateFile: (path: string, secret?: boolean, verifyAcl?: boolean, options = {}) =>
      actual.readPrivateFile(path, secret, verifyAcl, { acl, ...options }),
    writePrivateFile: (path: string, content: string, options = {}) => actual.writePrivateFile(path, content, { acl, ...options }),
    appendPrivateFile: (path: string, content: string, options = {}) => actual.appendPrivateFile(path, content, { acl, ...options }),
  };
});

describe("in-process CLI exact-leaf routing with fake transport", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "az-axi-router-"));
    writeFileSync(join(dir, "config.json"), JSON.stringify({ version: 1, profiles: { ci: { auth: "token", subscriptions: [SUB_A] } } }));
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-03T12:00:00Z") });
    stubFetch();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
  });

  let transportError = "";
  let graphPage: Record<string, unknown> = resourceGraphPage;

  function stubFetch() {
    const payloads = { activityEvents, defenderAlerts, defenderScores, graphNames, logsResponse, rbacAssignments, subscriptionList };
    vi.stubGlobal("fetch", async (url: string, options: { method: string; body?: string }) => {
      if (transportError) throw new Error(transportError);
      const body = options.body ? JSON.parse(options.body) : undefined;
      process.stderr.write(JSON.stringify({ url, method: options.method, body }) + "\n");
      const query: string = body?.query || "";
      const result = url.includes("graph.microsoft.com") ? payloads.graphNames
        : url.includes("api.loganalytics.io") ? payloads.logsResponse
        : url.includes("/eventtypes/") ? { value: payloads.activityEvents }
        : url.includes("/alerts") ? { value: payloads.defenderAlerts }
        : url.includes("/subscriptions?") ? { value: payloads.subscriptionList }
        : query.includes("roleassignments") ? { totalRecords: payloads.rbacAssignments.length, data: payloads.rbacAssignments }
        : query.includes("securescores") ? { totalRecords: payloads.defenderScores.length, data: payloads.defenderScores }
        : graphPage;
      return new Response(JSON.stringify(result), { headers: { "content-type": "application/json" } });
    });
  }

  async function run(args: string[], input = "", page: Record<string, unknown> = resourceGraphPage, failure = "") {
    graphPage = page;
    transportError = failure;
    const out: string[] = [];
    const err: string[] = [];
    vi.resetModules();
    const { runCli } = await import("../src/cli.js");
    const status = await runCli({
      argv: args,
      env: {
        PATH: process.env.PATH, AZ_AXI_CONFIG: join(dir, "config.json"), AZ_AXI_PROFILE: "ci",
        AZ_AXI_ARM_TOKEN: "router-token", AZ_AXI_GRAPH_TOKEN: "router-token", AZ_AXI_LOGS_TOKEN: "router-token",
        AZ_AXI_TEST_MISSING_TOKEN: "",
        AZ_AXI_SUBSCRIPTION: "", AZ_AXI_READ_ONLY: "1",
      },
      stdin: Readable.from(input === "" ? [] : [input]),
      stdout: { write: (chunk) => out.push(chunk) },
      stderr: { write: (chunk) => err.push(chunk) },
    });
    return { status, stdout: out.join(""), stderr: err.join("") };
  }

  it.each([
    { legacy: ["rbac", "list"], native: ["role", "assignment", "list"], flags: ["--full"] },
    { legacy: ["activity", "list", "--since", "24h"], native: ["monitor", "activity-log", "list", "--offset", "24h"], flags: ["--full"] },
    { legacy: ["defender", "alerts"], native: ["security", "alert", "list"], flags: ["--full", "--severity", "High"] },
    { legacy: ["defender", "score"], native: ["security", "secure-scores", "list"], flags: ["--full"] },
    { legacy: ["rg", "query", "Resources | take 5"], native: ["graph", "query", "-q", "Resources | take 5"], flags: ["--fields", "name", "--limit", "2"] },
    { legacy: ["logs", "query", "Heartbeat", "--workspace", WORKSPACE], native: ["monitor", "log-analytics", "query", "--analytics-query", "Heartbeat", "-w", WORKSPACE], flags: ["--full", "--limit", "2"] },
  ])("$native preserves legacy output and operations", async ({ legacy, native, flags }) => {
    const oldResult = await run([...legacy, ...flags]);
    const newResult = await run([...native, ...flags]);
    expect(oldResult.status).toBe(0);
    expect(newResult.status).toBe(0);
    expect(newResult.stdout).toBe(oldResult.stdout);
    expect(newResult.stderr).toBe(oldResult.stderr);
    expect(newResult.stderr).toContain('"url":');
  });

  it.each([
    { path: ["storage", "blob", "list"], token: "storageToken" },
    { path: ["keyvault", "secret", "list"], token: "vaultToken" },
    { path: ["acr", "repository", "list"], token: "registryToken" },
  ])("documents the $token SecretRef in data-plane help", async ({ path, token }) => {
    const help = await run([...path, "--help"]);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain(`${token} SecretRef`);
    expect(help.stdout).not.toContain("tokenEnv.");
    expect(help.stderr).toBe("");
  });

  it.each([
    { path: ["graph", "query"], flag: "--graph-query / -q", alias: "rg query" },
    { path: ["monitor", "log-analytics", "query"], flag: "--analytics-query", alias: "logs query" },
  ])("explains query input differences in $alias and canonical help", async ({ path, flag, alias }) => {
    const canonical = await run([...path, "--help"]);
    const legacy = await run([...alias.split(" "), "--help"]);
    expect(canonical.status).toBe(0);
    expect(legacy.status).toBe(0);
    expect(canonical.stdout).toContain(`requires ${flag} <kql>`);
    expect(legacy.stdout).toContain(`${alias} accepts positional`);
    expect(canonical.stderr + legacy.stderr).toBe("");
  });

  it("keeps profile scope and the 50-row Graph default instead of az's all-accessible default", async () => {
    const result = await run(["graph", "query", "--graph-query", "Resources"]);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain(`"subscriptions":["${SUB_A}"]`);
    expect(result.stderr).toContain('"$top":50');
    const help = await run(["graph", "query", "--help"]);
    expect(help.stdout).toContain("Azure CLI defaults to all accessible subscriptions");
  });

  it("keeps profile management-group precedence unless explicit subscriptions select the scope", async () => {
    writeFileSync(join(dir, "config.json"), JSON.stringify({ version: 1, profiles: { ci: { auth: "token", managementGroup: "parent", subscriptions: [SUB_A] } } }));
    const defaultScope = await run(["graph", "query", "-q", "Resources"]);
    expect(defaultScope.status).toBe(0);
    expect(defaultScope.stderr).toContain('"managementGroups":["parent"]');
    expect(defaultScope.stderr).not.toContain('"subscriptions":');
    const explicitScope = await run(["graph", "query", "-q", "Resources", "--subscriptions", SUB_B]);
    expect(explicitScope.status).toBe(0);
    expect(explicitScope.stderr).toContain(`"subscriptions":["${SUB_B}"]`);
    expect(explicitScope.stderr).not.toContain('"managementGroups":');
  });

  it("queries all accessible subscriptions only when neither flags nor profile specify scope", async () => {
    writeFileSync(join(dir, "config.json"), JSON.stringify({ version: 1, profiles: { ci: { auth: "token" } } }));
    const result = await run(["graph", "query", "-q", "Resources"]);
    expect(result.status).toBe(0);
    expect(result.stderr).not.toContain('"subscriptions":');
    expect(result.stderr).not.toContain('"managementGroups":');
  });

  it("maps Graph plural subscription scope and --first onto the existing request", async () => {
    const native = await run(["graph", "query", "-q", "Resources", "--subscriptions", SUB_A, SUB_B, "--first", "2"]);
    const legacy = await run(["rg", "query", "Resources", "--subscription", `${SUB_A},${SUB_B}`, "--limit", "2"]);
    expect(native.status).toBe(0);
    expect(native.stdout).toBe(legacy.stdout);
    expect(native.stderr).toBe(legacy.stderr);
  });

  it("retains the legacy 1000-row full Graph page even with --first", async () => {
    const result = await run(["graph", "query", "-q", "Resources", "--full", "--first", "2"]);
    const legacy = await run(["rg", "query", "Resources", "--full", "--limit", "2"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(legacy.stdout);
    expect(result.stderr).toBe(legacy.stderr);
    expect(result.stderr).toContain('"$top":1000');
  });

  it("supports --no-truncate on graph query while keeping --first and documents truncation in help", async () => {
    const longText = "z".repeat(250);
    const page = { totalRecords: 1, count: 1, data: [{ name: "r", note: longText }] };
    const result = await run(["graph", "query", "-q", "Resources", "--no-truncate", "--first", "2"], "", page);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('"$top":2');
    expect(result.stdout).toContain(longText);

    const graphHelp = await run(["graph", "query", "--help"]);
    const rgHelp = await run(["rg", "query", "--help"]);
    expect(graphHelp.status).toBe(0);
    expect(rgHelp.status).toBe(0);
    expect(graphHelp.stdout).toContain("--no-truncate");
    expect(graphHelp.stdout).toContain("200 chars");
    expect(rgHelp.stdout).toContain("--no-truncate");
    expect(rgHelp.stdout).toContain("200 chars");
  });

  it("sends all explicitly selected management groups and preserves them in pagination hints", async () => {
    const result = await run(["graph", "query", "-q", "Resources", "--management-groups", "parent", "other"], "", { ...resourceGraphPage, $skipToken: "next-page" });
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('"managementGroups":["parent","other"]');
    expect(result.stderr).not.toContain('"subscriptions":');
    expect(result.stdout).toContain("--management-groups parent,other");
    const next = await run(["graph", "query", "--graph-query", "Resources", "--management-groups", "parent,other", "--skip-token", "next-page"]);
    expect(next.status).toBe(0);
    expect(next.stderr).toContain('"$skipToken":"next-page"');
    expect(next.stderr).toContain('"managementGroups":["parent","other"]');
  });

  it("retains P1D in the request and TOON instead of az's all-available log timespan", async () => {
    const result = await run(["monitor", "log-analytics", "query", "--analytics-query", "Heartbeat", "-w", WORKSPACE]);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('"timespan":"P1D"');
    expect(result.stdout).toContain("timespan: P1D");
    expect((await run(["monitor", "log-analytics", "query", "--help"])).stdout).toContain("Azure CLI defaults to all available data");
  });

  it.each([
    { path: ["graph", "query"], legacy: ["rg", "query"], query: "Resources" },
    { path: ["monitor", "log-analytics", "query", "-w", WORKSPACE], legacy: ["logs", "query", "--workspace", WORKSPACE], query: "Heartbeat" },
  ])("reads a KQL file on $path with unchanged output", async ({ path, legacy, query }) => {
    const file = join(dir, "query.kql");
    writeFileSync(file, query);
    const result = await run([...path, "--file", file]);
    const oldResult = await run([...legacy, "--file", file]);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(oldResult.stdout);
    expect(result.stderr).toBe(oldResult.stderr);
  });

  it.each([
    { path: ["graph", "query"], legacy: ["rg", "query"], query: "Resources" },
    { path: ["monitor", "log-analytics", "query", "-w", WORKSPACE], legacy: ["logs", "query", "--workspace", WORKSPACE], query: "Heartbeat" },
  ])("reads stdin on $path with unchanged output", async ({ path, legacy, query }) => {
    const result = await run(path, `${query}\n`);
    const oldResult = await run(legacy, `${query}\n`);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(oldResult.stdout);
    expect(result.stderr).toBe(oldResult.stderr);
  });

  it("maps short flags and repeated space/comma lists to the original scope", async () => {
    const oldResult = await run(["rbac", "list", "--subscription", `${SUB_A},${SUB_B}`, "--privileged=false", "--full"]);
    const newResult = await run(["-s", SUB_A, "role", "assignment", "list", "--subscription", SUB_B, "--privileged", "false", "--full", "true"]);
    expect(newResult.status).toBe(0);
    // Leading selectors retain their position after normalization, so use an
    // explicit list to verify the ordering of the effective request scope.
    const listResult = await run(["role", "assignment", "list", "-s", SUB_A, SUB_B, "--privileged=false", "--full"]);
    expect(listResult.stdout).toBe(oldResult.stdout);
    expect(listResult.stderr).toBe(oldResult.stderr);
    expect(newResult.stderr).toContain(SUB_A);
    expect(newResult.stderr).toContain(SUB_B);
  });

  it("keeps rg query as Resource Graph and handles -- plus workspace/time short flags", async () => {
    const rg = await run(["rg", "query", "--", "Resources | take 1"]);
    expect(rg.status).toBe(0);
    expect(rg.stderr).toContain("Microsoft.ResourceGraph/resources");
    const beforeQuery = await run(["rg", "query", "--subscription", SUB_A, "--fields", "name", "Resources | take 1"]);
    const afterQuery = await run(["rg", "query", "Resources | take 1", "--subscription", SUB_A, "--fields", "name"]);
    expect(beforeQuery.status).toBe(0);
    expect(beforeQuery.stdout).toBe(afterQuery.stdout);
    expect(beforeQuery.stderr).toBe(afterQuery.stderr);
    const oldResult = await run(["logs", "query", "--workspace", WORKSPACE, "--timespan", "P1D", "--", "--help"]);
    const shortResult = await run(["logs", "query", "-w", WORKSPACE, "-t", "P1D", "--", "--help"]);
    expect(shortResult.status).toBe(2);
    expect(shortResult.stdout).toBe(oldResult.stdout);
    expect(shortResult.stderr).toBe(oldResult.stderr);
    expect(shortResult.stdout).toContain("KQL syntax error");
    expect(shortResult.stdout).toContain("--help");
    expect(shortResult.stderr).toBe("");
  });

  it("maps assignee and resource-group short flags without changing native filters", async () => {
    const oldRole = await run(["rbac", "list", "--principal", "00000000-0000-0000-0000-000000000040", "--full"]);
    const newRole = await run(["role", "assignment", "list", "--assignee", "00000000-0000-0000-0000-000000000040", "--full"]);
    expect(newRole.status).toBe(0);
    expect(newRole.stdout).toBe(oldRole.stdout);
    expect(newRole.stderr).toBe(oldRole.stderr);
    const oldActivity = await run(["activity", "list", "--resource-group", "rg-demo"]);
    const newActivity = await run(["monitor", "activity-log", "list", "-g", "rg-demo"]);
    expect(newActivity.status).toBe(0);
    expect(newActivity.stdout).toBe(oldActivity.stdout);
    expect(newActivity.stderr).toBe(oldActivity.stderr);
  });

  it("preserves negative inline JSON numbers as flag values", async () => {
    const result = await run(["api", "POST", "/providers/Microsoft.ResourceGraph/resources", "--api-version", "2024-04-01", "--body", "-1"]);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('"body":-1');
  });

  it("starts no child process for private file access on win32", async () => {
    const platform = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    spawned.mockClear();
    try {
      const result = await run(["config", "init", "-n", "added", "--auth", "token"]);
      expect(spawned).not.toHaveBeenCalled();
      expect(result.status).toBe(0);
    } finally {
      platform.mockRestore();
    }
  });

  it("accepts the name short flag for local profile initialization", async () => {
    const result = await run(["config", "init", "-n", "added", "--auth", "token"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("added");
    expect(result.stderr).toBe("");
  });

  it("returns exit 1 while preserving the full doctor report when one profile fails", async () => {
    writeFileSync(join(dir, "config.json"), JSON.stringify({ version: 1, profiles: {
      ci: { auth: "token" },
      broken: { auth: "token", armToken: { env: "AZ_AXI_TEST_MISSING_TOKEN" } },
    } }));
    const result = await run(["doctor"]);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("ci,token");
    expect(result.stdout).toContain("broken,token");
    expect(result.stdout).toContain("failed: arm token");
  });

  it("returns exit 0 when all doctor profiles are healthy", async () => {
    const result = await run(["doctor"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("ci,token");
    expect(result.stdout).not.toContain("failed:");
  });

  it("returns exit 1 when the selected doctor profile cannot be resolved", async () => {
    const result = await run(["doctor", "--profile", "missing"]);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("invalid:");
    expect(result.stderr).toBe("");
  });

  it("keeps missing authentication at exit 2", async () => {
    writeFileSync(join(dir, "config.json"), JSON.stringify({ version: 1, profiles: {
      ci: { auth: "token", armToken: { env: "AZ_AXI_TEST_MISSING_TOKEN" } },
    } }));
    const result = await run(["sub", "list"]);
    expect(result.status).toBe(2);
    expect(result.stdout).toContain("code: AUTH_REQUIRED");
    expect(result.stderr).toBe("");
  });

  it("returns exit 1 with redacted structured output for a transport failure", async () => {
    const result = await run(["sub", "list"], "", resourceGraphPage, "AccountKey=synthetic-runtime-secret");
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("code:");
    expect(result.stdout).not.toContain("synthetic-runtime-secret");
    expect(result.stderr).toBe("");
  });

  it("keeps unknown-flag guidance concise and specific to the leaf", async () => {
    const result = await run(["security", "alert", "list", "--bogus"]);
    expect(result.status).toBe(2);
    expect(result.stdout).toContain("Valid flags for `security alert list`:");
    expect(result.stdout).toContain("--severity");
    expect(result.stdout).not.toContain("Examples:");
    expect(result.stdout.split("\n").length).toBeLessThan(10);
    expect(result.stderr).toBe("");
  });

  it.each([
    ["graph", "query", "-q"],
    ["graph", "query"],
    ["graph", "query", "-q", "Resources", "--file", "query.kql"],
    ["graph", "query", "-q", "Resources", "extra"],
    ["graph", "query", "-q", "Resources", "--graph-query", "Other"],
    ["graph", "query", "-q", "Resources", "--first", "2", "--limit", "3"],
    ["graph", "query", "-q", "Resources", "--subscriptions", SUB_A, "--management-groups", "parent"],
    ["graph", "query", "-q", "Resources", "--skip", "1"],
    ["graph", "query", "-q", "Resources", "--allow-partial-scopes"],
    ["graph", "query", "--query", "Resources"],
    ["rg", "query", "-q", "Resources"],
    ["monitor", "log-analytics", "query", "--analytics-query"],
    ["monitor", "log-analytics", "query", "--analytics-query", "Heartbeat"],
    ["monitor", "log-analytics", "query", "--analytics-query", "Heartbeat", "-w", WORKSPACE, "--workspaces", WORKSPACE],
    ["logs", "query", "--analytics-query", "Heartbeat", "-w", WORKSPACE],
    ["role", "assignment"],
    ["role", "assignment", "lis"],
    ["security", "alert", "list", "--bogus"],
    ["security", "alert", "list", "--status"],
    ["security", "alert", "list", "--severity", ""],
    ["security", "alert", "list", "--severity", ",,"],
    ["role", "assignment", "list", "--privileged=maybe"],
    ["role", "assignment", "list", "--privileged", "--privileged=false"],
    ["role", "assignment", "list", "--profile", "ci", "--profile", "other"],
    ["role", "assignment", "list", "--principal", "a", "--assignee", "b"],
    ["monitor", "activity-log", "list", "--since", "24h", "--offset", "7d"],
    ["role", "assignment", "list", "-p", "ci"],
    ["role", "assignment", "list", "-profile", "ci"],
    ["security", "alert", "list", "-hs"],
    ["security", "alert", "list", "--query", "x"],
    ["security", "alert", "list", "--output", "json"],
    ["security", "alert", "list", "--profile", "--full"],
    ["role", "assignment", "list", "-s"],
    ["defender", "alerts", "get", "--severity", "High"],
    ["api", "DELETE", "/subscriptions/x/resourceGroups/rg-demo", "--api-version", "1", "--execute"],
  ])("refuses %j before any fetch", async (...argv) => {
    const result = await run(argv);
    expect(result.status).toBe(2);
    expect(result.stdout).toContain("code:");
    expect(result.stderr).toBe("");
  });
});
