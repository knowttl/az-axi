import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { isGateLine } from "./gatePhrases.ts";

describe("gate phrase guard", () => {
  it("flags gate wording before the tool name", () => {
    for (const line of [
      "The merge gate is no-mistakes.",
      "Our gate: no-mistakes runs review and tests.",
      "The validation pipeline uses no-mistakes.",
      "Checks run through no-mistakes before merge.",
    ]) assert.equal(isGateLine(line), true, line);
  });

  it("allows lines that do not mention the tool", () => {
    assert.equal(isGateLine("The maintainer's merge gate runs `pnpm run test:selective` and an independent review."), false);
  });

  it("installs frozen dependencies in the gate script", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { scripts: Record<string, string> };
    assert.match(pkg.scripts["test:selective"] ?? "", /pnpm install --frozen-lockfile --ignore-scripts/);
  });
});
