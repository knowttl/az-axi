// Gate order (PLAN.md Section 6.13.2). The dry-run and execute flows that run
// after the gates pass are covered in test/dryRun.test.ts.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertCredentialAllowed, assertHostedResource, assertPassthroughWriteAllowed, enforceGates, subscriptionOfPath, targetResourceName } from "../src/lib/gates.js";
import type { ResolvedProfile } from "../src/lib/config.js";
import type { Resource } from "../src/lib/config.js";

const SUB = "00000000-0000-0000-0000-000000000021";
const OTHER_SUB = "00000000-0000-0000-0000-000000000022";
const SUB_PATH = `/subscriptions/${SUB}`;
const RG = `${SUB_PATH}/resourceGroups/rg-demo`;
const STORAGE = `${RG}/providers/Microsoft.Storage/storageAccounts/stdemo`;
const VM = `${RG}/providers/Microsoft.Compute/virtualMachines/vm1`;

function profile(overrides: Partial<ResolvedProfile> = {}): ResolvedProfile {
  return { name: "test", source: "implicit", auth: "token", ...overrides };
}

function writer(overrides: Partial<ResolvedProfile> = {}): ResolvedProfile {
  return profile({ allowWrites: true, subscriptions: [SUB], writeSubscriptions: [SUB], ...overrides });
}

function request(resource: Resource, method: string, path: string) {
  return { resource, method, path };
}

const READ_ONLY_ENV = "AZ_AXI_READ_ONLY";
let savedEnv: string | undefined;

beforeEach(() => {
  savedEnv = process.env[READ_ONLY_ENV];
  delete process.env[READ_ONLY_ENV];
});

afterEach(() => {
  if (savedEnv === undefined) delete process.env[READ_ONLY_ENV];
  else process.env[READ_ONLY_ENV] = savedEnv;
});

describe("gate 1: AZ_AXI_READ_ONLY=1", () => {
  it("blocks even a write-enabled profile with WRITES_DISABLED", () => {
    process.env[READ_ONLY_ENV] = "1";
    try {
      enforceGates(writer(), request("arm", "PATCH", RG), "write", { execute: true });
    } catch (err) {
      expect(err).toMatchObject({
        code: "WRITES_DISABLED",
        message: "blocked: AZ_AXI_READ_ONLY=1 forces read-only mode (PATCH request)",
        suggestions: ["Writes are forced read-only by the environment", "A human can find the details in README.md#writes"],
      });
      return;
    }
    throw new Error("expected WRITES_DISABLED");
  });

  it("beats the subscription gate", () => {
    process.env[READ_ONLY_ENV] = "1";
    expect(() =>
      enforceGates(writer(), request("arm", "DELETE", `/subscriptions/${OTHER_SUB}/resourceGroups/rg-x`), "destructive"),
    ).toThrowError(expect.objectContaining({ code: "WRITES_DISABLED" }));
  });
});

describe("gate 2: profile allowWrites", () => {
  it("lets a profile without a write setting reach the dry run and execution", () => {
    expect(enforceGates(profile(), request("arm", "PATCH", RG), "write")).toBe(false);
    expect(enforceGates(profile(), request("arm", "PATCH", `/subscriptions/${OTHER_SUB}/resourceGroups/rg-x`), "write", { execute: true })).toBe(true);
    expect(enforceGates(profile({ allowWrites: true }), request("arm", "PUT", "/providers/Microsoft.Management/managementGroups/mg-demo"), "write", { execute: true })).toBe(true);
  });

  it("blocks every write and destructive request on a profile with allowWrites: false", () => {
    for (const [method, path, cls] of [
      ["PUT", STORAGE, "write"],
      ["PATCH", RG, "write"],
      ["POST", `${RG}/providers/Microsoft.Compute/virtualMachines/vm1/start`, "write"],
      ["DELETE", STORAGE, "destructive"],
    ] as const) {
      let error: Error & { code?: string; suggestions?: string[] };
      try {
        enforceGates(profile({ allowWrites: false }), request("arm", method, path), cls);
      } catch (err) {
        error = err as typeof error;
      }
      expect(error!.code).toBe("WRITES_DISABLED");
      expect(error!.message).toBe(`blocked: writes are disabled for profile 'test' (${method} request)`);
      expect(error!.suggestions).toEqual(["The profile sets allowWrites: false", "A human can find the details in README.md#writes"]);
    }
  });

  it("beats the subscription gate", () => {
    expect(() =>
      enforceGates(writer({ allowWrites: false }), request("arm", "DELETE", `/subscriptions/${OTHER_SUB}/resourceGroups/rg-x`), "destructive"),
    ).toThrowError(expect.objectContaining({ code: "WRITES_DISABLED" }));
  });
});

describe("gate 3: subscription scope", () => {
  it("lets an in-scope write through to the dry run when --execute is absent", () => {
    expect(() => enforceGates(writer(), request("arm", "PATCH", RG), "write")).not.toThrow();
  });

  it("compares subscription IDs case-insensitively", () => {
    expect(() =>
      enforceGates(writer(), request("arm", "PATCH", `/subscriptions/${SUB.toUpperCase()}/resourceGroups/rg-demo`), "write"),
    ).not.toThrow();
  });

  it("blocks an out-of-scope subscription with SUBSCRIPTION_NOT_WRITABLE", () => {
    expect(() =>
      enforceGates(writer(), request("arm", "PATCH", `/subscriptions/${OTHER_SUB}/resourceGroups/rg-x`), "write"),
    ).toThrowError(expect.objectContaining({ code: "SUBSCRIPTION_NOT_WRITABLE" }));
  });

  it("lets Azure decide management-group and tenant paths when the profile names no list for them", () => {
    for (const path of [
      "/providers/Microsoft.Management/managementGroups/mg-demo",
      "/providers/Microsoft.Authorization/elevateAccess",
    ]) {
      expect(enforceGates(writer(), request("arm", "PUT", path), "write", { execute: true })).toBe(true);
    }
  });

  it("refuses every subscription when the profile names an empty subscriptions list", () => {
    expect(() => enforceGates(profile({ writeSubscriptions: [] }), request("arm", "PATCH", RG), "write")).toThrowError(
      expect.objectContaining({ code: "SUBSCRIPTION_NOT_WRITABLE" }),
    );
  });

  it("allows a management group named in writeManagementGroups, and only that one", () => {
    const groups = writer({ writeManagementGroups: ["MG-Demo"] });
    expect(enforceGates(groups, request("arm", "PUT", "/providers/Microsoft.Management/managementGroups/mg-demo/providers/Microsoft.Authorization/policyAssignments/a"), "write", { execute: true })).toBe(true);
    expect(() => enforceGates(groups, request("arm", "PUT", "/providers/Microsoft.Management/managementGroups/mg-other"), "write")).toThrowError(
      expect.objectContaining({ code: "SUBSCRIPTION_NOT_WRITABLE", message: expect.stringContaining("management group 'mg-other'") }),
    );
    expect(enforceGates(groups, request("arm", "PUT", "/providers/Microsoft.Authorization/elevateAccess"), "write", { execute: true })).toBe(true);
  });

  it("refuses tenant-level paths only with writeTenant: false", () => {
    const tenant = writer({ writeTenant: false });
    expect(() => enforceGates(tenant, request("arm", "PUT", "/providers/Microsoft.Authorization/roleDefinitions/r1"), "write")).toThrowError(
      expect.objectContaining({ code: "SUBSCRIPTION_NOT_WRITABLE", message: expect.stringContaining("tenant-scope") }),
    );
    expect(enforceGates(tenant, request("arm", "PUT", "/providers/Microsoft.Management/managementGroups/mg-demo"), "write", { execute: true })).toBe(true);
    expect(enforceGates(writer({ writeTenant: true }), request("arm", "PUT", "/providers/Microsoft.Authorization/roleDefinitions/r1"), "write", { execute: true })).toBe(true);
  });

  it("still applies the read-only override and allowWrites: false to wider scopes", () => {
    const groups = profile({ allowWrites: false, writeManagementGroups: ["mg-demo"], writeTenant: true });
    expect(() => enforceGates(groups, request("arm", "PUT", "/providers/Microsoft.Management/managementGroups/mg-demo"), "write")).toThrowError(
      expect.objectContaining({ code: "WRITES_DISABLED" }),
    );
    process.env[READ_ONLY_ENV] = "1";
    expect(() => enforceGates(writer({ writeTenant: true }), request("arm", "PUT", "/providers/Microsoft.Authorization/roleDefinitions/r1"), "write")).toThrowError(
      expect.objectContaining({ code: "WRITES_DISABLED" }),
    );
  });

  it("reads an encoded subscription segment as the subscription it names", () => {
    const tenant = writer({ writeTenant: true });
    for (const path of [`/%73ubscriptions/${OTHER_SUB}/resourceGroups/rg-x`, `/SUBSCRIPTIONS/${OTHER_SUB}/resourceGroups/rg-x`]) {
      expect(() => enforceGates(tenant, request("arm", "PATCH", path), "write", { execute: true })).toThrowError(
        expect.objectContaining({ code: "SUBSCRIPTION_NOT_WRITABLE", message: expect.stringContaining(OTHER_SUB) }),
      );
    }
    const groups = writer({ writeManagementGroups: ["mg-demo"] });
    expect(() => enforceGates(groups, request("arm", "PUT", "/providers/Microsoft.Management/%6danagementGroups/mg-other"), "write")).toThrowError(
      expect.objectContaining({ code: "SUBSCRIPTION_NOT_WRITABLE", message: expect.stringContaining("mg-other") }),
    );
  });

  it.each([
    `//subscriptions/${OTHER_SUB}/resourceGroups/rg-x`,
    `/subscriptions/${SUB}/../${OTHER_SUB}/resourceGroups/rg-x`,
    `/subscriptions/${SUB}/%2e%2e/${OTHER_SUB}/resourceGroups/rg-x`,
    `/subscriptions/${SUB}/resourceGroups/rg-demo/./x`,
    `/subscriptions/${SUB}//resourceGroups/rg-demo`,
    `/subscriptions/${SUB}/resourceGroups/rg%2fdemo`,
    `/subscriptions/${SUB}/resourceGroups/rg%252e%252e`,
    "/providers/Microsoft.Management/managementGroups/mg-demo/../mg-other",
    `https://management.azure.com\\subscriptions\\${OTHER_SUB}/resourceGroups/rg-x`,
    "https://management.azure.com\\providers\\Microsoft.Management\\managementGroups\\mg-other",
    "/providers/Microsoft.Management/managementGroups/mg-demo/%2E%2E/mg-other",
  ])("refuses the ambiguous scope %s before any other gate decides", (path) => {
    const wide = writer({ writeManagementGroups: ["mg-demo"], writeTenant: true });
    expect(() => enforceGates(wide, request("arm", "PATCH", path), "write", { execute: true })).toThrowError(
      expect.objectContaining({ code: "VALIDATION_ERROR" }),
    );
  });

  it("beats the confirm gate", () => {
    expect(() =>
      enforceGates(
        writer(),
        request("arm", "DELETE", `/subscriptions/${OTHER_SUB}/resourceGroups/rg-x`),
        "destructive",
        { execute: true },
      ),
    ).toThrowError(expect.objectContaining({ code: "SUBSCRIPTION_NOT_WRITABLE" }));
  });

  it("reads the subscription from the config-file list, never an overridden scope", () => {
    const overridden = writer({ subscriptions: [OTHER_SUB] });
    expect(overridden.writeSubscriptions).toEqual([SUB]);
    expect(() => enforceGates(overridden, request("arm", "PATCH", RG), "write")).not.toThrow();
    expect(() =>
      enforceGates(overridden, request("arm", "PATCH", `/subscriptions/${OTHER_SUB}/resourceGroups/rg-x`), "write"),
    ).toThrowError(expect.objectContaining({ code: "SUBSCRIPTION_NOT_WRITABLE" }));
  });
});

describe("gate 5: destructive confirm", () => {
  it("returns the dry run for destructive requests without --execute, confirm or not", () => {
    expect(() => enforceGates(writer(), request("arm", "DELETE", STORAGE), "destructive")).not.toThrow();
    expect(() =>
      enforceGates(writer(), request("arm", "DELETE", STORAGE), "destructive", { confirm: "wrong" }),
    ).not.toThrow();
  });

  it("requires --confirm with the target name once --execute is given", () => {
    expect(() => enforceGates(writer(), request("arm", "DELETE", STORAGE), "destructive", { execute: true })).toThrowError(
      expect.objectContaining({ code: "CONFIRM_REQUIRED" }),
    );
  });

  it("rejects a mismatched --confirm", () => {
    expect(() =>
      enforceGates(writer(), request("arm", "DELETE", STORAGE), "destructive", { execute: true, confirm: "stdemo-x" }),
    ).toThrowError(expect.objectContaining({ code: "CONFIRM_MISMATCH" }));
  });

  it("matches --confirm case-sensitively against the final name segment", () => {
    expect(() =>
      enforceGates(writer(), request("arm", "DELETE", STORAGE), "destructive", { execute: true, confirm: "STDEMO" }),
    ).toThrowError(expect.objectContaining({ code: "CONFIRM_MISMATCH" }));
  });

  it("asks for the resource name, not the action, on destructive POST actions", () => {
    expect(() =>
      enforceGates(writer(), request("arm", "POST", `${VM}/restart`), "destructive", { execute: true }),
    ).toThrowError(
      expect.objectContaining({ code: "CONFIRM_REQUIRED", message: expect.stringContaining("needs --confirm 'vm1'") }),
    );
    expect(() =>
      enforceGates(writer(), request("arm", "POST", `${VM}/restart`), "destructive", {
        execute: true,
        confirm: "restart",
      }),
    ).toThrowError(expect.objectContaining({ code: "CONFIRM_MISMATCH" }));
  });

  it("skips the confirm gate for plain writes", () => {
    expect(enforceGates(writer(), request("arm", "PATCH", RG), "write", { execute: true })).toBe(true);
  });
});

describe("gate 6: execution permission", () => {
  it("permits execution only when every gate passes with --execute", () => {
    for (const options of [{ execute: true }, { execute: true, confirm: "stdemo" }]) {
      const path = options.confirm ? STORAGE : RG;
      const cls = options.confirm ? "destructive" : "write";
      expect(enforceGates(writer(), request("arm", options.confirm ? "DELETE" : "PATCH", path), cls, options)).toBe(true);
      expect(enforceGates(writer(), request("arm", options.confirm ? "DELETE" : "PATCH", path), cls)).toBe(false);
    }
  });
});

describe("read and query requests pass through untouched", () => {
  it("never throws for read or query, whatever the profile or options", () => {
    for (const cls of ["read", "query"] as const) {
      expect(() =>
        enforceGates(profile(), request("arm", "GET", "/subscriptions"), cls, { execute: true }),
      ).not.toThrow();
    }
  });
});

describe("gate hints", () => {
  it("point gates 1-3 to the write documentation", () => {
    const errors: unknown[] = [];
    const capture = (fn: () => void) => {
      try {
        fn();
      } catch (err) {
        errors.push(err);
      }
    };
    process.env[READ_ONLY_ENV] = "1";
    capture(() => enforceGates(writer(), request("arm", "PATCH", RG), "write"));
    delete process.env[READ_ONLY_ENV];
    capture(() => enforceGates(profile({ allowWrites: false }), request("arm", "PATCH", RG), "write"));
    capture(() => enforceGates(writer(), request("arm", "PATCH", `/subscriptions/${OTHER_SUB}/x`), "write"));
    capture(() => enforceGates(writer({ writeManagementGroups: [] }), request("arm", "PUT", "/providers/Microsoft.Management/managementGroups/x"), "write"));
    expect(errors).toHaveLength(4);
    for (const err of errors) {
      const text = [String((err as Error).message), ...((err as { suggestions?: string[] }).suggestions ?? [])].join("\n");
      expect(text).toContain("README.md#writes");
    }
  });
});

describe("api passthrough writes follow the same setting", () => {
  it.each(["arm", "graph", "logs"] as const)("sends %s writes without a setting and refuses them with allowWrites: false", (resource) => {
    expect(() => assertPassthroughWriteAllowed(profile(), request(resource, "PATCH", "/x"))).not.toThrow();
    expect(() => assertPassthroughWriteAllowed(profile({ allowWrites: false }), request(resource, "PATCH", "/x"))).toThrowError(
      expect.objectContaining({ code: "WRITES_DISABLED" }),
    );
    process.env[READ_ONLY_ENV] = "1";
    expect(() => assertPassthroughWriteAllowed(writer(), request(resource, "PATCH", "/x"))).toThrowError(
      expect.objectContaining({ code: "WRITES_DISABLED" }),
    );
  });
});

const listKeys = request("arm", "POST", `${STORAGE}/listKeys`);

describe("credential requests", () => {
  it("refuses a request that returns a secret before sending, unless the profile shows secrets", () => {
    let error: (Error & { code?: string; suggestions?: string[] }) | undefined;
    try {
      assertCredentialAllowed(profile(), listKeys, { cls: "read", credential: "returns" });
    } catch (err) {
      error = err as typeof error;
    }
    expect(error).toMatchObject({ code: "SECRETS_HIDDEN", message: "blocked: POST listkeys returns a secret, and profile 'test' hides secrets" });
    expect(error!.suggestions!.join("\n")).toMatch(/showSecrets: true.*AZ_AXI_SHOW_SECRETS=1/);
    expect(() => assertCredentialAllowed(profile({ showSecrets: false }), listKeys, { cls: "read", credential: "returns" })).toThrowError(
      expect.objectContaining({ code: "SECRETS_HIDDEN" }),
    );
    expect(() => assertCredentialAllowed(profile({ showSecrets: true }), listKeys, { cls: "read", credential: "returns" })).not.toThrow();
  });

  it("treats setting or removing a credential as an ordinary write", () => {
    expect(() => assertCredentialAllowed(profile(), request("graph", "POST", "/v1.0/me/changePassword"), { cls: "write", credential: "sets" })).not.toThrow();
  });
});

describe("hosted by Artium without a setting: the 0.1 rules", () => {
  const hosted = (overrides: Partial<ResolvedProfile> = {}) => profile({ name: "artium", source: "config-default", hosted: true, ...overrides });

  it("refuses named writes without allowWrites: true, with the 0.1 hint", () => {
    expect(() => enforceGates(hosted(), request("arm", "PATCH", RG), "write")).toThrowError(
      expect.objectContaining({ code: "WRITES_DISABLED", suggestions: ["Writes are disabled for this profile", "A human can find the details in README.md#writes"] }),
    );
  });

  it("needs the subscription of a named write spelled without percent-encoding", () => {
    const encoded = `/subscriptions/%30${SUB.slice(1)}/resourceGroups/rg-demo`;
    const writes = { allowWrites: true, writeSubscriptions: [SUB] };
    expect(() => enforceGates(hosted(writes), request("arm", "PATCH", encoded), "write", { execute: true })).toThrowError(
      expect.objectContaining({ code: "SUBSCRIPTION_NOT_WRITABLE" }),
    );
    expect(enforceGates({ ...hosted(writes), hosted: undefined }, request("arm", "PATCH", encoded), "write", { execute: true })).toBe(true);
  });

  it("limits named writes to the scopes the profile names, where a missing list names nothing", () => {
    const writes = hosted({ allowWrites: true, writeSubscriptions: [SUB] });
    expect(enforceGates(writes, request("arm", "PATCH", RG), "write", { execute: true })).toBe(true);
    for (const path of [`/subscriptions/${OTHER_SUB}/resourceGroups/rg-x`, "/providers/Microsoft.Management/managementGroups/mg-demo", "/providers/Microsoft.Authorization/elevateAccess"]) {
      expect(() => enforceGates(writes, request("arm", "PUT", path), "write")).toThrowError(
        expect.objectContaining({ code: "SUBSCRIPTION_NOT_WRITABLE" }),
      );
    }
  });

  const TARGETS = { subscription: RG, encoded: `/subscriptions/%30${SUB.slice(1)}/resourceGroups/rg-demo`, managementGroup: "/providers/Microsoft.Management/managementGroups/mg-demo", tenant: "/providers/Microsoft.Authorization/elevateAccess" };
  const allowed = (settings: Partial<ResolvedProfile>) => Object.entries(TARGETS).filter(([, path]) => {
    try { return enforceGates(hosted({ allowWrites: true, ...settings }), request("arm", "PUT", path), "write", { execute: true }); }
    catch (error) { expect(error).toMatchObject({ code: "SUBSCRIPTION_NOT_WRITABLE" }); return false; }
  }).map(([name]) => name);

  it("lets Azure decide the scope of named writes when the profile sets none of the three", () => {
    expect(allowed({})).toEqual(["subscription", "encoded", "managementGroup", "tenant"]);
    expect(allowed({ subscriptions: [OTHER_SUB], managementGroup: "mg-other" })).toEqual(["subscription", "encoded", "managementGroup", "tenant"]);
  });

  it.each<[string, Partial<ResolvedProfile>, string[]]>([
    ["subscriptions", { writeSubscriptions: [SUB] }, ["subscription"]],
    ["other subscriptions", { writeSubscriptions: [OTHER_SUB] }, []],
    ["other subscriptions than the --subscription flag", { writeSubscriptions: [OTHER_SUB], subscriptions: [SUB] }, []],
    ["an empty subscriptions list", { writeSubscriptions: [] }, []],
    ["writeManagementGroups", { writeManagementGroups: ["mg-demo"] }, ["managementGroup"]],
    ["an empty writeManagementGroups list", { writeManagementGroups: [] }, []],
    ["writeTenant: true", { writeTenant: true }, ["tenant"]],
    ["writeTenant: false", { writeTenant: false }, []],
  ])("keeps the 0.1 rule for all three once the profile sets %s", (_name, settings, names) => {
    expect(allowed(settings)).toEqual(names);
  });

  it("refuses an ambiguous path without a write scope too", () => {
    for (const path of [`${RG}/../x`, `${RG}//x`, `${RG}/a%2Fb`, `/subscriptions/%2530${SUB.slice(1)}/resourceGroups/rg-demo`]) {
      expect(() => enforceGates(hosted({ allowWrites: true }), request("arm", "PUT", path), "write")).toThrowError(expect.objectContaining({ code: "VALIDATION_ERROR" }));
    }
  });

  it("sends ARM api writes without allowWrites and never writes to Graph or Log Analytics", () => {
    expect(() => assertPassthroughWriteAllowed(hosted(), request("arm", "PATCH", RG))).not.toThrow();
    expect(() => assertPassthroughWriteAllowed(hosted({ allowWrites: false }), request("arm", "PATCH", RG))).not.toThrow();
    for (const resource of ["graph", "logs"] as const) {
      for (const [method, path] of [["PATCH", "/x"], ["POST", "/v1.0/$batch"], ["DELETE", "/x"]] as const) {
        expect(() => assertHostedResource(hosted({ allowWrites: true }), request(resource, method, path))).toThrowError(
          expect.objectContaining({ code: "READ_ONLY", message: `blocked: ${method} requests to ${resource} are not supported` }),
        );
        expect(() => assertHostedResource({ ...hosted({ allowWrites: true }), hosted: undefined }, request(resource, method, path))).not.toThrow();
      }
      expect(() => assertHostedResource(hosted(), request(resource, "GET", "/x//%2e%2e"))).not.toThrow();
    }
  });

  it("refuses every credential request with the 0.1 error until Artium passes showSecrets", () => {
    const changePassword = request("graph", "POST", "/v1.0/me/changePassword");
    for (const [shape, credential] of [[listKeys, "returns"], [changePassword, "sets"]] as const) {
      expect(() => assertCredentialAllowed(hosted(), shape, { cls: "write", credential })).toThrowError(
        expect.objectContaining({ code: "READ_ONLY", message: expect.stringContaining("creates or returns credentials") }),
      );
    }
    expect(() => assertCredentialAllowed(hosted({ showSecrets: false }), changePassword, { cls: "write", credential: "sets" })).not.toThrow();
    expect(() => assertCredentialAllowed(hosted({ showSecrets: false }), listKeys, { cls: "read", credential: "returns" })).toThrowError(
      expect.objectContaining({ code: "SECRETS_HIDDEN" }),
    );
  });
});

describe("path helpers", () => {
  it("reads the first subscription segment and tolerates query strings", () => {
    expect(subscriptionOfPath(`${SUB_PATH}/resourceGroups/rg-demo`)).toBe(SUB);
    expect(subscriptionOfPath(`/%73ubscriptions/${SUB}`)).toBe(SUB);
    expect(subscriptionOfPath(`${SUB_PATH}?api-version=2022-12-01`)).toBe(SUB);
    expect(subscriptionOfPath("/providers/Microsoft.Management/managementGroups/mg1")).toBeUndefined();
  });

  it("names the confirm target", () => {
    expect(targetResourceName(STORAGE, "DELETE")).toBe("stdemo");
    expect(targetResourceName(`${STORAGE}/`, "DELETE")).toBe("stdemo");
    expect(targetResourceName(`${VM}/restart`, "POST")).toBe("vm1");
    expect(targetResourceName(`${VM}/RESTART`, "POST")).toBe("vm1");
    expect(targetResourceName(`${VM}/start`, "POST")).toBe("start");
    expect(targetResourceName(RG, "PATCH")).toBe("rg-demo");
  });
});
