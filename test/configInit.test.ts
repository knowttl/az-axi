import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "../src/commands/config.js";

const SUB_A = "00000000-0000-0000-0000-000000000020";
const WS = "00000000-0000-0000-0000-000000000010";

let dir: string;
let path: string;
const ENV_KEYS = ["AZ_AXI_CONFIG", "AZ_AXI_READ_ONLY", "AZ_AXI_HOSTED"];
let saved: Record<string, string | undefined>;

const read = () => JSON.parse(readFileSync(path, "utf8")) as { defaultProfile?: string; profiles: Record<string, Record<string, unknown>> };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "az-axi-init-"));
  path = join(dir, "config.json");
  saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  delete process.env.AZ_AXI_READ_ONLY;
  delete process.env.AZ_AXI_HOSTED;
  process.env.AZ_AXI_CONFIG = path;
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  rmSync(dir, { recursive: true, force: true });
});

describe("config init", () => {
  it("creates the config with an az profile without a write setting and makes the first profile the default", async () => {
    const result = await run(["init", "--name", "work", "--auth", "az", "--tenant", "contoso.example.com"]);
    expect(read()).toEqual({
      defaultProfile: "work",
      version: 1, profiles: { work: { auth: "az", tenantId: "contoso.example.com" } },
    });
    expect(result).toMatchObject({ profile: "work", auth: "az", default: true, writes: "ENABLED (Azure decides)" });
  });

  it("stores scope, workspaces and token env names", async () => {
    await run([
      "init", "--name", "ci", "--auth", "token",
      "--management-group", "contoso-root", "--subscription", `${SUB_A},00000000-0000-0000-0000-000000000021`,
      "--workspace", `sentinel=${WS}`, "--token-env", "arm=CI_ARM,logs=CI_LOGS",
    ]);
    expect(read().profiles.ci).toEqual({
      auth: "token",
      managementGroup: "contoso-root",
      subscriptions: [SUB_A, "00000000-0000-0000-0000-000000000021"],
      workspaces: { sentinel: WS },
      armToken: { env: "CI_ARM" }, logsToken: { env: "CI_LOGS" }, graphToken: { env: "AZ_AXI_GRAPH_TOKEN" },
    });
  });

  it("keeps the default unless --default is passed", async () => {
    await run(["init", "--name", "one"]);
    await run(["init", "--name", "two"]);
    expect(read().defaultProfile).toBe("one");
    await run(["init", "--name", "two", "--default"]);
    expect(read().defaultProfile).toBe("two");
  });

  it("has no way to set allowWrites or showSecrets, and writes neither", async () => {
    await expect(run(["init", "--name", "x", "--allow-writes"])).rejects.toMatchObject({ code: "UNKNOWN_FLAG" });
    await expect(run(["init", "--name", "x", "--allowWrites", "true"])).rejects.toMatchObject({ code: "UNKNOWN_FLAG" });
    await expect(run(["init", "--name", "x", "--show-secrets"])).rejects.toMatchObject({ code: "UNKNOWN_FLAG" });
    await run(["init", "--name", "x", "--subscription", SUB_A]);
    expect(read().profiles.x).not.toHaveProperty("allowWrites");
    expect(read().profiles.x).not.toHaveProperty("showSecrets");
  });

  it("keeps the hand-set write and secret settings when it rewrites a profile", async () => {
    const settings = { allowWrites: false, writeManagementGroups: ["mg-demo"], writeTenant: false, showSecrets: true };
    writeFileSync(path, JSON.stringify({ version: 1, profiles: { work: { auth: "az", subscriptions: [SUB_A], ...settings } } }));
    const result = await run(["init", "--name", "work", "--subscription", SUB_A]);
    expect(read().profiles.work).toEqual({ auth: "az", subscriptions: [SUB_A], ...settings });
    expect(result.writes).toBe("disabled (allowWrites: false)");
    expect(result).not.toHaveProperty("droppedWriteScope");
  });

  it.each([
    ["", undefined, "ENABLED (Azure decides)"],
    ["", false, "disabled (allowWrites: false)"],
    ["1", undefined, "disabled (default)"],
    ["1", false, "disabled (default)"],
  ])("prints a stored subscriptions list that a rerun removes, with AZ_AXI_HOSTED=%j and allowWrites %j", async (hosted, allowWrites, writes) => {
    process.env.AZ_AXI_HOSTED = hosted;
    for (const subscriptions of [[SUB_A], []]) {
      writeFileSync(path, JSON.stringify({ version: 1, profiles: { work: { auth: "az", allowWrites, subscriptions } } }));
      const result = await run(["init", "--name", "work"]);
      expect(result).toMatchObject({ writes, droppedWriteScope: { subscriptions } });
      expect(result.help).toContainEqual(expect.stringContaining("--subscription <id>"));
      expect(read().profiles.work).not.toHaveProperty("subscriptions");
      const again = await run(["init", "--name", "work"]);
      expect(again).not.toHaveProperty("droppedWriteScope");
      expect(again.help).toHaveLength(2);
    }
  });

  it("keeps other profiles untouched", async () => {
    writeFileSync(path, JSON.stringify({ defaultProfile: "a", version: 1, profiles: { a: { auth: "az", subscriptions: [SUB_A], allowWrites: true } } }));
    await run(["init", "--name", "b"]);
    expect(read().profiles.a).toEqual({ auth: "az", subscriptions: [SUB_A], allowWrites: true });
  });

  it("writes to --config when given", async () => {
    const other = join(dir, "other.json");
    await run(["init", "--name", "x", "--config", other]);
    expect(existsSync(other)).toBe(true);
    expect(existsSync(path)).toBe(false);
  });

  it.each([
    [["init", "--name", "bad name"], /invalid profile name/],
    [["init", "--auth", "pat"], /--auth/],
    [["init", "--workspace", "sentinel=/subscriptions/x/resourceGroups/y"], /--workspace/],
    [["init", "--workspace", "noequals"], /--workspace/],
    [["init", "--auth", "token", "--token-env", "bogus=VAR"], /--token-env/],
    [["init", "--auth", "token", "--token-env", "arm=not valid"], /--token-env/],
    [["init", "--token-env", "arm=VAR"], /only applies/],
  ])("rejects %j", async (argv, message) => {
    await expect(run(argv)).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringMatching(message) });
    expect(existsSync(path)).toBe(false);
  });
});

describe("config list and path", () => {
  it("explains an empty config", async () => {
    const result = await run(["list"]);
    expect(result.profiles).toMatch(/^0 profiles found/);
    expect(result.help).toEqual([expect.stringContaining("config init")]);
  });

  it("lists each profile with scope and write status", async () => {
    writeFileSync(
      path,
      JSON.stringify({
        defaultProfile: "work",
        version: 1, profiles: {
          work: { auth: "az", tenantId: "contoso.example.com", managementGroup: "contoso-root", description: "Daily analyst profile" },
          sandbox: { auth: "az", subscriptions: [SUB_A], allowWrites: true },
          ci: { auth: "token", subscriptions: [SUB_A, "00000000-0000-0000-0000-000000000021"], allowWrites: false },
        },
      }),
    );
    const result = await run(["list"]);
    expect(result.defaultProfile).toBe("work");
    expect(result.count).toBe("3 profiles");
    expect(result.profiles).toEqual([
      { name: "work", auth: "az", tenant: "contoso.example.com", scope: "mg:contoso-root", writes: "ENABLED (Azure decides)", description: "Daily analyst profile" },
      { name: "sandbox", auth: "az", tenant: "", scope: "1 subscriptions", writes: "ENABLED, named writes limited to 1 subscription", description: "" },
      { name: "ci", auth: "token", tenant: "", scope: "2 subscriptions", writes: "disabled (allowWrites: false)", description: "" },
    ]);

    process.env.AZ_AXI_READ_ONLY = "1";
    const forced = (await run(["list"])).profiles as Array<{ writes: string }>;
    expect(forced.map((row) => row.writes)).toEqual(Array(3).fill("disabled (AZ_AXI_READ_ONLY)"));
  });

  it("rejects invalid profile types before listing profiles", async () => {
    const id = "00000000-0000-0000-0000-000000000020";
    writeFileSync(
      path,
      JSON.stringify({
        version: 1, profiles: {
          stringId: { auth: "az", subscriptions: id, allowWrites: true },
          textFlag: { auth: "az", subscriptions: [id], allowWrites: "true" },
        },
      }),
    );
    await expect(run(["list"])).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });

  it("reports the config path and whether it exists", async () => {
    expect(await run(["path"])).toEqual({ path, exists: false });
    await run(["init"]);
    expect(await run(["path"])).toEqual({ path, exists: true });
  });

  it("rejects missing and unknown subcommands and stray arguments", async () => {
    await expect(run([])).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(run(["remove"])).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(run(["list", "extra"])).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(run(["list", "--name", "x"])).rejects.toMatchObject({ code: "UNKNOWN_FLAG" });
  });
});

describe("config list and init in a hosted run", () => {
  const write = (profiles: Record<string, unknown>) => writeFileSync(path, JSON.stringify({ version: 1, profiles }), { mode: 0o600 });

  it("prints the 0.1 write labels", async () => {
    process.env.AZ_AXI_HOSTED = "1";
    write({ plain: { auth: "az" }, off: { auth: "az", allowWrites: false }, on: { auth: "az", allowWrites: true, subscriptions: [SUB_A] }, open: { auth: "az", allowWrites: true } });
    const listed = await run(["list"]) as { profiles: { name: string; writes: string }[] };
    expect(Object.fromEntries(listed.profiles.map((row) => [row.name, row.writes])))
      .toEqual({ plain: "disabled (default)", off: "disabled (default)", on: "ENABLED for 1 subscription", open: "ENABLED (Azure decides)" });
    expect(await run(["init", "--name", "fresh", "--auth", "az"])).toMatchObject({ writes: "disabled (default)" });
  });

  it("refuses a rerun that would drop the last write scope and keep allowWrites: true", async () => {
    process.env.AZ_AXI_HOSTED = "1";
    write({ on: { auth: "az", allowWrites: true, subscriptions: [SUB_A] }, open: { auth: "az", allowWrites: true } });
    const before = read();
    await expect(run(["init", "--name", "on", "--auth", "az"])).rejects.toMatchObject({
      code: "CONFIG_INVALID", message: "profile 'on': this rerun drops the write scope and keeps allowWrites: true",
      suggestions: ["Pass --subscription <id> to keep a write scope", "see README.md#writes"],
    });
    expect(read()).toEqual(before);
    expect(await run(["init", "--name", "on", "--auth", "az", "--subscription", SUB_A])).toMatchObject({ writes: "ENABLED for 1 subscription" });
    expect(await run(["init", "--name", "open", "--auth", "az"])).toMatchObject({ writes: "ENABLED (Azure decides)" });
  });

  it("refuses allowWrites: true with an empty subscriptions list, as 0.1 did", async () => {
    process.env.AZ_AXI_HOSTED = "1";
    write({ on: { auth: "az", allowWrites: true, subscriptions: [] } });
    await expect(run(["list"])).rejects.toMatchObject({ code: "CONFIG_INVALID", message: "profile 'on': has an invalid write configuration" });
    delete process.env.AZ_AXI_HOSTED;
    expect(await run(["list"])).toMatchObject({ profiles: [{ name: "on", writes: "ENABLED, named writes limited to 0 subscriptions" }] });
  });
});
