import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("script test discovery", () => {
  it("keeps every test file where the required test command discovers it", () => {
    const stray = readdirSync(new URL("../scripts/", import.meta.url)).filter((name) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(name));
    expect(stray).toEqual([]);
  });
});
