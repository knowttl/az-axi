import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  configPath,
  loadConfig,
  resolveProfile,
  validateProfile,
  writeStatus,
  type ConfigFile,
} from "../src/lib/config.js";

const SUB_A = "00000000-0000-0000-0000-000000000020";
const SUB_B = "00000000-0000-0000-0000-000000000021";
const TENANT = "00000000-0000-0000-0000-000000000001";

let dir: string;
const ENV_KEYS = ["AZ_AXI_CONFIG", "AZ_AXI_PROFILE", "AZ_AXI_TENANT", "AZ_AXI_SUBSCRIPTION", "AZ_AXI_SUBSCRIPTIONS", "AZ_AXI_READ_ONLY", "AZ_AXI_WRITE_LOG", "AZ_AXI_SHOW_SECRETS", "AZ_AXI_HOSTED", "HOME", "USERPROFILE", "XDG_CONFIG_HOME", "APPDATA", "AZ_AXI_TENANT_ID"];
let saved: Record<string, string | undefined>;

function writeConfig(config: unknown, name = "config.json"): string {
  const path = join(dir, name);
  writeFileSync(path, typeof config === "string" ? config : JSON.stringify(config));
  return path;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "az-axi-config-"));
  saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) delete process.env[key];
  process.env.HOME = dir;
  process.env.USERPROFILE = dir;
  vi.spyOn(process, "cwd").mockReturnValue(dir);
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  rmSync(dir, { recursive: true, force: true });
});

const WORK: ConfigFile = {
  defaultProfile: "work",
  version: 1, profiles: {
    work: { auth: "az", tenantId: TENANT, managementGroup: "contoso-root", subscriptions: [] },
    sandbox: { auth: "az", subscriptions: [SUB_A], allowWrites: true },
    ci: { auth: "token", tokenEnv: { arm: "CI_ARM" } },
  },
};

describe("configPath", () => {
  it("resolves --config, then $AZ_AXI_CONFIG, then the platform config, ignoring cwd", () => {
    const explicit = join(dir, "explicit.json");
    const fromEnv = join(dir, "env.json");
    process.env.AZ_AXI_CONFIG = fromEnv;
    expect(configPath(explicit)).toBe(explicit);
    expect(configPath()).toBe(fromEnv);

    delete process.env.AZ_AXI_CONFIG;
    const expected = join(dir, process.platform === "win32" ? "AppData/Roaming" : ".config", "az-axi", "config.json");
    expect(configPath()).toBe(expected);

    writeConfig({ version: 1, profiles: {} }, "az-axi.config.json");
    expect(configPath()).toBe(expected);
  });
});

describe("loadConfig", () => {
  it("returns no config when the file is absent", () => {
    expect(loadConfig(join(dir, "missing.json")).config).toBeUndefined();
  });

  it("rejects invalid JSON and a missing profiles object", () => {
    expect(() => loadConfig(writeConfig("{nope"))).toThrowError(expect.objectContaining({ code: "CONFIG_INVALID" }));
    expect(() => loadConfig(writeConfig({ defaultProfile: "x" }))).toThrowError(
      expect.objectContaining({ code: "CONFIG_INVALID" }),
    );
  });
});

describe("resolveProfile", () => {
  it("falls back to an implicit az profile when there is no config", () => {
    const profile = resolveProfile({ config: join(dir, "missing.json") });
    expect(profile).toMatchObject({ name: "az", auth: "az", source: "implicit" });
    expect(profile.writeSubscriptions).toBeUndefined();
    expect(writeStatus(profile).label).toBe("ENABLED (Azure decides)");
  });

  it("applies --tenant and $AZ_AXI_TENANT to the implicit profile", () => {
    const config = join(dir, "missing.json");
    expect(resolveProfile({ config, tenant: "t-flag" }).tenant).toBe("t-flag");
    process.env.AZ_AXI_TENANT = "t-env";
    expect(resolveProfile({ config }).tenant).toBe("t-env");
    expect(resolveProfile({ config, tenant: "t-flag" }).tenant).toBe("t-flag");
  });

  it("prefers --profile, then $AZ_AXI_PROFILE, then defaultProfile", () => {
    const config = writeConfig(WORK);
    expect(resolveProfile({ config }).name).toBe("work");
    process.env.AZ_AXI_PROFILE = "ci";
    expect(resolveProfile({ config }).name).toBe("ci");
    expect(resolveProfile({ config, profile: "sandbox" })).toMatchObject({ name: "sandbox", source: "flag" });
  });

  it("uses the only profile when there is no default and demands a choice among several", () => {
    expect(resolveProfile({ config: writeConfig({ version: 1, profiles: { solo: { auth: "az" } } }) }).name).toBe("solo");
    expect(() => resolveProfile({ config: writeConfig({ version: 1, profiles: WORK.profiles }) })).toThrowError(
      expect.objectContaining({ code: "PROFILE_AMBIGUOUS" }),
    );
  });

  it("rejects an unknown profile and a dangling defaultProfile", () => {
    const config = writeConfig(WORK);
    expect(() => resolveProfile({ config, profile: "nope" })).toThrowError(/not found/);
    expect(() => resolveProfile({ config: writeConfig({ defaultProfile: "gone", version: 1, profiles: { a: { auth: "az" } } }) })).toThrowError(
      /defaultProfile 'gone'/,
    );
  });

  it("lets flags, then env, override the read scope", () => {
    const config = writeConfig(WORK);
    process.env.AZ_AXI_SUBSCRIPTION = `${SUB_A},${SUB_B}`;
    process.env.AZ_AXI_TENANT = "t-env";
    expect(resolveProfile({ config })).toMatchObject({ subscriptions: [SUB_A, SUB_B], tenant: "t-env" });
    expect(resolveProfile({ config, subscriptions: [SUB_B], tenant: "t-flag", managementGroup: "mg2" })).toMatchObject({
      subscriptions: [SUB_B],
      tenant: "t-flag",
      managementGroup: "mg2",
    });
  });

  it("never widens the writable subscriptions through a flag or env override", () => {
    const config = writeConfig(WORK);
    process.env.AZ_AXI_SUBSCRIPTION = SUB_B;
    const viaEnv = resolveProfile({ config, profile: "sandbox" });
    expect(viaEnv.subscriptions).toEqual([SUB_A]);
    expect(viaEnv.writeSubscriptions).toEqual([SUB_A]);
    const viaFlag = resolveProfile({ config, profile: "sandbox", subscriptions: [SUB_B] });
    expect(viaFlag.writeSubscriptions).toEqual([SUB_A]);
  });
});

describe("allowWrites rules", () => {
  it("accepts allowWrites: true without a scope list, and empty or false lists as restrictions", () => {
    for (const profile of [
      { auth: "az" as const, allowWrites: true },
      { auth: "az" as const, allowWrites: true, subscriptions: [] as string[] },
      { auth: "az" as const, allowWrites: true, writeManagementGroups: [] as string[] },
      { auth: "az" as const, allowWrites: true, writeTenant: false },
      { auth: "az" as const, allowWrites: false },
    ]) {
      expect(() => resolveProfile({ config: writeConfig({ version: 1, profiles: { p: profile } }) })).not.toThrow();
    }
  });

  it("rejects an invalid write configuration without naming the field", () => {
    for (const profile of [
      { auth: "az" as const, allowWrites: "true" as unknown as boolean },
      { auth: "az" as const, allowWrites: true, writeManagementGroups: ["bad/name"] },
      { auth: "az" as const, allowWrites: true, writeTenant: "true" as unknown as boolean },
    ]) {
      let error: { code?: string; message?: string; suggestions?: string[] } | undefined;
      try {
        resolveProfile({ config: writeConfig({ version: 1, profiles: { bad: profile } }) });
      } catch (err) {
        error = err as typeof error;
      }
      const text = [error?.message, ...(error?.suggestions ?? [])].join("\n");
      expect(error?.code).toBe("CONFIG_INVALID");
      expect(text).toContain("invalid write configuration");
      expect(text).toContain("README.md#writes");
      expect(text).not.toMatch(/allowWrites|config file|Edit the profile/i);
    }
  });

  it("rejects bad auth and bad subscriptions", () => {
    expect(() => validateProfile("p", { auth: "pat" as unknown as "az" })).toThrowError(/auth/);
    expect(() => validateProfile("p", { auth: "az", subscriptions: "x" as unknown as string[] })).toThrowError(/subscriptions/);
  });

  it("defaults to enabled, names the lists that limit named writes, and reports allowWrites: false", () => {
    expect(writeStatus({})).toEqual({ enabled: true, label: "ENABLED (Azure decides)" });
    expect(writeStatus({ allowWrites: true })).toEqual({ enabled: true, label: "ENABLED (Azure decides)" });
    expect(writeStatus({ allowWrites: false, writeSubscriptions: [SUB_A] })).toEqual({ enabled: false, label: "disabled (allowWrites: false)" });
    expect(writeStatus({ writeSubscriptions: [SUB_A] }).label).toBe("ENABLED, named writes limited to 1 subscription");
    expect(writeStatus({ writeSubscriptions: [] }).label).toBe("ENABLED, named writes limited to 0 subscriptions");
    expect(writeStatus({ writeSubscriptions: [SUB_A, SUB_B], writeManagementGroups: ["mg-demo"], writeTenant: false }).label)
      .toBe("ENABLED, named writes limited to 2 subscriptions, 1 management group, no tenant scope");
  });

  it("keeps the 0.1 labels for a hosted profile", () => {
    expect(writeStatus({ hosted: true })).toEqual({ enabled: false, label: "disabled (default)" });
    expect(writeStatus({ hosted: true, allowWrites: true, writeSubscriptions: [SUB_A], writeTenant: true }).label).toBe("ENABLED for 1 subscription, the tenant");
  });

  it("accepts a write profile scoped only to management groups or the tenant", () => {
    for (const extra of [{ writeManagementGroups: ["mg-demo"] }, { writeTenant: true }]) {
      expect(() => validateProfile("p", { auth: "az", allowWrites: true, ...extra })).not.toThrow();
    }
  });

  it.each(["1", "true", "TRUE"])("$AZ_AXI_READ_ONLY=%s forces read-only over a write-enabled profile", (value) => {
    process.env.AZ_AXI_READ_ONLY = value;
    expect(writeStatus({ allowWrites: true, writeSubscriptions: [SUB_A] })).toEqual({ enabled: false, label: "disabled (AZ_AXI_READ_ONLY)" });
  });

  it.each(["0", "false", "FALSE"])("$AZ_AXI_READ_ONLY=%j does not force read-only", (value) => {
    process.env.AZ_AXI_READ_ONLY = value;
    expect(writeStatus({ allowWrites: true, writeSubscriptions: [SUB_A] }).enabled).toBe(true);
  });
});

describe("hosted by Artium", () => {
  const artium = () => writeConfig({ version: 1, defaultProfile: "artium", profiles: { artium: { auth: "token", allowWrites: true, subscriptions: [SUB_A] } } });

  it("marks the selected profile hosted only when AZ_AXI_HOSTED is set", () => {
    process.env.AZ_AXI_HOSTED = "1";
    expect(resolveProfile({ config: artium() }).hosted).toBe(true);
    expect(resolveProfile({ config: writeConfig({ version: 1, profiles: { work: { auth: "az" } } }) }).hosted).toBe(true);
  });

  it("leaves a profile named artium unmarked without AZ_AXI_HOSTED, whatever else Artium used to set", () => {
    process.env.AZ_AXI_READ_ONLY = "false";
    process.env.AZ_AXI_WRITE_LOG = join(dir, "writes.log");
    expect(resolveProfile({ config: artium() }).hosted).toBeUndefined();
    process.env.AZ_AXI_HOSTED = "0";
    expect(resolveProfile({ config: artium() }).hosted).toBeUndefined();
    process.env.AZ_AXI_HOSTED = "yes";
    expect(() => resolveProfile({ config: artium() })).toThrowError(expect.objectContaining({ code: "CONFIG_INVALID" }));
  });

  it("marks environment and implicit profiles hosted too", () => {
    process.env.AZ_AXI_HOSTED = "1";
    const implicit = resolveProfile({ config: join(dir, "missing.json") });
    expect(implicit).toMatchObject({ source: "implicit", hosted: true });
    process.env.AZ_AXI_TENANT_ID = TENANT;
    const environment = resolveProfile({ config: join(dir, "missing.json") });
    expect(environment).toMatchObject({ source: "env", hosted: true });
    delete process.env.AZ_AXI_TENANT_ID;
    for (const profile of [implicit, environment]) expect(writeStatus(profile)).toEqual({ enabled: false, label: "disabled (default)" });
  });

  it("labels a hosted profile with partial scopes as 0.1 did", () => {
    expect(writeStatus({ hosted: true, allowWrites: false })).toEqual({ enabled: false, label: "disabled (default)" });
    expect(writeStatus({ hosted: true, allowWrites: true, writeSubscriptions: [], writeManagementGroups: [] }))
      .toEqual({ enabled: false, label: "disabled (invalid configuration)" });
  });

  const hostedWrites = (settings: Record<string, unknown>) =>
    writeConfig({ version: 1, defaultProfile: "artium", profiles: { artium: { auth: "token", allowWrites: true, ...settings } } });

  it("accepts a hosted profile that allows writes and sets no write scope", () => {
    process.env.AZ_AXI_HOSTED = "1";
    for (const settings of [{}, { managementGroup: "mg-demo" }]) {
      const profile = resolveProfile({ config: hostedWrites(settings) });
      expect(profile.writeSubscriptions).toBeUndefined();
      expect(writeStatus(profile)).toEqual({ enabled: true, label: "ENABLED (Azure decides)" });
    }
  });

  it("does not take a --subscription flag for a write scope, or let it replace one", () => {
    process.env.AZ_AXI_HOSTED = "1";
    const open = resolveProfile({ config: hostedWrites({}), subscriptions: [SUB_A] });
    expect(open.subscriptions).toEqual([SUB_A]);
    expect(writeStatus(open).label).toBe("ENABLED (Azure decides)");
    expect(writeStatus(resolveProfile({ config: hostedWrites({ subscriptions: [SUB_B] }), subscriptions: [SUB_A] })).label).toBe("ENABLED for 1 subscription");
    expect(() => resolveProfile({ config: hostedWrites({ subscriptions: [] }), subscriptions: [SUB_A] })).toThrowError(expect.objectContaining({ code: "CONFIG_INVALID" }));
  });

  it.each([
    { subscriptions: [] }, { writeManagementGroups: [] }, { writeTenant: false }, { subscriptions: [], writeManagementGroups: [], writeTenant: false },
    { subscriptions: null }, { writeManagementGroups: null }, { writeTenant: null }, { subscriptions: "x" }, { subscriptions: [null] }, { writeTenant: "true" },
    { subscriptions: [SUB_A], writeTenant: null }, { subscriptions: [SUB_A], writeManagementGroups: null }, { subscriptions: null, writeManagementGroups: ["mg-demo"] },
    { writeSubscriptions: [SUB_A] }, { Subscriptions: [SUB_A] },
  ])("refuses a hosted profile that allows writes with %j instead of reading it as absent", (settings) => {
    process.env.AZ_AXI_HOSTED = "1";
    expect(() => resolveProfile({ config: hostedWrites(settings) })).toThrowError(expect.objectContaining({ code: "CONFIG_INVALID" }));
  });
});

describe("showSecrets", () => {
  it("reads the profile field and rejects a value that is not a boolean", () => {
    const config = writeConfig({ version: 1, profiles: { p: { auth: "az", showSecrets: true } } });
    expect(resolveProfile({ config }).showSecrets).toBe(true);
    expect(() => validateProfile("p", { auth: "az", showSecrets: "yes" as unknown as boolean })).toThrowError(
      expect.objectContaining({ code: "CONFIG_INVALID" }),
    );
  });

  it("reads $AZ_AXI_SHOW_SECRETS for environment and implicit profiles only", () => {
    process.env.AZ_AXI_SHOW_SECRETS = "1";
    expect(resolveProfile({ config: join(dir, "missing.json") }).showSecrets).toBe(true);
    process.env.AZ_AXI_TENANT_ID = TENANT;
    expect(resolveProfile({ config: join(dir, "missing.json") })).toMatchObject({ source: "env", showSecrets: true });
    delete process.env.AZ_AXI_TENANT_ID;
    const config = writeConfig({ version: 1, profiles: { p: { auth: "az" } } });
    expect(resolveProfile({ config }).showSecrets).toBeUndefined();
    process.env.AZ_AXI_SHOW_SECRETS = "maybe";
    expect(() => resolveProfile({ config: join(dir, "missing.json") })).toThrowError(expect.objectContaining({ code: "CONFIG_INVALID" }));
  });

});

describe("environment profile writes", () => {
  it("limits named writes to $AZ_AXI_SUBSCRIPTIONS", () => {
    process.env.AZ_AXI_TENANT_ID = TENANT;
    process.env.AZ_AXI_SUBSCRIPTIONS = `${SUB_A},${SUB_B}`;
    const profile = resolveProfile({ config: join(dir, "missing.json"), subscriptions: [SUB_B] });
    expect(profile.writeSubscriptions).toEqual([SUB_A, SUB_B]);
    delete process.env.AZ_AXI_SUBSCRIPTIONS;
    expect(resolveProfile({ config: join(dir, "missing.json") }).writeSubscriptions).toBeUndefined();
  });
});
