import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { docFile, gateHits, lineHitsGate } from "./support/gateName";

const root = resolve(import.meta.dirname, "..");

describe("gate name guard", () => {
  it("finds no gate name in instruction files or docs", () => {
    const hits = gateHits(root);
    expect(hits).toEqual([]);
    expect(existsSync(join(root, ".no-mistakes.yaml"))).toBe(false);
  });

  it("allows an explicit historical reference", () => {
    expect(lineHitsGate("The no-mistakes gate was retired and replaced by the local check.")).toBe(false);
    expect(lineHitsGate("Formerly this repo used no-mistakes before merge.")).toBe(false);
  });

  it("flags the retired config name as a current control", () => {
    expect(lineHitsGate("The .no-mistakes.yaml file still controls merges.")).toBe(true);
    expect(lineHitsGate("Merges are configured in .no-mistakes.yaml.")).toBe(true);
    expect(lineHitsGate("The no-mistakes gate is retired but still controls merges.")).toBe(true);
  });

  it("scans mdx files and design docs", () => {
    expect(docFile("policy.mdx")).toBe(true);
    expect(docFile("CHANGELOG.md")).toBe(false);
    const dir = mkdtempSync(join(tmpdir(), "gate-"));
    mkdirSync(join(dir, "docs", "design"), { recursive: true });
    writeFileSync(join(dir, "docs", "design", "policy.md"), "Merges run through no-mistakes.\n");
    expect(gateHits(dir)).toHaveLength(1);
  });

  it("uses no phrase list or second runner", () => {
    expect(existsSync(join(root, "scripts", "gatePhrases.ts"))).toBe(false);
    expect(existsSync(join(root, "scripts", "gatePhrases.test.ts"))).toBe(false);
    expect(existsSync(join(root, "test", "gatePhrases.test.ts"))).toBe(false);
  });

  it("installs frozen dependencies in test:selective", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts["test:selective"]).toMatch(/pnpm install --frozen-lockfile --ignore-scripts/);
    expect(pkg.scripts["validate"]).not.toMatch(/gatePhrases/);
  });
});
