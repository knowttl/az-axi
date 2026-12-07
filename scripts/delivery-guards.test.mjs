import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";

test("router suite starts no child process for private file access on win32", () => {
  const result = spawnSync(process.execPath, [
    "scripts/isolated-run.mjs", "node_modules/.bin/vitest", "run", "test/routerCli.test.ts",
    "-t", "starts no child process for private file access on win32",
  ], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("smoke script makes exactly one spawned binary check", () => {
  const source = readFileSync(new URL("./smoke.mjs", import.meta.url), "utf8");
  assert.equal(source.match(/^check\(/gm)?.length, 1);
});
