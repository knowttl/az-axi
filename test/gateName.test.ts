import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const gateName = /(?<![.\w/-])no-mistakes(?![\w-])/i;

function markdownFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return path === join(root, "docs", "design") ? [] : markdownFiles(path);
    return /\.md$/i.test(name) && !/^CHANGELOG/i.test(name) ? [path] : [];
  });
}

describe("gate name guard", () => {
  it("finds no gate name in instruction files or docs", () => {
    const files = [
      ...["AGENTS.md", "CLAUDE.md", "CONTRIBUTING.md", "README.md"].map((name) => join(root, name)).filter(existsSync),
      ...(existsSync(join(root, "docs")) ? markdownFiles(join(root, "docs")) : []),
    ];
    const hits = files.flatMap((file) =>
      readFileSync(file, "utf8").split("\n").flatMap((line, index) =>
        gateName.test(line) ? [`${relative(root, file)}:${index + 1}: ${line.trim()}`] : [],
      ),
    );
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
});
