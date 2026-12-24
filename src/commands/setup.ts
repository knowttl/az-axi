import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AxiError } from "axi-sdk-js";
import { assertKnownFlags, parseArgs } from "../lib/args.js";
import { subcommandOf } from "../lib/context.js";
import { commandFlags, commandMeta } from "../lib/registry.js";
import { assertDurableHookTarget } from "../lib/hookTarget.js";
import { installClaudeGuard } from "../lib/claudeGuard.js";
import { installHooksWithoutCodexConfig, userHookTargets } from "../lib/hookInstall.js";

/** `setup hooks` writes agent-hook configuration only; it never touches Azure. */
export const meta = commandMeta("setup");

const SUBCOMMANDS = ["hooks"] as const;

export async function run(argv: string[]): Promise<Record<string, unknown>> {
  const args = parseArgs(argv);
  const sub = subcommandOf(args, SUBCOMMANDS, "setup");
  assertKnownFlags(args, commandFlags("setup hooks"), `setup ${sub}`);
  if (args.positionals.length > 1) {
    throw new AxiError(`unexpected argument \`${args.positionals[1]}\` for \`setup ${sub}\``, "VALIDATION_ERROR", [
      "Run `az-axi setup --help` for usage",
    ]);
  }
  return installHooks();
}

export interface InstallHooksOptions {
  /** Test seam: hook entry point to register. Defaults to the sibling binary. */
  execPath?: string;
  /** Test seam: agent home directory. Defaults to the real home. */
  homeDir?: string;
}

/**
 * Register the local-only hook entry point (`az-axi-hook`, not the
 * network-bound dashboard) as the SessionStart hook for Claude Code and Codex
 * plus the OpenCode ambient plugin, and install the packaged Claude Code
 * PreToolUse Bash approval guard, then report the actual per-agent state.
 */
export async function installHooks(options: InstallHooksOptions = {}): Promise<Record<string, unknown>> {
  const entry = options.execPath ?? hookEntrypoint();
  assertDurableHookTarget(entry);
  const guard = resolve(dirname(realpathSync(entry)), "../../scripts/claude-guard.mjs");
  if (!existsSync(guard)) {
    throw new AxiError("packaged approval guard not found", "NOT_FOUND", [
      "Reinstall @knowttl/az-axi, then retry `az-axi setup hooks`",
    ]);
  }
  assertDurableHookTarget(guard);
  // Validate and install approval protection before registering ambient context.
  installClaudeGuard(guard, options.homeDir);
  const targets = userHookTargets(options.homeDir ?? homedir());
  const failures = installHooksWithoutCodexConfig(targets, {
    marker: "az-axi",
    execPath: entry,
    binaryNames: ["az-axi-hook"],
    distEntrypoints: ["dist/bin/az-axi-hook.js"],
  }, undefined, true);
  const agents = {
    claude: hasManagedHook(targets.claude),
    codex: hasManagedHook(targets.codex),
    opencode: contains(join(targets.openCodePlugins, "axi-az-axi.js"), "axi-sdk-js managed opencode plugin: az-axi"),
  };
  // An older hook can still be in place when this run failed, so a failure always makes the result partial.
  const installed = failures.length === 0 && Object.values(agents).every(Boolean);
  return {
    hooks: { status: installed ? "installed" : "partial", ...agents, claudeGuard: true },
    help: [...failures, "Restart your agent session to receive az-axi ambient context"],
  };
}

type HookEntry = { command?: unknown };

/**
 * Whether a settings file holds an az-axi SessionStart entry and no leftover
 * under the legacy `session_start` name, which setup moves; never reads Codex's config.toml.
 */
function hasManagedHook(path: string): boolean {
  const managed = (hook: HookEntry) => typeof hook.command === "string" && hook.command.includes("az-axi");
  try {
    const settings = JSON.parse(readFileSync(path, "utf8")) as { hooks?: { SessionStart?: { hooks?: HookEntry[] }[]; session_start?: HookEntry[] } };
    if (Array.isArray(settings.hooks?.session_start) && settings.hooks.session_start.some(managed)) return false;
    return settings.hooks?.SessionStart?.some((group) => group.hooks?.some(managed)) ?? false;
  } catch {
    return false;
  }
}

function contains(path: string, text: string): boolean {
  try {
    return readFileSync(path, "utf8").includes(text);
  } catch {
    return false;
  }
}

/** The built hook binary next to the running CLI; missing before `pnpm build`. */
function hookEntrypoint(): string {
  const dir = fileURLToPath(new URL("../bin/", import.meta.url));
  const entry = ["az-axi-hook.js", "az-axi-hook"].map((name) => join(dir, name)).find((path) => existsSync(path));
  if (!entry) {
    throw new AxiError(`hook entry point not found next to ${join(dir, "az-axi")}`, "NOT_FOUND", [
      "Run `pnpm build` in the az-axi checkout, then retry `az-axi setup hooks`",
    ]);
  }
  return entry;
}
