import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installHooks, run } from "../src/commands/setup.js";

// Installer behavior uses temporary fixtures; target policy has separate real-filesystem tests.
vi.mock("../src/lib/hookTarget.js", () => ({ assertDurableHookTarget: vi.fn() }));

let dir: string;
let savedPath: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "az-axi-setup-"));
  savedPath = process.env.PATH;
});

afterEach(() => {
  if (savedPath === undefined) delete process.env.PATH;
  else process.env.PATH = savedPath;
  rmSync(dir, { recursive: true, force: true });
});

function claudeHooks(home: string): unknown[] {
  const settings = JSON.parse(readFileSync(join(home, ".claude/settings.json"), "utf8"));
  return settings.hooks.SessionStart.flatMap((group: { hooks: unknown[] }) => group.hooks);
}

describe("setup hooks", () => {
  it("rejects unknown actions and stray arguments before touching the home directory", async () => {
    await expect(run(["bogus"])).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(run(["hooks", "extra"])).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(run(["hooks", "--org", "x"])).rejects.toMatchObject({ code: "UNKNOWN_FLAG" });
    expect(existsSync(join(dir, "home"))).toBe(false);
  });

  it("reports a missing hook entry point instead of installing", async () => {
    // Under vitest no az-axi-hook binary sits next to the runner.
    await expect(run(["hooks"])).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("refuses an incomplete package before creating agent configuration", async () => {
    const home = join(dir, "home");
    const entry = join(dir, "pkg/dist/bin/az-axi-hook.js");
    mkdirSync(dirname(entry), { recursive: true });
    writeFileSync(entry, "");
    await expect(installHooks({ homeDir: home, execPath: entry })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(existsSync(home)).toBe(false);
  });

  it("installs the hook entry point for every agent and is idempotent", async () => {
    const home = join(dir, "home");
    // A dist-shaped path, as installed: the SDK install policy only accepts
    // entries that look like a built binary, never a bare temp file.
    const entry = join(dir, "pkg/dist/bin/az-axi-hook.js");
    mkdirSync(dirname(entry), { recursive: true });
    writeFileSync(entry, "");
    mkdirSync(join(dir, "pkg/scripts"), { recursive: true });
    writeFileSync(join(dir, "pkg/scripts/claude-guard.mjs"), "");
    const first = await installHooks({ homeDir: home, execPath: entry });
    expect(first).toMatchObject({
      hooks: { status: "installed", claude: true, codex: true, opencode: true, claudeGuard: true },
      help: ["Restart your agent session to receive az-axi ambient context"],
    });
    // Absolute fallback: the entry is not on PATH in this test.
    expect(claudeHooks(home)).toContainEqual({ type: "command", command: entry, timeout: 10 });
    const settings = JSON.parse(readFileSync(join(home, ".claude/settings.json"), "utf8"));
    expect(settings.hooks.PreToolUse).toEqual([
      { matcher: "Bash", hooks: [{ type: "command", command: `${process.execPath} ${join(dir, "pkg/scripts/claude-guard.mjs")}`, timeout: 10 }] },
    ]);
    const snapshot = (path: string) => readFileSync(path, "utf8");
    const files = [
      join(home, ".claude/settings.json"),
      join(home, ".codex/hooks.json"),
      join(home, ".config/opencode/plugins/axi-az-axi.js"),
    ];
    for (const file of files) expect(existsSync(file)).toBe(true);
    expect(existsSync(join(home, ".codex/config.toml"))).toBe(false);
    const before = files.map(snapshot);
    const second = await installHooks({ homeDir: home, execPath: entry });
    expect(second.hooks).toMatchObject({ status: "installed" });
    expect(files.map(snapshot)).toEqual(before);
  });

  it.each(["missing", "existing", "invalid", "read-only", "symlinked"])("leaves a %s Codex config.toml byte for byte unchanged", async (kind) => {
    const home = join(dir, "home");
    const entry = join(dir, "pkg/dist/bin/az-axi-hook.js");
    mkdirSync(dirname(entry), { recursive: true });
    writeFileSync(entry, "");
    mkdirSync(join(dir, "pkg/scripts"), { recursive: true });
    writeFileSync(join(dir, "pkg/scripts/claude-guard.mjs"), "");
    const config = join(home, ".codex/config.toml");
    const content = kind === "invalid" ? "[features\nhooks = = true\n" : 'model = "example"\n[features]\nhooks = false\n';
    mkdirSync(join(home, ".codex"), { recursive: true });
    if (kind === "symlinked") {
      writeFileSync(join(dir, "shared-config.toml"), content);
      symlinkSync(join(dir, "shared-config.toml"), config);
    } else if (kind !== "missing") writeFileSync(config, content);
    if (kind === "read-only") chmodSync(config, 0o444);
    try {
      const files = [join(home, ".claude/settings.json"), join(home, ".codex/hooks.json"), join(home, ".config/opencode/plugins/axi-az-axi.js")];
      expect((await installHooks({ homeDir: home, execPath: entry })).hooks).toMatchObject({ status: "installed", claude: true, codex: true, opencode: true });
      const before = files.map((path) => [readFileSync(path, "utf8"), statSync(path).mtimeMs]);
      expect((await installHooks({ homeDir: home, execPath: entry })).hooks).toMatchObject({ status: "installed" });
      expect(files.map((path) => [readFileSync(path, "utf8"), statSync(path).mtimeMs])).toEqual(before);
      if (kind === "missing") expect(existsSync(config)).toBe(false);
      else expect(readFileSync(config).equals(Buffer.from(content))).toBe(true);
      if (kind === "symlinked") expect(lstatSync(config).isSymbolicLink()).toBe(true);
      if (kind === "read-only") expect(statSync(config).mode & 0o777).toBe(0o444);
    } finally {
      if (kind === "read-only") chmodSync(config, 0o644);
    }
  });

  it("reports partial with the reason and still installs the other agents when the plugin is unmanaged", async () => {
    const home = join(dir, "home");
    const entry = join(dir, "pkg/dist/bin/az-axi-hook.js");
    mkdirSync(dirname(entry), { recursive: true });
    writeFileSync(entry, "");
    mkdirSync(join(dir, "pkg/scripts"), { recursive: true });
    writeFileSync(join(dir, "pkg/scripts/claude-guard.mjs"), "");
    const plugin = join(home, ".config/opencode/plugins/axi-az-axi.js");
    mkdirSync(dirname(plugin), { recursive: true });
    writeFileSync(plugin, "// hand-written\n");
    const result = await installHooks({ homeDir: home, execPath: entry });
    expect(result.hooks).toMatchObject({ status: "partial", claude: true, codex: true, opencode: false });
    expect(result.help).toContain(`${plugin}: refusing to overwrite unmanaged OpenCode plugin`);
    expect(readFileSync(plugin, "utf8")).toBe("// hand-written\n");
  });

  it("reports partial with the failure when an older hook is still in place but this run could not update it", async () => {
    const home = join(dir, "home");
    const entry = join(dir, "pkg/dist/bin/az-axi-hook.js");
    mkdirSync(dirname(entry), { recursive: true });
    writeFileSync(entry, "");
    mkdirSync(join(dir, "pkg/scripts"), { recursive: true });
    writeFileSync(join(dir, "pkg/scripts/claude-guard.mjs"), "");
    const codex = join(home, ".codex");
    mkdirSync(codex, { recursive: true });
    writeFileSync(join(codex, "hooks.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "/old/az-axi-hook", timeout: 10 }] }] } }));
    chmodSync(join(codex, "hooks.json"), 0o444);
    chmodSync(codex, 0o555);
    try {
      const result = await installHooks({ homeDir: home, execPath: entry });
      expect(result.hooks).toMatchObject({ status: "partial", claude: true, codex: true, opencode: true });
      expect((result.help as string[]).some((line) => line.startsWith(`${join(codex, "hooks.json")}: `))).toBe(true);
    } finally {
      chmodSync(codex, 0o755);
      chmodSync(join(codex, "hooks.json"), 0o644);
    }
  });

  it("does not count a hook left under the legacy session_start name as installed", async () => {
    const home = join(dir, "home");
    const entry = join(dir, "pkg/dist/bin/az-axi-hook.js");
    mkdirSync(dirname(entry), { recursive: true });
    writeFileSync(entry, "");
    mkdirSync(join(dir, "pkg/scripts"), { recursive: true });
    writeFileSync(join(dir, "pkg/scripts/claude-guard.mjs"), "");
    const codex = join(home, ".codex");
    mkdirSync(codex, { recursive: true });
    const legacy = { type: "command", command: "/old/az-axi-hook", timeout: 10 };
    writeFileSync(join(codex, "hooks.json"), JSON.stringify({ hooks: { session_start: [legacy], SessionStart: [{ hooks: [{ ...legacy, command: entry }] }] } }));
    chmodSync(join(codex, "hooks.json"), 0o444);
    chmodSync(codex, 0o555);
    try {
      expect((await installHooks({ homeDir: home, execPath: entry })).hooks).toMatchObject({ status: "partial", codex: false });
    } finally {
      chmodSync(codex, 0o755);
      chmodSync(join(codex, "hooks.json"), 0o644);
    }
    expect((await installHooks({ homeDir: home, execPath: entry })).hooks).toMatchObject({ status: "installed", codex: true });
    expect(JSON.parse(readFileSync(join(codex, "hooks.json"), "utf8")).hooks.session_start).toBeUndefined();
  });

  it("prefers the portable binary name once the entry is on PATH", async () => {
    const home = join(dir, "home");
    const bin = join(dir, "bin");
    mkdirSync(bin, { recursive: true });
    const entry = join(dir, "pkg/dist/bin/az-axi-hook.js");
    mkdirSync(dirname(entry), { recursive: true });
    writeFileSync(entry, "");
    mkdirSync(join(dir, "pkg/scripts"), { recursive: true });
    writeFileSync(join(dir, "pkg/scripts/claude-guard.mjs"), "");
    symlinkSync(entry, join(bin, "az-axi-hook"));
    process.env.PATH = `${bin}${process.env.PATH ? `:${process.env.PATH}` : ""}`;
    await installHooks({ homeDir: home, execPath: entry });
    expect(claudeHooks(home)).toContainEqual({ type: "command", command: "az-axi-hook", timeout: 10 });
  });
});
