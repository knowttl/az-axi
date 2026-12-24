# Configuration

[README](../README.md#configuration) · [Commands](commands.md)

Contents: [Profiles](#profiles) · [Authentication](#authentication) · [Environment variables](#environment-variables).

### Profiles

az-axi follows the [AXI credential standard](https://github.com/knowttl/artium-axi/blob/main/docs/credential-standard.md).
Configuration lookup order is `--config <path>`, `AZ_AXI_CONFIG`, then `$XDG_CONFIG_HOME/az-axi/config.json` when XDG_CONFIG_HOME is absolute, otherwise `~/.config/az-axi/config.json`.
On Windows the default is `%APPDATA%\az-axi\config.json`, and XDG variables are ignored.
Legacy `~/.az-axi/config.json` and `./az-axi.config.json` are never read; when only a legacy file exists, `CONFIG_MOVED` names the old and new paths and a move command.
Update the moved file to version 1, rename `tenant` to `tenantId`, and replace legacy `tokenEnv` entries with SecretRefs.
Profile selection is `--profile`, `AZ_AXI_PROFILE`, a complete env profile, `defaultProfile`, then the only configured profile.
The env profile uses ambient auth when `AZ_AXI_TENANT_ID` is set, or token auth when `AZ_AXI_ARM_TOKEN` is set; mixed and partial sources are rejected.
An explicit file profile ignores env-profile fields, while SecretRefs still resolve the variables they name.
With no config and no env profile, native commands use an implicit ambient `az` profile so `az login` alone still works.
An empty profile file requires a profile; multiple profiles without a selection are ambiguous.

```sh
az-axi config init --name work --auth az
az-axi config list
az-axi profile list
az-axi auth status
az-axi config path
```

Example configuration where `work` can read and write with its Azure access and `ci` never writes:

```json
{
  "version": 1,
  "defaultProfile": "work",
  "profiles": {
    "work": {
      "auth": "az",
      "subscriptions": ["00000000-0000-0000-0000-000000000001"],
      "workspaces": {
        "sentinel": "00000000-0000-0000-0000-000000000010"
      }
    },
    "ci": {
      "auth": "token",
      "armToken": { "env": "AZ_AXI_ARM_TOKEN" },
      "logsToken": { "env": "AZ_AXI_LOGS_TOKEN" },
      "graphToken": { "env": "AZ_AXI_GRAPH_TOKEN" },
      "allowWrites": false
    }
  }
}
```

| Profile field | Meaning |
| --- | --- |
| `auth` | Required: `az` or `token` |
| `tenantId` | Tenant passed to Azure CLI token acquisition |
| `managementGroup` | Default Resource Graph scope |
| `subscriptions` | Default read scope, where absent or empty means all accessible subscriptions. When present it is also the fixed list of subscriptions named writes may target, so an empty list allows no subscription writes |
| `workspaces` | Alias to Log Analytics workspace customer GUID, not ARM resource ID |
| `armToken`, `logsToken`, `graphToken`, `storageToken`, `vaultToken`, `registryToken` | SecretRefs, defaulting to the corresponding `AZ_AXI_<RESOURCE>_TOKEN` env variable |
| `description` | Profile description |
| `allowWrites` | Human-edited read/write setting. `false` refuses every write, including `api` writes. Absent or `true` lets Azure RBAC decide. See [Writes](safety.md#writes) |
| `writeManagementGroups` | Optional human-edited restriction: when present, named writes may target only these management groups. See [Writes](safety.md#writes) |
| `writeTenant` | Optional human-edited restriction: `false` refuses named writes to tenant-level scopes outside any subscription or management group. See [Writes](safety.md#writes) |
| `showSecrets` | Human-edited `true` shows secret values Azure returns and allows actions whose answer is a secret. Absent or `false` hides them. az-axi's own credential is never shown. See [Secrets Azure returns](safety.md#secrets-azure-returns) |

Native selectors include `--profile`, `--tenant`, `--subscription`, `--management-group` and `--config`.
Read scope resolves from flags, then the selected profile.
Some operations require one subscription or reject management-group scope; leaf help describes those constraints.
Read-scope overrides never change the write allowlist.

### Authentication

| Mode | Source |
| --- | --- |
| `az` (default) | `az account get-access-token`, using existing Azure CLI sign-in; supports identities understood by `az` |
| `token` | Pre-acquired bearer tokens resolved from the profile's SecretRefs |

Run `az-axi doctor` after authentication or profile changes to check sign-in, tokens, ARM reachability and per-profile write status.
`az-axi auth status` reports profile, endpoint, credential source names or paths, and the ambient identity through `az account show`, without printing secrets or minting tokens.
Both diagnostic commands verify Windows DACLs; ordinary reads check file type and reject links/reparse points.
For Conditional Access failures, the CLI advises fresh Azure CLI sign-in in the intended tenant.
Token-mode credentials stay in process memory and are not persisted by az-axi; expired tokens must be replaced externally.
SecretRefs are exactly `{ "env": "NAME" }`, `{ "file": "/absolute/path" }`, or `{ "stored": true }`.
File references must be private regular files; UTF-8 BOM and trailing whitespace are removed.
Windows file references require absolute drive paths and reject UNC and device paths.
az-axi implements no credential store or login/logout commands, so stored references fail with `AUTH_REQUIRED`.
Unknown profile keys and inline secrets fail with `CONFIG_INVALID`, without echoing values.
Legacy `tokenEnv` keys remain accepted with a stderr deprecation notice for one minor release.
The package ships [axi-credential.schema.json](../axi-credential.schema.json), the strict schema for one profile, with `x-secret` on each secret field.
Config writes are atomic and files are created with mode 0600 in 0700 directories on Linux/macOS.
Reads require owner UID and reject group/other write access to configs, and all group/other access to secret files.
Windows writes apply a protected DACL granting FullControl only to the current user, SYSTEM and Administrators, with bounded rename retries.
The Microsoft Azure CLI and its existing `~/.azure` login remain the ambient credential source and are unchanged.

### Environment variables

Unless stated otherwise, variables below are unset by default.
Unset token variables supply no credential; unset scope fields impose no environment-profile scope.
SecretRefs may name additional variables explicitly.

| Variable | Meaning |
| --- | --- |
| `AZ_AXI_CONFIG` | Configuration path override |
| `AZ_AXI_PROFILE` | Selected profile |
| `AZ_AXI_TENANT_ID` | Env-profile tenant; selects ambient auth |
| `AZ_AXI_TENANT` | Deprecated alias for `AZ_AXI_TENANT_ID`, accepted with a stderr notice for one minor release |
| `AZ_AXI_SUBSCRIPTIONS` | Env-profile subscriptions, comma-separated |
| `AZ_AXI_SUBSCRIPTION` | Deprecated alias for `AZ_AXI_SUBSCRIPTIONS`, accepted with a stderr notice for one minor release |
| `AZ_AXI_MANAGEMENT_GROUP` | Env-profile management group |
| `AZ_AXI_ARM_TOKEN` | Default token variable for `https://management.azure.com/` |
| `AZ_AXI_LOGS_TOKEN` | Default token variable for `https://api.loganalytics.io` |
| `AZ_AXI_GRAPH_TOKEN` | Default Microsoft Graph token variable |
| `AZ_AXI_STORAGE_TOKEN` | Default native storage token variable for `https://storage.azure.com/` |
| `AZ_AXI_VAULT_TOKEN` | Default native Key Vault token variable for `https://vault.azure.net/` |
| `AZ_AXI_REGISTRY_TOKEN` | Default native ACR token variable for `https://containerregistry.azure.net` |
| `AZ_AXI_READ_ONLY` | `1` or `true` blocks every write, including `api` passthrough writes; `0`, `false` or unset is off (case-insensitive); any other value fails with `CONFIG_INVALID` |
| `AZ_AXI_SHOW_SECRETS` | `1` or `true` shows secret values Azure returns for an environment profile, like `showSecrets` on a file profile. `0`, `false` or unset hides them, and any other value fails with `CONFIG_INVALID` |
| `AZ_AXI_WRITE_LOG` | Named-write log path override |
| `AZ_AXI_HOSTED` | Set to `1` by Artium on every run it hosts, so absent settings keep the 0.1 rules, except for the write scope (see [Hosted by Artium](safety.md#hosted-by-artium)). `0`, `false` or unset is a normal run, and any other value fails with `CONFIG_INVALID` |
| `NODE_EXTRA_CA_CERTS` | PEM root CA file for Node.js on networks with TLS-inspecting proxies |
| `XDG_CONFIG_HOME`, `XDG_STATE_HOME` | Absolute Unix roots; defaults are `~/.config` and `~/.local/state`; ignored on Windows |
| `APPDATA`, `LOCALAPPDATA` | Windows roots; fall back to `~/AppData/Roaming` and `~/AppData/Local` |
| `CLAUDECODE`, `CODEX_THREAD_ID`, `CODEX_SESSION_ID`, `PI_CODING_AGENT`, `OPENCODE` | Host-provided markers used only to select a skill-install hint |
| `CLAUDE_CONFIG_DIR` | Claude skill lookup root; default `~/.claude` |
| `PI_CODING_AGENT_DIR` | Pi skill lookup root; default `~/.pi/agent` |

OpenCode skill lookup also uses `XDG_CONFIG_HOME`, falling back to `~/.config`.
The Windows ACL subprocess receives tool-generated `AZ_AXI_PRIVATE_PATH`, `AZ_AXI_PRIVATE_ACTION` and `AZ_AXI_PRIVATE_DIRECTORY`; these are internal transport variables, not configuration overrides.
Azure CLI retains its own authentication environment, including `AZURE_CONFIG_DIR`; see the [passthrough isolation rules](safety.md#pinned-azure-cli-read-catalogue).

The `storage`, `vault` and `registry` audiences apply only to their native metadata commands, not `api --resource`.
For TLS trust failures (`TLS_ERROR`), provide your organization's root CA through `NODE_EXTRA_CA_CERTS` and re-run `doctor`.
