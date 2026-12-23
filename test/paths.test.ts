import { describe, expect, it } from "vitest";
import { collapseHomeDirectory } from "../src/lib/paths.js";

describe("collapseHomeDirectory", () => {
  it.each([
    ["ordinary home", "/home/ab/.config/az-axi/config.json", "/home/ab", "~/.config/az-axi/config.json"],
    ["partial prefix", "/home/abc/x", "/home/ab", "/home/abc/x"],
    ["root home", "/tmp/x", "/", "~/tmp/x"],
    ["trailing separator", "/home/ab/x", "/home/ab/", "~/x"],
    ["empty home", "/tmp/x", "", "/tmp/x"],
    ["Windows home", "C:\\Users\\ab\\config.json", "C:\\Users\\ab", "~\\config.json"],
    ["Windows partial prefix", "C:\\Users\\abc\\config.json", "C:\\Users\\ab", "C:\\Users\\abc\\config.json"],
  ])("shortens only paths inside the home directory: %s", (_case, path, home, expected) => {
    expect(collapseHomeDirectory(path, home)).toBe(expected);
  });
});
