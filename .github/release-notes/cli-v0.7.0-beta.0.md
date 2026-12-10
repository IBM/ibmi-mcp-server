# IBM i CLI v0.7.0-beta.0

This is a pre-release of 0.7.0, published under the npm dist-tag `next`. `latest` stays at 0.6.2. It is the first release of the CLI on its own version and tag.

```bash
npm install -g @ibm/ibmi-cli@0.7.0-beta.0
```

It pins `@ibm/ibmi-mcp-server` 0.7.0-beta.0.

## Overview

- **Sessions for every system** — Commands reuse an open connection, so a typical command takes about 0.4 s instead of 1.2 s
- **Commands run side by side** — A session on a Mapepire system runs up to four statements at once
- **TLS verification by default** — The CLI checks the Mapepire certificate, and `caFile` names the certificate to trust
- **Working `timeout` setting** — Each system's `timeout` now stops its statements

[CLI configuration](https://ibm-d95bab6e.mintlify.app/cli/configuration) | [CLI commands](https://ibm-d95bab6e.mintlify.app/cli/commands)

---

## New Features

### A session that stays open between commands

In the alpha only SSH systems kept their connection open. Now the first command on any system opens a session, and later commands reuse it. A session closes after 5 minutes without a command.

```bash
ibmi sql "values current server"    # opens the session
ibmi sql "values current server"    # reuses it
ibmi system status                  # transport and session of each system
ibmi system disconnect dev          # close it (--all for every system)
ibmi sql "values 1" --fresh         # connect for this command only
```

A session on a Mapepire system starts with one SQL job and opens more, up to four, when commands run at the same time. An SSH session has one job.

- **`IBMI_SESSION_POOL_SIZE`** — the most SQL jobs a Mapepire session opens (default 4)
- **`IBMI_SESSION_IDLE_SECONDS`** — how long an unused session stays open (default 300)

Sessions are on by default, which has two effects to know before you upgrade:

- **Treat each command as independent.** A later command may run on the same job or on another, so a `QTEMP` table or `SET SCHEMA` may or may not carry over.
- **An open session needs no password.** Any process running as your OS user can send SQL to it until it closes.

To connect anew for every command, set `keepSession: false` on the system, or add it with `--no-keep-session`.

Documentation: [Sessions](https://ibm-d95bab6e.mintlify.app/cli/configuration#sessions)

Reference: [#286](https://github.com/IBM/ibmi-mcp-server/pull/286)

### A certificate file for each system

A system can name the certificate file its Mapepire connection is verified against, which is either a CA bundle or the server's own self-signed certificate:

```bash
ibmi system add prod --host prod.example.com --user MYUSER --ca-file ~/certs/prod-ca.pem
```

Documentation: [CLI configuration](https://ibm-d95bab6e.mintlify.app/cli/configuration)

Reference: [#293](https://github.com/IBM/ibmi-mcp-server/pull/293)

---

## Breaking Changes

### The Mapepire TLS certificate is verified by default

`ignoreUnauthorized` now defaults to `false`. Before, a system that left it unset accepted any certificate, so someone on the network path could read IBM i passwords and SQL.

**Who is affected:** systems whose Mapepire daemon uses a self-signed certificate or one from a private CA. Systems that store `ignoreUnauthorized: true`, and SSH systems, work as before.

**Migration:** add the certificate to the system in `~/.ibmi/config.yaml`.

```yaml
systems:
  prod:
    host: prod.example.com
    user: MYUSER
    caFile: /home/me/certs/prod-ca.pem
```

On a test system you can set `ignoreUnauthorized: true` instead, or add the system with `--no-verify-tls`.

Reference: [#279](https://github.com/IBM/ibmi-mcp-server/pull/279), [#283](https://github.com/IBM/ibmi-mcp-server/pull/283)

---

## Bug Fixes

- **Query timeout**: a system's `timeout` now applies to its statements. The default is the documented 60 seconds; before, every statement stopped at 30 seconds. `MCP_POOL_QUERY_TIMEOUT_MS` in the environment still overrides it ([#287](https://github.com/IBM/ibmi-mcp-server/pull/287))

---

## All Changes

* feat(cli): keep a pooled session open between commands for every system by @ajshedivy in https://github.com/IBM/ibmi-mcp-server/pull/286
* fix(cli): apply each system's timeout setting to its statements by @ajshedivy in https://github.com/IBM/ibmi-mcp-server/pull/287
* fix(server,cli): harden Mapepire TLS trust files after TOFU removal by @ajshedivy in https://github.com/IBM/ibmi-mcp-server/pull/293
* fix(server,cli)!: verify Mapepire TLS without TOFU peer trust by @wyattmog in https://github.com/IBM/ibmi-mcp-server/pull/283
* fix(server,cli)!: verify Mapepire TLS certificate by default by @william-xiang in https://github.com/IBM/ibmi-mcp-server/pull/279
* ci(release): release the server and the CLI on independent versions by @ajshedivy in https://github.com/IBM/ibmi-mcp-server/pull/296

**Full Changelog**: https://github.com/IBM/ibmi-mcp-server/compare/v0.7.0-alpha.0...cli-v0.7.0-beta.0
