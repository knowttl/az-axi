#!/usr/bin/env node
// Live smoke test (PLAN.md Section 13.2). Owner-run only, never in CI: it makes real calls
// with whatever `az login` (or the token variables) provides.
// Prints pass, fail or skip per check and writes the same summary to the OS temp directory.
// It never prints or stores response bodies.
//
// Usage: node scripts/live-smoke.ts [--profile <name>] [--bin <path-to-az-axi.js>]
// Writes require --writes --subscription <id> --resource-group <rg> together.
// DELETE additionally requires --delete-storage-account <pre-created-throwaway-name>.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { decode } from "@toon-format/toon";
import { RESOURCE_GROUPS, STORAGE_ACCOUNTS } from "../dist/lib/apiVersions.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

type CliRunner = (args: string[], env?: Record<string, string>) => { status: number | null; stdout: string };
type Check = [string, () => boolean | string];
type WriteOptions = Record<string, string | undefined> & { subscription: string; "resource-group": string };
type SmokeOutput = {
  id?: unknown; tags?: Record<string, string>; status?: unknown; code?: unknown; etag?: unknown;
  profile?: unknown; profiles?: { name?: unknown; writes?: unknown }[];
};
type ApiResult = { exit: number | null; output: SmokeOutput };

function option(argv: string[], name: string) {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 ? argv[index + 1] : undefined;
}

export function writeOptions(argv: string[]) {
  if (!argv.some((arg) => /^--writes(?:=|$)/.test(arg))) return undefined;
  if (argv.filter((arg) => arg === "--writes").length !== 1 || argv.some((arg) => arg.startsWith("--writes="))) {
    throw new Error("Write checks require the explicit --writes flag");
  }
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index]!;
    if (flag === "--writes") continue;
    if (!["--profile", "--bin", "--subscription", "--resource-group", "--delete-storage-account"].includes(flag) ||
        !argv[index + 1] || argv[index + 1]!.startsWith("--")) {
      throw new Error("Write checks accept only --profile, --bin, --writes, --subscription, --resource-group and --delete-storage-account");
    }
    index++;
  }
  const values: Record<string, string | undefined> = {};
  for (const name of ["profile", "bin", "subscription", "resource-group", "delete-storage-account"]) {
    const flag = `--${name}`;
    const count = argv.filter((arg) => arg === flag).length;
    const value = option(argv, name);
    if (count > 1 || argv.some((arg) => arg.startsWith(`${flag}=`)) ||
        (count === 1 && (!value || value.startsWith("--")))) {
      throw new Error(`Write checks require one explicit ${flag} value`);
    }
    values[name] = value;
  }
  if (!values.subscription || !values["resource-group"]) {
    throw new Error("Write checks require --writes --subscription <id> --resource-group <rg> together");
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(values.subscription) ||
      !/^[-\w.()]{1,90}$/.test(values["resource-group"]) || values["resource-group"].endsWith(".")) {
    throw new Error("Write checks require one subscription GUID and one resource-group name");
  }
  if (values["delete-storage-account"] !== undefined && !/^[a-z0-9]{3,24}$/.test(values["delete-storage-account"])) {
    throw new Error("The throwaway storage account name must be 3-24 lowercase letters or digits");
  }
  return values as WriteOptions;
}

// The injected CLI runner lets offline tests exercise the exact owner command sequence.
export function writeChecks(options: WriteOptions | undefined, azAxi: CliRunner): Check[] {
  if (!options) return [];
  const rg = `/subscriptions/${options.subscription}/resourceGroups/${encodeURIComponent(options["resource-group"])}`;
  const account = options["delete-storage-account"];
  let tagPassed = false;
  let etagChecks = 0;
  let ifMatchAvailable = 0;
  let ifMatchExercised = 0;
  const api = (method: string, path: string, version: string, extra: string[] = [], env: Record<string, string> = {}) => {
    const r = azAxi(["api", method, path, "--api-version", version, ...extra], env);
    return { exit: r.status, output: decode(r.stdout) as SmokeOutput };
  };
  const sent = (r: ApiResult) => r.exit === 0 && typeof r.output.status === "number" && r.output.status >= 200 && r.output.status < 300;
  const blocked = (r: ApiResult, code: string) => r.exit === (code === "PRECONDITION_FAILED" ? 1 : 2) && r.output.code === code;
  const sameTags = (a: Record<string, string>, b: Record<string, string>) =>
    Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([key, value]) => b[key] === value);

  function current(path: string, version: string) {
    const r = api("GET", path, version, ["--full"]);
    if (r.exit !== 0 || typeof r.output.id !== "string" || r.output.id.toLowerCase() !== path.toLowerCase()) return undefined;
    const tags = r.output.tags ?? {};
    if (typeof tags !== "object" || Array.isArray(tags) || tags === null ||
        Object.values(tags).some((value) => typeof value !== "string" || value === "***redacted***")) return undefined;
    const etag = typeof r.output.etag === "string" && r.output.etag.trim() && r.output.etag !== "*" ? r.output.etag : undefined;
    return { tags, etag };
  }

  function tagsRoundTrip(path: string, version: string, requireEtag = false) {
    const before = current(path, version);
    if (!before) return false;
    const { tags, etag } = before;
    // PATCH replaces tags. Carry every existing tag forward and always change the test tag.
    const next = { ...tags, "axi-test": tags["axi-test"] === "1" ? "2" : "1" };
    const body = ["--body", JSON.stringify({ tags: next })];
    etagChecks++;
    if (etag) ifMatchAvailable++;
    if (requireEtag && !etag) return "skip";
    if (!blocked(api("PATCH", path, version, body, { AZ_AXI_READ_ONLY: "1" }), "WRITES_DISABLED")) return false;
    if (!sent(api("PATCH", path, version, [...body, ...(etag ? ["--if-match", etag] : [])]))) return false;
    const after = current(path, version);
    if (!after || !sameTags(after.tags, next)) return false;
    if (etag) {
      // The successful PATCH changed the target after the read. Reverting with its old ETag must fail.
      const stale = api("PATCH", path, version, ["--body", JSON.stringify({ tags }), "--if-match", etag]);
      if (!blocked(stale, "PRECONDITION_FAILED")) return false;
      ifMatchExercised++;
    }
    return true;
  }

  return [
    ["writes: resource-group tag passthrough write, read-only block and read-back", () => {
      tagPassed = tagsRoundTrip(rg, RESOURCE_GROUPS) === true;
      return tagPassed;
    }],
    ["writes: destructive throwaway storage account", () => {
      if (!account) return "Destructive step skipped: no --delete-storage-account was passed";
      if (!tagPassed) return false;
      const path = `${rg}/providers/Microsoft.Storage/storageAccounts/${account}`;
      // GET and id comparison inside tagsRoundTrip confirm this exact pre-created target exists.
      const roundTrip = tagsRoundTrip(path, STORAGE_ACCOUNTS, true);
      if (roundTrip === false) return false;
      if (!blocked(api("DELETE", path, STORAGE_ACCOUNTS, [], { AZ_AXI_READ_ONLY: "1" }), "WRITES_DISABLED")) return false;
      if (!sent(api("DELETE", path, STORAGE_ACCOUNTS))) return false;
      return blocked(api("GET", path, STORAGE_ACCOUNTS), "NOT_FOUND");
    }],
    ["writes: If-Match / PRECONDITION_FAILED", () => {
      if (ifMatchAvailable > 0) return ifMatchExercised === ifMatchAvailable;
      return etagChecks === (account ? 2 : 1)
        ? "If-Match path not exercised: target returned no ETag" : false;
    }],
  ];
}

export function checksFor(argv: string[], azAxi: CliRunner): Check[] {
  const writes = writeOptions(argv);
  const doctorWrites = (expected: string, env: Record<string, string> = {}) => {
    const dashboard = azAxi([]);
    if (dashboard.status !== 0) return false;
    const profile = (decode(dashboard.stdout) as SmokeOutput).profile;
    if (typeof profile !== "string") return false;
    const doctor = azAxi(["doctor"], env);
    if (doctor.status !== 0) return false;
    const profiles = (decode(doctor.stdout) as SmokeOutput).profiles;
    if (!Array.isArray(profiles)) return false;
    const row = profiles.find((row) => row.name === profile);
    return typeof row?.writes === "string" && row.writes.startsWith(expected);
  };

// Each check inspects the output privately and reports only an outcome or skip reason.
const checks: Check[] = [
  ["version", () => {
    const r = azAxi(["--version"]);
    return r.status === 0 && /^\d+\.\d+\.\d+/.test(r.stdout.trim());
  }],
  ["config path", () => {
    const r = azAxi(["config", "path"]);
    return r.status === 0 && r.stdout.includes("path:");
  }],
  ["config list", () => {
    const r = azAxi(["config", "list"]);
    return r.status === 0 && (r.stdout.includes("profiles[") || r.stdout.includes("0 profiles found"));
  }],
  ["doctor: every profile ok", () => {
    const r = azAxi(["doctor"]);
    return r.status === 0 && r.stdout.includes("profiles[") && !/\b(failed|invalid)\b/.test(r.stdout);
  }],
  ["doctor: identity type reported", () => {
    const r = azAxi(["doctor"]);
    return /,(user|servicePrincipal|managedIdentity|token),/.test(r.stdout);
  }],
  [writes ? "doctor: write status is enabled for the selected profile" : "doctor: write status is disabled by default", () => {
    return doctorWrites(writes ? "ENABLED for " : "disabled (");
  }],
  ["doctor: AZ_AXI_READ_ONLY forces read-only", () => {
    return doctorWrites("disabled (AZ_AXI_READ_ONLY)", { AZ_AXI_READ_ONLY: "1" });
  }],
  ["sub list: ARM reachable and lists subscriptions", () => {
    const r = azAxi(["sub", "list"]);
    return r.status === 0 && /subscriptions|0 subscriptions found/.test(r.stdout);
  }],
  ["sub list --limit 1 caps rows", () => {
    const r = azAxi(["sub", "list", "--limit", "1"]);
    return r.status === 0 && Number(/subscriptions\[(\d+)\]/.exec(r.stdout)?.[1] ?? "0") <= 1;
  }],
  ["dashboard: profile, identity and write status", () => {
    const r = azAxi([]);
    return r.status === 0 && r.stdout.includes("profile:") && r.stdout.includes("writes:");
  }],
  ["rg query: Resource Graph reachable", () => {
    const r = azAxi(["rg", "query", "Resources | summarize count() by type | top 10 by count_"]);
    return r.status === 0 && (/rows\[|0 resources found/.test(r.stdout));
  }],
  ["api: escape hatch reads subscriptions", () => {
    const r = azAxi(["api", "/subscriptions", "--api-version", "2022-12-01"]);
    return r.status === 0 && (/value\[|count:/.test(r.stdout));
  }],
  ["api: AZ_AXI_READ_ONLY blocks DELETE with WRITES_DISABLED", () => {
    const r = azAxi(["api", "DELETE", "/subscriptions/x", "--api-version", "2022-12-01"], { AZ_AXI_READ_ONLY: "1" });
    return r.status === 2 && r.stdout.includes("WRITES_DISABLED");
  }],
  ["dashboard: Defender and exposure sections", () => {
    const r = azAxi([]);
    return r.status === 0 && r.stdout.includes("defender:") && r.stdout.includes("score:") && r.stdout.includes("exposure:");
  }],
  ["defender score: secure scores per subscription", () => {
    const r = azAxi(["defender", "score"]);
    return r.status === 0 && (/scores|0 secure scores found/.test(r.stdout));
  }],
  ["defender assessments: grouped recommendations", () => {
    const r = azAxi(["defender", "assessments", "--severity", "High"]);
    return r.status === 0 && (/recommendations|0 Defender recommendations found/.test(r.stdout));
  }],
  ["defender alerts: active alerts newest first", () => {
    const r = azAxi(["defender", "alerts", "--severity", "High"]);
    return r.status === 0 && (/alerts|0 Defender alerts found/.test(r.stdout));
  }],
  ["exposure: per-check counts and sample rows", () => {
    const r = azAxi(["exposure"]);
    return r.status === 0 && r.stdout.includes("exposures");
  }],
  ["exposure --show-query prints KQL without network", () => {
    const r = azAxi(["exposure", "--show-query", "--check", "mgmt-ports"]);
    return r.status === 0 && r.stdout.includes("networksecuritygroups");
  }],
  ["unknown flag exits 2 with a rename hint", () => {
    const r = azAxi(["sub", "list", "--top", "5"]);
    return r.status === 2 && r.stdout.includes("use --limit instead");
  }],
];
  return [...checks, ...writeChecks(writes, azAxi)];
}

function main() {
  const argv = process.argv.slice(2);
  // Validate the opt-in before spawning even the first read-only check.
  try {
    writeOptions(argv);
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 2;
    return;
  }
  const profile = option(argv, "profile");
  const bin = option(argv, "bin") ?? join(root, "dist", "bin", "az-axi.js");
  const selector = profile ? ["--profile", profile] : [];
  const azAxi: CliRunner = (args, env = {}) => {
    const result = spawnSync(process.execPath, [bin, ...args, ...(args[0] === "--version" ? [] : selector)], {
      encoding: "utf8",
      env: { ...process.env, ...env },
      timeout: 120_000,
    });
    return { status: result.status, stdout: result.stdout ?? "" };
  };
  const results = [];
  for (const [name, check] of checksFor(argv, azAxi)) {
    let passed = false;
    let skipped;
    try {
      const result = check();
      skipped = typeof result === "string" ? result : undefined;
      passed = skipped !== undefined || Boolean(result);
    } catch {
      passed = false;
    }
    results.push({ name, passed, ...(skipped ? { skipped } : {}) });
    console.log(`${skipped ? "SKIP" : passed ? "PASS" : "FAIL"}  ${skipped ?? name}`);
  }
  const out = join(tmpdir(), `az-axi-live-smoke-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(out, `${JSON.stringify({ at: new Date().toISOString(), results }, null, 2)}\n`);
  console.log(`\nsummary written to ${out}`);
  process.exit(results.every((r) => r.passed) ? 0 : 1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
