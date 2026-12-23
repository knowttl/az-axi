import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { COMMAND_LEAVES, commandEffectsDocument } from "../src/lib/registry.js";

const FILE = new URL("../command-effects.json", import.meta.url);
type Effects = { tool: string; commands: Array<{ command: string; effect: string; note?: string }> };

describe("command-effects.json", () => {
  const committed = JSON.parse(readFileSync(FILE, "utf8")) as Effects;
  const effect = new Map(committed.commands.map((row) => [row.command, row.effect]));

  it("matches the runtime-enforced registry it is generated from", () => {
    expect(readFileSync(FILE, "utf8")).toBe(commandEffectsDocument());
    expect(committed.tool).toBe("az-axi");
    expect(committed.commands.map((row) => row.command)).toEqual(COMMAND_LEAVES.flatMap((leaf) => [leaf.path, ...("aliases" in leaf ? leaf.aliases : [])]));
  });

  it("never labels a write or destructive leaf as a read", () => {
    for (const leaf of COMMAND_LEAVES) {
      if (leaf.effect === "write" || leaf.effect === "destructive") expect(effect.get(leaf.path), leaf.path).toBe("write");
    }
    expect(effect.get("api")).toBe("dynamic");
    expect(effect.get("defender alerts update")).toBe("write");
    for (const command of ["config init", "config path", "setup hooks"]) expect(effect.get(command), command).toBe("local");
    expect(committed.commands.every((row) => ["read", "write", "dynamic", "local"].includes(row.effect))).toBe(true);
  });
});
