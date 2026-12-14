import { encode } from "@toon-format/toon";
import { AxiError, runAxiCli } from "axi-sdk-js";
import { normalizeArgv } from "./lib/argv.js";
import { routeArgv } from "./lib/router.js";
import { formatError } from "./lib/errors.js";
import { redactText } from "./lib/redact.js";
import { COMMANDS, COMMAND_LEAVES, runCommand } from "./lib/registry.js";
import type { CommandLeaf } from "./lib/registry.js";
import { GLOBAL_FLAG_SCHEMA, SHORT_FLAGS } from "./lib/args.js";
import { DESCRIPTION, TOP_LEVEL_HELP } from "./help.js";
import { packageInfo } from "./lib/version.js";
import { runtime } from "./lib/runtime.js";

export interface CliSink {
  write(chunk: string): unknown;
}

export interface CliIo {
  argv: string[];
  env: NodeJS.ProcessEnv;
  stdin: NodeJS.ReadableStream;
  stdout: CliSink;
  stderr: CliSink;
}

function redactingWriter(sink: CliSink): typeof process.stdout.write {
  const write = sink.write.bind(sink);
  return ((chunk: string | Uint8Array) => {
    write(redactText(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")));
    return true;
  }) as typeof process.stdout.write;
}

async function scoped(io: CliIo, body: () => Promise<number>): Promise<number> {
  const savedEnv = { ...process.env };
  const nextEnv = { ...io.env };
  const savedStdin = runtime.stdin;
  const savedExitCode = process.exitCode;
  const savedOut = process.stdout.write;
  const savedErr = process.stderr.write;
  for (const key of Object.keys(process.env)) delete process.env[key];
  for (const [key, value] of Object.entries(nextEnv)) if (value !== undefined) process.env[key] = value;
  runtime.stdin = io.stdin;
  process.exitCode = undefined;
  process.stdout.write = redactingWriter(io.stdout);
  process.stderr.write = redactingWriter(io.stderr);
  try {
    const code = await body();
    return code !== 0 ? code : Number(process.exitCode ?? 0);
  } finally {
    process.stdout.write = savedOut;
    process.stderr.write = savedErr;
    process.exitCode = savedExitCode;
    runtime.stdin = savedStdin;
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, savedEnv);
  }
}

export function runCli(io: CliIo): Promise<number> {
  return scoped(io, () => dispatch(io));
}

function leadingFlagError(flag: string): string {
  const raw = flag.replace(/^--?/, "").split("=")[0]!;
  const name = flag.startsWith("--") ? raw : Object.hasOwn(SHORT_FLAGS, raw) ? SHORT_FLAGS[raw]! : "";
  const supported = Object.hasOwn(GLOBAL_FLAG_SCHEMA, name) || COMMAND_LEAVES.some((leaf: CommandLeaf) =>
    [leaf.flags, leaf.canonicalFlags, leaf.canonicalFlagAliases, leaf.aliasFlags]
      .some((flags) => flags !== undefined && Object.hasOwn(flags, name)));
  return `${encode({
    error: supported ? `\`${flag}\` must come after the command` : `unknown flag \`${flag}\``,
    code: supported ? "VALIDATION_ERROR" : "UNKNOWN_FLAG",
    help: [
      supported
        ? "Place command flags after the complete command path; run `az-axi <command> --help` for usage"
        : `Valid global flags: ${Object.keys(GLOBAL_FLAG_SCHEMA).map((name) => `--${name}`).join(", ")}`,
      "Run `az-axi --help` for the full command surface",
    ],
  })}\n`;
}

function unknownCommand(command: string): string {
  return `${encode({
    error: `unknown command \`${command}\``,
    code: "VALIDATION_ERROR",
    help: [
      "Run `az-axi --help` for the full command surface",
      "Run `az-axi` with no arguments for the dashboard",
    ],
  })}\n`;
}

async function dispatch(io: CliIo): Promise<number> {
  const stdout = process.stdout;
  const version = packageInfo().version;
  const homeHandler = (args: string[]) => runCommand("home", args);

  let normalized: string[];
  try {
    const route = routeArgv(normalizeArgv(io.argv));
    if (route.help !== undefined) {
      stdout.write(`${route.help}\n`);
      return 0;
    }
    normalized = route.argv;
  } catch (error) {
    const formatted = formatError(error);
    stdout.write(formatted.output);
    return formatted.exitCode;
  }
  const first = normalized[0];
  if (
    first !== undefined &&
    first.startsWith("-") &&
    !/^(--help|-v|-V|--version)$/.test(first)
  ) {
    stdout.write(leadingFlagError(first));
    return 2;
  }

  await runAxiCli({
    stdout,
    description: DESCRIPTION,
    version,
    argv: normalized,
    topLevelHelp: TOP_LEVEL_HELP,
    getCommandHelp: () => null,
    renderUnknownCommand: unknownCommand,
    formatError,
    home: homeHandler,
    commands: Object.assign(
      Object.create(null),
      Object.fromEntries(Object.keys(COMMANDS).map((name) => [name, async (args: string[]) => {
        const output = await runCommand(name, args);
        if (name === "doctor" && output.status === "failed") process.exitCode = 1;
        return output;
      }])),
      {
        update: async () => {
          throw new AxiError("unknown command `update`", "VALIDATION_ERROR", [
            "Run `az-axi --help` for the full command surface",
            "Run `az-axi` with no arguments for the dashboard",
          ]);
        },
      },
    ),
  });
  return 0;
}
