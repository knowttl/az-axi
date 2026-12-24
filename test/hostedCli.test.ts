import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SUB = "00000000-0000-0000-0000-000000000021";
const TARGET = `/subscriptions/${SUB}/resourceGroups/rg-demo`;
const base64url = (text: string) => Buffer.from(text).toString("base64url");
const OWN = "Offline/Own+Credential=0123456789";
/** A vendor token that carries the tool's own credential in its middle part. */
const JWT_AROUND_OWN = `eyJhbGciOiJub25lIn0.${base64url(JSON.stringify({ note: "vendor-part", tok: OWN, end: "x" }))}.vendorsignature`;
const OWN_JWT = `eyJhbGciOiJub25lIn0.${base64url('{"sub":"own"}')}.ownsignature`;

describe("built CLI hosted by Artium against 0.1.18, offline only", { timeout: 60_000 }, () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "az-axi-hosted-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  type Answers = Record<string, { status?: number; body: string }>;
  function run(argv: string[], answers: Answers = {}, options: { settings?: Record<string, unknown>; hosted?: boolean; token?: string } = {}) {
    writeFileSync(join(dir, "config.json"), JSON.stringify({ version: 1, defaultProfile: "artium", profiles: {
      artium: { auth: "token", subscriptions: [SUB], armToken: { env: "ARTIUM_SECRET_0" }, graphToken: { env: "ARTIUM_SECRET_0" },
        logsToken: { env: "ARTIUM_SECRET_0" }, ...options.settings } } }), { mode: 0o600 });
    const env: Record<string, string | undefined> = { ...process.env, HOME: dir, ARTIUM_SECRET_0: options.token ?? OWN,
      AZ_AXI_CONFIG: join(dir, "config.json"), AZ_AXI_WRITE_LOG: join(dir, "writes.log"), AZ_AXI_READ_ONLY: "false",
      AZ_AXI_TEST_ANSWERS: JSON.stringify(answers), AZ_AXI_TEST_REQUESTS: join(dir, "requests") };
    for (const name of ["PROFILE", "TENANT", "TENANT_ID", "SUBSCRIPTION", "SUBSCRIPTIONS", "SHOW_SECRETS", "HOSTED"]) delete env[`AZ_AXI_${name}`];
    if (options.hosted !== false) env.AZ_AXI_HOSTED = "1";
    return spawnSync(process.execPath, ["--import", pathToFileURL(join(ROOT, "test/hostedPreload.ts")).href,
      join(ROOT, "dist/bin/az-axi.js"), ...argv], { cwd: ROOT, encoding: "utf8", env, input: "" });
  }
  const requests = () => (existsSync(join(dir, "requests")) ? readFileSync(join(dir, "requests"), "utf8").trim().split("\n") : []);
  const azureError = (code: string, message: string) => JSON.stringify({ error: { code, message } });
  const patch = ["api", "PATCH", TARGET, "--api-version", "1", "--body", "{}"];

  it("prints no reason for a write refused for its credential, and the 0.1 message for one refused by access", () => {
    for (const [status, code] of [[401, "Unauthorized"], [403, "InvalidAuthenticationToken"]] as const) {
      const refused = run(patch, { PATCH: { status, body: azureError(code, "vendor-reason") } }).stdout;
      expect(refused).toContain("not authorized for arm (profile 'artium')");
      expect(refused).toContain("code: AUTH_REQUIRED");
      expect(refused).not.toContain("vendor-reason");
    }
    const denied = run(patch, { PATCH: { status: 403, body: azureError("AuthorizationFailed", "vendor-reason") } }).stdout;
    expect(denied).toContain('"access denied: vendor-reason"');
    expect(denied).toContain("code: FORBIDDEN");
    const explicit = run(patch, { PATCH: { status: 401, body: azureError("Unauthorized", "vendor-reason") } }, { settings: { showSecrets: false } }).stdout;
    expect(explicit).toContain("write refused by management.azure.com (HTTP 401), nothing was changed: vendor-reason");
  });

  it("prints no reason for a rejected credential in a named write either, on screen or in the write log", () => {
    const refused = run(["tag", "update", "-s", SUB, "--resource-id", TARGET, "--operation", "merge", "--tags", "env=prod", "--execute"],
      { GET: { body: "{}" }, PATCH: { status: 401, body: azureError("Unauthorized", "vendor-reason") } }, { settings: { allowWrites: true } });
    expect(refused.stdout).toContain("not authorized for arm (profile 'artium')");
    expect(refused.stdout).not.toContain("vendor-reason");
    expect(requests().at(-1)).toMatch(/^PATCH /);
    expect(readFileSync(join(dir, "writes.log"), "utf8")).not.toContain("vendor-reason");
  });

  it.each([
    ["a vendor token around the tool's own credential", JWT_AROUND_OWN, OWN],
    ["the tool's own credential, itself a JWT, beside other text in a cut answer", `vendor-part ${OWN_JWT} vendorsignature`, OWN_JWT],
  ])("hides the whole string that holds %s, as 0.1 did", (_name, text, token) => {
    const read = ["api", "GET", TARGET, "--api-version", "1"];
    const long = `${text} ${"pad ".repeat(1100)}`;
    const outputs = [
      run(read, { GET: { body: JSON.stringify({ note: text }) } }, { token }),
      run(read, { GET: { body: JSON.stringify({ note: long }) } }, { token }),
      run([...read, "--raw"], { GET: { body: long } }, { token }),
      run([...read, "--raw", "--full"], { GET: { body: long } }, { token }),
      run(["logs", "query", "Heartbeat", "--workspace", SUB], { POST: { body: JSON.stringify({ tables: [{ name: "PrimaryResult", columns: [{ name: "a", type: "string" }], rows: [["b"]] }], error: { code: "PartialError", message: long } }) } }, { token }),
      ...(token === OWN ? [run(read, { GET: { status: 400, body: azureError("Bad", text) } }, { token })] : []),
    ].map((result) => result.stdout);
    for (const [index, stdout] of outputs.entries()) {
      expect(stdout, String(index)).toContain("***redacted***");
      expect(stdout, String(index)).not.toMatch(/vendor-?part|vendorsignature|eyJ|pad pad/);
    }
  });

  it("hides a vendor token around the tool's own credential outside a hosted run too, and only the credential with secrets shown", () => {
    const read = ["api", "GET", TARGET, "--api-version", "1"];
    const answers = { GET: { status: 400, body: azureError("Bad", `kept ${JWT_AROUND_OWN}`) } };
    const hidden = run(read, answers, { hosted: false }).stdout;
    expect(hidden).toContain("kept ***redacted***");
    expect(hidden).not.toMatch(/eyJ|vendorsignature/);
    const shown = run(read, answers, { hosted: false, settings: { showSecrets: true } }).stdout;
    expect(shown).toContain("vendorsignature");
    expect(shown).not.toContain(Buffer.from(OWN).toString("base64").slice(2, -4));
  });

  it("only reads from Graph and Log Analytics, whatever allowWrites says", () => {
    const batch = JSON.stringify({ requests: [{ id: "1", method: "GET", url: "/users" }] });
    for (const argv of [["PATCH", "/v1.0/users/user1", "graph", "{}"], ["DELETE", "/v1.0/users/user1", "graph"], ["POST", "/v1.0/$batch", "graph", batch],
      ["POST", "/v1.0/$batch", "graph", "{}"], ["POST", "/v1.0/applications/app1/addPassword", "graph", "{}"], ["PUT", "/v1/workspaces/w1", "logs", "{}"]]) {
      const [method, path, resource, body] = argv as [string, string, string, string?];
      const command = ["api", method, path, "--resource", resource, ...(body ? ["--body", body] : [])];
      const refused = run(command, { any: { body: "{}" } }, { settings: { allowWrites: true } });
      expect(refused.stdout, command.join(" ")).toContain(`blocked: ${method} requests to ${resource} are not supported`);
      expect(refused.stdout).toContain("code: READ_ONLY");
      expect(refused.status).toBe(2);
    }
    expect(requests()).toEqual([]);
    expect(run(["api", "POST", "/v1.0/directoryObjects/getByIds", "--resource", "graph", "--body", '{"ids":[]}'], { any: { body: "{}" } }).status).toBe(0);
    expect(run(["api", "PATCH", "/v1.0/users/user1", "--resource", "graph", "--body", "{}"], { any: { body: "{}" } }, { hosted: false }).status).toBe(0);
    expect(requests()).toHaveLength(2);
  });

  it("refuses a management group in tag update until the profile names one", () => {
    const tag = ["tag", "update", "--management-group", "mg-demo", "--resource-id", "/providers/Microsoft.Management/managementGroups/mg-demo", "--operation", "merge", "--tags", "env=prod"];
    const refused = run(tag, {}, { settings: { allowWrites: true } });
    expect(refused.stdout).toContain("tag updates require one subscription, not a management group");
    expect(refused.stdout).toContain("code: VALIDATION_ERROR");
    expect(requests()).toEqual([]);
    const named = run(tag, { GET: { body: "{}" } }, { settings: { allowWrites: true, writeManagementGroups: ["mg-demo"] } });
    expect(named.stdout).toContain("dryRun: true");
  });

  it("keeps the 0.1 flags, cells and help of a Resource Graph query", () => {
    const id = `${TARGET}/providers/Microsoft.Test/things/${"n".repeat(200)}`;
    const answers = { POST: { body: JSON.stringify({ totalRecords: 1, count: 1, data: [{ scope: id }] }) } };
    for (const path of [["rg", "query", "Resources"], ["graph", "query", "-q", "Resources"]]) {
      expect(run([...path, "--no-truncate"], answers).stdout).toContain("code: UNKNOWN_FLAG");
      expect(run(path, answers).stdout).toContain(`(truncated, ${id.length} chars total)`);
      expect(run([...path, "--no-truncate"], answers, { hosted: false }).stdout).toContain(id);
      expect(run([...path, "--help"]).stdout).not.toMatch(/no-truncate|are not truncated/);
    }
    expect(run(["tag", "update", "--help"]).stdout).not.toContain("--management-group instead names");
  });

  it("sends a read with the path spelling 0.1 sent, and refuses a write with it", () => {
    const answers = { any: { body: "{}" } };
    expect(run(["api", "GET", `${TARGET}//a%2Fb`, "--api-version", "1"], answers).status).toBe(0);
    expect(requests()).toEqual([`GET https://management.azure.com${TARGET}//a%2Fb?api-version=1`]);
    expect(run(["api", "PUT", `${TARGET}//a%2Fb`, "--api-version", "1", "--body", "{}"], answers).stdout).toContain("code: VALIDATION_ERROR");
    expect(run(["api", "GET", `${TARGET}//a%2Fb`, "--api-version", "1"], answers, { hosted: false }).stdout).toContain("code: VALIDATION_ERROR");
    expect(requests()).toHaveLength(1);
  });

  it("follows the 0.1 rules for an error before a profile is selected", () => {
    const routed = run(["rg", "query", "--token=abc"]);
    expect(routed.stdout).toContain("unknown flag --token=abc for `rg query`");
    expect(routed.stdout).not.toContain("secretsHidden");
  });
});
