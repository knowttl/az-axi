import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { decode } from "@toon-format/toon";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deploymentOperationUrl, deploymentBody, fluxTracking, TRACKING_VERSION } from "./fixtures/armTracking.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SUB = "00000000-0000-0000-0000-000000000021";
const TARGET = `/subscriptions/${SUB}/resourceGroups/rg-demo`;
const OTHER_TARGET = "/subscriptions/00000000-0000-0000-0000-000000000022/resourceGroups/rg-other";
const DEPLOYMENT = `/subscriptions/${SUB}/providers/Microsoft.Resources/deployments/dep1`;
const DEPLOYMENT_OPERATION_URL = deploymentOperationUrl(DEPLOYMENT);
const FLUX = fluxTracking(TARGET);
const BODY = { tags: { env: "prod" } };
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "az-axi-api-write-"));
  writeFileSync(join(dir, "config.json"), JSON.stringify({ version: 1, profiles: {
    reader: { auth: "token", subscriptions: [SUB] },
    writer: { auth: "token", subscriptions: [SUB], allowWrites: true },
    locked: { auth: "token", subscriptions: [SUB], allowWrites: false },
  } }));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function run(argv: string[], options: { readOnly?: string; scenario?: string; hosted?: boolean; getBody?: unknown; envProfile?: boolean; env?: Record<string, string> } = {}) {
  const token = "offline-api-write-test-token";
  const tokens = options.hosted && !options.envProfile
    ? { ARTIUM_SECRET_0: token, ARTIUM_SECRET_1: token, ARTIUM_SECRET_2: token }
    : { AZ_AXI_ARM_TOKEN: token, AZ_AXI_GRAPH_TOKEN: token, AZ_AXI_LOGS_TOKEN: token };
  const env: Record<string, string | undefined> = { ...process.env, AZ_AXI_CONFIG: join(dir, options.envProfile ? "missing.json" : "config.json"),
    ...tokens, AZ_AXI_PROFILE: "", AZ_AXI_TENANT: "",
    AZ_AXI_SUBSCRIPTION: "", AZ_AXI_WRITE_LOG: join(dir, "writes.log"),
    AZ_AXI_TEST_OUTCOME: options.scenario ?? "sync", AZ_AXI_TEST_REQUESTS: join(dir, "requests.jsonl"),
    AZ_AXI_TEST_CAPTURE_BODY: "1", AZ_AXI_TEST_CAPTURE_URL: "1" };
  delete env.AZ_AXI_READ_ONLY;
  delete env.AZ_AXI_HOSTED;
  if (options.hosted) env.AZ_AXI_HOSTED = "1";
  if (options.getBody !== undefined) env.AZ_AXI_TEST_GET_BODY = JSON.stringify(options.getBody);
  if (options.readOnly !== undefined) env.AZ_AXI_READ_ONLY = options.readOnly;
  Object.assign(env, options.env);
  return spawnSync(process.execPath, ["--import", pathToFileURL(join(ROOT, "test/apiWritesPreload.ts")).href,
    join(ROOT, "dist/bin/az-axi.js"), ...argv], { cwd: ROOT, encoding: "utf8", env });
}

function api(method: string, path = TARGET, extra: string[] = [], options: { readOnly?: string; scenario?: string } = {}) {
  const body = method === "DELETE" ? [] : ["--body", JSON.stringify(BODY)];
  return run(["api", method, path, "--api-version", "1", "--profile", "reader", ...body, ...extra], options);
}

function requests(): Array<{ method: string; url?: string; body?: unknown; ifMatch?: string }> {
  const path = join(dir, "requests.jsonl");
  return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
}

const sent = (method: string, path = TARGET) => ({
  method, url: `https://management.azure.com${path}?api-version=1`, ...(method === "DELETE" ? {} : { body: BODY }),
});

describe("built api passthrough writes, offline only", () => {
  it.each(["PUT", "PATCH", "POST", "DELETE"])("sends %s once on a profile without writes, with no probe, preview or audit", (method) => {
    const result = api(method);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(decode(result.stdout)).toEqual({ status: 200 });
    expect(requests()).toEqual([sent(method)]);
    expect(existsSync(join(dir, "writes.log"))).toBe(false);
  });

  it("sends a write outside the profile subscriptions", () => {
    const result = api("PATCH", OTHER_TARGET);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(requests()).toEqual([sent("PATCH", OTHER_TARGET)]);
  });

  it.each([
    ["PUT", `${TARGET}/providers/Microsoft.Authorization/roleAssignments/00000000-0000-0000-0000-000000000031`],
    ["POST", `${TARGET}/providers/Microsoft.Compute/virtualMachines/vm1/restart`],
  ])("sends destructive %s %s without --confirm", (method, path) => {
    const result = api(method, path);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(requests()).toEqual([sent(method, path)]);
  });

  it("sends If-Match when given", () => {
    const result = api("PATCH", TARGET, ["--if-match", '"reviewed"']);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(requests()).toEqual([{ ...sent("PATCH"), ifMatch: '"reviewed"' }]);
  });

  it.each([
    { scenario: "deployment-created", status: 201, method: "PUT", path: DEPLOYMENT, body: deploymentBody, operationUrl: DEPLOYMENT_OPERATION_URL },
    { scenario: "flux-accepted", status: 202, method: "PATCH", ...FLUX },
  ])("returns the operation URL from HTTP $status without polling", ({ scenario, status, method, path, body, operationUrl }) => {
    const result = run(["api", method, path, "--api-version", TRACKING_VERSION, "--profile", "reader", "--body", JSON.stringify(body)], { scenario });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const output = decode(result.stdout) as { help: string[] };
    expect(output).toMatchObject({ status, id: path, operationUrl });
    expect(output.help).toEqual([expect.stringContaining(`az-axi op status '${operationUrl}'`)]);
    expect(output.help[0]).toContain("--profile reader");
    expect(requests()).toEqual([{ method, url: `https://management.azure.com${path}?api-version=${TRACKING_VERSION}`, body }]);
  });

  it("reports an interrupted write as an unknown outcome without retrying it", () => {
    const result = api("PATCH", TARGET, [], { scenario: "network" });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("code: UNKNOWN_OUTCOME");
    expect(result.stdout).toContain("Check current state before trying again");
    expect(requests()).toEqual([sent("PATCH")]);
  });

  it.each(["0", "false", "FALSE"])("sends writes when AZ_AXI_READ_ONLY is %s", (readOnly) => {
    const result = api("PATCH", TARGET, [], { readOnly });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(requests()).toEqual([sent("PATCH")]);
  });

  it.each(["1", "true", "TRUE"])("refuses every write method before any fetch when AZ_AXI_READ_ONLY is %s", (readOnly) => {
    for (const method of ["PUT", "PATCH", "POST", "DELETE"]) {
      const result = api(method, TARGET, [], { readOnly });
      expect(result.status).toBe(2);
      expect(result.stdout).toContain("code: WRITES_DISABLED");
      expect(result.stdout).toContain(`AZ_AXI_READ_ONLY=1 forces read-only mode (${method} request)`);
    }
    expect(requests()).toEqual([]);
    const read = run(["api", "GET", TARGET, "--api-version", "1", "--profile", "reader"], { readOnly });
    expect(read.status, read.stdout + read.stderr).toBe(0);
    expect(requests()).toEqual([{ method: "GET", url: `https://management.azure.com${TARGET}?api-version=1` }]);
  });

  it("rejects an invalid AZ_AXI_READ_ONLY value before any fetch", () => {
    const result = api("PATCH", TARGET, [], { readOnly: "yes" });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("code: CONFIG_INVALID");
    expect(requests()).toEqual([]);
  });

  it.each([
    ["credential action", ["api", "POST", `${TARGET}/providers/Microsoft.Storage/storageAccounts/demo/listKeys`, "--api-version", "1"], "SECRETS_HIDDEN"],
    ["Graph app password", ["api", "POST", "/v1.0/applications/app1/addPassword", "--resource", "graph", "--body", "{}"], "SECRETS_HIDDEN"],
    ["Graph Temporary Access Pass", ["api", "POST", "/v1.0/users/user1/authentication/temporaryAccessPassMethods", "--resource", "graph", "--body", "{}"], "SECRETS_HIDDEN"],
    ["token sent to another host", ["api", "PATCH", `https://example.com${TARGET}`, "--api-version", "1", "--body", "{}"], "VALIDATION_ERROR"],
    ["retired --execute flag", ["api", "PATCH", TARGET, "--api-version", "1", "--execute"], "UNKNOWN_FLAG"],
    ["retired --confirm flag", ["api", "DELETE", TARGET, "--api-version", "1", "--confirm", "rg-demo"], "UNKNOWN_FLAG"],
  ])("still refuses a %s before any fetch", (_name, argv, code) => {
    const result = run([...argv, "--profile", "reader"]);
    expect(result.status).toBe(2);
    expect(result.stdout).toContain(`code: ${code}`);
    expect(requests()).toEqual([]);
  });

  it.each([
    ["graph", "https://graph.microsoft.com/v1.0/users/user1"],
    ["logs", "https://api.loganalytics.io/v1/workspaces/w1"],
  ])("sends a %s write to the service on a profile without a write setting and passes its 403 on", (resource, url) => {
    const result = run(["api", "PATCH", new URL(url).pathname, "--resource", resource, "--body", "{}", "--profile", "reader"], { scenario: "forbidden" });
    expect(result.stdout).toContain(`write refused by ${new URL(url).host} (HTTP 403), nothing was changed: Insufficient privileges`);
    expect(result.status).not.toBe(0);
    expect(requests()).toEqual([{ method: "PATCH", url, body: {} }]);
  });

  it.each(["graph", "logs"])("refuses a %s write on a profile with allowWrites: false before any fetch", (resource) => {
    const path = resource === "graph" ? "/v1.0/users/user1" : "/v1/workspaces/w1";
    const result = run(["api", "PATCH", path, "--resource", resource, "--body", "{}", "--profile", "locked"]);
    expect(result.stdout).toContain("code: WRITES_DISABLED");
    expect(requests()).toEqual([]);
  });
});

describe("built CLI switches and hosted help, offline only", () => {
  it("prints the 0.1 help in a hosted run wherever the new text would not hold there", () => {
    const hosted = run(["--help"], { hosted: true }).stdout;
    expect(hosted).toContain("Named commands read by default and gate their writes; api sends ARM writes directly, and Graph and Log Analytics writes when the profile has allowWrites. $AZ_AXI_READ_ONLY=1 refuses every write.");
    expect(hosted).not.toContain("Secret values Azure returns are hidden");
    expect(run(["api", "--help"], { hosted: true }).stdout).toContain("Actions that create or return credentials, Graph and Log Analytics bodies with credential fields, and $batch parts that do either are always refused.");
    expect(run(["--help"]).stdout).toContain("Reads and writes follow the identity's Azure access.");
  });

  it("treats an empty switch as unset and fails every command on an invalid one, also with a file profile", () => {
    expect(run(["--help"], { env: { AZ_AXI_HOSTED: "", AZ_AXI_SHOW_SECRETS: "" } }).stdout).toContain("Reads and writes follow the identity's Azure access.");
    for (const env of [{ AZ_AXI_SHOW_SECRETS: "maybe" }, { AZ_AXI_HOSTED: "maybe" }]) {
      const result = run(["api", "GET", TARGET, "--profile", "reader"], { env });
      expect(result.stdout + result.stderr).toContain("CONFIG_INVALID");
    }
  });
});

describe("built api GET --raw, offline only", () => {
  it("hides the tool's own token before the cut, so no part of it is printed", () => {
    const token = "offline-api-write-test-token";
    const body = { pad: "x".repeat(4000 - 25), leak: token };
    expect(JSON.stringify(body).indexOf(token)).toBeLessThan(4000);
    const result = run(["api", "GET", TARGET, "--api-version", "1", "--raw", "--profile", "reader"], { getBody: body });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).not.toContain("offline");
  });

  it("leaves no part of the tool's own token or a JWT where a long value is cut", () => {
    for (const secret of ["offline-api-write-test-token", "eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.c2ln"]) {
      const result = run(["api", "GET", TARGET, "--api-version", "1", "--profile", "reader"], { getBody: { note: `${"x".repeat(3985)} ${secret} ${"y".repeat(50)}` } });
      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(result.stdout).not.toMatch(/offline|eyJ/);
    }
  });

  it("hides vendor secrets in the raw text by field and keeps the rest of the text", () => {
    const result = run(["api", "GET", TARGET, "--api-version", "1", "--raw", "--profile", "reader"], { getBody: { name: "a", password: "vendor-secret" } });
    expect(result.stdout).toContain('\\"name\\":\\"a\\"');
    expect(result.stdout).not.toContain("vendor-secret");
    expect(result.stdout).toContain("secretsHidden:");
  });
});

describe("built CLI hosted by Artium with no read/write or secrets setting, offline only", () => {
  const LIST_KEYS = `${TARGET}/providers/Microsoft.Storage/storageAccounts/demo/listKeys`;
  const hosted = (argv: string[], settings: Record<string, unknown> = {}, getBody?: unknown) => {
    writeFileSync(join(dir, "config.json"), JSON.stringify({ version: 1, defaultProfile: "artium", profiles: {
      artium: { subscriptions: [SUB], auth: "token", armToken: { env: "ARTIUM_SECRET_0" },
        graphToken: { env: "ARTIUM_SECRET_1" }, logsToken: { env: "ARTIUM_SECRET_2" }, ...settings } } }), { mode: 0o600 });
    return run(argv, { readOnly: "false", hosted: true, getBody });
  };

  it("prints a raw read exactly as 0.1 did without a showSecrets setting, hides with false and shows with true", () => {
    const answer = { properties: { adminPassword: "vendor-secret", passwordRequired: true, storageAccountKeys: { primary: "k" } } };
    const read = (settings: Record<string, unknown> = {}) => hosted(["api", "GET", TARGET, "--api-version", "1"], settings, answer).stdout;
    const legacy = read();
    expect(legacy).toContain("adminPassword: ***redacted***");
    expect(legacy).toContain("passwordRequired: true");
    expect(legacy).toContain("primary: k");
    expect(legacy).not.toContain("secretsHidden");
    const hidden = read({ showSecrets: false });
    expect(hidden).toContain("passwordRequired: true");
    expect(hidden).toContain("storageAccountKeys: ***redacted***");
    expect(hidden).toContain("secretsHidden:");
    const shown = read({ showSecrets: true });
    expect(shown).toContain("adminPassword: vendor-secret");
    expect(shown).not.toContain("secretsHidden");
  });

  it("accepts the new write settings and fails closed on partial ones", () => {
    expect(hosted(["doctor"], { allowWrites: true, subscriptions: [], writeManagementGroups: ["mg1"], showSecrets: false }).stdout)
      .not.toContain("invalid write configuration");
    expect(hosted(["doctor"], { allowWrites: true, subscriptions: [] }).stdout).toContain("invalid write configuration");
    const before = requests().length;
    const tag = hosted(["tag", "update", "-s", SUB, "--resource-id", TARGET, "--operation", "merge", "--tags", "env=prod", "--execute"], { allowWrites: true, subscriptions: [] });
    expect(tag.stdout).toContain("code: CONFIG_INVALID");
    expect(requests()).toHaveLength(before);
  });

  it("keeps the 0.1 rules: named and Graph or Log Analytics writes refused, credential actions refused, ARM api writes sent", () => {
    const tag = hosted(["tag", "update", "-s", SUB, "--resource-id", TARGET, "--operation", "merge", "--tags", "env=prod", "--execute"]);
    expect(tag.stdout).toContain("code: WRITES_DISABLED");
    for (const [path, resource] of [["/v1.0/users/user1", "graph"], ["/v1/workspaces/w1", "logs"]]) {
      expect(hosted(["api", "PATCH", path, "--resource", resource, "--body", "{}"]).stdout).toContain("code: WRITES_DISABLED");
    }
    for (const argv of [["POST", LIST_KEYS, "--api-version", "1"], ["POST", "/v1.0/applications/app1/addKey", "--resource", "graph", "--body", "{}"]]) {
      const refused = hosted(["api", ...argv]);
      expect(refused.stdout).toContain("code: READ_ONLY");
      expect(refused.stdout).toContain("creates or returns credentials");
    }
    expect(requests()).toEqual([]);
    const arm = hosted(["api", "PATCH", TARGET, "--api-version", "1", "--body", JSON.stringify(BODY)]);
    expect(arm.status, arm.stdout + arm.stderr).toBe(0);
    expect(requests()).toEqual([sent("PATCH")]);
  });

  it("reports writes as disabled by default", () => {
    expect(hosted(["doctor"]).stdout).toContain("disabled (default)");
  });

  it("keeps the 0.1 rules for an environment profile: Graph and Log Analytics writes refused, ARM api writes sent", () => {
    for (const [path, resource] of [["/v1.0/users/user1", "graph"], ["/v1/workspaces/w1", "logs"]]) {
      expect(run(["api", "PATCH", path, "--resource", resource, "--body", "{}"], { hosted: true, envProfile: true }).stdout).toContain("code: WRITES_DISABLED");
    }
    expect(requests()).toEqual([]);
    const arm = run(["api", "PATCH", TARGET, "--api-version", "1", "--body", JSON.stringify(BODY)], { hosted: true, envProfile: true });
    expect(arm.status, arm.stdout + arm.stderr).toBe(0);
    expect(requests()).toEqual([sent("PATCH")]);
  });
});
