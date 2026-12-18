# IBM i CLI v0.8.0

In 0.8.0, the IBM i Mapepire server decides which SQL the `ibmi` CLI may run. Read-only mode is replaced by basic-query-only mode, which mapepire-server 2.6.0 enforces on the connection, and it is on by default for every command. This is a breaking release: read the [migration guide](https://ibm-d95bab6e.mintlify.app/migration/basic-query-only) before you upgrade.

```bash
npm install -g @ibm/ibmi-cli@0.8.0
```

The MCP server has its own [0.8.0 release notes](https://github.com/IBM/ibmi-mcp-server/releases/tag/v0.8.0).

## Overview

- Connections are **basic-query-only by default**: mapepire-server allows only a `SELECT` or `WITH` over tables and views, with unqualified built-in functions.
- `--basic-query-only` and `--no-basic-query-only` override a system's setting for one command, in both directions.
- `readOnly`, `--read-only` and `--no-read-only` are **removed** and refused with their replacement.
- mapepire-server **2.6.0 or later** is required on the IBM i.

## New Features

### Basic-query-only systems

| `~/.ibmi/config.yaml` | Default | What it does |
|---|---|---|
| `basicQueryOnly` | `true` | Connect in basic-query-only mode. |
| `builtinFullAccessTools` | `true` | Run `ibmi validate`, `ibmi describe` and `ibmi related` on a second connection without basic-query-only, because basic-query-only refuses their fixed statements. |

```bash
# A statement that changes data
ibmi sql "UPDATE MYLIB.ORDERS SET STATUS = 'X' WHERE ID = 1" --no-basic-query-only
```

`--no-basic-query-only` means you intend to write: the connection gets `access=all` unless `DB2i_JDBC_OPTIONS` sets `access`.

## Enhancements

- `ibmi system add` takes `--[no-]basic-query-only` and `--[no-]builtin-full-access-tools`; `ibmi system list` and `show` report them.
- `ibmi tools list` shows whether each tool's YAML source is basic-query-only.
- A refused `ibmi tool` whose YAML source sets `basic-query-only: false` says to run it with `--no-basic-query-only`.

## Breaking Changes

### Basic-query-only is the default

Before, a system's `readOnly` defaulted to `false` and only `ibmi sql` was read-only by default. Now every command on every system is basic-query-only unless the system sets `basicQueryOnly: false` or the command passes `--no-basic-query-only`.

### Removed settings

| Removed | Use instead |
|---|---|
| `readOnly` in `~/.ibmi/config.yaml` | `basicQueryOnly` (default `true`) |
| `ibmi sql --read-only` / `--no-read-only` | `--basic-query-only` (the default) / `--no-basic-query-only` |
| `ibmi system add --read-only` | `ibmi system add --basic-query-only` (the default) |
| `IBMI_EXECUTE_SQL_READONLY` | `IBMI_BASIC_QUERY_ONLY` |
| YAML `security.readOnly` | `sources.<name>.basic-query-only` |

Each is refused with an error that names the replacement. A config file with `readOnly` no longer loads until you change it.

### Changes that can affect scripts

- A statement basic-query-only refuses exits with the security code (4).
- `ibmi validate`, `ibmi describe` and `ibmi related` are refused before connecting when a system sets `builtinFullAccessTools: false`.

The [upgrade guide](https://github.com/IBM/ibmi-mcp-server/blob/cli-v0.8.0/packages/cli/README.md#upgrading) has the full list.

## Bug Fixes

- The session host and `ibmi system test` open their connection with a basic query (`SELECT 1 FROM SYSIBM.SYSDUMMY1`) instead of `VALUES 1`.
- An error that only mentions read-only is no longer classified as a security violation.
