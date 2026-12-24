import { AxiError } from "axi-sdk-js";
import { defaultSecretMode, hostedByArtium } from "./config.js";
import { finishRedaction, hideSecrets, redact, setSecretMode, withSecretsNotice } from "./redact.js";
import type { RequestClass } from "./policy.js";
import { GLOBAL_FLAG_SCHEMA, type FlagSchema } from "./args.js";
import { AZ_HELP } from "./azHelp.js";
import { ACR_HELP, acrLeafHelp } from "./acrHelp.js";
import { NETWORK_HELP, NETWORK_RECORD_TYPES, networkLeafHelp } from "./networkHelp.js";
import { DENY_ASSIGNMENT_HELP, governanceLeafHelp, LOCK_HELP, POLICY_HELP } from "./governanceHelp.js";
import { ROLE_HELP, roleLeafHelp } from "./roleHelp.js";
import { DISK_HELP, VM_HELP, VMSS_HELP, computeLeafHelp } from "./computeHelp.js";
import { NATIVE_LIST_FLAGS, NATIVE_LIST_HELP } from "./nativePaging.js";
import { MONITOR_READS_HELP, monitorLeafHelp } from "./monitorHelp.js";
import { SECURITY_READS_HELP, securityReadLeafHelp } from "./securityHelp.js";
import { STORAGE_HELP, storageLeafHelp } from "./storageHelp.js";
import { KEYVAULT_HELP, keyvaultLeafHelp } from "./keyvaultHelp.js";

// A hosted run prints the 0.1 help wherever the new text would not hold there. An invalid
// AZ_AXI_HOSTED fails when the command starts, so help never decides on it.
const HOSTED = (() => { try { return hostedByArtium(); } catch { return false; } })();
// Errors before a profile is selected follow the same rules as the run.
if (HOSTED) setSecretMode("legacy");
const hostedText = (main: string, current: string): string => (HOSTED ? main : current);
const hostedOnly = <T>(main: T[], current: T[]): T[] => (HOSTED ? main : current);

/**
 * What a command may do to Azure (PLAN.md Section 6.13.9). `config init` writes a
 * local file only, which is not an Azure effect, so it is still `read`.
 */
export type Effect = "read" | "write" | "destructive" | "dynamic";

/** Coverage describes an exact leaf, never a promise about an entire Azure service. */
export const CAPABILITIES = {
  native: "Implemented by an az-axi handler",
  passthrough: "Reviewed read through the pinned Azure CLI runtime",
  "api-only": "Available only through a reviewed raw API operation, without a native leaf",
  blocked: "Intentionally refused by safety policy",
  unsupported: "No supported implementation or reviewed API coverage",
} as const;
export type Capability = keyof typeof CAPABILITIES;

export interface CommandLeaf {
  path: string;
  handlerPath?: string;
  effect: Effect;
  capability: Capability;
  flags?: FlagSchema;
  aliases?: readonly string[];
  aliasFlags?: Readonly<Record<string, string>>;
  canonicalFlags?: FlagSchema;
  canonicalFlagAliases?: Readonly<Record<string, string>>;
  handlerFlags?: FlagSchema;
  positionalInput?: boolean;
}

export const TAG_UPDATE_FLAGS: FlagSchema = { "resource-id": "value", operation: "value", tags: "literal-list", execute: "boolean", "if-match": "value", timeout: "value", "no-wait": "boolean" };

/** az `network nsg rule create` spellings, deny-only; `--access` takes Deny alone. */
export const NSG_RULE_CREATE_FLAGS: FlagSchema = {
  "resource-group": "value", "nsg-name": "value", name: "value", ids: "value",
  priority: "value", direction: "value", access: "value", protocol: "value",
  "source-address-prefixes": "list", "source-port-ranges": "list",
  "destination-address-prefixes": "list", "destination-port-ranges": "list",
  description: "value", execute: "boolean", confirm: "value",
  timeout: "value", "no-wait": "boolean",
};

/** Current executable leaves. API methods are arguments of the dynamic `api` leaf. */
export const COMMAND_LEAVES = [
  { path: "auth status", effect: "read", capability: "native" },
  { path: "home", effect: "read", capability: "native" },
  { path: "setup hooks", effect: "read", capability: "native" },
  { path: "doctor", effect: "read", capability: "native" },
  { path: "config init", effect: "read", capability: "native", flags: { name: "value", auth: "value", workspace: "list", "token-env": "list", default: "boolean" } },
  { path: "config list", aliases: ["profile list"], effect: "read", capability: "native" },
  { path: "config path", effect: "read", capability: "native" },
  { path: "sub list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS } },
  { path: "account list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS } },
  { path: "account show", effect: "read", capability: "native" },
  { path: "monitor log-analytics workspace list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "resource-group": "value", name: "value" } },
  { path: "monitor log-analytics workspace show", effect: "read", capability: "native", flags: { ids: "value", "resource-group": "value", "workspace-name": "value", name: "value" } },
  { path: "monitor metrics alert list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "resource-group": "value", name: "value" } },
  { path: "monitor metrics alert show", effect: "read", capability: "native", flags: { ids: "value", "resource-group": "value", name: "value" } },
  { path: "monitor action-group list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "resource-group": "value", name: "value" } },
  { path: "monitor action-group show", effect: "read", capability: "native", flags: { ids: "value", "resource-group": "value", name: "value" } },
  { path: "monitor diagnostic-settings list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, resource: "value" } },
  { path: "monitor diagnostic-settings show", effect: "read", capability: "native", flags: { ids: "value", resource: "value", name: "value" } },
  { path: "monitor metrics list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, resource: "value", metric: "list", "start-time": "value", "end-time": "value", interval: "value", aggregation: "list" } },
  { path: "group list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS } },
  { path: "group show", effect: "read", capability: "native", flags: { name: "value" } },
  { path: "resource list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "resource-group": "value", name: "value", "resource-type": "value" } },
  { path: "resource show", effect: "read", capability: "native", flags: { ids: "value", name: "value", "resource-group": "value", "resource-type": "value", "api-version": "value" } },
  { path: "tag update", effect: "write", capability: "native", flags: TAG_UPDATE_FLAGS },
  { path: "graph query", handlerPath: "rg query", aliases: ["rg query"], effect: "read", capability: "native", positionalInput: true, flags: { "skip-token": "value", file: "value", ...(HOSTED ? {} : { "no-truncate": "boolean" } as const) }, canonicalFlags: { "graph-query": "value", subscriptions: "list", "management-groups": "list" }, canonicalFlagAliases: { first: "limit" }, handlerFlags: { "management-groups": "list" } },
  { path: "rbac list", effect: "read", capability: "native", aliases: ["role assignment list"], aliasFlags: { assignee: "principal" }, flags: { ...NATIVE_LIST_FLAGS, principal: "value", role: "value", scope: "value", privileged: "boolean", "show-query": "boolean" } },
  { path: "activity list", effect: "read", capability: "native", aliases: ["monitor activity-log list"], aliasFlags: { offset: "since" }, flags: { ...NATIVE_LIST_FLAGS, since: "value", caller: "value", "resource-group": "value", status: "value", operation: "value" } },
  { path: "defender alerts", effect: "read", capability: "native", aliases: ["security alert list"], flags: { ...NATIVE_LIST_FLAGS, severity: "list", status: "value", since: "value" } },
  { path: "defender alerts get", effect: "read", capability: "native", positionalInput: true },
  { path: "security pricing list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, name: "value" } },
  { path: "security pricing show", effect: "read", capability: "native", flags: { ids: "value", name: "value" } },
  { path: "security sub-assessment list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, name: "value", "assessment-name": "value", "assessed-resource-id": "value" } },
  { path: "security sub-assessment show", effect: "read", capability: "native", flags: { ids: "value", name: "value", "assessment-name": "value", "assessed-resource-id": "value" } },
  { path: "security alert update", effect: "write", capability: "native", aliases: ["defender alerts update"], flags: { location: "value", name: "value", "resource-group": "value", status: "value", execute: "boolean", "if-match": "value", timeout: "value", "no-wait": "boolean" } },
  { path: "defender assessments", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, severity: "list", status: "value", resource: "value", "show-query": "boolean" } },
  { path: "defender score", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS }, aliases: ["security secure-scores list"] },
  { path: "sentinel incident list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "workspace-name": "value", "resource-group": "value", workspace: "value", status: "list", severity: "list", owner: "value", since: "value" } },
  { path: "sentinel incident show", effect: "read", capability: "native", flags: { "workspace-name": "value", "resource-group": "value", workspace: "value", name: "value", "incident-id": "value", ids: "value" } },
  { path: "sentinel incident bundle", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "workspace-name": "value", "resource-group": "value", workspace: "value", name: "value", "incident-id": "value", ids: "value", "alert-limit": "value", "entity-limit": "value" } },
  { path: "sentinel incident list-alert", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "workspace-name": "value", "resource-group": "value", workspace: "value", name: "value", "incident-id": "value", ids: "value" } },
  { path: "sentinel incident list-entity", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "workspace-name": "value", "resource-group": "value", workspace: "value", name: "value", "incident-id": "value", ids: "value" } },
  { path: "sentinel incident update", effect: "write", capability: "native", flags: { "workspace-name": "value", "resource-group": "value", workspace: "value", name: "value", "incident-id": "value", ids: "value", status: "value", severity: "value", owner: "value", classification: "value", "classification-reason": "value", "classification-comment": "value", execute: "boolean", "if-match": "value", timeout: "value", "no-wait": "boolean" } },
  { path: "sentinel incident comment create", effect: "write", capability: "native", flags: { "workspace-name": "value", "resource-group": "value", workspace: "value", "incident-id": "value", ids: "value", message: "value", execute: "boolean", timeout: "value", "no-wait": "boolean" } },
  { path: "sentinel alert-rule list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "workspace-name": "value", "resource-group": "value", workspace: "value" } },
  { path: "sentinel alert-rule show", effect: "read", capability: "native", flags: { "workspace-name": "value", "resource-group": "value", workspace: "value", name: "value", ids: "value" } },
  { path: "sentinel data-connector list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "workspace-name": "value", "resource-group": "value", workspace: "value" } },
  { path: "sentinel data-connector show", effect: "read", capability: "native", flags: { "workspace-name": "value", "resource-group": "value", workspace: "value", name: "value", ids: "value" } },
  { path: "exposure", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, check: "value", "show-query": "boolean" } },
  { path: "monitor log-analytics query", handlerPath: "logs query", aliases: ["logs query"], effect: "read", capability: "native", positionalInput: true, flags: { workspace: "value", timespan: "value", file: "value" }, canonicalFlags: { "analytics-query": "value" } },
  { path: "api", effect: "dynamic", capability: "native", positionalInput: true, flags: { resource: "value", "api-version": "value", query: "value", body: "value", "body-file": "value", raw: "boolean", all: "boolean", "if-match": "value" } },
  { path: "op status", effect: "read", capability: "native", positionalInput: true },
  { path: "az group show", effect: "read", capability: "passthrough", flags: { name: "value", "resource-group": "value" } },
  { path: "storage container list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "account-name": "value", "auth-mode": "value", prefix: "literal", marker: "literal" } },
  { path: "storage container show", effect: "read", capability: "native", flags: { "account-name": "value", "auth-mode": "value", name: "value" } },
  { path: "storage blob list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "account-name": "value", "auth-mode": "value", "container-name": "value", prefix: "literal", marker: "literal" } },
  { path: "storage blob show", effect: "read", capability: "native", flags: { "account-name": "value", "auth-mode": "value", "container-name": "value", name: "literal" } },
  { path: "keyvault secret list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "vault-name": "value", "expiring-within": "value" } },
  { path: "keyvault key list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "vault-name": "value", "expiring-within": "value" } },
  { path: "keyvault certificate list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "vault-name": "value", "expiring-within": "value" } },
  { path: "acr repository list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, name: "value", marker: "literal" } },
  { path: "acr repository show-tags", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, name: "value", repository: "value", orderby: "value", marker: "literal" } },
  { path: "acr manifest show-metadata", effect: "read", capability: "native", flags: { registry: "value", name: "literal" } },
  { path: "network nsg list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "resource-group": "value", name: "value" } },
  { path: "network nsg show", effect: "read", capability: "native", flags: { ids: "value", "resource-group": "value", name: "value" } },
  { path: "network nsg rule create", effect: "destructive", capability: "native", flags: NSG_RULE_CREATE_FLAGS },
  { path: "network nic list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "resource-group": "value", name: "value" } },
  { path: "network nic show", effect: "read", capability: "native", flags: { ids: "value", "resource-group": "value", name: "value" } },
  { path: "network vnet list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "resource-group": "value", name: "value" } },
  { path: "network vnet show", effect: "read", capability: "native", flags: { ids: "value", "resource-group": "value", name: "value" } },
  { path: "network public-ip list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "resource-group": "value", name: "value" } },
  { path: "network public-ip show", effect: "read", capability: "native", flags: { ids: "value", "resource-group": "value", name: "value" } },
  { path: "network private-endpoint list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "resource-group": "value", name: "value" } },
  { path: "network private-endpoint show", effect: "read", capability: "native", flags: { ids: "value", "resource-group": "value", name: "value" } },
  { path: "network dns zone list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "resource-group": "value", name: "value" } },
  { path: "network dns zone show", effect: "read", capability: "native", flags: { ids: "value", "resource-group": "value", name: "value" } },
  { path: "policy assignment list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "resource-group": "value", name: "value" } },
  { path: "policy assignment show", effect: "read", capability: "native", flags: { ids: "value", "resource-group": "value", name: "value" } },
  { path: "policy definition list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, name: "value" } },
  { path: "policy definition show", effect: "read", capability: "native", flags: { ids: "value", name: "value" } },
  { path: "policy set-definition list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, name: "value" } },
  { path: "policy set-definition show", effect: "read", capability: "native", flags: { ids: "value", name: "value" } },
  { path: "policy state list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "resource-group": "value", name: "value", assignment: "value", compliance: "value" } },
  { path: "lock list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "resource-group": "value", name: "value" } },
  { path: "lock show", effect: "read", capability: "native", flags: { ids: "value", "resource-group": "value", name: "value" } },
  { path: "deny-assignment list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "resource-group": "value", name: "value" } },
  { path: "deny-assignment show", effect: "read", capability: "native", flags: { ids: "value", "resource-group": "value", name: "value" } },
  { path: "role definition list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "resource-group": "value", name: "value", "custom-role-only": "boolean" } },
  { path: "role definition show", effect: "read", capability: "native", flags: { ids: "value", "resource-group": "value", name: "value" } },
  { path: "network dns record-set list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "resource-group": "value", "zone-name": "value", name: "value" } },
  ...NETWORK_RECORD_TYPES.flatMap((type) => [
    { path: `network dns record-set ${type} list`, effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "resource-group": "value", "zone-name": "value", name: "value" } },
    { path: `network dns record-set ${type} show`, effect: "read", capability: "native", flags: { ids: "value", "resource-group": "value", "zone-name": "value", name: "value" } },
  ] as const),
  { path: "vm list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "resource-group": "value", name: "value" } },
  { path: "vm show", effect: "read", capability: "native", flags: { ids: "value", "resource-group": "value", name: "value" } },
  { path: "vm get-instance-view", effect: "read", capability: "native", flags: { ids: "value", "resource-group": "value", name: "value" } },
  { path: "vmss list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "resource-group": "value", name: "value" } },
  { path: "vmss show", effect: "read", capability: "native", flags: { ids: "value", "resource-group": "value", name: "value" } },
  { path: "vmss get-instance-view", effect: "read", capability: "native", flags: { ids: "value", "resource-group": "value", name: "value" } },
  { path: "disk list", effect: "read", capability: "native", flags: { ...NATIVE_LIST_FLAGS, "resource-group": "value", name: "value" } },
  { path: "disk show", effect: "read", capability: "native", flags: { ids: "value", "resource-group": "value", name: "value" } },
] as const satisfies readonly CommandLeaf[];

type GroupOf<Path extends string> = Path extends `${infer Group} ${string}` ? Group : Path;
type HandlerPath<Leaf> = Leaf extends { handlerPath: infer Path extends string } ? Path : Leaf extends { path: infer Path extends string } ? Path : never;
type CommandName = GroupOf<HandlerPath<(typeof COMMAND_LEAVES)[number]>>;

export function commandFlags(path: string): string[] {
  const leaf: CommandLeaf | undefined = COMMAND_LEAVES.find((leaf: CommandLeaf) => (leaf.handlerPath ?? leaf.path) === path);
  if (!leaf) throw new Error(`Missing command metadata for ${path}`);
  return Object.keys({ ...leaf.flags, ...leaf.handlerFlags });
}

export function commandMeta(name: string): CommandMeta {
  const leaf = COMMAND_LEAVES.find((leaf: CommandLeaf) => (leaf.handlerPath ?? leaf.path).split(" ")[0] === name);
  if (!leaf) throw new Error(`Missing command metadata for ${name}`);
  return { name, effect: leaf.effect };
}

export interface CommandMeta {
  name: string;
  effect: Effect;
}

export interface CommandModule {
  meta: CommandMeta;
  run: (args: string[]) => Promise<Record<string, unknown>>;
}

/** Lazy loaders, one per top-level command. Each module exports `meta` and `run`. */
const LOADERS = {
  auth: () => import("../commands/auth.js"),
  home: () => import("../commands/home.js"),
  setup: () => import("../commands/setup.js"),
  doctor: () => import("../commands/doctor.js"),
  config: () => import("../commands/config.js"),
  sub: () => import("../commands/sub.js"),
  account: () => import("../commands/account.js"),
  monitor: () => import("../commands/monitor.js"),
  group: () => import("../commands/group.js"),
  resource: () => import("../commands/resource.js"),
  tag: () => import("../commands/tag.js"),
  rg: () => import("../commands/rg.js"),
  rbac: () => import("../commands/rbac.js"),
  activity: () => import("../commands/activity.js"),
  defender: () => import("../commands/defender.js"),
  security: () => import("../commands/security.js"),
  sentinel: () => import("../commands/sentinel.js"),
  exposure: () => import("../commands/exposure.js"),
  logs: () => import("../commands/logs.js"),
  api: () => import("../commands/api.js"),
  op: () => import("../commands/op.js"),
  az: () => import("../commands/az.js"),
  storage: () => import("../commands/storage.js"),
  keyvault: () => import("../commands/keyvault.js"),
  acr: () => import("../commands/acr.js"),
  network: () => import("../commands/network.js"),
  vm: () => import("../commands/vm.js"),
  vmss: () => import("../commands/vmss.js"),
  disk: () => import("../commands/disk.js"),
  policy: () => import("../commands/policy.js"),
  lock: () => import("../commands/lock.js"),
  "deny-assignment": () => import("../commands/denyAssignment.js"),
  role: () => import("../commands/role.js"),
} satisfies Record<CommandName, () => Promise<CommandModule>>;

let activeEffect: Effect | undefined;

/**
 * Runs a command with its declared effect enforced on every request, and redacts
 * its output. Secret values Azure returns stay hidden unless the selected
 * profile shows them, and the answer says once when a hidden value is in it.
 * A preview always hides them and never says so, because the setting would
 * not show them there.
 */
export async function runCommand(name: string, args: string[]): Promise<Record<string, unknown>> {
  const load = COMMANDS[name];
  if (!load) throw new AxiError(`unknown command \`${name}\``, "VALIDATION_ERROR", ["Run `az-axi --help` for the full command surface"]);
  const { run } = await load();
  setSecretMode(defaultSecretMode());
  const output = await runWithEffect(commandMeta(name).effect, () => run(args));
  return output.dryRun === true ? finishRedaction(hideSecrets(output)).value : withSecretsNotice(redact(output));
}

/** Runs `fn` with `effect` enforced on every request it sends through the client. */
export async function runWithEffect<T>(effect: Effect, fn: () => Promise<T>): Promise<T> {
  activeEffect = effect;
  try {
    return await fn();
  } finally {
    activeEffect = undefined;
  }
}

/** Guards against command bugs: a command declared narrower than its requests is refused. */
export function assertEffectAllows(cls: RequestClass): void {
  if (activeEffect === undefined || activeEffect === "dynamic" || activeEffect === "destructive") return;
  if (cls === "read" || cls === "query") return;
  if (activeEffect === "write" && cls === "write") return;
  throw new AxiError(
    `blocked: a command declared '${activeEffect}' issued a '${cls}' request`,
    "READ_ONLY",
    ["This is an az-axi bug: the command's declared effect does not match what it sent"],
  );
}

export const DESCRIPTION =
  "Azure inspection for agents: resource inventory, RBAC, activity log, Defender for Cloud and Log Analytics";

const HELP_OVERVIEWS = {
  auth: "az-axi auth status                       # selected profile, identity and credential sources",
  home: "az-axi                                   # dashboard: profile, identity, subscriptions, alerts, score, exposure, writes",
  setup: "az-axi setup hooks                       # install session context and the Claude Bash approval guard",
  doctor: "az-axi doctor                            # check az, tokens, ARM reachability and write status per profile",
  config: "az-axi config init|list|path             # manage profiles in the platform config directory",
  sub: "az-axi sub list                          # subscriptions visible to the identity",
  account: "az-axi account list|show                  # live ARM subscriptions in selected scope",
  monitor: "az-axi monitor log-analytics workspace list|show  # workspace metadata, no shared keys\naz-axi monitor log-analytics query --workspace <alias|guid>  # KQL query; alias of logs query\naz-axi monitor activity-log list  # alias of activity list\naz-axi monitor metrics alert list|show  # metric alert rules\naz-axi monitor action-group list|show  # action groups\naz-axi monitor diagnostic-settings list|show --resource <ARM-id>  # routing for one resource\naz-axi monitor metrics list --resource <ARM-id>  # definitions, or values with --metric",
  group: "az-axi group list|show                    # resource groups in selected subscriptions",
  resource: "az-axi resource list|show                 # ARM resource inventory and detail",
  tag: "az-axi tag update --operation merge|delete   # set or remove tags on one resource or resource group",
  rg: "az-axi rg query \"<kql>\"                  # Resource Graph query across subscriptions",
  rbac: "az-axi rbac list [--privileged]           # role assignments with principal names",
  activity: "az-axi activity list [--since 24h]        # activity log across subscriptions, newest first",
  defender: "az-axi defender alerts|assessments|score  # Defender for Cloud posture\naz-axi defender alerts get <alert-resource-id>  # one Defender alert by resource ID",
  security: "az-axi security pricing|sub-assessment list|show  # Defender plans and assessment findings\naz-axi security alert update             # gated status update for one Defender alert",
  role: "az-axi role definition list|show            # built-in and custom role definitions with permission planes",
  vm: "az-axi vm list|show|get-instance-view        # virtual machines with live power state from the instance view",
  vmss: "az-axi vmss list|show|get-instance-view     # virtual machine scale sets and aggregate runtime state",
  disk: "az-axi disk list|show                      # managed disks, never SAS URIs",
  sentinel: "az-axi sentinel incident list|show|bundle|list-alert|list-entity|update  # Sentinel incidents and related alerts/entities in one Log Analytics workspace\naz-axi sentinel incident comment create  # gated comment on one Sentinel incident\naz-axi sentinel alert-rule list|show  # Sentinel analytics rules in one Log Analytics workspace\naz-axi sentinel data-connector list|show  # Sentinel data connectors in one Log Analytics workspace",
  exposure: "az-axi exposure [--check all]             # internet-exposed resources",
  logs: "az-axi logs query \"<kql>\" --workspace <alias|guid>  # Log Analytics KQL query",
  api: 'az-axi api GET "/subscriptions?api-version=2022-12-01"  # raw REST passthrough; ARM writes are sent directly',
  op: "az-axi op status <operation-url>         # check a long-running operation",
  az: "az-axi az group show -n <name> --subscription <uuid>  # reviewed Azure CLI read",
  storage: "az-axi storage container|blob list|show   # Entra-only Blob service properties",
  keyvault: "az-axi keyvault secret|key|certificate list  # Entra-only vault property listings",
  acr: "az-axi acr repository list|show-tags        # Entra-only registry catalog and tags\naz-axi acr manifest show-metadata          # Entra-only manifest metadata",
  network: `az-axi network nsg|nic|vnet|public-ip|private-endpoint list|show  # NSG rules, NICs, VNets/subnets, public IPs, private endpoints\naz-axi network nsg rule create  # one deny rule on one NSG (destructive, --confirm)\naz-axi network dns zone list|show\naz-axi network dns record-set list\naz-axi network dns record-set ${NETWORK_RECORD_TYPES.join("|")} list|show  # public DNS record sets`,
  policy: "az-axi policy assignment|definition|set-definition list|show  # assignments, definitions and initiatives\naz-axi policy state list  # compliance states with summaries",
  lock: "az-axi lock list|show  # management locks by scope",
  "deny-assignment": "az-axi deny-assignment list|show  # deny assignments by scope",
} satisfies Record<CommandName, string>;

/** Exact leaf help retains the legacy reference and names the selected route. */
export function leafHelp(leaf: CommandLeaf, path = leaf.path): string {
  if (path.startsWith("monitor metrics") || path.startsWith("monitor action-group") || path.startsWith("monitor diagnostic-settings")) {
    return monitorLeafHelp(path);
  }
  if (path.startsWith("vm ") || path.startsWith("vmss ") || path.startsWith("disk ")) return computeLeafHelp(path);
  if (path.startsWith("storage ")) return storageLeafHelp(path);
  if (path.startsWith("keyvault ")) return keyvaultLeafHelp(path);
  if (path.startsWith("acr ")) return acrLeafHelp(path);
  if (path.startsWith("network ")) return networkLeafHelp(path);
  if (path.startsWith("policy ") || path.startsWith("lock ") || path.startsWith("deny-assignment ")) {
    return governanceLeafHelp(path);
  }
  if (path.startsWith("role ")) return roleLeafHelp(path);
  if (path.startsWith("security pricing") || path.startsWith("security sub-assessment")) {
    return securityReadLeafHelp(path);
  }
  if (leaf.capability === "passthrough") return AZ_HELP;
  const group = (leaf.handlerPath ?? leaf.path).split(" ")[0] as CommandName;
  const canonical = path === leaf.path && leaf.handlerPath !== undefined;
  const flags = Object.keys({ ...GLOBAL_FLAG_SCHEMA, ...leaf.flags, ...(canonical ? leaf.canonicalFlags : {}) });
  return [
    `Command: az-axi ${path}`,
    `Native operation: az-axi ${leaf.handlerPath ?? leaf.path}; existing scope, defaults and TOON output apply.`,
    `Flags: ${[...flags, ...Object.keys(canonical ? leaf.canonicalFlagAliases ?? {} : {})].map((name) => `--${name}`).join(", ")}`,
    "Short flags where accepted: -h help, -s subscription, -g resource-group, -n name, -w workspace, -t timespan.",
    leaf.path === "tag update" ? "--tags accepts individual k=v arguments or repeated flags; commas remain part of values. List selectors such as --subscription accept comma-separated values." : leaf.positionalInput && !canonical ? "Lists accept comma-separated and repeated values; each flag consumes one token to preserve positional input." : "Lists accept comma-separated, space-separated and repeated values after the leaf path.",
    "Booleans accept bare flags or true/false. Conflicting scalar values are refused.",
    ...(leaf.handlerPath ? [
      `Query input differs by path: ${leaf.path} requires ${leaf.path === "graph query" ? "--graph-query / -q" : "--analytics-query"} <kql>; ${leaf.handlerPath} accepts positional \"<kql>\". Both accept --file or stdin.`,
    ] : []),
    ...(["graph query", "monitor log-analytics query"].includes(leaf.path) ? [
      "KQL is parsed locally before authentication or requests. Syntax errors return VALIDATION_ERROR (exit 2), up to five diagnostics with line, column, code, token and message, and query excerpts. Tables, columns, workspace functions and permissions remain server checks.",
    ] : []),
    ...(path === "role assignment list" ? ["--assignee aliases --principal; inherited assignments are always included."] : []),
    ...(path === "monitor activity-log list" ? ["--offset aliases --since (default 24h)."] : []),
    "",
    LEAF_HELP[leaf.handlerPath ? path : leaf.path] ?? HELP_TEXT[group],
    ...(leaf.flags && "max-rows" in leaf.flags && !LEAF_HELP[leaf.path]?.includes(NATIVE_LIST_HELP) ? [NATIVE_LIST_HELP] : []),
  ].join("\n");
}

export const ALERT_UPDATE_HELP = [
  "az-axi security alert update --subscription <id> --location <location> --name <alert-name> --status dismiss|resolve|activate [--resource-group <name>]",
  "Legacy alias: az-axi defender alerts update (same flags). One alert and one subscription only; no positional IDs or batches.",
  "--subscription / -s requires a single explicit subscription ID; names and implicit env/profile scope are not accepted.",
  "--location / -l and --name / -n are required; --resource-group / -g is optional (default subscription scope).",
  "Writes require the existing profile permission and subscription allowlist. Default: dry run with current/desired status; --execute sends one bodyless ARM POST.",
  "Already in the desired status: no-op. --if-match is forwarded if supplied, but this API does not document ETag/If-Match protection; it is not a concurrency guarantee.",
  "--timeout defaults to 600 seconds; --no-wait defaults to false. The shared write log, LRO handling and approval hook apply.",
  "Examples: az-axi security alert update -s <id> -l westeurope -n example-alert --status dismiss",
  "az-axi security alert update -s <id> -g example-rg -l westeurope -n example-alert --status resolve --execute",
].join("\n");

export const SENTINEL_UPDATE_HELP = [
  "az-axi sentinel incident update --subscription <id> (--name <incident-id|number> | --ids <incident-ARM-id>) [--workspace-name <workspace> --resource-group <group> | --workspace <alias|guid>] [--status New|Active|Closed] [--severity High|Medium|Low|Informational] [--owner <object-id|email|name>] [--classification <classification> --classification-reason <reason> [--classification-comment <text>]]",
  "--subscription / -s requires a single explicit subscription ID; names and implicit env/profile scope are not accepted.",
  "Incident selection mirrors incident show: --name / --incident-id takes the incident GUID or its number with workspace selectors, --ids takes the full incident ARM ID alone.",
  "At least one of --status, --severity, --owner or --classification is required. Closing (--status Closed) requires --classification; a concrete classification requires --classification-reason.",
  "--owner takes one identity: a GUID becomes objectId, text with @ becomes email, anything else becomes the assigned-to name.",
  "Writes require the existing profile permission and subscription allowlist. Default: dry run with the field-level diff against the re-read incident; --execute sends one merged PUT (GET-merge-PUT, as az does).",
  "Nothing to change: no-op. --if-match pins a reviewed ETag; without it execution uses the fresh re-read ETag (compare-and-swap).",
  "--timeout defaults to 600 seconds; --no-wait defaults to false. The shared write log, LRO handling and approval hook apply.",
  "Examples: az-axi sentinel incident update -s <id> --name 3177 -g <group> --workspace-name <workspace> --status Closed --classification FalsePositive --classification-reason IncorrectAlertLogic --execute",
].join("\n");

export const SENTINEL_COMMENT_HELP = [
  "az-axi sentinel incident comment create --subscription <id> (--incident-id <incident-id|number> | --ids <incident-ARM-id>) [--workspace-name <workspace> --resource-group <group> | --workspace <alias|guid>] --message <text>",
  "--subscription / -s requires a single explicit subscription ID; names and implicit env/profile scope are not accepted.",
  "--message is required. Each invocation generates a new comment GUID.",
  "Writes require the existing profile permission and subscription allowlist. Default: dry run showing the new comment resource; --execute sends one PUT with {properties:{message}}.",
  "--timeout defaults to 600 seconds; --no-wait defaults to false. The shared write log, LRO handling and approval hook apply.",
  "Examples: az-axi sentinel incident comment create -s <id> --incident-id <incident-id> -g <group> --workspace-name <workspace> --message Triaged --execute",
].join("\n");

export const TAG_UPDATE_HELP = [
  hostedText("az-axi tag update --subscription <id> --resource-id <ARM-id> --operation merge|delete --tags k=v [k=v ...]", "az-axi tag update --subscription <id>|--management-group <name> --resource-id <ARM-id> --operation merge|delete --tags k=v [k=v ...]"),
  hostedText("--subscription / -s requires a single explicit subscription ID; names and implicit env/profile scope are not accepted.", "--subscription / -s requires a single explicit subscription ID; names and implicit env/profile scope are not accepted. --management-group instead names one management group."),
  hostedText("--resource-id takes one exact ARM ID for a resource or resource group in that subscription. Subscription-only IDs, the tags wrapper, query strings and other scopes are refused.", "--resource-id takes one exact ARM ID: a resource or resource group in that subscription, or the management group itself or a scope under it. Subscription-only IDs, the tags wrapper, query strings and other scopes are refused."),
  "--operation merge adds the named tags or overwrites their values; --operation delete removes the named tags. replace is refused: it rewrites the whole tag set.",
  "--tags takes individual k=v arguments after one flag or repeated flags; values retain commas, spaces and additional equals signs. Names are case-insensitive and conflicting values for one name are refused. Delete matches by name; supplied values are ignored and sent as null. Merge values containing ***redacted*** and delete values equal to ***redacted*** are refused: re-supply the real value instead of pasting a redacted hint.",
  hostedText("Writes require the existing profile permission and subscription allowlist. Default: dry run with the tag-map diff against the current tags; --execute sends one PATCH .../providers/Microsoft.Resources/tags/default with {operation, properties:{tags}} (api-version 2021-04-01).", "Writes require the existing profile permission and a write scope the profile names. Default: dry run with the tag-map diff against the current tags; --execute sends one PATCH .../providers/Microsoft.Resources/tags/default with {operation, properties:{tags}} (api-version 2021-04-01)."),
  "Nothing to change: no-op. Merge on untagged scope previews creation; delete on missing tags is a no-op.",
  "--if-match pins a reviewed ETag; without it execution uses the fresh re-read ETag when the service returns one. The Tags API documents no ETag guarantee.",
  "--timeout defaults to 600 seconds; --no-wait defaults to false. The shared write log and approval hook apply.",
  "Examples: az-axi tag update -s <id> --resource-id <ARM-id> --operation merge --tags env=prod owner=team",
  "az-axi tag update -s <id> --resource-id <ARM-id> --operation delete --tags deprecated=true --execute",
].join("\n");

const LEAF_HELP: Record<string, string> = {
  "sentinel incident bundle": "Reads one Sentinel incident's detail, alerts and entities together. Selectors match incident show: --name <incident-guid|number> (alias --incident-id) with --workspace-name and --resource-group, or --workspace <alias|guid>; alternatively --ids <incident-ARM-id> alone. Exactly one subscription is required. Number resolution runs once, refusing ambiguous matches and incomplete searches.\n--alert-limit and --entity-limit independently default to 50 (1..1000). Each related collection retains an exact total, count, complete and capped flags. --full expands detail and row metadata but preserves both display limits. --fields and --limit are unsupported; use the separate list commands for field selection. " + NATIVE_LIST_HELP + "\nOnly the detail GET and two reviewed bodyless read POSTs are requested after resolution; related collections do not page. No writes or new scopes. partial and failed disclose section errors with code and help; successful sections remain available (exit 0). Selector and resolution failures stop before section reads. Existing transport retries apply.\nExamples: az-axi sentinel incident bundle --name 3177 --workspace sentinel --alert-limit 10 --entity-limit 20; az-axi sentinel incident bundle --ids <incident-ARM-id> --max-rows 100 --full",
  "auth status": "Shows the selected profile, endpoint and credential sources without secret values. Ambient auth wraps az account show; token auth checks references locally. Verifies Windows DACLs.\nExamples: az-axi auth status; az-axi auth status --profile work",
  "profile list": "Lists configured profiles, scope and write status.\nExamples: az-axi profile list; az-axi profile list --config <path>",
  "account list": "Lists live ARM subscriptions in selected scope (flags, environment, profile, else all accessible), resolving unambiguous names to IDs. This is not Azure CLI's cached account list. Legacy sub list still lists all visible subscriptions with inScope markers.\nDefault: name, id (subscription GUID), state, tenantId. --full adds ARM metadata and shows all fetched rows; --fields selects metadata. --limit defaults to 50. Lists follow the shared fetch budget (up to 100 pages and the row budget per subscription); incomplete counts are disclosed as lower bounds. Management-group scope is unsupported.\nExamples: az-axi account list; az-axi account list -s <subscription> --full",
  "account show": "Shows one live ARM subscription selected by flags, environment or profile, resolving unambiguous names to IDs. Exactly one selected subscription is required; no implicit ambient az default is chosen.\nDefault: name, id (subscription GUID), state, tenantId. --full adds ARM metadata; --fields selects metadata. This does not change profile defaults or Azure CLI's account. Management-group scope is unsupported.\nExamples: az-axi account show -s <subscription>; az-axi account show --full",
  "monitor log-analytics workspace list": "Lists ARM workspace metadata in selected subscriptions (flags, environment, profile, else all accessible). --resource-group / -g scopes the list; --name / -n filters exact names.\nDefault: name, id (ARM ID), location, customerId (query workspace GUID). --limit defaults to 50; --full shows all fetched rows and safe metadata; --fields selects only documented metadata. Lists follow the shared fetch budget (up to 100 pages and the row budget per subscription); incomplete counts are disclosed as lower bounds. Management-group scope is unsupported.\nExamples: az-axi monitor log-analytics workspace list; az-axi monitor log-analytics workspace list -g <group> --full",
  "monitor log-analytics workspace show": "Requires --workspace-name (or --name / -n) and --resource-group / -g in exactly one selected subscription, or one --ids <workspace-ARM-id> alone. Subscription names resolve to IDs. IDs must identify a workspace itself, never a child or action.\nDefault: name, id, location, customerId. --full and --fields expose only name, id, type, location, tags, customerId, state, retentionInDays, sku, publicNetworkAccessForIngestion, publicNetworkAccessForQuery. Shared keys, listKeys and unknown provider properties are never retrieved or printed. Management-group scope is unsupported.\nExamples: az-axi monitor log-analytics workspace show -g <group> --workspace-name <workspace> -s <subscription>; az-axi monitor log-analytics workspace show --ids <workspace-ARM-id> --full",
  "group list": "Lists live ARM resource groups in selected subscriptions (flags, environment, profile, else all accessible). Subscription names resolve to IDs. Management-group scope is unsupported.\n--limit defaults to 50; --full shows complete metadata and all fetched rows; --fields selects metadata fields. Lists follow the shared fetch budget (up to 100 pages and the row budget per subscription); incomplete counts are disclosed as lower bounds.\nExamples: az-axi group list; az-axi group list -s <subscription> --full",
  "group show": "Requires --name / -n and exactly one selected subscription (ID or unambiguous name).\nDefault: name, id, location, state; --full returns the complete ARM resource group.\nExamples: az-axi group show -n <group> -s <subscription>; az-axi group show -n <group> --full",
  "resource list": "Lists live ARM resources in selected subscriptions (flags, environment, profile, else all accessible). Subscription names resolve to IDs. Management-group scope is unsupported.\n--resource-group / -g scopes the list; --name / -n and --resource-type filter exact matches.\n--limit defaults to 50; --full shows complete metadata and all fetched rows; --fields selects metadata fields. Lists follow the shared fetch budget (up to 100 pages and the row budget per subscription); incomplete counts are disclosed as lower bounds.\nExamples: az-axi resource list -g <group>; az-axi resource list --resource-type Microsoft.Compute/virtualMachines",
  "resource show": "Requires exactly one --ids <ARM-id>, or --name / -n plus --resource-group / -g and --resource-type <namespace/type> in exactly one selected subscription.\n--api-version overrides provider metadata version discovery (newest stable version). --ids cannot be combined with name/group/type selectors.\nDefault: name, id, type, location. --full expands only the ARM envelope: id, name, type, kind, location, tags, sku, identity type, provisioningState. --fields selects only these envelope fields; properties and nested field paths are rejected. Provider properties are never returned.\nUse typed commands or az-axi api for provider details; api retains its existing redaction. Credential-bearing configuration, secret/key child resources and actions are refused before fetching.\nExamples: az-axi resource show --ids <ARM-id>; az-axi resource show -n <name> -g <group> --resource-type Microsoft.Compute/virtualMachines --full",
  "graph query": hostedText('az-axi graph query --graph-query <kql> | -q <kql> | --file <path> | piped stdin\n--subscriptions a b (or -s a b) selects subscriptions; --management-groups a b selects management groups. Explicit scope families are mutually exclusive.\n--first aliases --limit (default 50, maximum 1000); --full requests a 1000-row page, as on rg query. --skip-token continues a page.\nScope: explicit flags, then profile managementGroup, then profile subscriptions, else all accessible subscriptions. Azure CLI defaults to all accessible subscriptions.\n--skip and --allow-partial-scopes are unsupported and rejected; use --skip-token for paging. --query (JMESPath) is unsupported.\nOutput: unchanged rg query TOON, including legacy pagination hints.\nExamples: az-axi graph query -q Resources --first 5; az-axi graph query --file query.kql --subscriptions <id>', 'az-axi graph query --graph-query <kql> | -q <kql> | --file <path> | piped stdin\n--subscriptions a b (or -s a b) selects subscriptions; --management-groups a b selects management groups. Explicit scope families are mutually exclusive.\n--first aliases --limit (default 50, maximum 1000); --no-truncate keeps full cell values without changing --limit; --full requests a 1000-row page and expands cells, as on rg query. --skip-token continues a page.\nScope: explicit flags, then profile managementGroup, then profile subscriptions, else all accessible subscriptions. Azure CLI defaults to all accessible subscriptions.\n--skip and --allow-partial-scopes are unsupported and rejected; use --skip-token for paging. --query (JMESPath) is unsupported.\nOutput: unchanged rg query TOON, including legacy pagination hints. String and compact JSON cells truncate at 200 chars (ARM resource IDs are not truncated) unless --no-truncate or --full.\nExamples: az-axi graph query -q Resources --first 5; az-axi graph query --file query.kql --subscriptions <id>'),
  "monitor log-analytics query": 'az-axi monitor log-analytics query --analytics-query <kql> | --file <path> | piped stdin\n--workspace / -w <alias|guid> is required; aliases come from the profile. ARM workspace resource IDs are rejected.\n--timespan / -t defaults to P1D and intersects KQL time filters; Azure CLI defaults to all available data.\n--limit defaults to 50 displayed rows; --full expands cells and still honors --limit. Additional workspaces are unsupported.\nOutput: unchanged logs query TOON, including workspace, workspaceId, timespan, total, count, rows.\nExamples: az-axi monitor log-analytics query --analytics-query Heartbeat -w <guid>; az-axi monitor log-analytics query --file hunt.kql -w sentinel -t P7D',
  "config init": "az-axi config init --name <name> --auth az|token [--default]\n--workspace alias=<guid>,... and --token-env arm=VAR,logs=VAR,graph=VAR configure auth.\nWrites a local profile only. No Azure writes.\nExamples: az-axi config init --name work --auth az; az-axi config init --name ci --auth token --default",
  "config list": "Lists profiles, scope and write status.\nExamples: az-axi config list; az-axi config list --config <path>",
  "config path": "Reports the selected config path and whether it exists.\nExamples: az-axi config path; az-axi config path --config <path>",
  "defender alerts": "Lists ARM alerts per subscription, newest first. Default --status Active; --status all includes every status.\n--severity High,Medium filters severity; --since 7d filters age (default all retained alerts); --limit defaults to 50.\nOutput: total, count, bySeverity, rows.\nExamples: az-axi security alert list --severity High; az-axi defender alerts --status all",
  "defender alerts get": "az-axi defender alerts get <alert-resource-id>\nTakes exactly one full alert ARM ID and returns alert details.\nExamples: az-axi defender alerts get <alert-resource-id>; az-axi defender alerts get <alert-resource-id> --full",
  "security alert update": ALERT_UPDATE_HELP,
  "defender assessments": "Recommendation summaries from Resource Graph, worst severity first. --limit defaults to 25.\n--severity High and --status Unhealthy filter recommendations; --resource <name> selects per-resource rows.\n--show-query prints KQL without running it.\nExamples: az-axi defender assessments --severity High; az-axi defender assessments --resource <name>",
  "defender score": "Secure scores from Resource Graph, lowest percentage first. --limit defaults to 50.\nOutput: total, count, rows (subscription,current,max,percent).\nExamples: az-axi security secure-scores list; az-axi defender score --full",
  "sentinel incident list": "Lists Sentinel incidents in one workspace, newest first. Requires --workspace-name and --resource-group, or --workspace <alias|guid> from the profile workspaces. Exactly one subscription is required.\n--status New,Active and --severity High,Medium filter case-insensitively; --owner <text> matches the assignee name, email or UPN; --since 7d filters by creation time.\nDefault rows: number, severity, title, status, time. --limit defaults to 50; --full shows full ARM IDs, owner and creation time for every fetched row; --fields selects row fields. " + NATIVE_LIST_HELP + "\nExamples: az-axi sentinel incident list -g <group> --workspace-name <workspace> -s <subscription>; az-axi sentinel incident list --workspace sentinel --status Active --severity High",
  "sentinel incident show": "Shows one Sentinel incident. --name takes the incident GUID or its sequential incident number (with --workspace-name and --resource-group, or --workspace <alias|guid>); --ids takes the full incident ARM ID alone. --incident-id aliases --name. Exactly one subscription is required.\nDefault: number, id, title, description (truncated at 200 chars), severity, status, created/modified times, owner, labels, provider, tactics and alert count. --full expands the description.\nExamples: az-axi sentinel incident show -n <incident-id> -g <group> --workspace-name <workspace> -s <subscription>; az-axi sentinel incident show --name 3177 --workspace sentinel; az-axi sentinel incident show --ids <incident-ARM-id> --full",
  "sentinel incident list-alert": "Lists the alerts related to one Sentinel incident through a reviewed bodyless read POST (Incidents_ListAlerts, api-version 2025-09-01). Selectors match incident show: --name <incident-id|number> with --workspace-name and --resource-group, or --workspace <alias|guid>, or --ids <incident-ARM-id> alone. --incident-id aliases --name; numbers resolve through the bounded incident list. Exactly one subscription is required.\nDefault rows: name, alert, severity, status, time. --limit defaults to 50; --full shows full ARM IDs, tactics and product names for every related alert; --fields selects row fields. The response does not page.\nExamples: az-axi sentinel incident list-alert --name 3177 --workspace sentinel; az-axi sentinel incident list-alert --ids <incident-ARM-id> --full",
  "sentinel incident list-entity": "Lists the entities related to one Sentinel incident through a reviewed bodyless read POST (Incidents_ListEntities, api-version 2025-09-01). Selectors match incident show: --name <incident-id|number> with --workspace-name and --resource-group, or --workspace <alias|guid>, or --ids <incident-ARM-id> alone. --incident-id aliases --name; numbers resolve through the bounded incident list. Exactly one subscription is required.\nDefault rows: kind, entity, name. --limit defaults to 50; --full adds the ARM ID for every related entity; --fields selects row fields. byKind prefers the server metadata counts. The response does not page.\nExamples: az-axi sentinel incident list-entity --name 3177 --workspace sentinel; az-axi sentinel incident list-entity --ids <incident-ARM-id> --full",
  "sentinel incident update": SENTINEL_UPDATE_HELP,
  "sentinel incident comment create": SENTINEL_COMMENT_HELP,
  "tag update": TAG_UPDATE_HELP,
  "sentinel alert-rule list": "Lists Sentinel analytics rules in one workspace, by display name. Requires --workspace-name and --resource-group, or --workspace <alias|guid> from the profile workspaces. Exactly one subscription is required.\nDefault rows: name, rule, kind, enabled, severity, with byKind and byEnabled aggregates. --limit defaults to 50; --full shows full ARM IDs, tactics, templates and modification times for every fetched row; --fields selects row fields. " + NATIVE_LIST_HELP + "\nExamples: az-axi sentinel alert-rule list -g <group> --workspace-name <workspace> -s <subscription>; az-axi sentinel alert-rule list --workspace sentinel",
  "sentinel alert-rule show": "Shows one Sentinel analytics rule. --name takes the rule ID (with --workspace-name and --resource-group, or --workspace <alias|guid>); --ids takes the full rule ARM ID alone. Exactly one subscription is required.\nDefault: name, id, rule, kind, enabled, severity, description (truncated at 200 chars), tactics, template and modified time. Scheduled and NRT rules also show the KQL query (truncated at 200 chars). --full expands the description and query.\nRule updates stay out of scope: there is no rule mutation command.\nExamples: az-axi sentinel alert-rule show -n <rule-id> -g <group> --workspace-name <workspace> -s <subscription>; az-axi sentinel alert-rule show --ids <rule-ARM-id> --full",
  "sentinel data-connector list": "Lists Sentinel data connectors in one workspace, by connector name. Requires --workspace-name and --resource-group, or --workspace <alias|guid> from the profile workspaces. Exactly one subscription is required.\nDefault rows: name, kind, types (connected data types with state), with byKind aggregates. --limit defaults to 50; --full shows full ARM IDs and safe connection metadata for every fetched row; --fields selects row fields. " + NATIVE_LIST_HELP + "\nConnector secrets, keys and credential fields are never printed: only safelisted metadata is projected, and credential-returning actions are never called.\nExamples: az-axi sentinel data-connector list -g <group> --workspace-name <workspace> -s <subscription>; az-axi sentinel data-connector list --workspace sentinel",
  "sentinel data-connector show": "Shows one Sentinel data connector. --name takes the connector ID (with --workspace-name and --resource-group, or --workspace <alias|guid>); --ids takes the full connector ARM ID alone. Exactly one subscription is required.\nDefault: name, id, kind, types, tenant, subscription and modified time, all from safelisted metadata only.\nConnector secrets, keys and credential fields are never printed, and connector updates stay out of scope: there is no connector mutation command.\nExamples: az-axi sentinel data-connector show -n <connector-id> -g <group> --workspace-name <workspace> -s <subscription>; az-axi sentinel data-connector show --ids <connector-ARM-id>",
};

const HELP_FOOTER = [
  "",
  "Selector flags on every command: --profile, --tenant, --subscription a,b, --management-group, --config.",
  "Output: TOON on stdout. --full disables truncation, --fields a,b limits list columns, --limit N caps rows.",
  hostedText("Named commands read by default and gate their writes; api sends ARM writes directly. $AZ_AXI_READ_ONLY=1 refuses every write.", "Reads and writes follow the identity's Azure access. A profile with allowWrites: false, or $AZ_AXI_READ_ONLY=1, refuses every write, including api writes. Named writes preview first and api writes are sent directly."),
  ...hostedOnly([], ["Secret values Azure returns are hidden, and actions that return a secret are refused, unless the profile sets showSecrets: true."]),
];

const HELP_TEXT = {
  auth: "az-axi auth status [--profile <name>] [--config <path>]\nShows profile, endpoint, identity and credential sources. Checks Windows DACLs.\nExamples: az-axi auth status; az-axi auth status --profile work",
  storage: STORAGE_HELP,
  keyvault: KEYVAULT_HELP,
  acr: ACR_HELP,
  network: NETWORK_HELP,
  policy: POLICY_HELP,
  lock: LOCK_HELP,
  "deny-assignment": DENY_ASSIGNMENT_HELP,
  role: ROLE_HELP,
  vm: VM_HELP,
  vmss: VMSS_HELP,
  disk: DISK_HELP,
  security: [SECURITY_READS_HELP, ALERT_UPDATE_HELP].join("\n"),
  account: ["az-axi account list|show", LEAF_HELP["account list"], LEAF_HELP["account show"]].join("\n"),
  monitor: ["az-axi monitor log-analytics workspace list|show", "See also the monitor-shaped canonical paths routed through their native modules: monitor log-analytics query (alias of logs query) and monitor activity-log list (alias of activity list).", LEAF_HELP["monitor log-analytics workspace list"], LEAF_HELP["monitor log-analytics workspace show"], MONITOR_READS_HELP].join("\n"),
  az: AZ_HELP,
  group: ["az-axi group list", "az-axi group show --name <group> --subscription <id>", LEAF_HELP["group list"], LEAF_HELP["group show"]].join("\n"),
  resource: ["az-axi resource list", "az-axi resource show --ids <ARM-id>", LEAF_HELP["resource list"], LEAF_HELP["resource show"]].join("\n"),
  tag: [hostedText("az-axi tag update --subscription <id> --resource-id <ARM-id> --operation merge|delete --tags k=v [k=v ...]", "az-axi tag update --subscription <id>|--management-group <name> --resource-id <ARM-id> --operation merge|delete --tags k=v [k=v ...]"), LEAF_HELP["tag update"]].join("\n"),
  home: [
    "az-axi                                   # dashboard: profile, identity, subscriptions, alerts, score, exposure, writes",
    "az-axi home                              # same as above",
    "",
    "Selector flags are accepted. No positional arguments. --help prints this reference.",
    "defender is active alerts by severity. score is the average ascScore and the lowest subscription.",
    "exposure is a count per canned check. A failed section degrades to a hint; the rest still render.",
    "Writes report effective status, configured write subscriptions, AZ_AXI_READ_ONLY and the write log path.",
    "Examples: az-axi; az-axi home; az-axi home --help",
  ].join("\n"),
  setup: [
    "az-axi setup hooks",
    "",
    "Install or repair the agent SessionStart hooks for az-axi ambient context (Claude Code, Codex, OpenCode).",
    "Also install or repair the packaged Claude Code PreToolUse Bash approval guard in ~/.claude/settings.json.",
    "The guard requests human approval for recognizable az-axi invocations with --execute or an api POST, PUT, PATCH or DELETE; unrelated settings and hooks are preserved.",
    "The hook runs the local-only az-axi-hook entry point at session start: profile, scope, write posture, version and one next step.",
    "Requires a persistent installation; temporary directories, worktrees and pipeline builds cannot be registered as hook targets.",
    "No network, no Azure call, no `az`; unconfigured machines report \"not configured\" and exit 0.",
    "No positional arguments. Selector flags are accepted but unnecessary; --help prints this reference.",
    "Examples: az-axi setup hooks",
  ].join("\n"),
  doctor: [
    "az-axi doctor [--profile <name>] [--config <path>]",
    "",
    "One row per profile: name, auth, identity, type, subscriptions, workspaces, writes, status, writeSubscriptions.",
    "Write details include configured write subscriptions, AZ_AXI_READ_ONLY and the write log path.",
    "Checks: az installed, signed in, arm/logs/graph tokens (graph is optional), ARM reachability, TLS.",
    "help[] lists every failure with the fix, prefixed by the profile name.",
    "Examples: az-axi doctor; az-axi doctor --profile work",
  ].join("\n"),
  config: [
    "az-axi config init [--name <n>] [--auth az|token] [--tenant <t>] [--management-group <mg>]",
    "                   [--subscription a,b] [--workspace alias=<guid>,...] [--token-env arm=VAR,logs=VAR,graph=VAR] [--default]",
    "az-axi config list                       # profiles with scope, write status and description",
    "az-axi config path                       # the config file in use",
    "",
    "Config file order: --config, $AZ_AXI_CONFIG, platform config directory (XDG on Linux/macOS, APPDATA on Windows). Legacy locations fail with CONFIG_MOVED.",
    "Profile selection: --profile, $AZ_AXI_PROFILE, complete env profile, defaultProfile, the only profile; no config permits ambient az auth.",
    "Examples: az-axi config init --name work --auth az --tenant <tenant-id>; az-axi config list",
  ].join("\n"),
  sub: [
    "az-axi sub list [--limit 50] [--fields name,id,state,inScope] [--full]",
    "",
    "Subscriptions visible to the identity, with inScope marking the active profile's scope.",
    "Examples: az-axi sub list; az-axi sub list --subscription <id>",
  ].join("\n"),
  rg: [
    hostedText('az-axi rg query "<kql>" [--subscription a,b] [--management-group mg] [--limit 50] [--skip-token <t>]', 'az-axi rg query "<kql>" [--subscription a,b] [--management-group mg] [--limit 50] [--no-truncate] [--skip-token <t>]'),
    "az-axi rg query --file query.kql          # multi-line KQL from a file",
    "cat query.kql | az-axi rg query            # multi-line KQL from stdin",
    "For flag input use `az-axi graph query --graph-query <kql>` (or -q); rg query accepts positional KQL, --file or stdin.",
    "",
    "POST /providers/Microsoft.ResourceGraph/resources (api-version 2024-04-01). The query is sent unchanged.",
    "Scope: --subscription/--management-group flags, then profile managementGroup, then profile subscriptions.",
    hostedText("Output: total, count, rows; nested objects are compact JSON truncated at 200 chars unless --full.", "Output: total, count, rows; string and compact JSON cells truncate at 200 chars (ARM resource IDs are not truncated) unless --no-truncate or --full."),
    "When a skip token is returned, help[] has the exact command for the next page.",
    'Examples: az-axi rg query "Resources | take 5"; az-axi rg query "Resources | summarize count() by type"',
  ].join("\n"),
  rbac: [
    "az-axi rbac list [--principal <upn|objectId>] [--role <name>] [--scope <armId>] [--privileged] [--limit 50]",
    "az-axi rbac list --show-query              # print the Resource Graph KQL without running it",
    "",
    "One Resource Graph query over authorizationresources, joined to role definitions (api-version 2024-04-01).",
    "Includes assignments inherited from parent management groups and the tenant root.",
    "--privileged keeps Owner, Contributor, User Access Administrator and RBAC Administrator (by GUID).",
    "--principal, --role, --scope and --privileged are applied in the query, then checked on the rows.",
    "Principal names come from Graph getByIds; if names cannot be resolved, raw object IDs are shown with a hint.",
    "Output: total, count, byRole, rows (principal, type, role, scope, created).",
    "Examples: az-axi rbac list --privileged; az-axi rbac list --principal <upn>",
  ].join("\n"),
  activity: [
    "az-axi activity list [--subscription <id>] [--since 24h] [--caller <upn|appId>]",
    "                     [--resource-group <rg>] [--status Failed] [--operation <text>] [--limit 50]",
    "",
    "Activity log per subscription (api-version 2015-04-01), merged newest first; --since older than 90d is rejected.",
    "Scope: --subscription, else --management-group or the profile scope. Management groups expand to subscriptions.",
    "Server filter: time range plus resourceGroupName. caller is not a legal $filter field, so caller, status and operation filter client-side while paging.",
    "Output: total, count, topCallers, rows (time, caller, operation, status, resource).",
    "Examples: az-axi activity list --since 24h --status Failed",
  ].join("\n"),
  defender: [
    "az-axi defender alerts [--severity High,Medium] [--status Active] [--since 7d] [--limit 50]",
    "az-axi defender alerts get <alert-resource-id>",
    "az-axi defender assessments [--severity High] [--status Unhealthy] [--limit 25]",
    "az-axi defender assessments --resource <name>   # per-resource rows; name matches a path segment, not the recommendation",
    "az-axi defender score",
    "",
    "Alerts come from ARM per subscription (api-version 2022-01-01), newest first.",
    "Default --status is Active. --status all lists every status. Omitting --since lists every retained alert.",
    "Flags that do not apply to the subcommand are rejected. `get` takes the full alert resource ID only.",
    "Assessments and score come from Resource Graph securityresources (api-version 2024-04-01).",
    "Assessments: one row per recommendation (recommendation, severity, unhealthyCount, total), worst severity first.",
    "Score is the ascScore for each subscription (current, max, percent), lowest percent first.",
    "--show-query on assessments prints the exact KQL without running it.",
    "Examples: az-axi defender alerts --severity High; az-axi defender assessments --severity High; az-axi defender score",
  ].join("\n"),
  sentinel: ["az-axi sentinel incident list --workspace-name <workspace> --resource-group <group> --subscription <id>", "az-axi sentinel incident show|bundle --name <incident-id|number> --workspace-name <workspace> --resource-group <group> --subscription <id>", "az-axi sentinel incident list-alert|list-entity --name <incident-id|number> --workspace-name <workspace> --resource-group <group> --subscription <id>", "az-axi sentinel incident update --subscription <id> --name <incident-id|number> --status Closed --classification FalsePositive --classification-reason IncorrectAlertLogic", "az-axi sentinel incident comment create --subscription <id> --incident-id <incident-id> --message <text>", "az-axi sentinel alert-rule list --workspace-name <workspace> --resource-group <group> --subscription <id>", "az-axi sentinel alert-rule show --name <rule-id> --workspace-name <workspace> --resource-group <group> --subscription <id>", "az-axi sentinel data-connector list --workspace-name <workspace> --resource-group <group> --subscription <id>", "az-axi sentinel data-connector show --name <connector-id> --workspace-name <workspace> --resource-group <group> --subscription <id>", LEAF_HELP["sentinel incident list"], LEAF_HELP["sentinel incident show"], LEAF_HELP["sentinel incident bundle"], LEAF_HELP["sentinel incident list-alert"], LEAF_HELP["sentinel incident list-entity"], LEAF_HELP["sentinel incident update"], LEAF_HELP["sentinel incident comment create"], LEAF_HELP["sentinel alert-rule list"], LEAF_HELP["sentinel alert-rule show"], LEAF_HELP["sentinel data-connector list"], LEAF_HELP["sentinel data-connector show"]].join("\n"),
  exposure: [
    "az-axi exposure [--check public-ips|mgmt-ports|any-any|all] [--limit 50]",
    "az-axi exposure --show-query              # print the canned Resource Graph KQL without running it",
    "",
    "Canned Resource Graph queries (api-version 2024-04-01). public-ips is attached addresses only.",
    "mgmt-ports matches ports 22, 3389, 5985 and 5986 exactly, including ranges. any-any is any source to any port.",
    "Default --check all returns per-check counts plus the first 10 rows of each. --limit changes that cap.",
    "A failed check degrades to a hint; the others still render.",
    "Output: total, count, checks{<check>: count plus rows (resource, resourceGroup, subscription, detail)}.",
    "Examples: az-axi exposure; az-axi exposure --check mgmt-ports",
  ].join("\n"),
  logs: [
    "az-axi logs query \"<kql>\" --workspace <alias|guid> [--timespan P1D] [--limit 50]",
    "az-axi logs query --file hunt.kql --workspace <alias|guid>",
    "cat hunt.kql | az-axi logs query --workspace <alias|guid>   # multi-line KQL from stdin",
    "For flag input use `az-axi monitor log-analytics query --analytics-query <kql> --workspace <alias|guid>`; logs query accepts positional KQL, --file or stdin.",
    "",
    "POST /v1/workspaces/{id}/query on api.loganalytics.io. Surrounding query whitespace is trimmed; no row limits or time filters are added to the KQL.",
    "--workspace takes an alias from the profile or the workspace ID GUID; ARM resource IDs are rejected with the rg query that finds the GUID.",
    "--timespan defaults to P1D and intersects any time filter in the query. It accepts 30m, 24h, 7d, an ISO 8601 duration, an ISO date (from that instant until now), or a start/end interval.",
    "Output: total, count, rows from the first table; otherTables lists only names and row counts for extra tables.",
    "--limit caps displayed rows client-side (default 50), including with --full; capped results hint at '| take' or '| summarize'.",
    "Strings and compact JSON cells truncate at 200 chars unless --full. Datetimes and resource IDs are not shortened.",
    "Partial errors (HTTP 200 with an error object) return a warning instead of failing.",
    "Examples: az-axi logs query \"SigninLogs | take 5\" --workspace sentinel",
  ].join("\n"),
  api: [
    "az-axi api [GET|POST|PUT|PATCH|DELETE] <path> [--resource arm|logs|graph] [--api-version <v>]",
    "         [--query 'k=v&k2=v2'] [--body '<json>' | --body-file <path>] [--raw] [--all] [--if-match <etag>]",
    "az-axi api /subscriptions --api-version 2022-12-01",
    "",
    hostedText("Raw REST passthrough for any read, query or ARM write. Paths are relative to the host root.", "Raw REST passthrough for any read, query or write to ARM, Graph or Log Analytics. Paths are relative to the host root."),
    "--api-version is required for arm when the path has no api-version query parameter.",
    "JSON body: use --body, --body-file, or piped stdin (exactly one source). Empty stdin means no body; invalid JSON is refused before requests.",
    "Lists with a value[] array return count plus value; --all follows ARM nextLink (up to 10 pages).",
    "Strings truncate at 4,000 chars unless --full.",
    hostedText("ARM writes (POST, PUT, PATCH, DELETE) are sent once as given: no profile opt-in, preview, --confirm or write log.", "Writes (POST, PUT, PATCH, DELETE) are sent once as given to the selected --resource, with no preview, --confirm or write log. A profile with allowWrites: false refuses them, and the service decides what the identity may change."),
    "--if-match sends an If-Match header on writes. HTTP 201/202 writes with a valid tracking URL return operationUrl and an op status command without polling.",
    hostedText("$AZ_AXI_READ_ONLY=1 refuses every write. Credential-returning actions and graph or logs writes are always refused.", "$AZ_AXI_READ_ONLY=1 refuses every write. An action whose answer carries a secret (listKeys, regenerate actions, new application passwords, Temporary Access Passes, or a $batch part with one) needs showSecrets: true in the profile and is refused before sending otherwise. Setting or removing a credential is an ordinary write."),
    "Examples: az-axi api /subscriptions --api-version 2022-12-01",
    "az-axi api POST /providers/Microsoft.ResourceGraph/resources --api-version 2024-04-01 --body-file query.json",
    "az-axi api PATCH <resource-path> --api-version <v> < body.json",
  ].join("\n"),
  op: [
    "az-axi op status <operation-url>",
    "",
    "One read-only GET of a long-running operation URL on management.azure.com; anything else is rejected.",
    "Reports the operation state (InProgress, Succeeded, Failed, Canceled) with the error when it failed.",
    "A still-running operation hints the exact command to re-run. Get the URL from a 201/202 write response.",
    "Examples: az-axi op status 'https://management.azure.com/<operation-path>?api-version=<v>'",
  ].join("\n"),
} satisfies Record<CommandName, string>;

const commandNames = [...new Set(COMMAND_LEAVES.map((leaf: CommandLeaf) => (leaf.handlerPath ?? leaf.path).split(" ")[0] as CommandName))];

/** Keep legacy group dispatch and group help, deriving their surface from exact leaves. */
export const COMMANDS: Record<string, () => Promise<CommandModule>> = Object.assign(
  Object.create(null),
  Object.fromEntries(commandNames.map((name) => [name, LOADERS[name]])),
);

export const COMMAND_HELP: Record<string, string> = Object.assign(
  Object.create(null),
  Object.fromEntries(commandNames.map((name) => [name, HELP_TEXT[name]])),
);

const HELP_GROUPS: readonly [string, readonly CommandName[]][] = [
  ["Orientation and configuration", ["home", "auth", "setup", "doctor", "config"]],
  ["Subscriptions and resources", ["sub", "account", "group", "resource", "tag", "rg"]],
  ["Identity and governance", ["rbac", "role", "policy", "lock", "deny-assignment"]],
  ["Security and Sentinel", ["defender", "security", "sentinel", "exposure"]],
  ["Monitoring and logs", ["monitor", "activity", "logs"]],
  ["Compute and network", ["vm", "vmss", "disk", "network"]],
  ["Storage, Key Vault and registries", ["storage", "keyvault", "acr"]],
  ["REST and operations", ["api", "op", "az"]],
];

const ALIAS_DESCRIPTIONS: Record<string, string> = {
  "config list": "list configured profiles",
  "graph query": "Resource Graph KQL query",
  "rbac list": "role assignments with principal names",
  "activity list": "activity log across subscriptions",
  "defender alerts": "Defender for Cloud alerts",
  "security alert update": "gated Defender alert status update",
  "defender score": "Defender secure scores by subscription",
  "monitor log-analytics query": "Log Analytics KQL query",
};

export const TOP_LEVEL_HELP = [
  "az-axi - Azure inspection for agents, with gated named writes and a raw REST passthrough",
  "Usage: az-axi [selector flags] <command> [arguments] [flags]",
  "Run az-axi with no command for the dashboard; use <complete-leaf-path> --help for flags and examples.",
  ...HELP_GROUPS.flatMap(([title, names]) => ["", `${title}:`, ...names.map((name) => HELP_OVERVIEWS[name])]),
  "",
  "Query paths:",
  ...COMMAND_LEAVES.filter((leaf: CommandLeaf) => leaf.handlerPath).map((leaf) => `az-axi ${leaf.path}  # ${ALIAS_DESCRIPTIONS[leaf.path]}; canonical query path`),
  'Query input: graph query --graph-query / -q <kql>; rg query "<kql>". Both accept --file or stdin.',
  'Query input: monitor log-analytics query --analytics-query <kql>; logs query "<kql>". Both accept --file or stdin.',
  "",
  "Supported command aliases (same handler and write gates as the target):",
  ...COMMAND_LEAVES.flatMap((leaf: CommandLeaf) => (leaf.aliases ?? []).map((alias) => `az-axi ${alias}  # alias of ${leaf.path}; ${ALIAS_DESCRIPTIONS[leaf.path]}`)),
  ...HELP_FOOTER,
  "Named writes preview first; execution requires human approval and --execute. Destructive execution also requires --confirm <name>.",
  "",
  "Deprecated configuration aliases (retained for one minor release):",
  "AZ_AXI_SUBSCRIPTION -> AZ_AXI_SUBSCRIPTIONS; AZ_AXI_TENANT -> AZ_AXI_TENANT_ID; tokenEnv -> resource Token SecretRef fields.",
].join("\n");

/** Static agent command list, checked against the committed skill by the offline suite. */
/** Leaves that make no Azure request: they read or write local files only. */
const LOCAL_LEAVES = new Set(["config init", "config list", "config path", "setup hooks"]);
const EFFECT_NOTES: Readonly<Record<string, string>> = {
  api: hostedText("GET, HEAD and reviewed query POSTs read. Other methods write to ARM, and the service decides. Graph and Log Analytics writes are refused", "GET, HEAD, reviewed query POSTs and actions that only list a secret read. Other methods write to the selected --resource (arm, graph or logs) under the profile's read/write setting, and the service decides"),
  "network nsg rule create": "Destructive: a Deny rule can cut live traffic, needs --confirm",
  "tag update": hostedText("Subscription or management-group scope the profile names", "Subscription or management-group scope, limited only by write lists the profile sets"),
};

/** The effect of each `api` method. A POST reads only when the request policy reviews it as a query or a secret listing. */
export const API_METHOD_EFFECTS = { GET: "read", HEAD: "read", POST: "write", PUT: "write", PATCH: "write", DELETE: "write" } as const;

/** The machine-readable effect of every command and alias, from the runtime-enforced registry effects. */
export function commandEffectsDocument(): string {
  const effectOf = (leaf: CommandLeaf): string =>
    LOCAL_LEAVES.has(leaf.path) ? "local" : leaf.effect === "destructive" ? "write" : leaf.effect;
  return `${JSON.stringify({
    generatedBy: "scripts/skill.ts",
    tool: "az-axi",
    effects: {
      read: "Reads Azure data only",
      write: "Can change Azure, Microsoft Graph or Log Analytics state",
      dynamic: "Resolved per call from the HTTP method and path",
      local: "Makes no Azure request",
    },
    commands: COMMAND_LEAVES.flatMap((leaf: CommandLeaf) => [leaf.path, ...leaf.aliases ?? []].map((command) => ({
      command,
      effect: effectOf(leaf),
      ...(EFFECT_NOTES[leaf.path] === undefined ? {} : { note: EFFECT_NOTES[leaf.path] }),
      ...(leaf.path === "api" ? { methods: API_METHOD_EFFECTS } : {}),
    }))),
  }, null, 2)}\n`;
}

export function commandListMarkdown(): string {
  return [
    "| Command | Capability | Azure effect |",
    "|---|---|---|",
    ...COMMAND_LEAVES.flatMap((leaf: CommandLeaf) => [leaf.path, ...leaf.aliases ?? []]
      .map((path) => `| \`az-axi ${path}\` | ${leaf.capability} | ${leaf.effect} |`)),
  ].join("\n");
}
