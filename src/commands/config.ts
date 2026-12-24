import { AxiError } from "axi-sdk-js";
import { assertKnownFlags, flagBool, flagList, flagString, parseArgs } from "../lib/args.js";
import {
  DEFAULT_TOKEN_ENV,
  PROFILE_NAME,
  configPath,
  loadConfig,
  saveConfig,
  writeScopeConfigured,
  writeStatus,
  hostedByArtium,
  type AuthMode,
  type ConfigFile,
  type Profile,
  type Resource,
} from "../lib/config.js";
import { subcommandOf } from "../lib/context.js";
import { countLine, emptyState } from "../lib/format.js";
import { collapseHomeDirectory } from "../lib/paths.js";
import { commandFlags, commandMeta } from "../lib/registry.js";
import { existsSync } from "node:fs";

/** `config init` writes a local file only; it never touches Azure. */
export const meta = commandMeta("config");

const SUBCOMMANDS = ["init", "list", "path"] as const;
const INIT_FLAGS = commandFlags("config init");
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ENV_VAR = /^[A-Za-z_][A-Za-z0-9_]*$/;

export async function run(argv: string[]): Promise<Record<string, unknown>> {
  const args = parseArgs(argv);
  const sub = subcommandOf(args, SUBCOMMANDS, "config");
  assertKnownFlags(args, sub === "init" ? INIT_FLAGS : [], `config ${sub}`);
  if (args.positionals.length > 1) {
    throw new AxiError(`unexpected argument \`${args.positionals[1]}\` for \`config ${sub}\``, "VALIDATION_ERROR", [
      `Run \`az-axi config --help\` for usage`,
    ]);
  }
  const explicit = flagString(args, "config");
  if (sub === "path") {
    const path = configPath(explicit);
    return { path: collapseHomeDirectory(path), exists: existsSync(path) };
  }
  if (sub === "list") return listProfiles(explicit);
  return initProfile(args, explicit);
}

function listProfiles(explicit: string | undefined): Record<string, unknown> {
  const { path, config } = loadConfig(explicit);
  const entries = Object.entries(config?.profiles ?? {});
  if (entries.length === 0) {
    return {
      config: collapseHomeDirectory(path),
      profiles: emptyState("profiles", `in ${collapseHomeDirectory(path)}${config ? "" : " (the implicit `az` profile is used)"}`),
      help: ["Run `az-axi config init --name <name> --auth az --tenant <tenant-id>` to create a profile"],
    };
  }
  const rows = entries.map(([name, p]) => {
    const subscriptions = p.subscriptions;
    return {
      name,
      auth: p.auth,
      tenant: p.tenantId ?? "",
      scope: p.managementGroup
        ? `mg:${p.managementGroup}`
        : subscriptions?.length
          ? `${subscriptions.length} subscriptions`
          : "all",
      writes: writeStatus({ ...p, writeSubscriptions: subscriptions, ...(hostedByArtium() ? { hosted: true } : {}) }).label,
      description: p.description ?? "",
    };
  });
  return {
    config: collapseHomeDirectory(path),
    ...(config?.defaultProfile ? { defaultProfile: config.defaultProfile } : {}),
    count: countLine(rows.length, rows.length, "profiles"),
    profiles: rows,
    help: ["Run `az-axi doctor` to check each profile"],
  };
}

function initProfile(args: ReturnType<typeof parseArgs>, explicit: string | undefined): Record<string, unknown> {
  const name = flagString(args, "name") ?? "default";
  if (!PROFILE_NAME.test(name)) {
    throw new AxiError(`invalid profile name '${name}'`, "VALIDATION_ERROR", [
      "Use 1-64 letters, digits, dash or underscore, starting with a letter or digit",
    ]);
  }
  const auth = (flagString(args, "auth") ?? "az") as AuthMode;
  if (auth !== "az" && auth !== "token") {
    throw new AxiError(`--auth must be 'az' or 'token', got '${auth}'`, "VALIDATION_ERROR", [
      "Example: --auth az",
    ]);
  }

  const profile: Profile = { auth };
  const tenant = flagString(args, "tenant");
  const managementGroup = flagString(args, "management-group");
  const subscriptions = flagList(args, "subscription");
  if (tenant) profile.tenantId = tenant;
  if (managementGroup) profile.managementGroup = managementGroup;
  if (subscriptions?.length) profile.subscriptions = subscriptions;

  const workspaces = parseWorkspaces(flagList(args, "workspace"));
  if (workspaces) profile.workspaces = workspaces;

  const tokenEnv = parseTokenEnv(flagList(args, "token-env"));
  if (auth === "token") {
    for (const [resource, variable] of Object.entries({ ...DEFAULT_TOKEN_ENV, ...tokenEnv })) {
      profile[`${resource as Resource}Token`] = { env: variable };
    }
  }
  else if (tokenEnv) {
    throw new AxiError("--token-env only applies with --auth token", "VALIDATION_ERROR", [
      "Add --auth token, or drop --token-env",
    ]);
  }

  // The profile is replaced from the flags, while the hand-edited settings no
  // flag sets keep their values, so a rerun cannot turn writes or secrets on.
  const { config: existing } = loadConfig(explicit);
  const config: ConfigFile = existing ?? { version: 1, profiles: {} };
  const previous = Object.hasOwn(config.profiles, name) ? config.profiles[name] : undefined;
  for (const key of ["allowWrites", "writeManagementGroups", "writeTenant", "showSecrets"] as const) {
    if (previous?.[key] !== undefined) Object.assign(profile, { [key]: previous[key] });
  }
  // Dropping the last write scope would leave a hosted profile's kept allowWrites: true without a limit.
  if (hostedByArtium() && previous && profile.allowWrites === true && !writeScopeConfigured({ ...profile, writeSubscriptions: profile.subscriptions }) &&
      writeScopeConfigured({ ...previous, writeSubscriptions: previous.subscriptions })) {
    throw new AxiError(`profile '${name}': this rerun drops the write scope and keeps allowWrites: true`, "CONFIG_INVALID", [
      "Pass --subscription <id> to keep a write scope",
      "see README.md#writes",
    ]);
  }
  // The other write scope settings are copied above, so a rerun can only drop this one.
  const dropped = profile.subscriptions ? undefined : previous?.subscriptions;
  config.profiles[name] = profile;
  const makeDefault = flagBool(args, "default") || !config.defaultProfile;
  if (makeDefault) config.defaultProfile = name;
  const path = saveConfig(config, explicit);

  return {
    saved: collapseHomeDirectory(path),
    profile: name,
    auth,
    default: makeDefault,
    writes: writeStatus({ ...profile, writeSubscriptions: profile.subscriptions, ...(hostedByArtium() ? { hosted: true } : {}) }).label,
    ...(dropped ? { droppedWriteScope: { subscriptions: dropped } } : {}),
    help: [
      ...(dropped ? ["This rerun removed the stored subscriptions list, the default read scope and a limit on named writes. Rerun with --subscription <id> to set it again"] : []),
      "Run `az-axi doctor` to verify the profile",
      "Run `az-axi sub list` to see visible subscriptions",
    ],
  };
}

function parseWorkspaces(entries: string[] | undefined): Record<string, string> | undefined {
  if (!entries?.length) return undefined;
  const out: Record<string, string> = {};
  for (const entry of entries) {
    const eq = entry.indexOf("=");
    const alias = eq > 0 ? entry.slice(0, eq) : "";
    const id = eq > 0 ? entry.slice(eq + 1) : "";
    if (!alias || !GUID.test(id)) {
      throw new AxiError(`invalid --workspace '${entry}'`, "VALIDATION_ERROR", [
        "Use alias=<workspace-id>, where the id is the workspace GUID (customer ID), not the ARM resource ID",
        "Example: --workspace sentinel=00000000-0000-0000-0000-000000000010",
      ]);
    }
    out[alias] = id;
  }
  return out;
}

function parseTokenEnv(entries: string[] | undefined): Partial<Record<Resource, string>> | undefined {
  if (!entries?.length) return undefined;
  const out: Partial<Record<Resource, string>> = {};
  for (const entry of entries) {
    const eq = entry.indexOf("=");
    const resource = entry.slice(0, eq);
    const variable = entry.slice(eq + 1);
    if (eq < 0 || !Object.hasOwn(DEFAULT_TOKEN_ENV, resource) || !ENV_VAR.test(variable)) {
      throw new AxiError(`invalid --token-env '${entry}'`, "VALIDATION_ERROR", [
        "Use resource=VARIABLE with resource arm, logs or graph",
        "Example: --token-env arm=AZ_AXI_ARM_TOKEN,logs=AZ_AXI_LOGS_TOKEN",
      ]);
    }
    out[resource as Resource] = variable;
  }
  return out;
}
