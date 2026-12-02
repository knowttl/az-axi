import { existsSync, readdirSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  DOCS_ONLY_EXACT,
  FULL_SUITE_EXACT,
  LEAF_TEST_MAP,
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

  it("skips tests on docs-only diffs", () => {
    const plan = planSelectiveRun(["README.md", "docs/safety.md", "CONTRIBUTING.md"], ROOT);
    expect(plan.mode).toBe("docs-only");
    expect(plan.tests).toEqual([]);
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
    "src/lib/client.ts",
    "src/lib/registry.ts",
    "src/lib/policy.ts",
    "src/lib/redact.ts",
    "src/lib/router.ts",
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
    expect(tagPlan.tests).not.toContain("test/sentinelIncidentsCli.test.ts");

    const acrPlan = planSelectiveRun(["src/commands/acr.ts"], ROOT);
    expect(acrPlan.mode).toBe("selective");
    expect(acrPlan.tests).toContain("test/acrReads.test.ts");
    expect(acrPlan.tests).toContain("test/acrReadsCli.test.ts");
    expect(acrPlan.tests).toContain("test/acrMetadata.test.ts");
    expect(acrPlan.tests).not.toContain("test/monitorReadsCli.test.ts");
  });

  it("runs skill tests when SKILL.md changes", () => {
    const plan = planSelectiveRun(["skills/az-axi/SKILL.md"], ROOT);
    expect(plan.mode).toBe("selective");
    expect(plan.tests).toEqual(["test/skill.test.ts"]);
  });

  it("runs only the changed test file when a single test changes", () => {
    const plan = planSelectiveRun(["test/time.test.ts"], ROOT);
    expect(plan.mode).toBe("selective");
    expect(plan.tests).toEqual(["test/time.test.ts"]);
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

  it("keeps explicit fallback, docs, and leaf lists aligned with files on disk", () => {
    for (const filePath of [...DOCS_ONLY_EXACT, ...FULL_SUITE_EXACT]) {
      expect(existsSync(join(ROOT, filePath)), `${filePath} must exist`).toBe(true);
    }
    for (const [sourceFile, tests] of Object.entries(LEAF_TEST_MAP)) {
      expect(existsSync(join(ROOT, sourceFile)), `${sourceFile} must exist`).toBe(true);
      expect(tests.length, `${sourceFile} must map to at least one test`).toBeGreaterThan(0);
      for (const testFile of tests) {
        expect(existsSync(join(ROOT, testFile)), `${testFile} must exist`).toBe(true);
      }
    }
    const accounted = new Set<string>([...FULL_SUITE_EXACT, ...Object.keys(LEAF_TEST_MAP)]);
    const unmappedSrc = walkTs("src").filter((filePath) => !accounted.has(filePath));
    expect(unmappedSrc).toEqual([]);
  });
});
