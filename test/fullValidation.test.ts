import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");

it.each([
  ["test", 'it.skip("skipped case", () => {})', "skipped case"],
  ["test", 'it.todo("unfinished case")', "unfinished case"],
  ["src", 'describe.skip("suite", () => it("nested case", () => {}))', "nested case"],
  ["src", 'it("runtime case", (ctx) => ctx.skip())', "runtime case"],
  ["test", 'it.only("focused case", () => {})', "allowOnly"],
])("rejects %s/guard.test.js with %s", (directory, source, diagnostic) => {
  const fixture = mkdtempSync(join(tmpdir(), "az-axi-vitest-"));
  try {
    mkdirSync(join(fixture, directory));
    writeFileSync(join(fixture, directory, "guard.test.js"), source);
    const result = spawnSync(process.execPath, [
      join(root, "node_modules/vitest/vitest.mjs"), "run", "--globals",
      "--root", fixture, "--config", join(root, "scripts/vitest.full.ts"),
    ], { encoding: "utf8", env: { ...process.env, CI: "", NO_COLOR: "1" } });
    const output = result.stdout + result.stderr;
    expect(result.status, output).toBe(1);
    expect(output).toContain(diagnostic);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
