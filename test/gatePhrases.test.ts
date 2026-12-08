import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const GATE_PHRASES = [
  ".no-mistakes.yaml",
  "no-mistakes gate",
  "no-mistakes pipeline",
  "no-mistakes check",
  "no-mistakes review",
  "no-mistakes validat",
  "no_ci",
];

function docFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return docFiles(path);
    return /\.mdx?$/i.test(name) && !/^CHANGELOG/i.test(name) ? [path] : [];
  });
}

describe("instruction files and docs", () => {
  it("do not describe no-mistakes as the current gate", () => {
    const files = [
      ...["AGENTS.md", "CLAUDE.md", "CONTRIBUTING.md", "README.md"].map((name) => join(root, name)).filter(existsSync),
      ...docFiles(join(root, "docs")),
    ];
    const hits = files.flatMap((file) =>
      readFileSync(file, "utf8").split("\n").flatMap((line, index) =>
        GATE_PHRASES.some((phrase) => line.toLowerCase().includes(phrase)) ? [`${relative(root, file)}:${index + 1}: ${line.trim()}`] : [],
      ),
    );
    expect(hits).toEqual([]);
  });
});
