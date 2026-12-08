import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const gateName = /(?<![\w/-])no-mistakes(?![\w-])/i;

function markdownFiles(root: string, dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return path === join(root, "docs", "design") ? [] : markdownFiles(root, path);
    return /\.mdx?$/i.test(name) && !/^CHANGELOG/i.test(name) ? [path] : [];
  });
}

export function gateHits(root: string): string[] {
  const files = [
    ...["AGENTS.md", "CLAUDE.md", "CONTRIBUTING.md", "README.md"].map((name) => join(root, name)).filter(existsSync),
    ...(existsSync(join(root, "docs")) ? markdownFiles(root, join(root, "docs")) : []),
  ];
  return files.flatMap((file) =>
    readFileSync(file, "utf8").split("\n").flatMap((line, index) =>
      gateName.test(line) ? [`${relative(root, file)}:${index + 1}: ${line.trim()}`] : [],
    ),
  );
}
