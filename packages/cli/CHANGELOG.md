# Changelog

Changes to `@ibm/ibmi-cli`. The CLI is versioned separately from the MCP server, and each release is tagged `cli-v<version>`. Releases from before the split, when one version covered both packages, are in the [repository changelog](../../CHANGELOG.md).

## [0.7.0](https://github.com/IBM/ibmi-mcp-server/compare/cli-v0.7.0-beta.0...cli-v0.7.0) (2026-12-10)

The first 0.7 release for everyone. Its code is the same as 0.7.0-beta.0; only the documentation changed. The [release notes](https://github.com/IBM/ibmi-mcp-server/releases/tag/cli-v0.7.0) cover everything since 0.6.2, including the breaking changes.

## [0.7.0-beta.0](https://github.com/IBM/ibmi-mcp-server/compare/v0.7.0-alpha.0...cli-v0.7.0-beta.0) (2026-12-10)

### ⚠ BREAKING CHANGES

* **The Mapepire TLS certificate is verified by default, without trusting a live-fetched peer certificate.** `ignoreUnauthorized` now defaults to `false` in the system config schema, `ibmi system add` verifies the certificate unless `--no-verify-tls` is given, and the implicit system built from `DB2i_*` variables verifies it unless `DB2i_IGNORE_UNAUTHORIZED` is `true` (or `1`). Before, an unset setting accepted any certificate, so anyone on the network path between the CLI and the IBM i could read the IBM i credentials and the SQL traffic. Existing systems that store `ignoreUnauthorized: true` keep it. A system can name its own trust file with `caFile` (`ibmi system add --ca-file`); a system without one uses `DB2i_SERVER_CERT_FILE` / `DB2i_CA_FILE` from the shell, and a system that connects over SSH or stores `ignoreUnauthorized: true` uses neither.

### Features

* **Sessions for every system.** The first command on a system opens a session that later commands reuse, including on systems that connect to a Mapepire daemon; before, only SSH systems had one. A Mapepire session runs up to four statements at once (`IBMI_SESSION_POOL_SIZE`) and closes after 5 minutes without a command (`IBMI_SESSION_IDLE_SECONDS`). While it is open, processes of the same OS user can send SQL to it without the password. Turn sessions off for a system with `keepSession: false`, or for a command with `--fresh`. ([#286](https://github.com/IBM/ibmi-mcp-server/pull/286))

### Bug Fixes

* **A system's `timeout` applies to its statements.** The default is the documented 60 seconds; before, every statement stopped at 30 seconds. `MCP_POOL_QUERY_TIMEOUT_MS` in the environment overrides it. ([#287](https://github.com/IBM/ibmi-mcp-server/pull/287))
