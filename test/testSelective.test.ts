import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { scenarios } from "../benchmark/scenarios.ts";
import { COMMAND_LEAVES } from "../src/lib/registry.js";
import {
  FULL_SUITE_EXACT,
  LEAF_TEST_MAP,
  REGISTRY_SCOPED_TESTS,
  getChangedFiles,
  planSelectiveRun,
} from "../scripts/test-selective.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function walkTs(relDir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(ROOT, relDir), { withFileTypes: true })) {
    const rel = posix.join(relDir, entry.name);
    if (entry.isDirectory()) out.push(...walkTs(rel));
    else if (entry.name.endsWith(".ts")) out.push(rel);
  }
  return out;
}

describe("selective test planner", () => {
  it("skips tests when there are no changed files", () => {
    const plan = planSelectiveRun([], ROOT);
    expect(plan.mode).toBe("none");
    expect(plan.tests).toEqual([]);
  });

  it("runs only the identifier guard on docs-only diffs", () => {
    const plan = planSelectiveRun(["README.md", "docs/safety.md", "CONTRIBUTING.md"], ROOT);
    expect(plan.mode).toBe("docs-only");
    expect(plan.tests).toEqual(["test/identifiers.test.ts"]);
    expect(plan.reasons[0]).toContain("docs-only");
  });

  it.each([
    "package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    ".nvmrc",
    "axi-credential.schema.json",
    "vitest.config.ts",
    "tsconfig.json",
    "tsconfig.tooling.json",
    "scripts/isolated-run.mjs",
    "scripts/test-selective.ts",
    "scripts/claude-guard.mjs",
    "scripts/skill.ts",
    "scripts/az-read-catalogue.ts",
    "test/samples.ts",
    "test/offlineHttp.ts",
    "test/apiWritesPreload.ts",
    "test/fixtures/armTracking.ts",
    "test/__snapshots__/toonCompatibility.test.ts.snap",
    "test/unlistedHelper.ts",
    "src/bin/az-axi.ts",
    "src/bin/az-axi-hook.ts",
    "src/help.ts",
    "src/response-diagnostics.ts",
    "src/lib/acrHelp.ts",
    "src/lib/acrMetadata.ts",
    "src/lib/client.ts",
    "src/lib/keyvaultMetadata.ts",
    "src/lib/registry.ts",
    "src/lib/policy.ts",
    "src/lib/redact.ts",
    "src/lib/router.ts",
    "src/lib/storageMetadata.ts",
    "src/lib/args.ts",
    "src/lib/auth.ts",
    "src/lib/config.ts",
    ".github/workflows/ci.yml",
  ])("falls back to the full suite when %s changes", (filePath) => {
    const plan = planSelectiveRun([filePath], ROOT);
    expect(plan.mode).toBe("full");
    expect(plan.tests).toEqual([]);
    expect(plan.reasons.some((reason) => reason.includes(filePath))).toBe(true);
  });

  it("falls back to the full suite for unmapped source files", () => {
    const plan = planSelectiveRun(["src/commands/futureCommand.ts"], ROOT);
    expect(plan.mode).toBe("full");
    expect(plan.reasons[0]).toContain("src/commands/futureCommand.ts");
  });

  it("selects only affected tests for a leaf library file", () => {
    const plan = planSelectiveRun(["src/lib/kusto.ts"], ROOT);
    expect(plan.mode).toBe("selective");
    expect(plan.tests).toContain("test/kusto.test.ts");
    expect(plan.tests).toContain("test/kqlValidation.test.ts");
    expect(plan.tests).toContain("test/logsQuery.test.ts");
    expect(plan.tests).toContain("test/rgQuery.test.ts");
    expect(plan.tests).not.toContain("test/acrReadsCli.test.ts");
    expect(plan.tests).not.toContain("test/sentinelIncidentsCli.test.ts");
  });

  it("includes subprocess CLI tests for leaf command files", () => {
    const tagPlan = planSelectiveRun(["src/commands/tag.ts"], ROOT);
    expect(tagPlan.mode).toBe("selective");
    expect(tagPlan.tests).toContain("test/tagUpdate.test.ts");
    expect(tagPlan.tests).toContain("test/policy.test.ts");
    expect(tagPlan.tests).toContain("test/registry.test.ts");
    expect(tagPlan.tests).not.toContain("test/sentinelIncidentsCli.test.ts");
    expect(tagPlan.tests).not.toContain("test/resourcePaging.test.ts");
    expect(tagPlan.tests).not.toContain("test/remainingPaging.test.ts");
    expect(tagPlan.tests).not.toContain("test/kqlValidation.test.ts");
    expect(tagPlan.tests).not.toContain("test/keyvaultReads.test.ts");

    const acrPlan = planSelectiveRun(["src/commands/acr.ts"], ROOT);
    expect(acrPlan.mode).toBe("selective");
    expect(acrPlan.tests).toContain("test/acrReads.test.ts");
    expect(acrPlan.tests).toContain("test/acrReadsCli.test.ts");
    expect(acrPlan.tests).toContain("test/acrMetadata.test.ts");
    expect(acrPlan.tests).not.toContain("test/monitorReadsCli.test.ts");

    const doctorPlan = planSelectiveRun(["src/commands/doctor.ts"], ROOT);
    expect(doctorPlan.mode).toBe("selective");
    expect(doctorPlan.tests).toContain("test/doctor.test.ts");
    expect(doctorPlan.tests).toContain("test/writeStatusCli.test.ts");
    expect(doctorPlan.tests).toContain("test/routerCli.test.ts");
    expect(doctorPlan.tests).toContain("test/cli.test.ts");
    expect(doctorPlan.tests).not.toContain("test/acrReadsCli.test.ts");

    const subPlan = planSelectiveRun(["src/commands/sub.ts"], ROOT);
    expect(subPlan.mode).toBe("selective");
    expect(subPlan.tests).toContain("test/cli.test.ts");
    expect(subPlan.tests).toContain("test/toonCompatibility.test.ts");
    expect(subPlan.tests).toContain("test/resourcePaging.test.ts");
    expect(subPlan.tests).not.toContain("test/remainingPaging.test.ts");

    const apiPlan = planSelectiveRun(["src/commands/api.ts"], ROOT);
    expect(apiPlan.mode).toBe("selective");
    expect(apiPlan.tests).toContain("test/cli.test.ts");
    expect(apiPlan.tests).toContain("test/toonCompatibility.test.ts");
    expect(apiPlan.tests).toContain("test/opStatus.test.ts");

    const monitorPlan = planSelectiveRun(["src/commands/monitor.ts"], ROOT);
    expect(monitorPlan.mode).toBe("selective");
    expect(monitorPlan.tests).toContain("test/benchmarkHarness.test.ts");
    expect(monitorPlan.tests).not.toContain("test/routerCli.test.ts");

    const rolePlan = planSelectiveRun(["src/commands/role.ts"], ROOT);
    expect(rolePlan.mode).toBe("selective");
    expect(rolePlan.tests).toContain("test/benchmarkHarness.test.ts");
    expect(rolePlan.tests).not.toContain("test/routerCli.test.ts");

    for (const routerHandler of ["src/commands/rbac.ts", "src/commands/activity.ts", "src/commands/logs.ts"]) {
      const plan = planSelectiveRun([routerHandler], ROOT);
      expect(plan.mode).toBe("selective");
      expect(plan.tests).toContain("test/routerCli.test.ts");
    }

    const sentinelPlan = planSelectiveRun(["src/commands/sentinel.ts"], ROOT);
    expect(sentinelPlan.mode).toBe("selective");
    expect(sentinelPlan.tests).toContain("test/benchmarkHarness.test.ts");
    expect(sentinelPlan.tests).toContain("test/identifiers.test.ts");
    expect(sentinelPlan.tests).toContain("test/remainingPaging.test.ts");
    expect(sentinelPlan.tests).not.toContain("test/resourcePaging.test.ts");
  });

  it("traverses fixture helpers for leaf changes while keeping full-suite fallback for fixture edits", () => {
    const dir = mkdtempSync(join(tmpdir(), "az-axi-selective-fixture-edge-"));
    try {
      mkdirSync(join(dir, "src/lib"), { recursive: true });
      mkdirSync(join(dir, "test/fixtures"), { recursive: true });
      writeFileSync(join(dir, "src/lib/freshLeaf.ts"), "export const value = 1;\n");
      writeFileSync(join(dir, "test/fixtures/freshHelper.ts"), "import { value /* leaf's value; */ } from \"../../src/lib/freshLeaf.js\";\nexport const wrapped = value + 1;\n");
      writeFileSync(join(dir, "test/freshDirect.test.ts"), "import { value } from \"../src/lib/freshLeaf.js\";\nexport const a = value;\n");
      writeFileSync(join(dir, "test/freshFixtureConsumer.test.ts"), "import { wrapped } from \"./fixtures/freshHelper.js\";\nexport const b = wrapped;\n");

      const leafPlan = planSelectiveRun(["src/lib/freshLeaf.ts"], dir);
      expect(leafPlan.mode).toBe("selective");
      expect(leafPlan.tests).toEqual([
        "test/freshDirect.test.ts",
        "test/freshFixtureConsumer.test.ts",
      ]);

      const fixtureEditPlan = planSelectiveRun(["test/fixtures/freshHelper.ts"], dir);
      expect(fixtureEditPlan.mode).toBe("full");
      expect(fixtureEditPlan.reasons.some((reason) => reason.includes("test/fixtures/freshHelper.ts"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("follows resolved local helpers outside the initial scan roots and Vite query-qualified imports", () => {
    const dir = mkdtempSync(join(tmpdir(), "az-axi-selective-root-query-"));
    try {
      mkdirSync(join(dir, "src/lib"), { recursive: true });
      mkdirSync(join(dir, "test"), { recursive: true });
      writeFileSync(join(dir, "src/lib/freshLeaf.ts"), "export const value = 1;\n");
      writeFileSync(join(dir, "rootHelper.ts"), "import { value } from \"./src/lib/freshLeaf.js\";\nexport const fromRoot = value;\n");
      writeFileSync(join(dir, "test/freshDirect.test.ts"), "import { value } from \"../src/lib/freshLeaf.js\";\nexport const a = value;\n");
      writeFileSync(join(dir, "test/freshRootHelper.test.ts"), "import { fromRoot } from \"../rootHelper.js\";\nexport const b = fromRoot;\n");
      writeFileSync(join(dir, "test/freshRawQuery.test.ts"), "import rawLeaf from \"../src/lib/freshLeaf.ts?raw\";\nexport const c = rawLeaf;\n");

      const leafPlan = planSelectiveRun(["src/lib/freshLeaf.ts"], dir);
      expect(leafPlan.mode).toBe("selective");
      expect(leafPlan.tests).toEqual([
        "test/freshDirect.test.ts",
        "test/freshRawQuery.test.ts",
        "test/freshRootHelper.test.ts",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("selects benchmarkHarness.test.ts for every handler replayed by benchmark scenarios", () => {
    const handlerFileByCommand: Record<string, string> = {
      "deny-assignment": "src/commands/denyAssignment.ts",
    };
    const replayedHandlers = new Set<string>();
    for (const scenario of scenarios) {
      const leaf = COMMAND_LEAVES.find((candidate) => {
        const paths = [candidate.path, ...("aliases" in candidate ? candidate.aliases : [])];
        return paths.some((path) => {
          const tokens = path.split(" ");
          return tokens.every((token, index) => scenario.argv[index] === token);
        });
      });
      expect(leaf, `scenario ${scenario.name} must resolve to a command leaf`).toBeDefined();
      const handlerPath = "handlerPath" in leaf! ? leaf!.handlerPath : leaf!.path;
      const command = handlerPath.split(" ")[0]!;
      replayedHandlers.add(handlerFileByCommand[command] ?? `src/commands/${command}.ts`);
    }
    for (const handlerFile of replayedHandlers) {
      const plan = planSelectiveRun([handlerFile], ROOT);
      expect(plan.mode, `${handlerFile} must resolve selectively`).toBe("selective");
      expect(plan.tests, `${handlerFile} must select test/benchmarkHarness.test.ts`).toContain("test/benchmarkHarness.test.ts");
    }
  });

  it("discovers Vitest .spec and JavaScript test suites importing a changed leaf", () => {
    const dir = mkdtempSync(join(tmpdir(), "az-axi-selective-vitest-patterns-"));
    try {
      mkdirSync(join(dir, "src/lib"), { recursive: true });
      mkdirSync(join(dir, "test"), { recursive: true });
      writeFileSync(join(dir, "src/lib/freshLeaf.ts"), "export const value = 1;\n");
      writeFileSync(join(dir, "test/freshLeaf.test.ts"), "import { value } from \"../src/lib/freshLeaf.js\";\nexport const a = value;\n");
      writeFileSync(join(dir, "test/freshLeaf.spec.ts"), "import { value } from \"../src/lib/freshLeaf.js\";\nexport const b = value;\n");
      writeFileSync(join(dir, "test/freshLeaf.spec.js"), "import { value } from \"../src/lib/freshLeaf.js\";\nexport const c = value;\n");
      writeFileSync(join(dir, "test/freshLeaf.test.mjs"), "import { value } from \"../src/lib/freshLeaf.js\";\nexport const d = value;\n");

      const leafPlan = planSelectiveRun(["src/lib/freshLeaf.ts"], dir);
      expect(leafPlan.mode).toBe("selective");
      expect(leafPlan.tests).toEqual([
        "test/freshLeaf.spec.js",
        "test/freshLeaf.spec.ts",
        "test/freshLeaf.test.mjs",
        "test/freshLeaf.test.ts",
      ]);

      const specPlan = planSelectiveRun(["test/freshLeaf.spec.ts"], dir);
      expect(specPlan.mode).toBe("selective");
      expect(specPlan.tests).toEqual(["test/freshLeaf.spec.ts"]);

      const jsSpecPlan = planSelectiveRun(["test/freshLeaf.spec.js"], dir);
      expect(jsSpecPlan.mode).toBe("selective");
      expect(jsSpecPlan.tests).toEqual(["test/freshLeaf.spec.js"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("follows quoted and template-literal dynamic imports for mixed consumers without manual map entries", () => {
    const dir = mkdtempSync(join(tmpdir(), "az-axi-selective-graph-"));
    try {
      mkdirSync(join(dir, "src/lib"), { recursive: true });
      mkdirSync(join(dir, "test"), { recursive: true });
      writeFileSync(join(dir, "src/lib/freshLeaf.ts"), "export const value = 1;\n");
      writeFileSync(join(dir, "test/freshLeafDynamic.test.ts"), "export async function load() { return import(\"../src/lib/freshLeaf.js\"); }\n");
      writeFileSync(join(dir, "test/freshLeafTemplate.test.ts"), "export async function load() { return import(`../src/lib/freshLeaf.js`); }\n");
      const plan = planSelectiveRun(["src/lib/freshLeaf.ts"], dir);
      expect(plan.mode).toBe("selective");
      expect(plan.tests).toEqual([
        "test/freshLeafDynamic.test.ts",
        "test/freshLeafTemplate.test.ts",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("preserves module-evaluation dependencies through chained static re-exports", () => {
    const dir = mkdtempSync(join(tmpdir(), "az-axi-selective-reexport-"));
    try {
      mkdirSync(join(dir, "src/lib"), { recursive: true });
      mkdirSync(join(dir, "test"), { recursive: true });
      writeFileSync(join(dir, "src/lib/leaf.ts"), "export const foo = 1;\n");
      writeFileSync(join(dir, "src/lib/barrel1.ts"), "export { foo as bar } from \"./leaf.js\";\nexport const other = 2;\n");
      writeFileSync(join(dir, "src/lib/barrel2.ts"), "export { bar as baz, other } from \"./barrel1.js\";\n");
      writeFileSync(join(dir, "test/bazConsumer.test.ts"), "import { baz } from \"../src/lib/barrel2.js\";\nexport const x = baz;\n");
      writeFileSync(join(dir, "test/otherConsumer.test.ts"), "import { other } from \"../src/lib/barrel2.js\";\nexport const y = other;\n");
      const plan = planSelectiveRun(["src/lib/leaf.ts"], dir);
      expect(plan.mode).toBe("selective");
      expect(plan.tests).toEqual(["test/bazConsumer.test.ts", "test/otherConsumer.test.ts"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("selects the inventory test when a mapped test path is renamed or deleted", () => {
    const dir = mkdtempSync(join(tmpdir(), "az-axi-selective-mapped-rename-"));
    try {
      mkdirSync(join(dir, "test"), { recursive: true });
      writeFileSync(join(dir, "test/tagCommand.test.ts"), "export const renamed = true;\n");
      writeFileSync(join(dir, "test/testSelective.test.ts"), "export const inventory = true;\n");
      const plan = planSelectiveRun(["test/tagUpdate.test.ts", "test/tagCommand.test.ts"], dir);
      expect(plan.mode).toBe("selective");
      expect(plan.tests).toEqual(["test/tagCommand.test.ts", "test/testSelective.test.ts"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("preserves tests that import a CLI entrypoint reaching a changed leaf", () => {
    const dir = mkdtempSync(join(tmpdir(), "az-axi-selective-entrypoint-"));
    try {
      mkdirSync(join(dir, "src/bin"), { recursive: true });
      mkdirSync(join(dir, "src/lib"), { recursive: true });
      mkdirSync(join(dir, "test"), { recursive: true });
      writeFileSync(join(dir, "src/lib/hook.ts"), "export function sessionSummary() { return \"ok\"; }\n");
      writeFileSync(join(dir, "src/bin/az-axi-hook.ts"), "import { sessionSummary } from \"../lib/hook.js\";\nexport const runHook = () => sessionSummary();\n");
      writeFileSync(join(dir, "test/hookEntrypoint.test.ts"), "import { runHook } from \"../src/bin/az-axi-hook.js\";\nexport const out = runHook();\n");
      const plan = planSelectiveRun(["src/lib/hook.ts"], dir);
      expect(plan.mode).toBe("selective");
      expect(plan.tests).toEqual(["test/hookEntrypoint.test.ts"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("classifies both paths when git renames a shared test helper into docs", () => {
    const dir = mkdtempSync(join(tmpdir(), "az-axi-selective-rename-"));
    try {
      const git = (args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      git(["init", "-b", "main"]);
      git(["config", "user.email", "test@example.com"]);
      git(["config", "user.name", "Test"]);
      mkdirSync(join(dir, "test"), { recursive: true });
      mkdirSync(join(dir, "docs"), { recursive: true });
      writeFileSync(join(dir, "test/samples.ts"), "export const sample = 1;\n");
      git(["add", "."]);
      git(["commit", "-m", "initial"]);
      git(["mv", "test/samples.ts", "docs/samples.md"]);
      const changed = getChangedFiles("HEAD", dir);
      expect(changed.error).toBeUndefined();
      expect(changed.files).toEqual(["docs/samples.md", "test/samples.ts"]);
      const plan = planSelectiveRun(changed.files, dir);
      expect(plan.mode).toBe("full");
      expect(plan.reasons.some((reason) => reason.includes("test/samples.ts"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs all SKILL.md consumer tests and the identifier guard when SKILL.md changes", () => {
    const plan = planSelectiveRun(["skills/az-axi/SKILL.md"], ROOT);
    expect(plan.mode).toBe("selective");
    expect(plan.tests).toEqual([
      "test/agentGuideCli.test.ts",
      "test/benchmarkHarness.test.ts",
      "test/identifiers.test.ts",
      "test/registry.test.ts",
      "test/skill.test.ts",
    ]);
  });

  it("runs the changed test file and the identifier guard when a single test changes", () => {
    const plan = planSelectiveRun(["test/time.test.ts"], ROOT);
    expect(plan.mode).toBe("selective");
    expect(plan.tests).toEqual(["test/identifiers.test.ts", "test/time.test.ts"]);
  });

  it("includes the identifier guard on leaf library changes", () => {
    const plan = planSelectiveRun(["src/lib/kusto.ts"], ROOT);
    expect(plan.mode).toBe("selective");
    expect(plan.tests).toContain("test/identifiers.test.ts");
  });

  it("ignores docs files when mixed with a leaf source file", () => {
    const plan = planSelectiveRun(["README.md", "src/lib/kusto.ts"], ROOT);
    expect(plan.mode).toBe("selective");
    expect(plan.tests).toContain("test/kusto.test.ts");
  });

  it("falls back to the full suite when a leaf change also touches a shared file", () => {
    const plan = planSelectiveRun(["src/lib/kusto.ts", "src/lib/client.ts"], ROOT);
    expect(plan.mode).toBe("full");
    expect(plan.reasons.some((reason) => reason.includes("src/lib/client.ts"))).toBe(true);
  });

  it("keeps explicit code and test lists aligned with disk and verifies every source file resolves cleanly", () => {
    for (const filePath of FULL_SUITE_EXACT) {
      expect(existsSync(join(ROOT, filePath)), `${filePath} must exist`).toBe(true);
    }
    for (const [sourceFile, tests] of Object.entries(LEAF_TEST_MAP)) {
      expect(existsSync(join(ROOT, sourceFile)), `${sourceFile} must exist`).toBe(true);
      expect(tests.length, `${sourceFile} must map to at least one test`).toBeGreaterThan(0);
      for (const testFile of tests) {
        expect(existsSync(join(ROOT, testFile)), `${testFile} must exist`).toBe(true);
      }
    }
    for (const [testFile, handlers] of Object.entries(REGISTRY_SCOPED_TESTS)) {
      expect(existsSync(join(ROOT, testFile)), `${testFile} must exist`).toBe(true);
      expect(handlers.size, `${testFile} must list at least one handler`).toBeGreaterThan(0);
      for (const handlerFile of handlers) {
        expect(existsSync(join(ROOT, handlerFile)), `${handlerFile} must exist`).toBe(true);
      }
    }
    for (const srcFile of walkTs("src")) {
      const plan = planSelectiveRun([srcFile], ROOT);
      expect(plan.mode === "full" || (plan.mode === "selective" && plan.tests.length > 0), `${srcFile} must resolve to selective tests or full fallback`).toBe(true);
    }
  });
});
