import assert from "node:assert/strict";
import { test } from "node:test";
import { runSmoke } from "../scripts/smoke.mjs";

test("smoke run launches the built binary exactly once", () => {
  const launches = [];
  runSmoke((command, args) => {
    launches.push(args);
    return { status: 2, stdout: "", stderr: "" };
  });
  assert.equal(launches.length, 1);
  assert.ok(launches[0].includes("dist/bin/az-axi.js"));
});
