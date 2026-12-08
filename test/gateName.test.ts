import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { gateHits } from "./support/gateName";

const root = resolve(import.meta.dirname, "..");
describe("gate name guard", () => {
  it("finds no gate name in instruction files or docs", () => {
    const hits = gateHits(root);
    expect(hits).toEqual([]);
    expect(existsSync(join(root, ".no-mistakes.yaml"))).toBe(false);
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

  it("flags the dotted configuration name in instruction files", () => {
    const dir = mkdtempSync(join(tmpdir(), "gate-"));
    writeFileSync(join(dir, "README.md"), "The .no-mistakes.yaml file controls merges.\n");
    expect(gateHits(dir)).toHaveLength(1);
  });

  it("scans mdx documents under docs", () => {
    const dir = mkdtempSync(join(tmpdir(), "gate-"));
    mkdirSync(join(dir, "docs"));
    writeFileSync(join(dir, "docs", "guide.mdx"), "Merges are gated by no-mistakes.\n");
    expect(gateHits(dir)).toHaveLength(1);
  });

  it("flags a historical line that also describes the replacement gate", () => {
    const dir = mkdtempSync(join(tmpdir(), "gate-"));
    writeFileSync(join(dir, "AGENTS.md"), "no-mistakes was replaced by pnpm run test:selective.\n");
    expect(gateHits(dir)).toHaveLength(1);
  });
});
