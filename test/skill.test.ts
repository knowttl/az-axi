import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { skillMarkdown } from "../src/lib/skill.js";

const readSkill = () => readFileSync(new URL("../skills/az-axi/SKILL.md", import.meta.url), "utf8").replace(/\r\n/g, "\n");

describe("packaged agent skill", () => {
  it("matches the committed SKILL.md generated from code", () => {
    expect(readSkill()).toBe(skillMarkdown());
  });

  it.each([
    ["generated", skillMarkdown()],
    ["packaged", readSkill()],
  ])("exposes valid discovery metadata in the %s skill", (_source, skill) => {
    const match = skill.match(/^---\n([\s\S]*?)\n---\n/);
    expect(match).not.toBeNull();
    expect(parse(match![1]!)).toEqual({
      name: "az-axi",
      description: "Inspect Azure subscriptions, resources, RBAC, activity, Defender, Sentinel, network, policy, and Log Analytics. Reads and writes follow the identity's Azure access. Named writes preview first and need human approval and explicit execution, and the raw api passthrough sends writes directly.",
      "user-invocable": false,
    });
  });

  it("stays static and non-interactive", () => {
    const skill = readSkill();
    // No live state: the static skill never carries session data.
    expect(skill).not.toMatch(/\(token\)|tenantId|subscriptionId/);
    // Runnable command forms use the non-interactive npx invocation; the only
    // bare `az-axi ...` names are the generated registry table identifiers.
    const table = skill.split("<!-- command-registry:start -->")[1]!.split("<!-- command-registry:end -->")[0]!;
    const prose = skill.replace(table, "");
    for (const line of prose.split("\n")) {
      if (line.includes("`az-axi ")) expect(line).toContain("npx -y @knowttl/az-axi");
    }
    expect(skill).toContain("npx -y @knowttl/az-axi");
  });
});
