import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runSmoke } from "../scripts/smoke.mjs";

describe("script test discovery", () => {
  it("keeps every test file where the required test command discovers it", () => {
    const stray = readdirSync(new URL("../scripts/", import.meta.url)).filter((name) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(name));
    expect(stray).toEqual([]);
  });

  it("enforces the single built-binary smoke launch inside the vitest suite", () => {
    const launches: string[][] = [];
    runSmoke((_command: string, args: string[]) => {
      launches.push(args);
      return { status: 2, stdout: "", stderr: "" };
    });
    expect(launches).toHaveLength(1);
    expect(launches[0]).toContain("dist/bin/az-axi.js");
    const sidecarChecks = readdirSync(new URL("./", import.meta.url)).filter((name) => /\.check\.[cm]?[jt]sx?$/.test(name));
    expect(sidecarChecks).toEqual([]);
  });
});
