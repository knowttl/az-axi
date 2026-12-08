import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const gateName = /(?<![.\w/-])no-mistakes(?![\w-])/i;

export function lineHitsGate(line: string): boolean {
  return gateName.test(line);
}

export function docFile(name: string): boolean {
  return /\.md$/i.test(name) && !/^CHANGELOG/i.test(name);
}

export function docFiles(root: string): string[] {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return path === join(root, "docs", "design") ? [] : walk(path);
      return docFile(name) ? [path] : [];
    });
  return [
    ...["AGENTS.md", "CLAUDE.md", "CONTRIBUTING.md", "README.md"].map((name) => join(root, name)).filter(existsSync),
    ...(existsSync(join(root, "docs")) ? walk(join(root, "docs")) : []),
  ];
}

export function gateHits(root: string): string[] {
  return docFiles(root).flatMap((file) =>
    readFileSync(file, "utf8").split("\n").flatMap((line, index) =>
      lineHitsGate(line) ? [`${relative(root, file)}:${index + 1}: ${line.trim()}`] : [],
    ),
  );
}
