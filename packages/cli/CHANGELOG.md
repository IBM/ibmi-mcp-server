# Changelog

Changes to `@ibm/ibmi-cli`. The CLI is versioned separately from the MCP server, and each release is tagged `cli-v<version>`. Releases from before the split, when one version covered both packages, are in the [repository changelog](../../CHANGELOG.md).

## Unreleased

### ⚠ BREAKING CHANGES

* **Connections are basic-query-only by default.** The CLI asks the IBM i Mapepire server (2.6.0 or later) for basic-query-only mode, in which it allows only a `SELECT` or `WITH` over tables and views with unqualified built-in functions. A system's `basicQueryOnly` in `~/.ibmi/config.yaml` defaults to `true` (the old `readOnly` defaulted to `false`). `--basic-query-only` and `--no-basic-query-only` override it for one command, in both directions, on `ibmi sql`, `ibmi tool`, `ibmi validate`, `ibmi describe` and `ibmi related`. `--no-basic-query-only` adds `access=all` unless `DB2i_JDBC_OPTIONS` sets `access`. See the [migration guide](https://ibm-d95bab6e.mintlify.app/migration/basic-query-only).
* **Removed settings are refused with their replacement.** `readOnly` in `~/.ibmi/config.yaml`, `--read-only` and `--no-read-only` (`ibmi sql`, `ibmi tool`), `ibmi system add --read-only`, `IBMI_EXECUTE_SQL_READONLY`, and YAML `security.readOnly` in files `ibmi tool` loads.
* **`ibmi validate`, `ibmi describe` and `ibmi related` use a second connection without basic-query-only** while basic-query-only is on, because basic-query-only refuses their fixed statements. A system's `builtinFullAccessTools` (default `true`) controls this; with it off, the commands are refused before anything connects.

### Features

* `ibmi system add` takes `--[no-]basic-query-only` and `--[no-]builtin-full-access-tools`. `ibmi system list` and `show`, and `ibmi tools list`, report basic-query-only.
* A refused `ibmi tool` whose YAML source sets `basic-query-only: false` says to run it with `--no-basic-query-only`.
* A basic-query-only refusal exits with the security code (4), ahead of the SQLSTATE rule that reported it as an SQL error.

### Bug Fixes

* The session host and `ibmi system test` open their connection with `SELECT 1 FROM SYSIBM.SYSDUMMY1`, a basic query, instead of `VALUES 1`.
* An error that only mentions read-only is no longer classified as a security violation.

## [0.7.0](https://github.com/IBM/ibmi-mcp-server/compare/cli-v0.7.0-beta.0...cli-v0.7.0) (2026-12-10)

The first 0.7 release for everyone. Its code is the same as 0.7.0-beta.0; only the documentation changed. The [release notes](https://github.com/IBM/ibmi-mcp-server/releases/tag/cli-v0.7.0) cover everything since 0.6.2, including the breaking changes.

## [0.7.0-beta.0](https://github.com/IBM/ibmi-mcp-server/compare/v0.7.0-alpha.0...cli-v0.7.0-beta.0) (2026-12-10)

### ⚠ BREAKING CHANGES

* **The Mapepire TLS certificate is verified by default, without trusting a live-fetched peer certificate.** `ignoreUnauthorized` now defaults to `false` in the system config schema, `ibmi system add` verifies the certificate unless `--no-verify-tls` is given, and the implicit system built from `DB2i_*` variables verifies it unless `DB2i_IGNORE_UNAUTHORIZED` is `true` (or `1`). Before, an unset setting accepted any certificate, so anyone on the network path between the CLI and the IBM i could read the IBM i credentials and the SQL traffic. Existing systems that store `ignoreUnauthorized: true` keep it. A system can name its own trust file with `caFile` (`ibmi system add --ca-file`); a system without one uses `DB2i_SERVER_CERT_FILE` / `DB2i_CA_FILE` from the shell, and a system that connects over SSH or stores `ignoreUnauthorized: true` uses neither.

### Features

* **Sessions for every system.** The first command on a system opens a session that later commands reuse, including on systems that connect to a Mapepire daemon; before, only SSH systems had one. A Mapepire session runs up to four statements at once (`IBMI_SESSION_POOL_SIZE`) and closes after 5 minutes without a command (`IBMI_SESSION_IDLE_SECONDS`). While it is open, processes of the same OS user can send SQL to it without the password. Turn sessions off for a system with `keepSession: false`, or for a command with `--fresh`. ([#286](https://github.com/IBM/ibmi-mcp-server/pull/286))

### Bug Fixes

* **A system's `timeout` applies to its statements.** The default is the documented 60 seconds; before, every statement stopped at 30 seconds. `MCP_POOL_QUERY_TIMEOUT_MS` in the environment overrides it. ([#287](https://github.com/IBM/ibmi-mcp-server/pull/287))
