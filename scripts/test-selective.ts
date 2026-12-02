import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

export const DOCS_ONLY_EXACT: readonly string[] = [
  "CHANGELOG.md",
  "CONTRIBUTING.md",
  "LICENSE",
  "NOTICE.md",
  "README.md",
  "SECURITY.md",
  "UPSTREAM.md",
  ".github/CODEOWNERS",
  ".github/dependabot.yml",
];

export const DOCS_ONLY_PREFIXES: readonly string[] = [
  "docs/",
];

export const FULL_SUITE_EXACT: readonly string[] = [
  ".nvmrc",
  "axi-credential.schema.json",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.json",
  "tsconfig.tooling.json",
  "vitest.config.ts",
  "scripts/az-read-catalogue.sources.json",
  "scripts/az-read-catalogue.ts",
  "scripts/claude-guard.mjs",
  "scripts/isolated-run.mjs",
  "scripts/skill.ts",
  "scripts/test-selective.ts",
  "src/bin/az-axi-hook.ts",
  "src/bin/az-axi.ts",
  "src/help.ts",
  "src/response-diagnostics.ts",
  "src/lib/apiVersions.ts",
  "src/lib/args.ts",
  "src/lib/argv.ts",
  "src/lib/auth.ts",
  "src/lib/client.ts",
  "src/lib/config.ts",
  "src/lib/context.ts",
  "src/lib/diff.ts",
  "src/lib/discovery.ts",
  "src/lib/dryRun.ts",
  "src/lib/errors.ts",
  "src/lib/execute.ts",
  "src/lib/format.ts",
  "src/lib/gates.ts",
  "src/lib/governance.ts",
  "src/lib/lro.ts",
  "src/lib/nativeGraph.ts",
  "src/lib/nativePaging.ts",
  "src/lib/paths.ts",
  "src/lib/policy.ts",
  "src/lib/privateFile.ts",
  "src/lib/queries.ts",
  "src/lib/redact.ts",
  "src/lib/registry.ts",
  "src/lib/roles.ts",
  "src/lib/router.ts",
  "src/lib/scope.ts",
  "src/lib/shell.ts",
  "src/lib/stdin.ts",
  "src/lib/time.ts",
  "src/lib/version.ts",
  "src/lib/writeLog.ts",
];

export const FULL_SUITE_PREFIXES: readonly string[] = [
  ".github/workflows/",
  "test/fixtures/",
  "test/__snapshots__/",
];

const GRAPH_HUB_STOP_FILES = new Set<string>([
  "src/lib/registry.ts",
  "src/lib/client.ts",
]);

export const LEAF_TEST_MAP: Readonly<Record<string, readonly string[]>> = {
  "src/commands/account.ts": [
    "test/workspaceAccountCli.test.ts",
    "test/workspaceAccountDiscovery.test.ts",
    "test/discoveryCli.test.ts",
  ],
  "src/commands/acr.ts": [
    "test/acrMetadata.test.ts",
    "test/acrReads.test.ts",
    "test/acrReadsCli.test.ts",
  ],
  "src/commands/activity.ts": [
    "test/activityList.test.ts",
    "test/monitorReadsCli.test.ts",
  ],
  "src/commands/api.ts": [
    "test/apiCommand.test.ts",
    "test/apiWrites.test.ts",
    "test/apiWritesCli.test.ts",
    "test/apiBodyInput.test.ts",
    "test/apiBudget.test.ts",
  ],
  "src/commands/auth.ts": [
    "test/auth.test.ts",
    "test/credentialMigration.test.ts",
  ],
  "src/commands/az.ts": [
    "test/azPassthrough.test.ts",
    "test/azReadCatalogue.test.ts",
  ],
  "src/commands/compute.ts": [
    "test/computeReads.test.ts",
    "test/computeReadsCli.test.ts",
  ],
  "src/commands/config.ts": [
    "test/config.test.ts",
    "test/configInit.test.ts",
    "test/credentialMigration.test.ts",
    "test/writeStatusCli.test.ts",
  ],
  "src/commands/defender.ts": [
    "test/defenderAlerts.test.ts",
    "test/defenderAssessments.test.ts",
    "test/defenderAlertUpdate.test.ts",
    "test/roleDefenderReads.test.ts",
    "test/roleDefenderReadsCli.test.ts",
  ],
  "src/commands/denyAssignment.ts": [
    "test/governanceReads.test.ts",
    "test/governanceReadsCli.test.ts",
  ],
  "src/commands/disk.ts": [
    "test/computeReads.test.ts",
    "test/computeReadsCli.test.ts",
  ],
  "src/commands/doctor.ts": [
    "test/doctor.test.ts",
    "test/writeStatusCli.test.ts",
  ],
  "src/commands/exposure.ts": [
    "test/exposure.test.ts",
  ],
  "src/commands/group.ts": [
    "test/groupDiscovery.test.ts",
    "test/discoveryCli.test.ts",
  ],
  "src/commands/home.ts": [
    "test/home.test.ts",
    "test/writeStatusCli.test.ts",
    "test/cli.test.ts",
  ],
  "src/commands/keyvault.ts": [
    "test/keyvaultMetadata.test.ts",
    "test/keyvaultReads.test.ts",
  ],
  "src/commands/lock.ts": [
    "test/governanceReads.test.ts",
    "test/governanceReadsCli.test.ts",
  ],
  "src/commands/logs.ts": [
    "test/logsQuery.test.ts",
    "test/kqlValidation.test.ts",
    "test/monitorReadsCli.test.ts",
  ],
  "src/commands/monitor.ts": [
    "test/monitorReadsCli.test.ts",
    "test/workspaceAccountCli.test.ts",
    "test/workspaceAccountDiscovery.test.ts",
  ],
  "src/commands/network.ts": [
    "test/networkReads.test.ts",
    "test/networkReadsCli.test.ts",
    "test/nsgRuleCreate.test.ts",
  ],
  "src/commands/op.ts": [
    "test/opStatus.test.ts",
  ],
  "src/commands/policy.ts": [
    "test/governanceReads.test.ts",
    "test/governanceReadsCli.test.ts",
  ],
  "src/commands/rbac.ts": [
    "test/rbacList.test.ts",
    "test/roleDefenderReadsCli.test.ts",
  ],
  "src/commands/resource.ts": [
    "test/resourceDiscovery.test.ts",
    "test/resourcePaging.test.ts",
    "test/discoveryCli.test.ts",
  ],
  "src/commands/rg.ts": [
    "test/rgQuery.test.ts",
    "test/kqlValidation.test.ts",
  ],
  "src/commands/role.ts": [
    "test/roleDefenderReads.test.ts",
    "test/roleDefenderReadsCli.test.ts",
  ],
  "src/commands/security.ts": [
    "test/defenderAlerts.test.ts",
    "test/defenderAssessments.test.ts",
    "test/defenderAlertUpdate.test.ts",
    "test/roleDefenderReads.test.ts",
    "test/roleDefenderReadsCli.test.ts",
  ],
  "src/commands/sentinel.ts": [
    "test/sentinelIncidents.test.ts",
    "test/sentinelIncidentsCli.test.ts",
    "test/sentinelIncidentRelated.test.ts",
    "test/sentinelIncidentRelatedCli.test.ts",
    "test/sentinelIncidentUpdate.test.ts",
    "test/sentinelRulesConnectors.test.ts",
    "test/sentinelRulesConnectorsCli.test.ts",
  ],
  "src/commands/setup.ts": [
    "test/setupHooks.test.ts",
    "test/claudeGuardSetup.test.ts",
  ],
  "src/commands/storage.ts": [
    "test/storageMetadata.test.ts",
    "test/storageReads.test.ts",
    "test/storageReadsCli.test.ts",
  ],
  "src/commands/sub.ts": [
    "test/subList.test.ts",
    "test/discoveryCli.test.ts",
    "test/workspaceAccountCli.test.ts",
  ],
  "src/commands/tag.ts": [
    "test/tagUpdate.test.ts",
  ],
  "src/commands/vm.ts": [
    "test/computeReads.test.ts",
    "test/computeReadsCli.test.ts",
  ],
  "src/commands/vmss.ts": [
    "test/computeReads.test.ts",
    "test/computeReadsCli.test.ts",
  ],
  "src/lib/acrHelp.ts": [
    "test/acrReads.test.ts",
    "test/acrReadsCli.test.ts",
  ],
  "src/lib/acrMetadata.ts": [
    "test/acrMetadata.test.ts",
    "test/acrReads.test.ts",
    "test/acrReadsCli.test.ts",
  ],
  "src/lib/azHelp.ts": [
    "test/azPassthrough.test.ts",
    "test/azReadCatalogue.test.ts",
  ],
  "src/lib/azReadCatalogue.ts": [
    "test/azPassthrough.test.ts",
    "test/azReadCatalogue.test.ts",
  ],
  "src/lib/claudeGuard.ts": [
    "test/claudeGuard.test.ts",
    "test/claudeGuardSetup.test.ts",
  ],
  "src/lib/computeHelp.ts": [
    "test/computeReads.test.ts",
    "test/computeReadsCli.test.ts",
  ],
  "src/lib/governanceHelp.ts": [
    "test/governanceReads.test.ts",
    "test/governanceReadsCli.test.ts",
  ],
  "src/lib/hook.ts": [
    "test/hook.test.ts",
  ],
  "src/lib/hookTarget.ts": [
    "test/hookTarget.test.ts",
  ],
  "src/lib/keyvaultHelp.ts": [
    "test/keyvaultReads.test.ts",
  ],
  "src/lib/keyvaultMetadata.ts": [
    "test/keyvaultMetadata.test.ts",
    "test/keyvaultReads.test.ts",
  ],
  "src/lib/kusto.ts": [
    "test/kusto.test.ts",
    "test/kqlValidation.test.ts",
  ],
  "src/lib/monitorHelp.ts": [
    "test/monitorReadsCli.test.ts",
  ],
  "src/lib/networkHelp.ts": [
    "test/networkReads.test.ts",
    "test/networkReadsCli.test.ts",
    "test/nsgRuleCreate.test.ts",
  ],
  "src/lib/principals.ts": [
    "test/principals.test.ts",
    "test/rbacList.test.ts",
  ],
  "src/lib/roleHelp.ts": [
    "test/roleDefenderReads.test.ts",
    "test/roleDefenderReadsCli.test.ts",
  ],
  "src/lib/securityHelp.ts": [
    "test/roleDefenderReads.test.ts",
    "test/roleDefenderReadsCli.test.ts",
    "test/defenderAlertUpdate.test.ts",
  ],
  "src/lib/skill.ts": [
    "test/skill.test.ts",
  ],
  "src/lib/skillHint.ts": [
    "test/skillHint.test.ts",
  ],
  "src/lib/storageHelp.ts": [
    "test/storageReads.test.ts",
    "test/storageReadsCli.test.ts",
  ],
  "src/lib/storageMetadata.ts": [
    "test/storageMetadata.test.ts",
    "test/storageReads.test.ts",
    "test/storageReadsCli.test.ts",
  ],
  "skills/az-axi/SKILL.md": [
    "test/skill.test.ts",
  ],
  "scripts/live-smoke.ts": [
    "test/liveSmoke.test.ts",
  ],
  "scripts/release-notes.ts": [
    "test/release-notes.test.ts",
  ],
  "benchmark/scenarios.ts": [
    "test/benchmark.test.ts",
    "test/benchmarkHarness.test.ts",
  ],
  "benchmark/tool-surface.json": [
    "test/benchmark.test.ts",
    "test/benchmarkHarness.test.ts",
  ],
};

const BENCHMARK_PREFIX = "scripts/benchmark/";
const BENCHMARK_TESTS: readonly string[] = [
  "test/benchmark.test.ts",
  "test/benchmarkHarness.test.ts",
];

const DOCS_ONLY_SET = new Set<string>(DOCS_ONLY_EXACT);
const FULL_SUITE_SET = new Set<string>(FULL_SUITE_EXACT);
const STATIC_IMPORT_RE = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["'](\.[^"']+)["']/g;

export interface SelectivePlan {
  mode: "none" | "docs-only" | "selective" | "full";
  changedFiles: string[];
  tests: string[];
  reasons: string[];
}

function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, "/").replace(/^\.\//, "");
}

export function isDocsOnlyFile(filePath: string): boolean {
  const normalized = normalizePath(filePath);
  if (DOCS_ONLY_SET.has(normalized)) return true;
  return DOCS_ONLY_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

export function isTestFile(filePath: string): boolean {
  const normalized = normalizePath(filePath);
  return normalized.startsWith("test/") && normalized.endsWith(".test.ts");
}

export function fullSuiteFallbackReason(filePath: string): string | null {
  const normalized = normalizePath(filePath);
  if (FULL_SUITE_SET.has(normalized)) {
    return `${normalized} (core or config file)`;
  }
  if (FULL_SUITE_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return `${normalized} (shared fixture, snapshot, or workflow)`;
  }
  if (normalized.startsWith("test/") && !normalized.endsWith(".test.ts")) {
    return `${normalized} (shared test helper or fixture)`;
  }
  return null;
}

function walkSourceFiles(root: string, relDir: string): string[] {
  const dir = join(root, relDir);
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const relPath = posix.join(relDir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "fixtures") continue;
      results.push(...walkSourceFiles(root, relPath));
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".mjs")) {
      results.push(relPath);
    }
  }
  return results;
}

function resolveRelativeImport(root: string, fromFile: string, specifier: string): string | null {
  const raw = posix.normalize(posix.join(posix.dirname(fromFile), specifier));
  const candidates = raw.endsWith(".js")
    ? [raw.slice(0, -3) + ".ts", raw.slice(0, -3) + ".mjs", raw]
    : raw.endsWith(".ts") || raw.endsWith(".mjs")
      ? [raw]
      : [raw + ".ts", raw + ".mjs", raw + "/index.ts"];
  for (const candidate of candidates) {
    if (existsSync(join(root, candidate))) return candidate;
  }
  return null;
}

function buildReverseImportGraph(root: string): Map<string, Set<string>> {
  const files = [
    ...walkSourceFiles(root, "src"),
    ...walkSourceFiles(root, "scripts"),
    ...walkSourceFiles(root, "benchmark"),
    ...walkSourceFiles(root, "test"),
  ];
  const reverse = new Map<string, Set<string>>();
  for (const file of files) {
    let text: string;
    try {
      text = readFileSync(join(root, file), "utf8");
    } catch {
      continue;
    }
    for (const match of text.matchAll(STATIC_IMPORT_RE)) {
      const specifier = match[1];
      if (!specifier) continue;
      const target = resolveRelativeImport(root, file, specifier);
      if (!target) continue;
      let importers = reverse.get(target);
      if (!importers) {
        importers = new Set<string>();
        reverse.set(target, importers);
      }
      importers.add(file);
    }
  }
  return reverse;
}

function collectAffectedTests(filePath: string, root: string, reverseGraph: Map<string, Set<string>>): string[] {
  const selected = new Set<string>();
  const mapped = LEAF_TEST_MAP[filePath];
  if (mapped) {
    for (const testFile of mapped) {
      if (existsSync(join(root, testFile))) selected.add(testFile);
    }
  }
  if (filePath.startsWith(BENCHMARK_PREFIX)) {
    for (const testFile of BENCHMARK_TESTS) {
      if (existsSync(join(root, testFile))) selected.add(testFile);
    }
  }
  if (isTestFile(filePath)) {
    if (existsSync(join(root, filePath))) selected.add(filePath);
    return [...selected].sort();
  }
  const visited = new Set<string>([filePath]);
  const queue: string[] = [filePath];
  while (queue.length > 0) {
    const current = queue.shift()!;
    const importers = reverseGraph.get(current);
    if (!importers) continue;
    for (const importer of importers) {
      if (visited.has(importer)) continue;
      if (GRAPH_HUB_STOP_FILES.has(importer)) continue;
      visited.add(importer);
      if (isTestFile(importer)) {
        selected.add(importer);
      } else {
        queue.push(importer);
      }
    }
  }
  return [...selected].sort();
}

export function planSelectiveRun(changedFiles: readonly string[], root = ROOT): SelectivePlan {
  const normalized = [...new Set(changedFiles.map(normalizePath).filter((item) => item.length > 0))].sort();
  if (normalized.length === 0) {
    return {
      mode: "none",
      changedFiles: [],
      tests: [],
      reasons: ["no changes against base ref"],
    };
  }
  if (normalized.every(isDocsOnlyFile)) {
    return {
      mode: "docs-only",
      changedFiles: normalized,
      tests: [],
      reasons: [`docs-only diff (${normalized.length} ${normalized.length === 1 ? "file" : "files"})`],
    };
  }
  const fallbackReasons: string[] = [];
  for (const file of normalized) {
    if (isDocsOnlyFile(file)) continue;
    const reason = fullSuiteFallbackReason(file);
    if (reason !== null) fallbackReasons.push(reason);
  }
  if (fallbackReasons.length > 0) {
    return {
      mode: "full",
      changedFiles: normalized,
      tests: [],
      reasons: fallbackReasons,
    };
  }
  const reverseGraph = buildReverseImportGraph(root);
  const selectedTests = new Set<string>();
  const unmappedReasons: string[] = [];
  for (const file of normalized) {
    if (isDocsOnlyFile(file)) continue;
    if (isTestFile(file) && !existsSync(join(root, file))) {
      continue;
    }
    const tests = collectAffectedTests(file, root, reverseGraph);
    if (tests.length === 0) {
      unmappedReasons.push(`${file} (no mapped or importing tests found)`);
    } else {
      for (const testFile of tests) selectedTests.add(testFile);
    }
  }
  if (unmappedReasons.length > 0) {
    return {
      mode: "full",
      changedFiles: normalized,
      tests: [],
      reasons: unmappedReasons,
    };
  }
  if (selectedTests.size === 0) {
    return {
      mode: "none",
      changedFiles: normalized,
      tests: [],
      reasons: ["only deleted test files in diff"],
    };
  }
  return {
    mode: "selective",
    changedFiles: normalized,
    tests: [...selectedTests].sort(),
    reasons: [`matched ${selectedTests.size} test ${selectedTests.size === 1 ? "file" : "files"}`],
  };
}

export function getChangedFiles(baseRef: string, root = ROOT): { files: string[]; error?: string } {
  try {
    const mergeBase = execFileSync("git", ["merge-base", baseRef, "HEAD"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    const diffOut = execFileSync("git", ["diff", "--name-only", "-z", mergeBase], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const untrackedOut = execFileSync("git", ["ls-files", "--others", "--exclude-standard", "-z"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const files = [
      ...diffOut.split("\0"),
      ...untrackedOut.split("\0"),
    ].filter((item) => item.length > 0);
    return { files: [...new Set(files.map(normalizePath))].sort() };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { files: [], error: message };
  }
}

function runCommand(command: string, args: readonly string[], root = ROOT): number {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

function parseArgs(argv: readonly string[]): { baseRef: string; dryRun: boolean } {
  let baseRef = "origin/main";
  let dryRun = false;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!;
    if (arg === "--base" && argv[index + 1] !== undefined) {
      baseRef = argv[++index]!;
    } else if (arg.startsWith("--base=")) {
      baseRef = arg.slice("--base=".length);
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--") {
      continue;
    } else {
      process.stderr.write(`usage: node scripts/test-selective.ts [--base <ref>] [--dry-run]\n`);
      process.exit(2);
    }
  }
  return { baseRef, dryRun };
}

function main(): void {
  const { baseRef, dryRun } = parseArgs(process.argv.slice(2));
  const changed = getChangedFiles(baseRef, ROOT);
  const plan: SelectivePlan = changed.error
    ? {
        mode: "full",
        changedFiles: [],
        tests: [],
        reasons: [`unable to diff against ${baseRef}: ${changed.error}`],
      }
    : planSelectiveRun(changed.files, ROOT);

  if (plan.mode === "none") {
    process.stdout.write(`test:selective: ${plan.reasons.join("; ")}; skipping tests.\n`);
    return;
  }

  if (plan.mode === "docs-only") {
    process.stdout.write(`test:selective: ${plan.reasons.join("; ")}; skipping build, typecheck, and tests.\n`);
    return;
  }

  if (plan.mode === "full") {
    process.stdout.write(`test:selective: full-suite fallback triggered by ${plan.reasons.join(", ")}.\n`);
    if (dryRun) return;
    const tscBin = join(ROOT, "node_modules/.bin/tsc");
    for (const [cmd, args] of [
      [tscBin, ["-p", "tsconfig.json"]],
      [tscBin, ["-p", "tsconfig.tooling.json"]],
      [process.execPath, ["scripts/isolated-run.mjs", "node_modules/.bin/vitest", "run"]],
    ] as const) {
      const status = runCommand(cmd, args, ROOT);
      if (status !== 0) process.exit(status);
    }
    return;
  }

  process.stdout.write(`test:selective: running build, typecheck, and ${plan.tests.length} test ${plan.tests.length === 1 ? "file" : "files"}: ${plan.tests.join(", ")}\n`);
  if (dryRun) return;
  const tscBin = join(ROOT, "node_modules/.bin/tsc");
  for (const [cmd, args] of [
    [tscBin, ["-p", "tsconfig.json"]],
    [tscBin, ["-p", "tsconfig.tooling.json"]],
    [process.execPath, ["scripts/isolated-run.mjs", "node_modules/.bin/vitest", "run", ...plan.tests]],
  ] as const) {
    const status = runCommand(cmd, args, ROOT);
    if (status !== 0) process.exit(status);
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
