import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decode } from "@toon-format/toon";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SUB = "00000000-0000-0000-0000-000000000021";
const TARGET = `/subscriptions/${SUB}/resourceGroups/rg-demo`;
const BODY = '{\n  "tags": {"env": "prod", "note": "quotes \\\" and $() ` |"}\n}\n';
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "az-axi-body-"));
  writeFileSync(join(dir, "body file.json"), BODY);
  writeFileSync(join(dir, "bad.json"), "{invalid");
  writeFileSync(join(dir, "empty.json"), "");
  writeFileSync(join(dir, "config.json"), JSON.stringify({ version: 1, profiles: {
    reader: { auth: "token" }, writer: { auth: "token", allowWrites: true, subscriptions: [SUB] },
  } }));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function cli(flags: string[], input = "", path = TARGET, method = "PATCH", readOnly = "0", profile = "writer") {
  return spawnSync(process.execPath, ["--import", pathToFileURL(join(ROOT, "test/apiWritesPreload.ts")).href,
    join(ROOT, "dist/bin/az-axi.js"), "api", method, path, "--api-version", "1", "--profile", profile, ...flags], {
    cwd: ROOT, encoding: "utf8", input, env: { ...process.env, AZ_AXI_CONFIG: join(dir, "config.json"),
      AZ_AXI_ARM_TOKEN: "offline-body-test-token", AZ_AXI_PROFILE: "", AZ_AXI_TENANT: "", AZ_AXI_SUBSCRIPTION: "",
      AZ_AXI_READ_ONLY: readOnly, AZ_AXI_WRITE_LOG: join(dir, "writes.log"), AZ_AXI_TEST_OUTCOME: "sync",
      AZ_AXI_TEST_CAPTURE_BODY: "1", AZ_AXI_TEST_CAPTURE_URL: "1", AZ_AXI_TEST_REQUESTS: join(dir, "requests.jsonl") },
  });
}
const arm = (path: string) => `https://management.azure.com${path}?api-version=1`;
function requests(): Array<{ method: string; url: string; body?: unknown; ifMatch?: string }> {
  const path = join(dir, "requests.jsonl");
  return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
}
function source(form: string): { flags: string[]; input: string } {
  return form === "file" ? { flags: ["--body-file", join(dir, "body file.json")], input: "" } : { flags: [], input: BODY };
}

describe("built API body inputs, offline only", () => {
  it.each(["inline", "file", "stdin"])("sends a %s deployment body in one PUT without a preview", (form) => {
    const body = { properties: { mode: "Incremental", parameters: {
      password: { value: "disposable-password-value" }, location: { value: "westus" },
    } } };
    const input = JSON.stringify(body);
    writeFileSync(join(dir, "body file.json"), input);
    const flags = form === "inline" ? ["--body", input] : form === "file" ? ["--body-file", join(dir, "body file.json")] : [];
    const result = cli(flags, form === "stdin" ? input : "", `${TARGET}/providers/Microsoft.Resources/deployments/demo`, "PUT");
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(decode(result.stdout)).toEqual({ status: 200 });
    expect(requests()).toEqual([{ method: "PUT", url: arm(`${TARGET}/providers/Microsoft.Resources/deployments/demo`), body }]);
    expect(existsSync(join(dir, "writes.log"))).toBe(false);
  });

  // Windows filenames cannot contain tab characters.
  it.each(process.platform === "win32" ? [" "] : [" ", "\t"])("sends the body-file path ending in %j", (suffix) => {
    const file = join(dir, `body.json${suffix}`);
    writeFileSync(join(dir, "body.json"), '{"tags":{"env":"wrong"}}');
    writeFileSync(file, '{"tags":{"env":"selected"}}');
    const sent = cli(["--body-file", file]);
    expect(sent.status, sent.stdout + sent.stderr).toBe(0);
    expect(requests()).toEqual([{ method: "PATCH", url: arm(TARGET), body: { tags: { env: "selected" } } }]);
  });

  it("rejects a whitespace-only body-file value before requests", () => {
    const result = cli(["--body-file", " \t "]);
    expect(result.status, result.stdout + result.stderr).toBe(2);
    expect(result.stdout).toContain("VALIDATION_ERROR");
    expect(requests()).toEqual([]);
  });

  it.each(["file", "stdin"])("sends multiline %s bodies through writes with If-Match and queries", (form) => {
    const { flags, input } = source(form);
    const written = cli([...flags, "--if-match", '"reviewed"'], input);
    expect(written.status, written.stdout + written.stderr).toBe(0);
    expect(decode(written.stdout)).toEqual({ status: 200 });
    expect(requests()).toEqual([{ method: "PATCH", url: arm(TARGET), body: JSON.parse(BODY), ifMatch: '"reviewed"' }]);
    const query = cli(flags, input, "/providers/Microsoft.ResourceGraph/resources", "POST");
    expect(query.status, query.stdout + query.stderr).toBe(0);
    expect(requests().at(-1)).toEqual({ method: "POST", url: arm("/providers/Microsoft.ResourceGraph/resources"), body: JSON.parse(BODY) });
  });

  it.each(["file", "stdin"])("keeps only the read-only switch and credential block for %s", (form) => {
    const { flags, input } = source(form);
    const refused = [
      cli(flags, input, TARGET, "PATCH", "1"),
      cli(flags, input, TARGET, "PATCH", "true"),
      cli(flags, input, `${TARGET}/providers/Microsoft.Storage/storageAccounts/demo/listKeys`, "POST"),
    ];
    refused.forEach((result, index) => {
      expect(result.status, result.stdout + result.stderr).toBe(2);
      expect(result.stdout).toContain(["WRITES_DISABLED", "WRITES_DISABLED", "SECRETS_HIDDEN"][index]);
    });
    expect(requests()).toEqual([]);
    const sent = [
      cli(flags, input, TARGET, "PATCH", "0", "reader"),
      cli(flags, input, TARGET.replace(SUB, "00000000-0000-0000-0000-000000000022")),
      cli(flags, input, TARGET, "DELETE"),
    ];
    sent.forEach((result) => expect(result.status, result.stdout + result.stderr).toBe(0));
    expect(requests()).toEqual([
      { method: "PATCH", url: arm(TARGET), body: JSON.parse(BODY) },
      { method: "PATCH", url: arm(TARGET.replace(SUB, "00000000-0000-0000-0000-000000000022")), body: JSON.parse(BODY) },
      { method: "DELETE", url: arm(TARGET), body: JSON.parse(BODY) },
    ]);
    expect(existsSync(join(dir, "writes.log"))).toBe(false);
  });

  it.each(["conflict", "inline-stdin", "file-stdin", "invalid-file", "invalid-stdin", "empty-file", "missing-file", "missing-value", "blank-value"])("refuses %s before requests", (kind) => {
    const file = join(dir, "body file.json");
    const flags = kind === "conflict" ? ["--body", "{}", "--body-file", file] :
      kind === "inline-stdin" ? ["--body", "{}"] : kind === "file-stdin" ? ["--body-file", file] :
      kind === "invalid-file" ? ["--body-file", join(dir, "bad.json")] :
      kind === "empty-file" ? ["--body-file", join(dir, "empty.json")] :
      kind === "missing-file" ? ["--body-file", join(dir, "missing.json")] :
      kind === "missing-value" ? ["--body-file"] : kind === "blank-value" ? ["--body-file="] : [];
    const result = cli(flags, kind.endsWith("stdin") ? "{invalid" : "");
    expect(result.status, result.stdout + result.stderr).toBe(2);
    expect(result.stdout).toContain("VALIDATION_ERROR");
    expect(requests()).toEqual([]);
  });

  it("treats empty stdin as absent", () => {
    expect(cli([], "", "/subscriptions", "GET").status).toBe(0);
  });

  it.each(["null", "false", "0", '"text"', "[]", "{}"])("accepts stdin JSON value %s", (input) => {
    const result = cli([], input, "/providers/Microsoft.ResourceGraph/resources", "POST");
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(requests().at(-1)?.body).toEqual(JSON.parse(input));
  });

  describe.each(["inline", "file", "stdin"])("%s JSON strings", (form) => {
    it.each(["text", "false", '{"tags":{"env":"prod"}}'])("preserves %j through queries and writes", (body) => {
      const input = JSON.stringify(body);
      writeFileSync(join(dir, "body file.json"), input);
      const flags = form === "inline" ? ["--body", input] : form === "file" ? ["--body-file", join(dir, "body file.json")] : [];
      const stdin = form === "stdin" ? input : "";
      const cases = [
        { path: "/providers/Microsoft.ResourceGraph/resources", method: "POST", flags },
        { path: TARGET, method: "PATCH", flags },
        { path: `${TARGET}/providers/Microsoft.Resources/deployments/demo`, method: "PUT", flags },
      ];
      for (const request of cases) {
        const result = cli(request.flags, stdin, request.path, request.method);
        expect(result.status, result.stdout + result.stderr).toBe(0);
        expect(requests().at(-1)).toMatchObject({ method: request.method, body });
      }
    });
  });
});
