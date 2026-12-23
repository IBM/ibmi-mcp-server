# IBM i CLI (`ibmi`)

Command-line interface for querying, exploring, and managing IBM i systems via Db2 for i.

```
ibmi <command> [options]
```

---

## Install

```bash
# Published package (recommended)
npm i -g @ibm/ibmi-cli

# Or from a local checkout
npm run build && npm link -w @ibm/ibmi-cli
```

## Quick Start

```bash
# Option A: Configure via .ibmi/config.yaml
ibmi system add dev --host myhost.com --user MYUSER --password '${DB2i_PASS}'

# Option B: Use existing DB2i_* env vars from .env (zero config)
# The CLI falls back to DB2i_HOST, DB2i_USER, DB2i_PASS automatically

# Run a query
ibmi sql "SELECT * FROM SAMPLE.EMPLOYEE FETCH FIRST 5 ROWS ONLY"

# Run a YAML-defined tool
ibmi tool system_status --tools ../../tools/performance/performance.yaml
```

---

## Global Options

These apply to every command:

| Flag | Description |
|------|-------------|
| `--system <name>` | Target a specific configured system |
| `--format <type>` | `table`, `json`, `csv`, or `markdown` |
| `--raw` | Shorthand for `--format json` |
| `--stream` | NDJSON output (one JSON object per line); implies JSON unless `--format` is given |
| `--output <path>` | Write output to a file instead of stdout (commands that query a system: `sql`, `tool`, `schemas`, `tables`, `columns`, `related`, `describe`, `validate`) |
| `--watch <seconds>` | Re-run command at interval (Ctrl+C to stop); same commands as `--output`. With `--output`, the file is rewritten after every run |
| `--fresh` | Connect for this command only; do not use or open a [session](#sessions) |
| `--tools <path>` | Path to YAML tool file(s), comma-separated |
| `--no-color` | Disable colored output |

**Format priority:** `--raw` → `--format` → config `format` → auto-detect (TTY=table, piped=json). Set a default in your config to always get the same format regardless of TTY:

```yaml
format: table   # always render tables, even when piped
```

---

## Commands

### `ibmi sql [statement]` — Execute SQL

```bash
ibmi sql "SELECT * FROM SAMPLE.EMPLOYEE FETCH FIRST 10 ROWS ONLY"
ibmi sql --file query.sql
cat query.sql | ibmi sql
ibmi sql "SELECT * FROM SAMPLE.EMPLOYEE" --dry-run      # preview only
ibmi sql "SELECT * FROM SAMPLE.EMPLOYEE" --format csv --output results.csv
ibmi sql "SELECT * FROM QSYS2.SYSTEM_STATUS_INFO" --watch 5
ibmi sql "UPDATE SAMPLE.EMPLOYEE SET BONUS = 0" --no-basic-query-only   # write
```

| Option | Description | Default |
|--------|-------------|---------|
| `--file <path>` | Read SQL from a file | — |
| `--limit <n>` | Max rows returned | system `maxRows` (5000) |
| `--basic-query-only` / `--no-basic-query-only` | Connect in basic-query-only mode, or without it to run statements that change data. Overrides the system's `basicQueryOnly` for this command | the system's `basicQueryOnly` (`true`) |
| `--dry-run` | Print SQL without executing (no connection needed) | — |
| `--yes` | Skip the prompt for systems with `confirm: true` | — |

SQL source priority: positional argument > `--file` > piped stdin.

**Basic-query-only.** By default the CLI asks the IBM i Mapepire server (mapepire-server 2.6.0 or later) for a basic-query-only connection, and the Mapepire server refuses anything other than a basic query: a `SELECT` or `WITH` over tables and views, using only unqualified built-in functions. `INSERT`/`UPDATE`/`DELETE`, DDL, `CALL` and schema-qualified functions, table functions included (`TABLE(QSYS2.ACTIVE_JOB_INFO())`), are refused with exit code `4`; catalog views such as `QSYS2.SYSTABLES` work. `--no-basic-query-only` means you intend to write: the connection gets `access=all` unless `DB2i_JDBC_OPTIONS` sets `access`. See [Basic-query-only mode](https://ibm-d95bab6e.mintlify.app/server-config/basic-query-only).

**Row limit.** The limit is `--limit`, otherwise the system's `maxRows`. For a `SELECT`, `WITH` or `VALUES` statement the CLI appends `FETCH FIRST n ROWS ONLY`, unless the statement contains a comment, already has `FETCH FIRST`/`LIMIT`/`OFFSET`, or ends in a clause such as `FOR READ ONLY` or `WITH UR`. In every case the returned rows are cut to the limit. When rows were dropped, `meta.hasMore` is `true` and the table footer says `(limited to N rows — raise --limit for more)`.

#### Multi-system execution

Run the same query against multiple systems in parallel by passing comma-separated names to `--system`. Each name must be defined in your config file (`~/.ibmi/config.yaml` or project `.ibmi/config.yaml`).

```bash
ibmi sql "SELECT * FROM SAMPLE.EMPLOYEE FETCH FIRST 5 ROWS ONLY" --system dev,prod
ibmi sql "SELECT AUTHORIZATION_NAME, STATUS FROM QSYS2.USER_INFO" --system dev,prod --format json
ibmi sql "SELECT * FROM QSYS2.SYSTEM_STATUS_INFO" --system dev,prod --stream
```

Each row includes a `SYSTEM` column. JSON output includes a `systems` array with per-system row counts, timing, and errors. If one system is unreachable, its results appear as an error row without affecting the others, and the command exits with code `1`. A system whose result was cut at the row limit has `"hasMore": true` in its `systems` entry and `(truncated)` in the table footer. `--watch` is not supported with multiple systems.

If any target system has `confirm: true`, the CLI asks once for all of them (`Execute on [dev, prod]? (y/N)`). Without a terminal it does not run: pass `--yes`, or the command fails with exit code `2`.

### `ibmi describe <objects>` — Generate DDL

Generate DDL (CREATE statements) for one or more SQL objects via `QSYS2.GENERATE_SQL`.

```bash
ibmi describe "SAMPLE.EMPLOYEE"
ibmi describe "SAMPLE.EMPLOYEE,SAMPLE.DEPARTMENT"
ibmi describe "QSYS2.SYSCOLUMNS" --type VIEW
ibmi describe "SYSCOLUMNS" --type VIEW          # defaults library to QSYS2
```

| Option | Description | Default |
|--------|-------------|---------|
| `--type <type>` | Object type (`TABLE`, `VIEW`, `INDEX`, `PROCEDURE`, `FUNCTION`, etc.) | `TABLE` |
| `--basic-query-only` / `--no-basic-query-only` | Override the system's `basicQueryOnly` for this command | the system's `basicQueryOnly` |

Objects are specified as `LIBRARY.OBJECT` or just `OBJECT` (defaults to `QSYS2`). When describing multiple objects, each is queried independently — a failure on one produces an `ERROR:` row without crashing. The command exits with code `3` only when every object failed.

`QSYS2.GENERATE_SQL` is a `CALL`, which basic-query-only refuses. So while `basicQueryOnly` is on, `ibmi describe`, `ibmi related` and `ibmi validate` run on a second connection without basic-query-only, because `builtinFullAccessTools` defaults to `true`. With `builtinFullAccessTools: false` they are refused before connecting:

```
ibmi describe needs a connection without basic-query-only; set builtinFullAccessTools: true for system '<name>', or run it with --no-basic-query-only.
```

### `ibmi tool <name>` — Run a YAML Tool

```bash
ibmi tool system_status --no-basic-query-only --tools ../../tools/performance/performance.yaml
ibmi tool get_table_data --schema SAMPLE --table EMPLOYEE --tools ./custom.yaml
ibmi tool active_job_info --dry-run --tools ../../tools/performance/performance.yaml
```

Each YAML tool's parameters become CLI flags automatically (`snake_case` → `--kebab-case`). A flag the tool does not define, a flag missing its value, or a value of the wrong type is rejected with exit code `2` (usage error) before any connection is made.

| Option | Description |
|--------|-------------|
| `--dry-run` | Show the SQL and parameters without executing |
| `--basic-query-only` / `--no-basic-query-only` | Override the system's `basicQueryOnly` for this command |

Requires `--tools` to specify the YAML file(s).

A tool runs on the system's connection; the YAML file's `sources` are not used. Tools that call schema-qualified IBM i services (`system_status` calls `QSYS2.SYSTEM_STATUS`) or write are refused on a basic-query-only connection. When the refused tool's YAML source sets `basic-query-only: false`, the error adds `This tool's YAML source sets basic-query-only: false; run it with --no-basic-query-only.` `ibmi tools` shows a `BASIC_QUERY_ONLY` column: whether the tool's YAML source is basic-query-only. See the [basic-query-only audit](../../tools/README.md#basic-query-only-audit) for the shipped tools that are not basic queries.

### `ibmi tools` — List Available Tools

```bash
ibmi tools --tools ../../tools/                          # list all tools
ibmi tools --toolset performance --tools ../../tools/     # filter by toolset
ibmi tools show system_status --tools ../../tools/        # show tool details
```

### `ibmi toolsets` — List Toolsets

```bash
ibmi toolsets --tools ../../tools/
```

### `ibmi system` — Manage Connections

```bash
ibmi system list                          # list all configured systems
ibmi system show dev                      # show system details
ibmi system add dev --host h --user u     # add (prompts for a missing host or user)
ibmi system add prod --host h --user u --ca-file cert.pem   # verify against this certificate
ibmi system remove dev                    # remove a system
ibmi system default dev                   # set default system
ibmi system test dev                      # test connectivity (live)
ibmi system test --all                    # test all systems
ibmi system status                        # transport and session of each system
ibmi system disconnect dev                # close the session of dev (--all for all)
ibmi system config-path                   # show config file locations
```

`system add --no-basic-query-only` stores `basicQueryOnly: false` (`--basic-query-only`, the default, stores `true`); `--no-builtin-full-access-tools` stores `builtinFullAccessTools: false`. `system list` shows them as the `BASIC_QUERY_ONLY` column, `system show` as `basicQueryOnly` and `builtinFullAccessTools`.

`system add` verifies the server's TLS certificate unless `--no-verify-tls` is given (it then stores `ignoreUnauthorized: true`; `--verify-tls` is the default and stores `ignoreUnauthorized: false`). `system show` reports this as `verifyTls`, and `system list` as the `VERIFY_TLS` column. For a self-signed or privately issued Mapepire certificate, `--ca-file <path>` stores `caFile`: the PEM file (a CA bundle or the server's own certificate) that this system's certificate is verified against.

### `ibmi config show` — Inspect Configuration

```bash
ibmi config show                          # merged config with the origin of each setting
```

### `ibmi schemas` — List Schemas

```bash
ibmi schemas
ibmi schemas --filter "MY%"
ibmi schemas --system-schemas             # include Q* and SYS* schemas
```

### `ibmi tables <schema>` — List Tables

```bash
ibmi tables SAMPLE
ibmi tables QSYS2 --filter "SYS%"
```

### `ibmi columns <schema> <table>` — Column Metadata

```bash
ibmi columns SAMPLE EMPLOYEE
```

### `ibmi related <library> <object>` — Related Objects

```bash
ibmi related SAMPLE EMPLOYEE
ibmi related SAMPLE EMPLOYEE --type INDEX
```

Uses `SYSTOOLS.RELATED_OBJECTS`; runs on the full-access connection described under [`ibmi describe`](#ibmi-describe-objects--generate-ddl). Takes `--basic-query-only` / `--no-basic-query-only`.

### `ibmi validate "<sql>"` — Validate SQL

```bash
ibmi validate "SELECT * FROM SAMPLE.EMPLOYEE"
```

Exits with code `3` when the syntax or table check is `FAIL`. Uses `QSYS2.PARSE_STATEMENT`; runs on the full-access connection described under [`ibmi describe`](#ibmi-describe-objects--generate-ddl). Takes `--basic-query-only` / `--no-basic-query-only`.

### `ibmi completion [shell]` — Shell Completions

```bash
# Auto-detect shell
eval "$(ibmi completion)"

# Explicit shell
eval "$(ibmi completion bash)"    # add to ~/.bashrc
eval "$(ibmi completion zsh)"     # add to ~/.zshrc
ibmi completion fish | source     # add to Fish config
```

---

## Configuration

### Config Files

The CLI loads config from two locations (project overrides user):

| Scope | Path |
|-------|------|
| **Project** | Nearest `.ibmi/config.yaml` walking up from `cwd` |
| **User** | `~/.ibmi/config.yaml` |

Example `.ibmi/config.yaml`:

```yaml
default: dev
format: table    # optional: table, json, csv, markdown
systems:
  dev:
    host: ${DB2i_HOST}
    port: 8076
    user: ${DB2i_USER}
    password: ${DB2i_PASS}
    basicQueryOnly: false       # this system may write
    confirm: false
    timeout: 60
    maxRows: 5000
    caFile: /path/to/dev.pem    # only for a self-signed or private certificate
  prod:
    host: prod400.example.com
    port: 8076
    user: ${PROD_USER}
    password: ${PROD_PASS}
    confirm: true               # basicQueryOnly defaults to true
```

Per system, `basicQueryOnly` (default `true`) asks the Mapepire server for basic-query-only connections, and `builtinFullAccessTools` (default `true`) lets `ibmi describe`, `ibmi related` and `ibmi validate` use a second connection without it. `--basic-query-only` / `--no-basic-query-only` override `basicQueryOnly` for one command, in either direction. With the legacy `DB2i_*` variables, `IBMI_BASIC_QUERY_ONLY` and `IBMI_BUILTIN_FULL_ACCESS_TOOLS` set the two (`IBMI_BASIC_QUERY_ONLY` is on unless `false` or `0`; `IBMI_BUILTIN_FULL_ACCESS_TOOLS` is on only with `true` or `1`).

`${VAR}` references in `host`, `user` and `password` are expanded from environment variables when the file is loaded.

The CLI writes the user config file `~/.ibmi/config.yaml` with mode `0600` (owner read/write only), because it can hold plaintext passwords.

### System Resolution Order

When a command needs a system connection, the CLI resolves it in this order:

1. `--system <name>` flag
2. `IBMI_SYSTEM` environment variable
3. `default:` in config file
4. Only system configured (implicit default)
5. Legacy `DB2i_HOST` / `DB2i_USER` / `DB2i_PASS` environment variables

### Password Resolution

A system with `sshKey` needs no password. For the others:

1. Config `password` field (with `${ENV_VAR}` expansion)
2. Interactive prompt (TTY only, hidden input)
3. Error if non-interactive and no password available

### SSH Connections

A system with an SSH key connects over SSH instead of the Mapepire daemon, with key authentication only:

```bash
ibmi system add dev --host dev.example.com --user MYUSER \
  --ssh-key ~/.ssh/id_ed25519 --ssh-host-key-sha256 SHA256:AbC...
```

Optional: `--ssh-technique cli` (default `tcp`). In the config file these are `sshKey`, `sshHostKeySha256` and `sshTechnique`.

### Sessions

The CLI keeps the connection to each system open between commands, so later commands start faster. A session closes after 5 minutes without a command.

```bash
ibmi system status            # see open sessions
ibmi system disconnect dev    # close one
ibmi sql "VALUES 1" --fresh   # run one command without a session
```

A session belongs to one combination of `basicQueryOnly` and `builtinFullAccessTools`, so a basic-query-only session is never reused for a command without it.

Don't rely on anything an earlier command left on its job, such as a `QTEMP` table. While a session is open, any program running under your OS user can use it without the password; pass `--no-keep-session` to `ibmi system add` to turn sessions off for a system. See [Sessions](https://github.com/IBM/ibmi-mcp-server/blob/main/docs/cli/sessions.mdx).

---

## Output Formats

### Table (default for TTY)

```
┌─────────────┬─────────────┬────────────────────┬─────────────┐
│ SCHEMA_NAME │ SCHEMA_TEXT │ SYSTEM_SCHEMA_NAME │ SCHEMA_SIZE │
├─────────────┼─────────────┼────────────────────┼─────────────┤
│ MYLIB       │ My library  │ MYLIB              │ 1048576     │
└─────────────┴─────────────┴────────────────────┴─────────────┘
[dev] myhost.com · 1 row · 0.25s
```

Columns are as wide as their longest value; cell values are not truncated. For wide results use `--format json` or `--format csv`.

### JSON (default for pipes)

```json
{
  "ok": true,
  "system": "dev",
  "host": "myhost.com",
  "command": "list_schemas",
  "data": [{"SCHEMA_NAME": "MYLIB", "SCHEMA_TEXT": "My library", "SYSTEM_SCHEMA_NAME": "MYLIB", "SCHEMA_SIZE": 1048576}],
  "meta": {"rows": 1, "hasMore": false, "elapsed_ms": 250}
}
```

### NDJSON (`--stream`)

```
{"SCHEMA_NAME":"MYLIB","SCHEMA_TEXT":"My library","SYSTEM_SCHEMA_NAME":"MYLIB","SCHEMA_SIZE":1048576}
```

### CSV (`--format csv`)

```
SCHEMA_NAME,SCHEMA_TEXT,SYSTEM_SCHEMA_NAME,SCHEMA_SIZE
MYLIB,My library,MYLIB,1048576
```

Object and array values are written as JSON text.

### JSON Error

```json
{
  "ok": false,
  "error": {"code": "SQL_ERROR", "message": "..."}
}
```

---

## Exit Codes

| Code | Name | When |
|------|------|------|
| `0` | SUCCESS | Command completed |
| `1` | GENERAL | Connection failure, unexpected error |
| `2` | USAGE | Invalid arguments or missing options |
| `3` | QUERY | SQL execution error |
| `4` | SECURITY | Statement refused by basic-query-only mode, forbidden keyword |
| `5` | AUTH | Authentication failure |

How the code is chosen, in order: a usage error is always `2`; a network or TLS failure (`ECONNREFUSED`, a certificate error, ...) is `1` `CONNECTION_ERROR`; then the SQLSTATE the database reports decides (class `08` is a connection error, class `28` is `5`, any other is `3`); then the server's error code (basic-query-only refusals and forbidden keywords are `4`). The message text is only a fallback. A SQL error that merely mentions a word such as `AUTHORS` or `PASSWORD_HASH` is `3`, not `5`.

Commands that report instead of failing still set an exit code:

- `ibmi validate` exits `3` when a check is `FAIL`. The report is still printed, with `"ok": true` in JSON.
- `ibmi describe` exits `3` when DDL generation failed for every object. A partial failure exits `0`.
- `ibmi sql --system a,b` exits `1` when any system failed.

---

## Upgrading

### From 0.7.x to 0.8.0

Read-only mode is replaced by basic-query-only mode, which the IBM i Mapepire server enforces (mapepire-server 2.6.0 or later). See the [migration guide](https://ibm-d95bab6e.mintlify.app/migration/basic-query-only).

| Changed | What to do |
|---------|------------|
| `readOnly` in `config.yaml` | Removed; a config file that contains it fails to load (`systems.<name>.readOnly: readOnly was removed in 0.8.0: ...`). Replace it with `basicQueryOnly`, or delete it. |
| Default | Every command is basic-query-only by default (`basicQueryOnly: true`). Before, `readOnly` defaulted to `false` and only `ibmi sql` was read-only by default. Set `basicQueryOnly: false` on a system that must write, or pass `--no-basic-query-only`. |
| `--read-only`, `--no-read-only` | Removed (exit `2`). Use `--basic-query-only` / `--no-basic-query-only` on `ibmi sql`, `ibmi tool`, `ibmi validate`, `ibmi describe`, `ibmi related`, and on `ibmi system add`. The flags now override a system's setting in both directions. |
| Writing | `--no-basic-query-only` connects with `access=all` unless `DB2i_JDBC_OPTIONS` sets `access`. |
| Table functions, `CALL` | A statement such as `SELECT * FROM TABLE(QSYS2.ACTIVE_JOB_INFO())` is refused with exit `4` on a basic-query-only connection. Use a catalog view, or `--no-basic-query-only`. |
| `ibmi validate`, `ibmi describe`, `ibmi related` | Run on a second connection without basic-query-only (`builtinFullAccessTools: true`, the default). With `builtinFullAccessTools: false` they are refused before connecting unless run with `--no-basic-query-only`. |
| `ibmi tool` | Shipped tools that call schema-qualified IBM i services or write are refused unless run with `--no-basic-query-only`. |
| `IBMI_EXECUTE_SQL_READONLY` | Refused when set, whatever its value: `Error: IBMI_EXECUTE_SQL_READONLY was removed in 0.8.0: ...` (exit `2`). Use `IBMI_BASIC_QUERY_ONLY`. |
| `system list`, `tools` | The `READ_ONLY` column is now `BASIC_QUERY_ONLY`. |
| mapepire-server | 2.6.0 or later is needed for basic-query-only; an older server fails closed. mapepire-server 2.6.0 also refuses IBM-supplied user profiles. Check with `yum list installed mapepire-server` on the IBM i. |

### From 0.6.x

Changes in behaviour since 0.6.x:

| Changed | What to do |
|---------|------------|
| Node.js | Node.js 22.17 or later is required. |
| TLS | The Mapepire certificate is verified by default. For a self-signed or privately issued certificate, set `caFile` (`system add --ca-file`), or `DB2i_CA_FILE` with `DB2i_*` variables. A system that stores `ignoreUnauthorized: true` keeps accepting any certificate. |
| Sessions | Every system keeps a [session](#sessions) open between commands, so commands may share SQL jobs, and processes of your OS user can use an open session without the password. Set `keepSession: false` on a system, or pass `--fresh`, to connect for every command. |
| Timeout | A system's `timeout` now applies to its statements, with a default of 60 seconds (statements used to stop after 30). |
| Exit codes | Derived from the SQLSTATE or error code before the message text. SQL errors that mention words like `AUTHORS` or "not authorized" now exit `3` instead of `5`; read-only violations exit `4` instead of `1`. |
| `ibmi validate`, `ibmi describe` | `validate` exits `3` on a `FAIL` check, and `describe` exits `3` when every object failed (both were `0`). A malformed object reference in `describe` exits `2`. |
| Multi-system `ibmi sql` | Exits `1` when any system fails (was `0`). Honours `confirm: true`: it asks once, and without a terminal it needs `--yes`. |
| Row limit | `--limit` / `maxRows` is always applied to the returned rows. `FETCH FIRST` is no longer appended to statements where it would be invalid. |
| `--watch` with `--output` | The file is rewritten after every run instead of being written once on Ctrl+C. |
| `ibmi tool` | Honours `--watch`; `--dry-run` honours `--output`. |
| Tables | Cell values are no longer truncated at 50 characters. |
| CSV | Object and array values are written as JSON instead of `[object Object]`. |
| `.env` lookup | Only `.env` in the working directory (or the file named by `MCP_SERVER_CONFIG`) is loaded; `../.env` is not. |

---

## Agent Integration

The CLI is designed for programmatic use by AI agents and shell scripts.

### Piped JSON by Default

When stdout is not a TTY, the CLI automatically outputs JSON. Agents can parse structured results without specifying `--format json`.

```bash
result=$(ibmi sql "SELECT COUNT(*) AS CNT FROM SAMPLE.EMPLOYEE")
count=$(echo "$result" | jq '.data[0].CNT')
```

### NDJSON for Streaming

Use `--stream` to get one JSON object per row:

```bash
ibmi sql "SELECT * FROM SAMPLE.EMPLOYEE" --stream | while IFS= read -r row; do
  echo "$row" | jq '.EMPNO'
done
```

### Exit Code Routing

Agents can branch on exit codes for error handling:

```bash
ibmi sql "SELECT 1 FROM SYSIBM.SYSDUMMY1" --system prod
case $? in
  0) echo "OK" ;;
  1) echo "Connection failed" ;;
  3) echo "SQL error" ;;
  4) echo "Refused: not a basic query" ;;
  5) echo "Auth failed" ;;
esac
```

### Dry-Run for Planning

Agents can use `--dry-run` to preview SQL without executing:

```bash
ibmi sql "SELECT * FROM SAMPLE.EMPLOYEE" --dry-run
ibmi tool my_report --schema SAMPLE --dry-run --tools ./tools.yaml
```

### File Output for Pipelines

```bash
ibmi sql "SELECT * FROM SAMPLE.EMPLOYEE" --format csv --output /tmp/employees.csv
```

With `--watch`, the file is rewritten after every run.

### Watch for Monitoring

```bash
ibmi sql "SELECT * FROM TABLE(QSYS2.ACTIVE_JOB_INFO()) WHERE JOB_STATUS = 'RUN'" --watch 10
```

---

## Architecture

```
packages/cli/src/
├── index.ts                   # Executable entry point (the `ibmi` bin): parses argv
├── program.ts                 # Program setup, global options, command registration
├── serverAuthMode.ts          # Keeps the server's OAuth settings from applying to the CLI
├── version.ts                 # CLI version
├── commands/
│   ├── sql.ts                 # ibmi sql — direct SQL execution (+ multi-system)
│   ├── describe.ts            # ibmi describe — DDL generation
│   ├── tool.ts                # ibmi tool — YAML tool execution
│   ├── tools-list.ts          # ibmi tools / toolsets — tool discovery
│   ├── system.ts              # ibmi system — connection management
│   ├── config.ts              # ibmi config show — active configuration with origins
│   ├── schemas.ts             # ibmi schemas
│   ├── tables.ts              # ibmi tables
│   ├── columns.ts             # ibmi columns
│   ├── related.ts             # ibmi related
│   ├── validate.ts            # ibmi validate
│   ├── session-host.ts        # Background process of a session
│   └── completion.ts          # ibmi completion — shell completions
├── config/
│   ├── types.ts               # TypeScript interfaces
│   ├── schema.ts              # Zod validation schemas
│   ├── loader.ts              # Config file discovery, parsing, merging
│   ├── resolver.ts            # System resolution chain
│   ├── trust-files.ts         # Certificate files of a system
│   └── credentials.ts         # Password expansion and interactive prompts
├── formatters/
│   └── output.ts              # Table, JSON, CSV, NDJSON, file output, errors
├── session/                   # Session client and host
└── utils/
    ├── command-helpers.ts      # withConnection wrapper, watch mode, format helpers
    ├── connection.ts           # Connects a system: its session, or a pool for one command
    ├── multi-connection.ts     # Multi-system parallel execution via SourceManager
    ├── exit-codes.ts           # Semantic exit codes and error classification
    ├── yaml-loader.ts          # YAML tool file loading and merging
    └── yaml-to-commander.ts    # YAML parameters → Commander options
```

### Key Pattern: `withConnection`

Most data commands use the `withConnection(cmd, toolName, action)` wrapper which handles the full lifecycle:

1. Resolve target system
2. Connect through the system's session, or prepare a connection for this command
3. Execute the action callback
4. Render output (table/json/csv/ndjson)
5. Cleanup (detach from the session, or close the connection)
6. Set exit code on error

This keeps each command focused on its query logic.
