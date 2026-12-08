import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isGateLine } from "../scripts/gatePhrases.ts";

const root = resolve(import.meta.dirname, "..");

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
        isGateLine(line) ? [`${relative(root, file)}:${index + 1}: ${line.trim()}`] : [],
      ),
    );
    expect(hits).toEqual([]);
  });
});
