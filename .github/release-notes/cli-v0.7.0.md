# IBM i CLI v0.7.0

In 0.7.0, commands start faster because the CLI keeps its IBM i connection open, and it can connect over SSH. It also checks TLS certificates by default, so read [Breaking Changes](#breaking-changes) before you upgrade.

```bash
npm install -g @ibm/ibmi-cli@0.7.0
```

This release uses `@ibm/ibmi-mcp-server` 0.7.0, which has its own [release notes](https://github.com/IBM/ibmi-mcp-server/releases/tag/v0.7.0).

## Overview

- **Sessions** — Commands reuse an open connection, taking about 0.4 seconds instead of 1.2
- **Parallel commands** — Up to four commands run at once on a Mapepire system
- **SSH systems** — Connect with an SSH key instead of the Mapepire daemon
- **Verified TLS connections** — The CLI checks the Mapepire certificate before it sends a password

---

## New Features

### Sessions keep your connection open

The first command on a system opens a session in the background, and the commands that follow reuse it. There is nothing to turn on.

```bash
ibmi schemas                  # connects and opens a session
ibmi tables SAMPLE            # reuses it
ibmi system status            # see your sessions
ibmi system disconnect dev    # close one now
```

A session closes by itself after 5 minutes without a command. To run one command on its own connection, add `--fresh`:

```bash
ibmi sql "VALUES 1" --fresh
```

While a session is open, any program running under your OS user can send SQL through it without the password. To turn sessions off for a system, add it with `--no-keep-session` or set `keepSession: false` in the config file.

[Sessions](https://ibm-d95bab6e.mintlify.app/cli/sessions) · [#268](https://github.com/IBM/ibmi-mcp-server/pull/268), [#286](https://github.com/IBM/ibmi-mcp-server/pull/286)

### Connect over SSH

Add a system with an SSH key, and the Mapepire daemon doesn't need to be running:

```bash
ibmi system add dev --host dev.example.com --user MYUSER \
  --ssh-key ~/.ssh/id_ed25519 --ssh-host-key-sha256 SHA256:AbC...
ibmi sql "VALUES CURRENT SERVER" --system dev
```

[SSH connections](https://ibm-d95bab6e.mintlify.app/cli/configuration#ssh-connections) · [#255](https://github.com/IBM/ibmi-mcp-server/pull/255), [#268](https://github.com/IBM/ibmi-mcp-server/pull/268)

### Trust a private certificate

If a system uses a self-signed certificate or your company's CA, name the file when you add it:

```bash
ibmi system add prod --host prod.example.com --user MYUSER --ca-file ~/certs/prod-ca.pem
```

[#293](https://github.com/IBM/ibmi-mcp-server/pull/293)

---

## Enhancements

All of these are from [#257](https://github.com/IBM/ibmi-mcp-server/pull/257):

- **Full cell values:** tables no longer cut values off at 50 characters
- **Row limits you can see:** when rows are left out, the table says so and JSON sets `hasMore`
- **Live output files:** `--watch` with `--output` rewrites the file after every run
- **More for `ibmi tool`:** it now supports `--watch`

---

## Breaking Changes

### Node.js 22.17 or later is required

Node.js 20 is no longer supported.

### TLS certificates are verified by default

**Affects you if** a system's Mapepire daemon uses a self-signed certificate or one from a private CA. SSH systems, and systems that already store `ignoreUnauthorized: true`, work as before.

Add the certificate to the system in `~/.ibmi/config.yaml`:

```yaml
systems:
  prod:
    host: prod.example.com
    user: MYUSER
    caFile: /home/me/certs/prod-ca.pem
```

On a test system, you can set `ignoreUnauthorized: true` instead.

[#279](https://github.com/IBM/ibmi-mcp-server/pull/279), [#283](https://github.com/IBM/ibmi-mcp-server/pull/283)

### Changes that can affect scripts

| What changed | Before | Now |
|--------------|--------|-----|
| Connections | Every command had a new one | Commands share a session, so a `QTEMP` table may be left over from an earlier command. Use `--fresh` for a clean job. |
| Query timeout | 30 seconds | The system's `timeout`, 60 seconds by default |
| SQL error that mentions a word like `AUTHORS` | Exit code `5` | Exit code `3` |
| Read-only violation | Exit code `1` | Exit code `4` |
| `ibmi validate` with a failed check | Exit code `0` | Exit code `3` |
| `ibmi describe` when every object fails | Exit code `0` | Exit code `3` |
| `ibmi sql --system a,b` when one system fails | Exit code `0` | Exit code `1` |
| `ibmi sql --system a,b` with `confirm: true` | Never asked | Asks once; in a script, needs `--yes` |
| `.env` file | Also read from the parent directory | Read only from the working directory or `MCP_SERVER_CONFIG` |

---

## Bug Fixes

- **Query timeout:** a system's `timeout` setting now takes effect ([#287](https://github.com/IBM/ibmi-mcp-server/pull/287))
- **Password prompt:** your password no longer appears as you type it ([#257](https://github.com/IBM/ibmi-mcp-server/pull/257))
- **Connection test:** `ibmi system test` now connects to the system ([#257](https://github.com/IBM/ibmi-mcp-server/pull/257))
- **Row limits:** the CLI no longer adds `FETCH FIRST` to statements where it isn't valid ([#257](https://github.com/IBM/ibmi-mcp-server/pull/257))
- **CSV output:** lists and objects are written as JSON instead of `[object Object]` ([#257](https://github.com/IBM/ibmi-mcp-server/pull/257))
- **Several systems:** results from `--system a,b` keep every column ([#257](https://github.com/IBM/ibmi-mcp-server/pull/257))

---

## All Changes

* feat(cli): SSH systems with a session that stays open between commands by @ajshedivy in https://github.com/IBM/ibmi-mcp-server/pull/268
* feat(cli): keep a pooled session open between commands for every system by @ajshedivy in https://github.com/IBM/ibmi-mcp-server/pull/286
* feat!: MCP SDK v2, built-in IBM i sign-on, and template debloat (includes the CLI changes above) by @ajshedivy in https://github.com/IBM/ibmi-mcp-server/pull/257
* feat: SSH transport for IBM i connections by @JAYENDRA-POGARU in https://github.com/IBM/ibmi-mcp-server/pull/255
* fix(server,cli)!: verify Mapepire TLS certificate by default by @william-xiang in https://github.com/IBM/ibmi-mcp-server/pull/279
* fix(server,cli)!: verify Mapepire TLS without TOFU peer trust by @wyattmog in https://github.com/IBM/ibmi-mcp-server/pull/283
* fix(server,cli): harden Mapepire TLS trust files after TOFU removal by @ajshedivy in https://github.com/IBM/ibmi-mcp-server/pull/293
* fix(cli): apply each system's timeout setting to its statements by @ajshedivy in https://github.com/IBM/ibmi-mcp-server/pull/287
* ci(release): release the server and the CLI on independent versions by @ajshedivy in https://github.com/IBM/ibmi-mcp-server/pull/296

**Full Changelog**: https://github.com/IBM/ibmi-mcp-server/compare/v0.6.2...cli-v0.7.0
