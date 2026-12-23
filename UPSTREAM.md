# Upstream

The ado-axi files below are vendored from https://github.com/jeffreyhaen/ado-axi at commit `1a381cbbafc5b9127e1381fbd2c404f591ada881`.

Update the row of a file in the same commit that changes it.
[NOTICE.md](NOTICE.md) carries the upstream MIT notice.

## Vendored source files

| File | Upstream path | Local changes |
|---|---|---|
| `src/lib/args.ts` | `src/lib/args.ts` | Global Azure selector flags and rename hints; strict leaf-schema parsing of short flags (including `-l` location), lists, literal lists for tag arguments (see [Writes](docs/safety.md#writes)), booleans, conflicting repetitions and `--` before handler loading |
| `src/lib/argv.ts` | `src/lib/argv.ts` | Leading Azure selectors and display flags moved behind the command; subscription short flag `-s`; explicit boolean values preserved |
| `src/lib/auth.ts` | `src/lib/auth.ts` | Per-resource SecretRefs (see [Profiles](docs/configuration.md#profiles)), fresh token reference resolution and exact-value token redaction, `token` mode replaces PAT, expiry-aware ambient cache, hardened `az` spawn environment, Azure error mapping, `identityOf`, exported `runAz`, optional `AbortSignal` for credential acquisition and the spawned `az` process; reviewed-read transport bounds and extension isolation, Windows cancellation handling (see the `runAz` contract in [auth.ts](src/lib/auth.ts) and [passthrough reference](docs/safety.md#pinned-azure-cli-read-catalogue)) |
| `src/lib/client.ts` | `src/lib/client.ts` | Rewritten for ARM, Log Analytics and Graph hosts: api-version handling, JSON serialization preserving request body value types, ARM error translation, TLS mapping, one retry on 429 or 503 only for reads and only when Retry-After is at most 10 seconds (absent or unparseable is not retried; writes are never retried), ambiguous write outcomes reported as `UNKNOWN_OUTCOME` with a check-current-state hint instead of retrying, `nextLink` paging (default cap 10 pages), `{status,headers,body}` responses, correlation headers, policy and gate enforcement before every named-command request including explicit execution and destructive confirmation, a passthrough send path for `api` that keeps the policy boundary and AZ_AXI_READ_ONLY, metadata-only request errors for write auditing, [response validation](docs/commands.md#behavior), optional `AbortSignal` forwarded through credential acquisition, requests and retry waits; re-exports the local [ACR metadata transport](src/lib/acrMetadata.ts) |
| `src/lib/config.ts` | `src/lib/config.ts` | Strict version 1 Azure profiles and SecretRefs, XDG/Windows paths with hard-cut legacy errors, private atomic writes and checked reads, validated reference names, isolated env profiles and flag overrides, tenantId and deprecated AZ_AXI_TENANT/tokenEnv aliases, ambient `az` exception, fail-closed AZ_AXI_READ_ONLY and fixed write subscription allowlists |
| `src/lib/context.ts` | `src/lib/context.ts` | Profile flags are the Azure selector set; selected file profiles ignore env scope overrides; `subcommandOf` throws a `VALIDATION_ERROR` instead of a plain `Error` |
| `src/lib/format.ts` | `src/lib/format.ts` | none |
| `src/lib/paths.ts` | `src/lib/paths.ts` | `collapseHomeDirectory` shortens only paths inside a non-empty home directory, ignoring trailing separators on the home directory |
| `src/lib/stdin.ts` | `src/lib/stdin.ts` | Defaults to the in-process test stream from [runtime.ts](src/lib/runtime.ts) when one is set |

## Copied tooling files

| File | Upstream path | Local changes |
|---|---|---|
| `tsconfig.json` | `tsconfig.json` | none |
| `.nvmrc` | `.nvmrc` | Selects Node.js 24 for source-checkout tooling |
| `pnpm-workspace.yaml` | `pnpm-workspace.yaml` | none |
| `.gitignore` | `.gitignore` | ado-axi names replaced with az-axi names, Azure benchmark comments |
| `.github/workflows/ci.yml` | `.github/workflows/ci.yml` | smoke test runs `dist/bin/az-axi.js`, and the workflow is switched off in the repository settings so it does not run |
| `scripts/release-notes.ts` | `scripts/release-notes.mjs` | Converted to TypeScript; also recognizes unlinked release-please version headings |
| `test/release-notes.test.ts` | `test/release-notes.test.ts` | Coverage for unlinked release-please version headings |
| `package.json` | `package.json` | az-axi name, metadata, `files` and `bin`, including the hosted credential profile schema; no-emit `typecheck` and `lint` scripts; read-catalogue maintenance scripts (see [command safety reference](docs/safety.md#pinned-azure-cli-read-catalogue)); skill generation and drift-check scripts (see [command reference](docs/commands.md#exact-command-reference)), YAML parser for skill frontmatter tests; benchmark scripts adapted for Azure (see [CONTRIBUTING.md](CONTRIBUTING.md#benchmarks)) |

The copied `.github/workflows/release.yml` was replaced by the local release workflow described in [CONTRIBUTING.md](CONTRIBUTING.md#releases).

## Response diagnostics copies

[src/response-diagnostics.ts](src/response-diagnostics.ts) and the [shared vectors](test/fixtures/response-diagnostics-vectors.json) are copied byte-for-byte from [knowttl/beyondtrust-axi](https://github.com/knowttl/beyondtrust-axi).
The [contract test](test/response-diagnostics-contract.test.ts) records the source revision and checks the copies against [pinned SHA-256 hashes](test/fixtures/response-diagnostics-sha256.json); the source file's copy contract defines how to update them.

## Patterns reimplemented, not vendored

`src/bin/az-axi.ts`, `src/help.ts` and `src/commands/*.ts` follow the structure of their ado-axi counterparts and are written for az-axi.
The local write-framework modules (`policy.ts`, `gates.ts`, `registry.ts`, `redact.ts`) define Azure request classification, command effects, write gates and secret redaction.
Shared CLI infrastructure comes from `axi-sdk-js`; [src/lib/version.ts](src/lib/version.ts) reads the package version locally.
