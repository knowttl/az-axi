import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseAst } from "vite";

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
  ".no-mistakes.yaml",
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
  "src/lib/acrHelp.ts",
  "src/lib/acrMetadata.ts",
  "src/lib/apiVersions.ts",
  "src/lib/args.ts",
  "src/lib/argv.ts",
  "src/lib/auth.ts",
  "src/lib/azHelp.ts",
  "src/lib/client.ts",
  "src/lib/computeHelp.ts",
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
  "src/lib/governanceHelp.ts",
  "src/lib/keyvaultHelp.ts",
  "src/lib/keyvaultMetadata.ts",
  "src/lib/lro.ts",
  "src/lib/monitorHelp.ts",
  "src/lib/nativeGraph.ts",
  "src/lib/nativePaging.ts",
  "src/lib/networkHelp.ts",
  "src/lib/paths.ts",
  "src/lib/policy.ts",
  "src/lib/privateFile.ts",
  "src/lib/queries.ts",
  "src/lib/redact.ts",
  "src/lib/registry.ts",
  "src/lib/roleHelp.ts",
  "src/lib/roles.ts",
  "src/lib/router.ts",
  "src/lib/scope.ts",
  "src/lib/securityHelp.ts",
  "src/lib/shell.ts",
  "src/lib/stdin.ts",
  "src/lib/storageHelp.ts",
  "src/lib/storageMetadata.ts",
  "src/lib/time.ts",
  "src/lib/version.ts",
  "src/lib/writeLog.ts",
];

export const FULL_SUITE_PREFIXES: readonly string[] = [
  ".github/workflows/",
  "test/fixtures/",
  "test/__snapshots__/",
];

const CLI_ENTRYPOINTS = new Set<string>([
  "src/bin/az-axi.ts",
  "src/bin/az-axi-hook.ts",
]);

const REGISTRY_FILE = "src/lib/registry.ts";
const REGISTRY_LOADER_SYMBOLS = new Set<string>(["COMMANDS", "runCommand"]);
export const REGISTRY_SCOPED_TESTS: Readonly<Record<string, ReadonlySet<string>>> = {
  "test/resourcePaging.test.ts": new Set([
    "src/commands/sub.ts",
    "src/commands/account.ts",
    "src/commands/group.ts",
    "src/commands/resource.ts",
    "src/commands/network.ts",
    "src/commands/storage.ts",
    "src/commands/keyvault.ts",
    "src/commands/acr.ts",
  ]),
  "test/remainingPaging.test.ts": new Set([
    "src/commands/activity.ts",
    "src/commands/defender.ts",
    "src/commands/rbac.ts",
    "src/commands/exposure.ts",
    "src/commands/monitor.ts",
    "src/commands/security.ts",
    "src/commands/policy.ts",
    "src/commands/lock.ts",
    "src/commands/denyAssignment.ts",
    "src/commands/role.ts",
    "src/commands/vm.ts",
    "src/commands/vmss.ts",
    "src/commands/disk.ts",
    "src/commands/sentinel.ts",
  ]),
  "test/kqlValidation.test.ts": new Set([
    "src/commands/logs.ts",
    "src/commands/rg.ts",
  ]),
  "test/keyvaultReads.test.ts": new Set([
    "src/commands/keyvault.ts",
  ]),
};

export const LEAF_TEST_MAP: Readonly<Record<string, readonly string[]>> = {
  "src/commands/account.ts": [
    "test/workspaceAccountCli.test.ts",
    "test/workspaceAccountDiscovery.test.ts",
    "test/discoveryCli.test.ts",
    "test/benchmarkHarness.test.ts",
  ],
  "src/commands/acr.ts": [
    "test/acrMetadata.test.ts",
    "test/acrReads.test.ts",
    "test/acrReadsCli.test.ts",
  ],
  "src/commands/activity.ts": [
    "test/activityList.test.ts",
    "test/monitorReadsCli.test.ts",
    "test/routerCli.test.ts",
    "test/agentGuideCli.test.ts",
    "test/benchmarkHarness.test.ts",
  ],
  "src/commands/api.ts": [
    "test/apiCommand.test.ts",
    "test/apiWrites.test.ts",
    "test/apiWritesCli.test.ts",
    "test/apiBodyInput.test.ts",
    "test/apiBudget.test.ts",
    "test/routerCli.test.ts",
    "test/cli.test.ts",
    "test/toonCompatibility.test.ts",
    "test/opStatus.test.ts",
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
    "test/routerCli.test.ts",
    "test/packagedCli.test.ts",
    "test/cli.test.ts",
  ],
  "src/commands/defender.ts": [
    "test/defenderAlerts.test.ts",
    "test/defenderAssessments.test.ts",
    "test/defenderAlertUpdate.test.ts",
    "test/roleDefenderReads.test.ts",
    "test/roleDefenderReadsCli.test.ts",
    "test/routerCli.test.ts",
    "test/agentGuideCli.test.ts",
    "test/benchmarkHarness.test.ts",
  ],
  "src/commands/denyAssignment.ts": [
    "test/governanceReads.test.ts",
    "test/governanceReadsCli.test.ts",
    "test/benchmarkHarness.test.ts",
  ],
  "src/commands/disk.ts": [
    "test/computeReads.test.ts",
    "test/computeReadsCli.test.ts",
    "test/benchmarkHarness.test.ts",
  ],
  "src/commands/doctor.ts": [
    "test/doctor.test.ts",
    "test/writeStatusCli.test.ts",
    "test/routerCli.test.ts",
    "test/cli.test.ts",
  ],
  "src/commands/exposure.ts": [
    "test/exposure.test.ts",
    "test/agentGuideCli.test.ts",
    "test/benchmarkHarness.test.ts",
  ],
  "src/commands/group.ts": [
    "test/groupDiscovery.test.ts",
    "test/discoveryCli.test.ts",
    "test/benchmarkHarness.test.ts",
  ],
  "src/commands/home.ts": [
    "test/home.test.ts",
    "test/writeStatusCli.test.ts",
    "test/cli.test.ts",
    "test/packagedCli.test.ts",
  ],
  "src/commands/keyvault.ts": [
    "test/keyvaultMetadata.test.ts",
    "test/keyvaultReads.test.ts",
  ],
  "src/commands/lock.ts": [
    "test/governanceReads.test.ts",
    "test/governanceReadsCli.test.ts",
    "test/benchmarkHarness.test.ts",
  ],
  "src/commands/logs.ts": [
    "test/logsQuery.test.ts",
    "test/kqlValidation.test.ts",
    "test/monitorReadsCli.test.ts",
    "test/routerCli.test.ts",
    "test/agentGuideCli.test.ts",
    "test/benchmarkHarness.test.ts",
  ],
  "src/commands/monitor.ts": [
    "test/monitorReadsCli.test.ts",
    "test/workspaceAccountCli.test.ts",
    "test/workspaceAccountDiscovery.test.ts",
    "test/benchmarkHarness.test.ts",
  ],
  "src/commands/network.ts": [
    "test/networkReads.test.ts",
    "test/networkReadsCli.test.ts",
    "test/nsgRuleCreate.test.ts",
    "test/benchmarkHarness.test.ts",
  ],
  "src/commands/op.ts": [
    "test/opStatus.test.ts",
  ],
  "src/commands/policy.ts": [
    "test/governanceReads.test.ts",
    "test/governanceReadsCli.test.ts",
    "test/benchmarkHarness.test.ts",
  ],
  "src/commands/rbac.ts": [
    "test/rbacList.test.ts",
    "test/roleDefenderReadsCli.test.ts",
    "test/routerCli.test.ts",
    "test/agentGuideCli.test.ts",
    "test/benchmarkHarness.test.ts",
  ],
  "src/commands/resource.ts": [
    "test/resourceDiscovery.test.ts",
    "test/resourcePaging.test.ts",
    "test/discoveryCli.test.ts",
    "test/agentGuideCli.test.ts",
    "test/benchmarkHarness.test.ts",
  ],
  "src/commands/rg.ts": [
    "test/rgQuery.test.ts",
    "test/kqlValidation.test.ts",
    "test/routerCli.test.ts",
    "test/agentGuideCli.test.ts",
    "test/benchmarkHarness.test.ts",
    "test/cli.test.ts",
  ],
  "src/commands/role.ts": [
    "test/roleDefenderReads.test.ts",
    "test/roleDefenderReadsCli.test.ts",
    "test/benchmarkHarness.test.ts",
  ],
  "src/commands/security.ts": [
    "test/defenderAlerts.test.ts",
    "test/defenderAssessments.test.ts",
    "test/defenderAlertUpdate.test.ts",
    "test/roleDefenderReads.test.ts",
    "test/roleDefenderReadsCli.test.ts",
    "test/routerCli.test.ts",
    "test/benchmarkHarness.test.ts",
  ],
  "src/commands/sentinel.ts": [
    "test/sentinelIncidents.test.ts",
    "test/sentinelIncidentsCli.test.ts",
    "test/sentinelIncidentRelated.test.ts",
    "test/sentinelIncidentRelatedCli.test.ts",
    "test/sentinelIncidentUpdate.test.ts",
    "test/sentinelRulesConnectors.test.ts",
    "test/sentinelRulesConnectorsCli.test.ts",
    "test/agentGuideCli.test.ts",
    "test/benchmarkHarness.test.ts",
  ],
  "src/commands/setup.ts": [
    "test/setupHooks.test.ts",
    "test/claudeGuardSetup.test.ts",
    "test/hookTarget.test.ts",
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
    "test/routerCli.test.ts",
    "test/agentGuideCli.test.ts",
    "test/packagedCli.test.ts",
    "test/benchmarkHarness.test.ts",
    "test/cli.test.ts",
    "test/toonCompatibility.test.ts",
  ],
  "src/commands/tag.ts": [
    "test/tagUpdate.test.ts",
  ],
  "src/commands/vm.ts": [
    "test/computeReads.test.ts",
    "test/computeReadsCli.test.ts",
    "test/benchmarkHarness.test.ts",
  ],
  "src/commands/vmss.ts": [
    "test/computeReads.test.ts",
    "test/computeReadsCli.test.ts",
    "test/benchmarkHarness.test.ts",
  ],
  "src/lib/azReadCatalogue.ts": [
    "test/azPassthrough.test.ts",
    "test/azReadCatalogue.test.ts",
  ],
  "src/lib/claudeGuard.ts": [
    "test/claudeGuard.test.ts",
    "test/claudeGuardSetup.test.ts",
  ],
  "src/lib/hook.ts": [
    "test/hook.test.ts",
    "test/toonCompatibility.test.ts",
  ],
  "src/lib/hookTarget.ts": [
    "test/hookTarget.test.ts",
  ],
  "src/lib/kusto.ts": [
    "test/kusto.test.ts",
    "test/kqlValidation.test.ts",
  ],
  "src/lib/principals.ts": [
    "test/principals.test.ts",
    "test/rbacList.test.ts",
  ],
  "src/lib/skill.ts": [
    "test/skill.test.ts",
  ],
  "src/lib/skillHint.ts": [
    "test/skillHint.test.ts",
  ],
  "skills/az-axi/SKILL.md": [
    "test/skill.test.ts",
    "test/agentGuideCli.test.ts",
    "test/registry.test.ts",
    "test/benchmarkHarness.test.ts",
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
const INVENTORY_TEST_FILE = "test/testSelective.test.ts";
const IDENTIFIER_GUARD_TEST = "test/identifiers.test.ts";
const VITEST_TEST_FILE_RE = /^test\/(?:.+\/)?[^/]+\.(?:test|spec)\.(?:[cm]?[jt]sx?)$/;
const SOURCE_FILE_RE = /\.(?:[cm]?[jt]sx?)$/;
const MAPPED_PATHS = new Set<string>([
  ...Object.keys(LEAF_TEST_MAP),
  ...Object.values(LEAF_TEST_MAP).flat(),
  ...Object.keys(REGISTRY_SCOPED_TESTS),
  ...BENCHMARK_TESTS,
]);

interface ReverseEdge {
  importer: string;
  hasStaticEdge: boolean;
  hasDynamicImport: boolean;
  importedSymbols: Set<string>;
}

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
  if (FULL_SUITE_PREFIXES.some((prefix) => normalized.startsWith(prefix))) return false;
  return VITEST_TEST_FILE_RE.test(normalized);
}

export function fullSuiteFallbackReason(filePath: string): string | null {
  const normalized = normalizePath(filePath);
  if (FULL_SUITE_SET.has(normalized)) {
    return `${normalized} (core or config file)`;
  }
  if (FULL_SUITE_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return `${normalized} (shared fixture, snapshot, or workflow)`;
  }
  if (normalized.startsWith("test/") && !isTestFile(normalized)) {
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
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      results.push(...walkSourceFiles(root, relPath));
    } else if (SOURCE_FILE_RE.test(entry.name)) {
      results.push(relPath);
    }
  }
  return results;
}

function resolveRelativeImport(root: string, fromFile: string, specifier: string): string | null {
  const cleaned = specifier.split(/[?#]/, 1)[0]!;
  if (cleaned.length === 0) return null;
  const raw = posix.normalize(posix.join(posix.dirname(fromFile), cleaned));
  if (raw.startsWith("../") || raw === "..") return null;
  const candidates = raw.endsWith(".js")
    ? [raw.slice(0, -3) + ".ts", raw.slice(0, -3) + ".tsx", raw.slice(0, -3) + ".mjs", raw]
    : raw.endsWith(".mjs")
      ? [raw.slice(0, -4) + ".mts", raw]
      : raw.endsWith(".cjs")
        ? [raw.slice(0, -4) + ".cts", raw]
        : SOURCE_FILE_RE.test(raw)
          ? [raw]
          : [raw + ".ts", raw + ".tsx", raw + ".mts", raw + ".js", raw + ".mjs", raw + ".cjs", raw + "/index.ts", raw + "/index.js", raw];
  for (const candidate of candidates) {
    const fullPath = join(root, candidate);
    try {
      if (statSync(fullPath).isFile()) return candidate;
    } catch {
      continue;
    }
  }
  return null;
}

interface AstNode {
  type: string;
  [key: string]: unknown;
}

function langForFile(filePath: string): "ts" | "tsx" | "js" | "jsx" {
  if (filePath.endsWith(".tsx")) return "tsx";
  if (filePath.endsWith(".jsx")) return "jsx";
  if (filePath.endsWith(".ts") || filePath.endsWith(".mts") || filePath.endsWith(".cts")) return "ts";
  return "js";
}

function staticStringValue(node: unknown): string | null {
  if (typeof node !== "object" || node === null) return null;
  const candidate = node as AstNode;
  if (candidate.type === "Literal" && typeof candidate.value === "string") {
    return candidate.value;
  }
  if (candidate.type === "TemplateLiteral") {
    const expressions = candidate.expressions;
    const quasis = candidate.quasis;
    if (Array.isArray(expressions) && expressions.length === 0 && Array.isArray(quasis) && quasis.length === 1) {
      const quasi = quasis[0] as { value?: { cooked?: string | null; raw?: string } };
      return quasi.value?.cooked ?? quasi.value?.raw ?? null;
    }
  }
  return null;
}

function symbolName(node: unknown): string | null {
  if (typeof node !== "object" || node === null) return null;
  const candidate = node as AstNode;
  if (candidate.type === "Identifier" && typeof candidate.name === "string") return candidate.name;
  if (candidate.type === "Literal" && typeof candidate.value === "string") return candidate.value;
  return null;
}

function walkAst(node: unknown, visit: (node: AstNode) => void): void {
  if (typeof node !== "object" || node === null) return;
  if (Array.isArray(node)) {
    for (const item of node) walkAst(item, visit);
    return;
  }
  const astNode = node as AstNode;
  if (typeof astNode.type === "string") visit(astNode);
  for (const value of Object.values(astNode)) {
    if (typeof value === "object" && value !== null) walkAst(value, visit);
  }
}

function getOrCreateEdge(reverse: Map<string, Map<string, ReverseEdge>>, target: string, importer: string): ReverseEdge {
  let byImporter = reverse.get(target);
  if (!byImporter) {
    byImporter = new Map<string, ReverseEdge>();
    reverse.set(target, byImporter);
  }
  let edge = byImporter.get(importer);
  if (!edge) {
    edge = {
      importer,
      hasStaticEdge: false,
      hasDynamicImport: false,
      importedSymbols: new Set<string>(),
    };
    byImporter.set(importer, edge);
  }
  return edge;
}

interface ExtractedImport {
  specifier: string;
  isDynamic: boolean;
  symbols: string[];
}

const IMPORT_PARSE_CACHE = new Map<string, ExtractedImport[]>();

function extractImportsFromSource(text: string, lang: "ts" | "tsx" | "js" | "jsx"): ExtractedImport[] {
  const cacheKey = `${lang}\0${text}`;
  const cached = IMPORT_PARSE_CACHE.get(cacheKey);
  if (cached !== undefined) return cached;
  let ast: unknown;
  try {
    ast = parseAst(text, { lang });
  } catch {
    IMPORT_PARSE_CACHE.set(cacheKey, []);
    return [];
  }
  const extracted: ExtractedImport[] = [];
  walkAst(ast, (node) => {
    if (node.type === "ImportDeclaration") {
      const specifier = staticStringValue(node.source);
      if (!specifier || !specifier.startsWith(".")) return;
      const specifiers = Array.isArray(node.specifiers) ? (node.specifiers as AstNode[]) : [];
      if (specifiers.length === 0) {
        extracted.push({ specifier, isDynamic: false, symbols: ["*"] });
        return;
      }
      const symbols: string[] = [];
      for (const item of specifiers) {
        if (item.type === "ImportSpecifier") {
          symbols.push(symbolName(item.imported) ?? "*");
        } else {
          symbols.push("*");
        }
      }
      extracted.push({ specifier, isDynamic: false, symbols });
      return;
    }
    if (node.type === "ExportNamedDeclaration") {
      const specifier = staticStringValue(node.source);
      if (!specifier || !specifier.startsWith(".")) return;
      const specifiers = Array.isArray(node.specifiers) ? (node.specifiers as AstNode[]) : [];
      if (specifiers.length === 0) {
        extracted.push({ specifier, isDynamic: false, symbols: ["*"] });
        return;
      }
      const symbols: string[] = [];
      for (const item of specifiers) {
        if (item.type === "ExportSpecifier") {
          symbols.push(symbolName(item["local"]) ?? "*");
        } else {
          symbols.push("*");
        }
      }
      extracted.push({ specifier, isDynamic: false, symbols });
      return;
    }
    if (node.type === "ExportAllDeclaration") {
      const specifier = staticStringValue(node.source);
      if (!specifier || !specifier.startsWith(".")) return;
      extracted.push({ specifier, isDynamic: false, symbols: ["*"] });
      return;
    }
    if (node.type === "ImportExpression") {
      const specifier = staticStringValue(node.source);
      if (!specifier || !specifier.startsWith(".")) return;
      extracted.push({ specifier, isDynamic: true, symbols: ["*"] });
      return;
    }
    if (node.type === "CallExpression") {
      const callee = node.callee as AstNode | undefined;
      if (callee?.type !== "Identifier" || callee.name !== "require") return;
      const args = Array.isArray(node.arguments) ? node.arguments : [];
      const specifier = staticStringValue(args[0]);
      if (!specifier || !specifier.startsWith(".")) return;
      extracted.push({ specifier, isDynamic: false, symbols: ["*"] });
    }
  });
  IMPORT_PARSE_CACHE.set(cacheKey, extracted);
  return extracted;
}

function buildReverseImportGraph(root: string): Map<string, Map<string, ReverseEdge>> {
  const queue = [
    ...walkSourceFiles(root, "src"),
    ...walkSourceFiles(root, "scripts"),
    ...walkSourceFiles(root, "benchmark"),
    ...walkSourceFiles(root, "test"),
  ];
  const scanned = new Set<string>(queue);
  const reverse = new Map<string, Map<string, ReverseEdge>>();
  for (let index = 0; index < queue.length; index++) {
    const file = queue[index]!;
    let text: string;
    try {
      text = readFileSync(join(root, file), "utf8");
    } catch {
      continue;
    }
    for (const item of extractImportsFromSource(text, langForFile(file))) {
      const target = resolveRelativeImport(root, file, item.specifier);
      if (!target) continue;
      const edge = getOrCreateEdge(reverse, target, file);
      if (item.isDynamic) edge.hasDynamicImport = true;
      else edge.hasStaticEdge = true;
      for (const symbol of item.symbols) edge.importedSymbols.add(symbol);
      if (SOURCE_FILE_RE.test(target) && !scanned.has(target)) {
        scanned.add(target);
        queue.push(target);
      }
    }
  }
  return reverse;
}

function edgeMatchesSymbols(edge: ReverseEdge, wantedSymbols: Set<string>): boolean {
  if (edge.hasDynamicImport) return true;
  for (const symbol of edge.importedSymbols) {
    if (symbol === "*" || wantedSymbols.has(symbol)) return true;
  }
  return false;
}

function collectAffectedTests(
  filePath: string,
  root: string,
  reverseGraph: Map<string, Map<string, ReverseEdge>>,
): { tests: string[]; fallbackReason: string | null } {
  const selected = new Set<string>();
  const addMappedTests = (pathKey: string): void => {
    const mapped = LEAF_TEST_MAP[pathKey];
    if (mapped) {
      for (const testFile of mapped) {
        if (existsSync(join(root, testFile))) selected.add(testFile);
      }
    }
    if (pathKey.startsWith(BENCHMARK_PREFIX)) {
      for (const testFile of BENCHMARK_TESTS) {
        if (existsSync(join(root, testFile))) selected.add(testFile);
      }
    }
  };

  addMappedTests(filePath);
  if (isTestFile(filePath)) {
    if (existsSync(join(root, filePath))) selected.add(filePath);
    return { tests: [...selected].sort(), fallbackReason: null };
  }

  interface QueueItem {
    file: string;
    filterSymbols: Set<string> | null;
    viaRegistryCommand: string | null;
  }

  const visited = new Set<string>([`${filePath}:*:`]);
  const queue: QueueItem[] = [{ file: filePath, filterSymbols: null, viaRegistryCommand: null }];

  while (queue.length > 0) {
    const { file: current, filterSymbols, viaRegistryCommand } = queue.shift()!;
    const edges = reverseGraph.get(current);
    if (!edges) continue;
    for (const edge of edges.values()) {
      if (filterSymbols !== null && !edgeMatchesSymbols(edge, filterSymbols)) continue;
      const importer = edge.importer;
      if (isTestFile(importer)) {
        if (viaRegistryCommand !== null) {
          const allowedHandlers = REGISTRY_SCOPED_TESTS[importer];
          if (allowedHandlers !== undefined && !allowedHandlers.has(viaRegistryCommand)) continue;
        }
        selected.add(importer);
        continue;
      }
      const isRegistryDynamicLoader =
        importer === REGISTRY_FILE &&
        !edge.hasStaticEdge &&
        edge.hasDynamicImport;

      let nextFilter: Set<string> | null = null;
      let nextRegistryCommand: string | null = viaRegistryCommand;
      if (isRegistryDynamicLoader) {
        nextFilter = REGISTRY_LOADER_SYMBOLS;
        nextRegistryCommand = current;
      } else if (FULL_SUITE_SET.has(importer) && !CLI_ENTRYPOINTS.has(importer)) {
        return {
          tests: [],
          fallbackReason: `${filePath} (imported by core file ${importer})`,
        };
      }

      addMappedTests(importer);
      const visitKey = `${importer}:${nextFilter === null ? "*" : [...nextFilter].sort().join(",")}:${nextRegistryCommand ?? ""}`;
      if (visited.has(visitKey)) continue;
      visited.add(visitKey);
      queue.push({ file: importer, filterSymbols: nextFilter, viaRegistryCommand: nextRegistryCommand });
    }
  }
  return { tests: [...selected].sort(), fallbackReason: null };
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
    const guardTests = existsSync(join(root, IDENTIFIER_GUARD_TEST)) ? [IDENTIFIER_GUARD_TEST] : [];
    return {
      mode: "docs-only",
      changedFiles: normalized,
      tests: guardTests,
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
    if (!existsSync(join(root, file)) && MAPPED_PATHS.has(file) && existsSync(join(root, INVENTORY_TEST_FILE))) {
      selectedTests.add(INVENTORY_TEST_FILE);
    }
    if (isTestFile(file) && !existsSync(join(root, file))) {
      continue;
    }
    const { tests, fallbackReason } = collectAffectedTests(file, root, reverseGraph);
    if (fallbackReason !== null) {
      unmappedReasons.push(fallbackReason);
    } else if (tests.length === 0) {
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
  if (existsSync(join(root, IDENTIFIER_GUARD_TEST))) {
    selectedTests.add(IDENTIFIER_GUARD_TEST);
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
    const diffOut = execFileSync("git", ["diff", "--no-renames", "--name-only", "-z", mergeBase], {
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
    if (plan.tests.length === 0) {
      process.stdout.write(`test:selective: ${plan.reasons.join("; ")}; skipping build, typecheck, and tests.\n`);
      return;
    }
    process.stdout.write(`test:selective: ${plan.reasons.join("; ")}; skipping build and typecheck, running ${plan.tests.join(", ")}.\n`);
    if (dryRun) return;
    const vitestScript = join(ROOT, "node_modules/vitest/vitest.mjs");
    const status = runCommand(process.execPath, ["scripts/isolated-run.mjs", process.execPath, vitestScript, "run", ...plan.tests], ROOT);
    if (status !== 0) process.exit(status);
    return;
  }

  if (plan.mode === "full") {
    process.stdout.write(`test:selective: full-suite fallback triggered by ${plan.reasons.join(", ")}.\n`);
    if (dryRun) return;
    const tscScript = join(ROOT, "node_modules/typescript/bin/tsc");
    const vitestScript = join(ROOT, "node_modules/vitest/vitest.mjs");
    for (const [cmd, args] of [
      [process.execPath, [tscScript, "-p", "tsconfig.json"]],
      [process.execPath, [tscScript, "-p", "tsconfig.tooling.json"]],
      [process.execPath, ["scripts/isolated-run.mjs", process.execPath, vitestScript, "run"]],
    ] as const) {
      const status = runCommand(cmd, args, ROOT);
      if (status !== 0) process.exit(status);
    }
    return;
  }

  process.stdout.write(`test:selective: running build, typecheck, and ${plan.tests.length} test ${plan.tests.length === 1 ? "file" : "files"}: ${plan.tests.join(", ")}\n`);
  if (dryRun) return;
  const tscScript = join(ROOT, "node_modules/typescript/bin/tsc");
  const vitestScript = join(ROOT, "node_modules/vitest/vitest.mjs");
  for (const [cmd, args] of [
    [process.execPath, [tscScript, "-p", "tsconfig.json"]],
    [process.execPath, [tscScript, "-p", "tsconfig.tooling.json"]],
    [process.execPath, ["scripts/isolated-run.mjs", process.execPath, vitestScript, "run", ...plan.tests]],
  ] as const) {
    const status = runCommand(cmd, args, ROOT);
    if (status !== 0) process.exit(status);
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
