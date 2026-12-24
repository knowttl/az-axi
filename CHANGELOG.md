# Changelog

All notable changes to az-axi are documented here.
This project follows [Semantic Versioning](https://semver.org/).

## [0.2.2](https://github.com/knowttl/az-axi/compare/v0.2.1...v0.2.2) (2026-12-24)


### Bug Fixes

* let Azure decide named writes in a hosted run without a write scope ([#167](https://github.com/knowttl/az-axi/issues/167)) ([840e4bb](https://github.com/knowttl/az-axi/commit/840e4bbe40b936c12d89f65c30a92de4259db2c9))

## [0.2.1](https://github.com/knowttl/az-axi/compare/v0.2.0...v0.2.1) (2026-12-24)


### Bug Fixes

* keep the 0.1 rules in hosted runs ([#165](https://github.com/knowttl/az-axi/issues/165)) ([f0d1962](https://github.com/knowttl/az-axi/commit/f0d196256327fa53aa21f57e703c819e27505dc4))

## [0.2.0](https://github.com/knowttl/az-axi/compare/v0.1.18...v0.2.0) (2026-12-24)


### ⚠ BREAKING CHANGES

* A profile with no read/write setting can now write, Graph and Log Analytics api writes no longer need allowWrites: true, management-group and tenant named writes are left to Azure RBAC, and actions that return a secret fail with SECRETS_HIDDEN unless showSecrets: true is set. To keep the old behaviour, allowWrites: false or AZ_AXI_READ_ONLY=1 refuses every write including api writes, a subscriptions list limits named writes to the listed subscriptions, a writeManagementGroups list limits named writes to the listed management groups, and writeTenant: false refuses named tenant-level writes. Artium must set AZ_AXI_HOSTED=1 on every run it hosts before upgrading, because a run without it is no longer treated as hosted.

### Features

* let Azure decide reads and writes, and add one switch for returned secrets ([#160](https://github.com/knowttl/az-axi/issues/160)) ([3f8d345](https://github.com/knowttl/az-axi/commit/3f8d34595044ec8c718310d1fd2fb674c0956489))


### Bug Fixes

* leave Codex config.toml untouched when installing hooks ([#159](https://github.com/knowttl/az-axi/issues/159)) ([7a1afa6](https://github.com/knowttl/az-axi/commit/7a1afa6e36dc822ead5239f6a7f7a23a1ff41a1d))
* let Azure decide Graph, Logs and management-group writes ([#158](https://github.com/knowttl/az-axi/issues/158)) ([63aad91](https://github.com/knowttl/az-axi/commit/63aad9107c2ab8f4b0ab62c38d3aa4fbc9992d35))
* list only real leaves in top-level help ([#152](https://github.com/knowttl/az-axi/issues/152)) ([eecf1bc](https://github.com/knowttl/az-axi/commit/eecf1bc0ff3ebde76b332b365591c8fa723d2eac))
* preserve ARM resource IDs and add --no-truncate to graph query ([#142](https://github.com/knowttl/az-axi/issues/142)) ([0fb06b1](https://github.com/knowttl/az-axi/commit/0fb06b15a3d29d3582a87f4b24e162a3f6f0204d))
* shorten only paths inside the home directory ([#156](https://github.com/knowttl/az-axi/issues/156)) ([7f7f7f6](https://github.com/knowttl/az-axi/commit/7f7f7f60d7f81c073a8090f08138d1b7ba2d918e))
* show defender alerts get in top-level help ([#155](https://github.com/knowttl/az-axi/issues/155)) ([218e742](https://github.com/knowttl/az-axi/commit/218e7423259f8cf598ae974f86d44bb06b6a3fda))

## [0.1.18](https://github.com/knowttl/az-axi/compare/v0.1.17...v0.1.18) (2026-12-01)


### Features

* allow direct ARM writes through the API passthrough ([#141](https://github.com/knowttl/az-axi/issues/141)) ([27360b6](https://github.com/knowttl/az-axi/commit/27360b60ebd1cf3a922ac52ffd0d0fb63668e1b9))


### Bug Fixes

* reject redaction markers embedded in tag merge values ([#136](https://github.com/knowttl/az-axi/issues/136)) ([548bb78](https://github.com/knowttl/az-axi/commit/548bb7817d078fdf663d5c16932fc091aea4ff06))

## [0.1.17](https://github.com/knowttl/az-axi/compare/v0.1.16...v0.1.17) (2026-10-31)


### Features

* add bounded read-only Sentinel incident bundles ([#126](https://github.com/knowttl/az-axi/issues/126)) ([9d386ec](https://github.com/knowttl/az-axi/commit/9d386ecae01b0b0189a8c4cc9e7624cdf1b5e60a))

## [0.1.16](https://github.com/knowttl/az-axi/compare/v0.1.15...v0.1.16) (2026-10-31)


### Bug Fixes

* allow packaged CLI installs on clean release runners ([#124](https://github.com/knowttl/az-axi/issues/124)) ([8c0f377](https://github.com/knowttl/az-axi/commit/8c0f377b694fd62500c8d04abd1d82a6b01c39c2))

## [0.1.15](https://github.com/knowttl/az-axi/compare/v0.1.14...v0.1.15) (2026-10-31)


### Bug Fixes

* correct unknown-flag recovery guidance ([#123](https://github.com/knowttl/az-axi/issues/123)) ([9983925](https://github.com/knowttl/az-axi/commit/9983925379fc81c853957efdcd41441593709453))
* reject malformed JSON and list responses ([#120](https://github.com/knowttl/az-axi/issues/120)) ([3fe5fea](https://github.com/knowttl/az-axi/commit/3fe5feaadfea6116315c2ba884926b261e5e832f))
* retain safe diagnostics for malformed Azure responses ([#121](https://github.com/knowttl/az-axi/issues/121)) ([5ee0df8](https://github.com/knowttl/az-axi/commit/5ee0df85968eb0273d966828209ecd4fe5f8a148))
* switch no-mistakes reviewer to codex ([#117](https://github.com/knowttl/az-axi/issues/117)) ([b7b1925](https://github.com/knowttl/az-axi/commit/b7b19255f6bfff5eb27fe6efdd12f5433865baf3))

## [0.1.14](https://github.com/knowttl/az-axi/compare/v0.1.13...v0.1.14) (2026-10-28)


### Bug Fixes

* add compact investigation guide to agent skill ([#114](https://github.com/knowttl/az-axi/issues/114)) ([5802a28](https://github.com/knowttl/az-axi/commit/5802a28f95114cc8be042771400c8ac3457413a5))

## [0.1.13](https://github.com/knowttl/az-axi/compare/v0.1.12...v0.1.13) (2026-10-27)


### Features

* reject invalid KQL locally before query requests ([#109](https://github.com/knowttl/az-axi/issues/109)) ([fadf0b4](https://github.com/knowttl/az-axi/commit/fadf0b4f80dedb85467919345b2521aa8292f828))

## [0.1.12](https://github.com/knowttl/az-axi/compare/v0.1.11...v0.1.12) (2026-10-27)


### Bug Fixes

* make workspace aliases discoverable ([#107](https://github.com/knowttl/az-axi/issues/107)) ([608946e](https://github.com/knowttl/az-axi/commit/608946e64842a750e234e790f4ea7c281a5c0dbd))

## [0.1.11](https://github.com/knowttl/az-axi/compare/v0.1.10...v0.1.11) (2026-10-19)


### Features

* complete shared fetch budgets across remaining native lists ([#99](https://github.com/knowttl/az-axi/issues/99)) ([8d14678](https://github.com/knowttl/az-axi/commit/8d146782acc38adaa2f0340fb0ced98aeb304def))
* **setup:** install packaged Claude approval guard with setup hooks ([#101](https://github.com/knowttl/az-axi/issues/101)) ([28d2642](https://github.com/knowttl/az-axi/commit/28d2642713cf4d0f54825993b92d861fac8d139d))

## [0.1.10](https://github.com/knowttl/az-axi/compare/v0.1.9...v0.1.10) (2026-10-19)


### Features

* extend shared fetch budgets to native resource lists ([#98](https://github.com/knowttl/az-axi/issues/98)) ([f335285](https://github.com/knowttl/az-axi/commit/f3352852e635d94959002aae1429ad3446415d04))
* unify native list fetch budgets with --all and --max-rows ([#97](https://github.com/knowttl/az-axi/issues/97)) ([ec4c466](https://github.com/knowttl/az-axi/commit/ec4c466c902470b7ab0bbe7f25c84bca3a08985a))


### Bug Fixes

* group top-level help and clarify gated-write skill description ([#96](https://github.com/knowttl/az-axi/issues/96)) ([8445f33](https://github.com/knowttl/az-axi/commit/8445f3317235a8b7d9f4107f16ed72da29ad1649))
* return failing doctor exits and unify safe CLI errors ([#94](https://github.com/knowttl/az-axi/issues/94)) ([2f2d27d](https://github.com/knowttl/az-axi/commit/2f2d27d817bb98d4e806a85f9a59a2f951f38360))

## [0.1.9](https://github.com/knowttl/az-axi/compare/v0.1.8...v0.1.9) (2026-10-16)


### Features

* add skill-install hint to no-argument home view ([#91](https://github.com/knowttl/az-axi/issues/91)) ([531e764](https://github.com/knowttl/az-axi/commit/531e76402b46b22d093fd9eee47692b333aacc57))

## [0.1.8](https://github.com/knowttl/az-axi/compare/v0.1.7...v0.1.8) (2026-10-13)


### Bug Fixes

* classify missing storage metadata as not found ([#87](https://github.com/knowttl/az-axi/issues/87)) ([de6021e](https://github.com/knowttl/az-axi/commit/de6021e1ec101dfb99bd18abb8241c4ead08e9fb))
* **network:** accept Azure-normalized NSG read-backs and clarify diagnostics ([#85](https://github.com/knowttl/az-axi/issues/85)) ([876ec0c](https://github.com/knowttl/az-axi/commit/876ec0c79beaf5495a399954c6e328313f6a9239))

## [0.1.7](https://github.com/knowttl/az-axi/compare/v0.1.6...v0.1.7) (2026-10-13)


### Bug Fixes

* correct API help example and deduplicate tokenEnv warning ([#83](https://github.com/knowttl/az-axi/issues/83)) ([0dd52e4](https://github.com/knowttl/az-axi/commit/0dd52e43e94aa21f2cd9160a895462eeef994c70))

## [0.1.6](https://github.com/knowttl/az-axi/compare/v0.1.5...v0.1.6) (2026-10-13)


### Bug Fixes

* never retry writes with unknown outcomes ([#81](https://github.com/knowttl/az-axi/issues/81)) ([4cf5a5d](https://github.com/knowttl/az-axi/commit/4cf5a5df91ad567b37ee1eb58917c2db058f03dd))

## [0.1.5](https://github.com/knowttl/az-axi/compare/v0.1.4...v0.1.5) (2026-10-12)


### Features

* adopt the AXI credential standard ([#80](https://github.com/knowttl/az-axi/issues/80)) ([32aef10](https://github.com/knowttl/az-axi/commit/32aef10ca350a7180660aa4c49da2fadc2c02330))


### Bug Fixes

* reject disposable startup hook targets and isolate validation ([#78](https://github.com/knowttl/az-axi/issues/78)) ([de6846f](https://github.com/knowttl/az-axi/commit/de6846f56b819d62df36d641234abfc28e76f0da))

## [0.1.4](https://github.com/knowttl/az-axi/compare/v0.1.3...v0.1.4) (2026-10-05)


### Features

* add local-only session-start hook with setup installer ([#71](https://github.com/knowttl/az-axi/issues/71)) ([adbdd1a](https://github.com/knowttl/az-axi/commit/adbdd1a9d334600b4a6016ccce752392c6991220))


### Bug Fixes

* streamline az-axi agent skill and prevent documentation drift ([#67](https://github.com/knowttl/az-axi/issues/67)) ([53cb7d0](https://github.com/knowttl/az-axi/commit/53cb7d05909992f0cafcf3ce97080e6c26021958))


### Performance Improvements

* answer --version without loading the command catalogue ([#70](https://github.com/knowttl/az-axi/issues/70)) ([6bf7dc0](https://github.com/knowttl/az-axi/commit/6bf7dc0f18dbd2a522340af79eec4c69b2c068a1))

## [0.1.3](https://github.com/knowttl/az-axi/compare/v0.1.2...v0.1.3) (2026-10-04)


### Features

* add Entra-only storage container and blob metadata reads ([#48](https://github.com/knowttl/az-axi/issues/48)) ([43a9629](https://github.com/knowttl/az-axi/commit/43a96296d010e810ce52fa5606084835056781dc))
* add Key Vault metadata and expiry listings ([#51](https://github.com/knowttl/az-axi/issues/51)) ([84e96f9](https://github.com/knowttl/az-axi/commit/84e96f9468d1561d9df4651eaa5b3d216549a614))
* add native account and Log Analytics workspace discovery ([#49](https://github.com/knowttl/az-axi/issues/49)) ([919fc32](https://github.com/knowttl/az-axi/commit/919fc3295e04cec5877080cbe60b563f56e6ed16))
* add native ACR repository, tag, and manifest metadata reads ([#55](https://github.com/knowttl/az-axi/issues/55)) ([1517a14](https://github.com/knowttl/az-axi/commit/1517a143bb2dc5a46a277be06b6c95050be40437))
* add native Azure Monitor reads ([#65](https://github.com/knowttl/az-axi/issues/65)) ([6d5f347](https://github.com/knowttl/az-axi/commit/6d5f347bca8cda95032cf3b803a680704a073063))
* add native Azure policy inventory and compliance reads ([#60](https://github.com/knowttl/az-axi/issues/60)) ([c7701e0](https://github.com/knowttl/az-axi/commit/c7701e04eb334a071acbeeb5c1b3e7651a6e8159))
* add native Defender alert status updates ([#44](https://github.com/knowttl/az-axi/issues/44)) ([a7c1ca4](https://github.com/knowttl/az-axi/commit/a7c1ca4bb605f3835d1717dde553f349a81b646f))
* add native lock and deny-assignment reads ([#61](https://github.com/knowttl/az-axi/issues/61)) ([76602e0](https://github.com/knowttl/az-axi/commit/76602e03a7479e133769f80945a5abc1e34ca582))
* add native network and public DNS reads ([#58](https://github.com/knowttl/az-axi/issues/58)) ([ade415d](https://github.com/knowttl/az-axi/commit/ade415d36d92058562f8a47055f99aeb1b8cc85b))
* add native resource group and resource discovery ([#47](https://github.com/knowttl/az-axi/issues/47)) ([c8a130f](https://github.com/knowttl/az-axi/commit/c8a130f93f9998f7b43a5c0f81e7cde93dd7c948))
* add native resource tag merge and delete ([#57](https://github.com/knowttl/az-axi/issues/57)) ([6a26f66](https://github.com/knowttl/az-axi/commit/6a26f6682e4c95653e7a4e5c169e4f6b890d23c3))
* add native Sentinel incident list and show ([#52](https://github.com/knowttl/az-axi/issues/52)) ([6c94a2d](https://github.com/knowttl/az-axi/commit/6c94a2dbde4cf8ee624b4cfc4379850c3e16e2d9))
* add native Sentinel incident updates and comments ([#54](https://github.com/knowttl/az-axi/issues/54)) ([e5ad246](https://github.com/knowttl/az-axi/commit/e5ad24699151fff8a8ddda08a4e550fb12126d9c))
* add native VM, scale-set, and disk reads ([#66](https://github.com/knowttl/az-axi/issues/66)) ([73593e2](https://github.com/knowttl/az-axi/commit/73593e21ba41813eb5de416a62c73c1d6761d960))
* add reviewed Azure CLI read passthrough ([#46](https://github.com/knowttl/az-axi/issues/46)) ([d02a973](https://github.com/knowttl/az-axi/commit/d02a9739a50f35a2a69c340e4f8cbe724856fbdf))
* add role definition and Defender plan and finding reads ([#62](https://github.com/knowttl/az-axi/issues/62)) ([4db3ca2](https://github.com/knowttl/az-axi/commit/4db3ca2e5df4fb304cf53788cadb7fcde88a6621))
* add Sentinel analytics rule and data connector reads ([#56](https://github.com/knowttl/az-axi/issues/56)) ([16c4a89](https://github.com/knowttl/az-axi/commit/16c4a89dac99dd9d9b2cf4c2df24434cc8c619fa))
* add Sentinel incident related alerts and entities ([#53](https://github.com/knowttl/az-axi/issues/53)) ([1f9368c](https://github.com/knowttl/az-axi/commit/1f9368c5028bfc629ce2146fe2383e98418d55d2))
* **network:** add guarded NSG deny rule creation ([#63](https://github.com/knowttl/az-axi/issues/63)) ([6c453eb](https://github.com/knowttl/az-axi/commit/6c453ebeb6b64aef59e6c7f02404bfff634c4394))


### Bug Fixes

* correct network full-view help and DNS examples ([#59](https://github.com/knowttl/az-axi/issues/59)) ([e30a94b](https://github.com/knowttl/az-axi/commit/e30a94b14dd56efe4b4a5314327a7c33f2e3a608))
* refresh Azure read catalogue and refuse metadata drift ([#64](https://github.com/knowttl/az-axi/issues/64)) ([7c7dce0](https://github.com/knowttl/az-axi/commit/7c7dce0fb075964cbdd24daeb1c88b21d0fc1d14))

## [0.1.2](https://github.com/knowttl/az-axi/compare/v0.1.1...v0.1.2) (2026-10-03)


### Features

* accept API JSON bodies from files and stdin ([#39](https://github.com/knowttl/az-axi/issues/39)) ([0c84d29](https://github.com/knowttl/az-axi/commit/0c84d29fa2aac7f7aed7ee5e19b7d4ef5bb415fc))
* add az-compatible command routing and flag parsing ([#41](https://github.com/knowttl/az-axi/issues/41)) ([f3938b5](https://github.com/knowttl/az-axi/commit/f3938b5076f82dae0eaad7ff7b9e05784ae39b0a))
* add az-style Graph and Log Analytics query paths ([#42](https://github.com/knowttl/az-axi/issues/42)) ([f14a693](https://github.com/knowttl/az-axi/commit/f14a693fdf1c2ed036d92a206d5a058fbdef03b8))

## [0.1.1](https://github.com/knowttl/az-axi/compare/v0.1.0...v0.1.1) (2026-10-03)


### Features

* add command leaf registry with explicit capability contracts ([#36](https://github.com/knowttl/az-axi/issues/36)) ([7e4467a](https://github.com/knowttl/az-axi/commit/7e4467a6ca6418cb1c4a3cbcec53e6626ad202aa))

## [Unreleased]

- `policy assignment|definition|set-definition list|show`, `policy state list`, `lock list|show` and `deny-assignment list|show`: read-only governance inventory using az's own command spellings; assignments, definitions and initiatives resolve from plain ARM GETs with compact defaults, full views on request and bounded lower-bound paging, while compliance states query the latest states through a reviewed bodyless read POST with compliance summaries; assignment, lock and deny-assignment mutations stay destructive under policy with no governance write command, and scans, summaries, exemptions and remediations stay out of scope.
- README: `Install`, `Use` and `Behavior` sections (install, one example per command, error codes and exit codes).
- `network nsg|nic|vnet|public-ip|private-endpoint list|show` and `network dns zone|record-set list|show`: read-only network inventory using az's own command spellings; NSG rules, VNet subnets and peerings, NIC IP configurations, public-IP associations, private-endpoint connection state and DNS records resolve from plain ARM GETs with compact defaults, full views on request and bounded lower-bound paging; effective rules and routes, Network Watcher diagnostics, DNSSEC keys, private DNS zones and any mutation stay out of scope.

- `sentinel incident list|show|list-alert|list-entity`: Sentinel incident triage on one Log Analytics workspace, including related alerts and entities through reviewed bodyless read POSTs.
- `sentinel alert-rule list|show` and `sentinel data-connector list|show`: read-only Sentinel analytics rules and data connectors on one Log Analytics workspace using az's own command spellings; compact by default, full on request; connector views project safelisted metadata only and never print secrets, keys or credential fields; no rule or connector mutation.
- `rg query`: Resource Graph queries with `--file`/stdin, skip-token paging, ID shortening and throttling hints.
- `api`: read/query escape hatch for any ARM, Log Analytics or Graph path; writes stay blocked with `WRITES_DISABLED`.
- Dashboard (`az-axi` with no arguments): profile, identity, subscriptions and write status.
- `defender alerts|assessments|score`: Defender for Cloud alerts (list and get), grouped recommendations and per-subscription secure scores.
- `exposure`: canned Resource Graph checks for attached public IPs, open management ports and any-any NSG rules, with `--show-query`.
- Dashboard (`az-axi` with no arguments): active alerts by severity, secure score average and lowest subscription, and exposure counts. A failed section degrades to a hint.
- `logs query`: Log Analytics KQL with workspace aliases, ISO timespans, `--file`/stdin, client-side row caps, multi-table counts and partial-error warnings.
- Write framework groundwork (still disabled): pure field-level diff for dry-run change previews.
- Token budgets: `test/samples.ts` holds a synthetic payload per command and `test/budget.test.ts` asserts each rendered TOON output stays under its measured-plus-20-percent ceiling.
- Write log (`src/lib/writeLog.ts`): append-only record of executed writes at `~/.az-axi/writes.log`; not yet wired into any command.
- `skills/az-axi/SKILL.md`: agent usage guide with every command, safe shell input, the naming notice, and the writes policy.
- `api` write dry runs replace the earlier unconditional write block: write-enabled profiles now receive a gated preview without `--execute`.
  Previews send only reads plus, for deployments, a what-if POST query that changes nothing.
  Execution remains unavailable: every passing `--execute` returns `API_ERROR`, with `--confirm` required first for destructive requests.
- `op status`: read-only check of a long-running operation URL on `management.azure.com`; anything else is rejected with `VALIDATION_ERROR`.
- `lro.ts`: long-running operation polling for the write framework (prefers `Azure-AsyncOperation`, else polls `Location` until not 202; honours `Retry-After`, defaults `--timeout` to 600s, maps `Failed`/`Canceled` to `OPERATION_FAILED`).
