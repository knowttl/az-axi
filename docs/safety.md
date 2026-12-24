# Safety reference

[README](../README.md#safety) · [Configuration](configuration.md) · [Commands](commands.md)

Contents: [Metadata boundaries](#metadata-reads-and-security-boundaries) · [Permissions](#permissions) · [Pinned reads](#pinned-azure-cli-read-catalogue) · [Writes](#writes) · [Operation status](#check-an-operation) · [Agent hooks](#agent-approval-hook).

### Metadata reads and security boundaries

Typed inventory views return metadata instead of arbitrary provider properties.
Generic resource show is limited to the ARM envelope; workspace views exclude shared keys; disks exclude SAS URIs; Sentinel connectors project safelisted metadata.
Monitor action-group views suppress URI queries and fragments, redact credentialed URLs and omit logic-app callback and function trigger URLs.

Output replaces recognized secret fields and values, including nested objects, with `***redacted***`.
Absolute network URIs containing userinfo are redacted too.
Secret-named parameters and `secureString` / `secureObject` declarations have values, defaults and allowed values redacted, including paired inline deployment templates.
The [redaction implementation](../src/lib/redact.ts) defines recognized patterns.

Storage, Key Vault and ACR metadata commands require Entra authentication and explicitly named public service endpoints.
Subscription and management-group selectors do not filter these data planes.
They refuse arbitrary endpoints and redirects, enforce bounded responses, and never fall back to account keys, SAS, connection strings, anonymous access or admin passwords.
Token profiles require the corresponding data-plane token and never fall back to ambient `az login` or ARM tokens.
Azure CLI token acquisition for these commands uses a sanitized, bounded child process with extensions disabled.

| Service | Reads and bounds | Exclusions |
| --- | --- | --- |
| Blob storage | `storage container\|blob list\|show`; `--account-name`, plus `--container-name` for blobs; lists use the shared fetch budget and display 50 rows by default; `--marker` starts a walk at a service marker; show uses HEAD | User metadata, tags, blob content, credential lookup and local output files; Azure CLI storage defaults and `AZURE_STORAGE_*` credentials are not consumed |
| Key Vault | `keyvault secret\|key\|certificate list --vault-name <vault>`; shared fetch budget counts scanned objects before filtering, default display 50 rows; `--expiring-within 30d` excludes expired items and those without expiry | Single-object retrieval, tags, secret values, key material, certificate bytes, export, backup, download and mutations |
| ACR | `acr repository list --name <registry>`, `acr repository show-tags --name <registry> --repository <repo>`, `acr manifest show-metadata --registry <registry> --name <repo:tag>`; lists use the shared fetch budget and display 50 rows by default; `--marker` starts a walk at a service marker | Credential export, image pulls, blob downloads, local output files, signatures, history, download URLs and mutations |

Storage needs Blob data RBAC permissions; Key Vault needs data-plane list permission; ACR needs registry pull access such as AcrPull.
ACR exchanges an Entra token at the registry for catalog or repository pull-scoped access.
Manifest reads also accept `repository@digest`; login-server-qualified references and `--limit` on manifest reads are refused.
Storage and ACR `--full` retain the same safe schema and fetch budget; Key Vault `--full` expands safe columns while retaining fetch budgets.
Service markers are returned only when they can resume without skipping an omitted page tail.
`tag update` remains a gated write.
Tag-related passthrough reads and Resource Graph queries retain their separate paging contracts.
Key Vault continuations stay on the same vault and collection.
Storage requests have a 30-second deadline and list XML is bounded to 1 MiB; Key Vault and ACR share a 30-second budget across credential acquisition and requests, with each response bounded to 1 MiB.
Denied reads fail without trying another authentication method, and data-plane errors exclude secret values.

The default profile uses Azure CLI's existing login cache.
az-axi does not persist acquired bearer tokens; token profiles reference environment variables or private files.
Arbitrary provider text can still contain sensitive data; inspect output before sharing it.
See [credential storage protections](configuration.md#authentication).

Native requests send selectors, query text and requested bodies to the selected Azure service over HTTPS.
ACR reads exchange an Entra token for a pull-scoped registry token.
The session hook stays local, normal CLI output goes to stdout, and named-write audit metadata stays in the local log.

### Permissions

Grant only the actions needed at the narrowest applicable scope.
These are common role choices, not permissions az-axi grants automatically.

| Surface | Required access / typical role |
| --- | --- |
| ARM inventory, Resource Graph, access and activity reads | Read actions on selected scope, commonly Reader; results follow the identity's access |
| Defender posture and alerts | Security read permissions, commonly Security Reader |
| Sentinel incident and configuration reads | Workspace security read permissions, commonly Microsoft Sentinel Reader |
| Log Analytics queries | Workspace query access, commonly Log Analytics Reader |
| Blob metadata | Data-plane container/blob read permissions, commonly Storage Blob Data Reader |
| Key Vault metadata | Metadata list permissions, commonly Key Vault Reader under Azure RBAC |
| ACR metadata | Repository metadata/pull access under the registry's configured permission mode |
| Writes | Corresponding action rights, such as Security Operator or Microsoft Sentinel Responder; tag and NSG actions need resource-specific write rights |

### Pinned Azure CLI read catalogue

`az-axi az` is a restricted passthrough, separate from native commands.
Only this reviewed read is executable:

```sh
az-axi az group show --name rg-demo --subscription '<subscription-uuid>' --profile work
```

It requires a configured `auth: "az"` profile with an explicit tenant UUID and exactly one subscription matching the flag.
Implicit profiles, token profiles, management-group scope and environment tenant/subscription overrides are refused.
The [generated catalogue](../src/lib/azReadCatalogue.ts) pins the official Azure CLI version, AzureCloud/latest, operations and an empty extension set.
This source audit does not certify a live or tampered runtime; use a trusted official Azure CLI installation and login configuration.

Unknown paths, writes, credentials, duplicate flags and unsupported arguments are refused before any child probe.
Fixed version, cloud and account probes validate the runtime and selected tenant/subscription before executing the read.
Installed CLI/core mismatches refuse the requested read.
Each child uses closed stdin, forced JSON, a 30-second deadline and a 1 MiB output ceiling, with prompts, dynamic extension installation, automatic upgrades and file logging disabled.
Fresh empty user/system extension directories and cleared development sources isolate every probe and read; temporary directories are removed afterward.
The signed-in `AZURE_CONFIG_DIR` is preserved, while unrelated environment overrides are stripped.

Output is normalized to TOON with id, name, location and state; `--full` adds tags, never raw properties.
`--fields` selects default fields and cannot combine with `--full=true`.
Passthrough arguments may occur only once, including aliases; `--subscription` has no short alias, and `--full=false` must use inline assignment rather than a separate value.
`--query`, `--output`, `--debug`, `--ids`, `--execute`, local destinations and data-plane reads are unavailable.
Failures return structured errors without raw child diagnostics.
Unknown versions, handlers and operations never become reads based on a verb or output filter.

### Writes

**Without a setting, a profile can read and write, and Azure RBAC decides what the identity may change.**
az-axi acts as a proxy for the identity's own access and does not add a permission model of its own.
A human who wants a profile that never writes hand-edits it with `"allowWrites": false`, or sets `AZ_AXI_READ_ONLY=1` in the agent's environment, which always wins.
Find the file with `az-axi config path`.
Changing these settings requires a profile edit outside az-axi.
The scope lists `subscriptions`, `writeManagementGroups` and `writeTenant: false` are optional extra restrictions for named writes.
A list that is absent restricts nothing, and a list that is present keeps its meaning, so an empty `writeManagementGroups` refuses every management group.
Rerunning `config init` for a stored profile without `--subscription` removes its `subscriptions` list, the default read scope and a limit on named writes.
The answer then shows the removed list as `droppedWriteScope`.
`config init` keeps `allowWrites`, `writeManagementGroups` and `writeTenant`.
Removing access in Azure RBAC is the recommended way to narrow what a profile can change.
For direct requests to ARM, Graph and Log Analytics, see [REST passthrough writes](#rest-passthrough-writes).
Named writes target ARM.
Previews, `--execute`, `--confirm`, ETag checks, the write log and outcome reporting stay the same.
A 401 or 403 answer to a write in Azure's own error shape is reported as `result: failed` with the service's reason, and nothing was changed.
Another 401 or 403 answer, such as a proxy's page, makes no such claim.
Every named write sends one write request, so no earlier step of the same command can have changed something.

#### Secrets Azure returns

Secret values in an answer, such as keys, connection strings, SAS tokens and new passwords, are replaced with `***redacted***` by default.
Text under a field whose name contains a secret word, such as `password`, `token` or `publicKey`, is hidden, as in 0.1.
An object or a list under a field whose name ends in a secret word, such as `clientSecret` or `connectionStrings`, is hidden, while empty values and `null` stay.
A number is hidden only under a real secret name that ends in a singular secret word, such as `adminPassword`, and a flag or `null` is never a secret.
Names that only describe a secret hide no object or number, so `disablePasswordAuthentication`, `secretPermissions`, `hasSecrets`, `secretName` and `maxTokens` stay visible.
A describing word right before the secret word keeps any value readable, so `next_token`, `prevToken`, `sync_token` and `has_password` stay visible.
A write's own secrets, tag values under a secret name, are hidden where Azure's answer holds one as a whole value and as a whole word in that write's error, never inside other text or in field names, and without the `secretsHidden` line.
Text that holds `token=`, `sig=`, `AccountKey=`, `SharedAccessKey=`, `Password=` or `Pwd=` with a value is hidden, unless the value is exactly `***redacted***`, optionally quoted.
A `value` is hidden when its record is a Key Vault secret (an `id` with `/secrets/`), a `kubeconfigs` entry, an automation variable with `isEncrypted: true` or an App Service connection string (a `type` such as `SQLAzure`), while an ordinary `{name, value}` pair stays.
Text that is too long for the answer is cut only after its secrets are hidden, so no part of one is left at the cut, and a text that holds one is hidden whole as with `--full`.
The tool's own credential is found in the original text in every form it can take, overlapping matches are hidden as one, and any secret text around it, such as a JWT that carries it, is hidden with it.
In a hosted run that leaves `showSecrets` out, text is cut where 0.1 cut it, and a text that 0.1 hid whole stays hidden whole.
`api --raw` hides the tool's own credential before the text is cut.
With secret values hidden, raw text that parses as JSON, or as one JSON value per line with or without a byte order mark, hides by field, and any other text hides `"name": "value"` and `name=value` pairs with secret names, `Authorization` headers, `sig=` values, key blocks, JWTs and XML attributes and elements with secret names, and keeps the rest of the text.
A 401 or 403 answer to a write keeps its status in the message when the reason Azure gave holds a secret, and a reason is hidden before it is cut.
The answer then carries one `secretsHidden` line that names the setting that shows them.
The line appears only when a hidden value is still in the printed answer, not when a field selection or a row limit dropped it, and not when Azure itself returned the text `***redacted***`.
An action whose answer is a secret, for example `listKeys`, `regenerateKey`, a new application password or a Temporary Access Pass, is refused with `SECRETS_HIDDEN` before anything is sent.
A human can set `"showSecrets": true` on a file profile, or `AZ_AXI_SHOW_SECRETS=1` for an environment profile, and Azure's permissions then decide and the values are shown in read results and the results of executed writes.
A write preview always hides secret values and never carries the `secretsHidden` line, whatever the setting says, because the setting would not show them there.
The caller's own input echoed in an answer keeps hiding secret values with the setting on.
`showSecrets` is never a command-line flag.
Setting, rotating or removing a credential without getting a secret back, such as `addKey`, a federated identity credential or `changePassword`, is an ordinary write.
az-axi's own credential, tokens and session are never shown with the setting on or off, also not URL-encoded with escapes in any letter case or with RFC 3986 escapes, JSON-escaped, with `/` written as `\/`, or as base64 or base64url text, and credentials are never accepted as command-line values.
Named commands never call actions that return a secret, and `resource show` still refuses credential-bearing child resources.
Key Vault and storage commands show only safe fields because the endpoints they call never return secret values.

#### Hosted by Artium

Artium sets `AZ_AXI_HOSTED=1` on every run it hosts, and that variable is the only hosted marker.
An empty `AZ_AXI_HOSTED` or `AZ_AXI_SHOW_SECRETS` is unset, and an invalid one fails every command except `--help` and `--version`, also one that uses a file profile.
A hosted run prints the 0.1 help wherever the new text would not hold there.
A profile's name does not make it hosted, and the marker applies to file, environment and implicit profiles alike.
In a hosted run a setting that is absent keeps the 0.1 rules, except for the write scope as described next.
Named writes need `allowWrites: true`.
When `subscriptions`, `writeManagementGroups` and `writeTenant` are all absent, Azure decides which scopes a named write may target.
As soon as one of the three is present, named writes need a scope the profile names, an absent one names nothing, and `allowWrites: true` with only empty lists or `writeTenant: false` fails with `CONFIG_INVALID`.
`managementGroup`, `--subscription` and `--management-group` narrow what a run reads and never count as a write scope.
`config init` refuses to drop the last write scope of a profile that keeps `allowWrites: true`.
While writes are off it removes the list as elsewhere, and turning writes on later then leaves the scope to Azure.
Graph and Log Analytics are only read, whatever `allowWrites` says, so every other request to them, `$batch` included, is refused with `READ_ONLY`, and ARM `api` writes are sent as before.
For a profile with a write scope, `tag update --management-group` is refused until the profile names a management group in `writeManagementGroups`, and the subscription in the path of a named write must be spelled without percent-encoding.
Without `allowWrites: true` it is refused too.
`--no-truncate` is not a flag of a hosted run, and an ARM resource ID in a Resource Graph cell is cut like any other text.
A read is sent with every path spelling 0.1 sent.
A write or a query POST, which 0.1 also sent with any spelling, needs the plain path, and these spellings are refused as elsewhere:

- a double slash, also in front or at the end, and an encoded slash (`%2F`)
- a dot segment, also written `%2e`
- a backslash or a control character, plain or encoded
- malformed percent-encoding, such as `rg%`
- a segment that is still encoded after one decode, such as `https%253A%252F%252Fhost`
- a tab or a line end in the host part of a full URL
- a credential action with something behind its name, such as `listkeys()` or `list,`

A line end behind the whole path, as a file with Windows line ends gives it, is dropped before the checks.
`tag update` refuses the same spellings in `--resource-id`, with one slash at the end still allowed, and the other named writes refuse a control character in a name, both in the preview too.
While `showSecrets` is absent, every request that sets or returns a credential is refused with `READ_ONLY`, and answers, raw text included, are printed as 0.1 printed them, without the `secretsHidden` line, apart from the tool's own credential, which is always hidden.
A write refused with 401 or 403 then keeps the 0.1 message, which gives no reason from Azure for a rejected credential.
`config list`, `config init` and `doctor` show the 0.1 write labels, and `ENABLED (Azure decides)` for a profile that writes without a scope.
`showSecrets: false` hides secret values with the rules above, and `showSecrets: true` shows them.

#### Request classification

Recognized secret-returning actions are classified before authentication on every path, including `api`.
The classifier also treats POST actions as secret when the final path segment starts with `list`, `regenerate`, `generate`, `get`, `retrieve`, `rotate` or `reset` and ends with `key`, `secret`, `credential`, `password` or `token` (singular or plural), or `sas`, with letters, digits or underscores allowed between the prefix and suffix.
This includes actions matching the pattern that return no credentials, such as API Management `regeneratePrimaryKey`, which therefore also needs `showSecrets`.
ARM POST actions under an App Service site or slot whose final path segment is `list` are also treated as credential-returning.
Action names are compared after trailing dots, commas, spaces, `()` and `;` parameters are removed and percent escapes are decoded, so `list,`, `list%2c` and `keys,` count too.
On Graph and Log Analytics a secret action is a read only when it is the last path segment and the body has no credential field, and any other request that names one is a write that `allowWrites: false` and `AZ_AXI_READ_ONLY=1` refuse.
The policy classifies Azure Functions function and host key PUTs as secret and allows App Service app-settings and connection-string PUTs under the ordinary passthrough rules.
The [request policy](../src/lib/policy.ts) owns classification and the secret/destructive action lists.

For named write or destructive commands, gates run in order:

1. The [read-only override](configuration.md#environment-variables) blocks previews and execution.
2. The profile must not set `allowWrites: false`.
3. When the config file names a scope list, the target must be in it: a subscription in `subscriptions`, a management group in `writeManagementGroups`, and no tenant-level scope when `writeTenant` is `false`. Flags and environment cannot widen these lists.
4. Without `--execute`, return a dry run without sending a write.
5. Destructive execution also requires `--confirm <resource-name>` matching the percent-decoded name exactly; destructive POST actions use the name before the action segment.
6. Execute only after these checks pass.

Grant the narrow RBAC permissions needed for each operation.
Prefer PIM-eligible roles with temporary activation over standing Owner or Contributor access.
For agents, use the [approval hook](#agent-approval-hook) and review the named command's preview before approving execution.
The agent supplies the CLI flags.

The following example previews a tag merge:

```sh
az-axi tag update --profile work -s '<subscription-id>' --resource-id '<resource-ARM-id>' --operation merge --tags env=prod
```

Adding `--execute` sends the write.
Destructive operations also need confirmation; an NSG Deny rule can cut live traffic.

| Native write | Scope and behavior | Concurrency and repetition |
| --- | --- | --- |
| `security alert update` (legacy `defender alerts update`) | One explicit subscription ID, location and alert name; status `dismiss`, `resolve` or `activate`; bodyless POST | Matching status is a no-op; explicit `--if-match` is forwarded but the API documents no ETag guarantee |
| `sentinel incident update` | One explicit subscription ID and incident selected by name/GUID/number with workspace selectors, or full `--ids`; updates status, severity, owner or classification through GET-merge-PUT | Unchanged incident is a no-op; `--if-match` pins a reviewed ETag when supported, otherwise the fresh read's ETag is used when available |
| `sentinel incident comment create` | One explicit subscription ID, incident selected with `--incident-id` and workspace selectors or `--ids`, plus `--message`; appends one comment | Every invocation generates a new GUID, including execution after preview; repeating execution adds another comment |
| `tag update` | One exact resource/group `--resource-id` and an explicit subscription ID, or `--management-group <name>` for a scope under it; `merge` adds/overwrites named tags, `delete` removes names; `replace` is refused | Unchanged tags are a no-op; missing tags preview creation for merge or a no-op for delete; reviewed/fresh ETags are used when available but the API documents no guarantee |
| `network nsg rule create` | One existing NSG selected by `--nsg-name` plus resource group, or NSG `--ids`; explicit subscription ID, new rule name and priority 100-4096; Deny only | Existing name or priority is refused; best-effort child PUT, with no conditional header or `--if-match` support |

Named writes require an explicit subscription ID, or a management group name for `tag update`, not a subscription name or implicit profile/environment scope.
Sentinel closing requires classification, and concrete classification requires a reason; use leaf help for allowed values.
Tag names match case-insensitively; conflicting values are refused, and delete ignores supplied values.
For `merge`, tag values containing `***redacted***` are refused in both previews and execution; replace redacted hints with the original value, which must not contain the marker.
For `delete`, a value equal to `***redacted***` is refused, but values containing the marker alongside other text are accepted and ignored.
NSG defaults are Inbound, protocol `*`, and `*` for all four address/port lists, including destination ports (unlike Azure CLI's 80).
Ports must be 0-65535 with ascending ranges; multiple addresses require IPs/CIDRs, while service tags and `*` must stand alone.
Allow rules, application security groups, rule updates and rule deletes have no native command here.

NSG creation can overwrite a concurrent creation of the same rule name between the absence check and PUT.
Immediate readback compares the name and writable properties, including with `--no-wait`, and reports differences or failed reads.
A matching readback does not establish that no concurrent rule was overwritten.
If readback fails after asynchronous acceptance, polling stops and the error retains the operation URL and status command.
Concurrency checks require an isolated NSG; offline tests do not establish live race behavior.

#### REST passthrough writes

`api` dispatches ARM, Graph and Log Analytics writes directly with the supplied method, path, body and `--resource`, using the selected Azure identity's permissions.
A write follows the same read/write setting as named writes, so `allowWrites: false` and `AZ_AXI_READ_ONLY=1` refuse it.
It bypasses subscription lists, previews, current-state reads, no-op checks and write journaling, as before.
`--execute`, `--confirm`, `--timeout` and `--no-wait` return `UNKNOWN_FLAG` on `api`.
`--if-match <etag>` sends an `If-Match` header only for classified writes.
If `api` reports `PRECONDITION_FAILED`, GET the resource again and review its current state and ETag before retrying.
For a classified write with HTTP status 201 or 202, `api` returns `operationUrl` and an `op status` command if a response header yields a URL that passes `op status` validation.
The command uses the first valid URL from `Azure-AsyncOperation`, `Location` or `Operation-Location`.
An ARM-rooted `Operation-Location` path resolves against `https://management.azure.com` and inherits the effective request API version when the path has no `api-version`.
Run `op status` separately to check progress.
`api` reports `UNKNOWN_OUTCOME` for ambiguous transport failures and for HTTP 408 or 5xx write responses.
Writes are never retried.

The passthrough applies these access checks before authentication:

1. The [read-only override](configuration.md#environment-variables) refuses classified writes with `WRITES_DISABLED`.
   Recognized read-only POST queries remain available.
2. A profile with `allowWrites: false` refuses classified writes with `WRITES_DISABLED`.
3. An action whose answer is a secret is refused with `SECRETS_HIDDEN` unless the profile shows secrets: recognized key, secret and credential listings, `regenerate`/`generate`-style actions, managed disk `beginGetAccess`, Azure Functions key PUTs, Graph `addPassword`, Temporary Access Pass creation and `resetPassword`, and Log Analytics key listings.
4. Graph and Log Analytics writes that only set or remove a credential are ordinary writes: keys and signing certificates, federated identity credentials, password changes, password single sign-on credentials, provisioning secrets, trust framework key uploads (`uploadSecret`, `uploadPkcs12`, `uploadCertificate`), and bodies with `passwordCredentials`, `keyCredentials` or `passwordProfile` at any depth.
5. A Graph or Log Analytics `$batch` is as severe as its most severe part, and every part goes through the same classification, so a part that returns a secret makes the whole batch need `showSecrets`.
   A batch that cannot be read completely is refused with `VALIDATION_ERROR`, for example one with a field outside the documented batch fields, a part with no method, an absolute URL or a non-JSON body.

Every path, for `api`, named commands and their gates, is read one way.
Each segment is decoded once and compared without case, and actions also drop a `microsoft.<service>.` namespace prefix and trailing parentheses, so `microsoft.graph.addPassword()` is `addPassword`.
Double slashes, `.` and `..` segments, encoded slashes, control characters and a segment still percent-encoded after one decode are refused with `VALIDATION_ERROR` before the URL is built.
An absolute URL with a user name or password, or with control characters or spaces in its host part, is refused the same way.
The client builds the URL from that same reading, so a scope gate and the request cannot disagree about the subscription or management group.

Tokens are sent only to the selected resource's HTTPS host.

#### Named write execution

Execution re-reads current state or the parent of a POST action.
Use the preview's `--if-match <etag>` for review-to-execute protection on APIs supporting conditional writes.
Without it, a fresh read's ETag protects only the read-to-write interval when supported.
An unchanged PUT or PATCH returns a no-op without a write or log entry.

Async writes with HTTP 201/202 and an operation URL poll after immediate verification, preferring `Azure-AsyncOperation` over `Location`.
`--timeout` sets a positive polling budget in seconds, default 600; it does not bound the initial read/write request.
`--no-wait` returns acceptance and an operation-status command, not eventual completion.
HTTP 202 without an operation URL is an error because completion cannot be tracked.
Outcomes include target, status, available request/correlation IDs, duration and verification guidance.

Attempted dispatched named writes, including failures, append JSON Lines metadata to `$XDG_STATE_HOME/az-axi/writes.log` (default `~/.local/state/az-axi/writes.log`), overridden by `AZ_AXI_WRITE_LOG`.
On Windows the default is `%LOCALAPPDATA%\az-axi\writes.log`; XDG variables are ignored.
The log includes time, profile, identity, request class, method, URL, available request/correlation IDs, HTTP status, outcome and `sent`, excluding bodies and headers.
`sent` is `true` once the write request was handed to the network.
A failure before that, such as a refused gate or a failed state read, is logged with `sent: false` and reported as `result: write not sent`, so nothing was changed.
Token-mode identity is recorded as unavailable without decoding the token.
New log files/directories use user-only permissions where supported.
Dry runs, no-ops and refusals before `--execute` starts are not logged.
`--no-wait` logs acceptance.
If logging fails, verify the target before retrying because the write may have succeeded.

### Check an operation

Use the URL returned by Azure's asynchronous response:

```sh
az-axi op status 'https://management.azure.com/<operation-path>?api-version=<version>'
```

This performs one read-only GET and reports the current state; re-run the suggested command if still running.
The URL must be absolute HTTPS on `management.azure.com` and include an `api-version` query parameter.
Failed/Canceled operation states retain returned error details, but a successful status lookup still exits 0.
Request failures use the normal error contract.

### Agent approval hook

For agent sessions that must never write, set `AZ_AXI_READ_ONLY=1` in the agent's environment.
It refuses `api` writes too.
For Claude Code sessions intended to execute writes, install the packaged [Bash approval hook](../scripts/claude-guard.mjs):

```sh
az-axi setup hooks
```

Setup installs or repairs `PreToolUse` with the `Bash` matcher in `~/.claude/settings.json` alongside `SessionStart`.
The guard runs from the installed package without a source checkout, using pinned absolute Node and script paths with shell quoting.
Setup repairs the documented legacy source-checkout guard command and preserves unrelated hooks and settings.
Invalid Claude settings stop setup without overwriting them.
The approval guard is specific to Claude Code; Codex and OpenCode retain their session context integrations.
The hook requests human approval with the full command when shell text contains a recognizable az-axi invocation and either `--execute` evidence or a POST, PUT, PATCH or DELETE word anywhere after `api`.
It handles quoted words, paths, `env`, `npx` and chained commands, and scans raw/normalized ambiguous shell text without running it.
Ambiguous assignments, arrays, pipelines, here-documents and escaped/ANSI-quoted text may prompt on unrelated literal text such as `--execute-later`; even `--execute=false` prompts.
For `api`, the guard deliberately over-prompts: a write-method word in a flag value, such as `--profile delete`, also prompts.
This Bash hook does not cover PowerShell, other tools, aliases or dynamically assembled commands without recognizable invocation/flag text.
Use an interactive session with permission prompts enabled.
After installation or hook upgrades, verify that harmless `az-axi api --help --execute` and `az-axi api DELETE --help` request approval and `az-axi --help` does not.
See the official [hook decision reference](https://code.claude.com/docs/en/hooks#pretooluse-decision-control).

Session context is installed for Claude Code and Codex, plus an OpenCode ambient plugin.
It injects the selected profile, scope, write posture, version and a next step without network requests or Azure CLI subprocesses.
Restart the agent session after setup.
Repeat setup after moving or reinstalling the package to repair paths; unrelated settings are preserved.
Setup refuses temporary directories, worktrees and pipeline builds.
The skill uses `npx -y @knowttl/az-axi`, so it does not require a global installation.
The skill and session context are alternative discovery paths; the approval guard is a separate protection installed by hook setup.

To remove integrations, remove only az-axi entries from `SessionStart` in `~/.claude/settings.json` and `~/.codex/hooks.json`, the az-axi guard entry from Claude's `PreToolUse`, and `~/.config/opencode/plugins/axi-az-axi.js`.
Preserve other hooks and shared Codex feature settings.
