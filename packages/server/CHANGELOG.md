# Changelog

Changes to `@ibm/ibmi-mcp-server`. The server is versioned separately from the `ibmi` CLI, and each release is tagged `v<version>`. Releases from before the split, when one version covered both packages, are in the [repository changelog](../../CHANGELOG.md).

## Unreleased

### ⚠ BREAKING CHANGES

* **Read-only mode is replaced by basic-query-only mode, enforced by the IBM i Mapepire server.** Every connection now asks mapepire-server (2.6.0 or later) for basic-query-only mode by sending the JDBC property `access=read only`. In that mode the server allows only a `SELECT` or `WITH` over tables and views with unqualified built-in functions. It refuses writes, `CALL`, CL, schema-qualified functions (including table functions such as `TABLE(QSYS2.ACTIVE_JOB_INFO())`) and functions that send data off the system. This server no longer judges statement types itself. `IBMI_BASIC_QUERY_ONLY` (default on; only `false` or `0` turn it off) and the YAML source key `basic-query-only` control it. See the [migration guide](https://ibm-d95bab6e.mintlify.app/migration/basic-query-only).
* **Removed settings stop the server or the file.** `IBMI_EXECUTE_SQL_READONLY` (any value) stops the server at startup, and a YAML tool with `security.readOnly` (any value) fails to load. Each error names the replacement. `security.maxQueryLength` and `security.forbiddenKeywords` stay, as extra checks.
* **A basic-query-only connection needs mapepire-server 2.6.0.** An older server is refused (fails closed) after its version is read once per host and port.
* **`execute_sql` no longer runs `QSYS2.PARSE_STATEMENT` before each statement.** The connection decides what may run. To let it write: `IBMI_BASIC_QUERY_ONLY=false` and `DB2i_JDBC_OPTIONS=access=all`. Without basic-query-only, the built-in pool defaults to `access=read call`.
* **`describe_sql_object`, `get_related_objects` and `validate_query` are not registered while the built-in pool is basic-query-only.** Their fixed statements are a `CALL` or schema-qualified IBM i services. `IBMI_BUILTIN_FULL_ACCESS_TOOLS=true` (default off) registers them unchanged, on a second built-in pool without basic-query-only (`access=read call`) that opens on their first statement.
* **The `access` in `DB2i_JDBC_OPTIONS` no longer reaches YAML sources.** It applies to the built-in pools and signed-on users' connections only; a source's `access` comes from its own `basic-query-only` and `jdbc-options`. The other options of `DB2i_JDBC_OPTIONS` still apply to every source. So `DB2i_JDBC_OPTIONS=access=all`, to let `execute_sql` write, does not make the YAML sources writable.
* **A YAML write statement now loads.** On a basic-query-only source it is refused when called, and loading logs a warning for it. A refusal is a `Forbidden` (-32005) error with `details.basicQueryOnly`; the submitted SQL is never echoed.
* **23 of the 80 shipped YAML tools moved to sources with `basic-query-only: false`.** `ibmi-services` holds the read tools that call schema-qualified IBM i services; `ibmi-admin` holds the two write tools.

### Features

* **A second connection per IBM i sign-on, opened on demand.** With the built-in sign-on, a signed-on user's alternate connection, with the opposite basic-query-only setting, serves YAML sources whose `basic-query-only` differs and the built-ins above. It is opened inside a token refresh: the first call that needs it fails asking to retry, and the refresh that follows opens it. It has its own idle close, counts toward `OAUTH_MAX_CONNECTIONS`, closes with the grant, and its job is named `ibmi-mcp/<grantId>/alt`.
* **`readOnlyHint` follows the source.** A YAML tool's `readOnlyHint` defaults to whether its source is basic-query-only, and `destructiveHint` and `openWorldHint` to the opposite. One startup warning lists tools that claim `readOnlyHint: true` on a source without basic-query-only.
* **An optional live test suite** (`npm run test:live`) checks basic-query-only against a real Mapepire server.

### Bug Fixes

* A closed connection pool that opens again uses the configuration it is given then, not the one it first had.

### Dependencies

* `@ibm/mapepire-js` 1.1.1, which bundles mapepire-server 2.6.0 for SSH connections.

## [0.7.0](https://github.com/IBM/ibmi-mcp-server/compare/v0.7.0-beta.0...v0.7.0) (2026-12-10)

The first 0.7 release for everyone. Its code is the same as 0.7.0-beta.0; only the documentation changed. The [release notes](https://github.com/IBM/ibmi-mcp-server/releases/tag/v0.7.0) cover everything since 0.6.2, including the breaking changes.

## [0.7.0-beta.0](https://github.com/IBM/ibmi-mcp-server/compare/v0.7.0-alpha.0...v0.7.0-beta.0) (2026-12-10)

### ⚠ BREAKING CHANGES

* **The Mapepire TLS certificate is verified by default, without trusting a live-fetched peer certificate.** `DB2i_IGNORE_UNAUTHORIZED` and the YAML source field `ignore-unauthorized` now default to `false`. Before, an unset setting accepted any certificate, so anyone on the network path between the server and the IBM i could read the IBM i credentials and the SQL traffic. Verify mode no longer calls Mapepire `getRootCertificate` (an unverified first connect that installed whatever certificate the peer presented). Pools now use Node.js's trust store, or an explicit PEM from `DB2i_SERVER_CERT_FILE` / `DB2i_CA_FILE` (singleton and HTTP-auth pools), or per-source YAML `server-cert-file` / `ca-file`. YAML sources do not inherit the env PEM files (Node's `ca` replaces default roots, so a global env PEM would break other hosts); a source with neither field uses Node's trust store. On the pool path those PEMs are trust anchors with hostname verification still on (not the built-in sign-on's exact-certificate pin for `DB2i_SERVER_CERT_FILE`). Deployments that use a self-signed Mapepire certificate must set `DB2i_IGNORE_UNAUTHORIZED=true` (and `ignore-unauthorized: true` on YAML sources) explicitly, **or** supply trust material with those files, **or** install a certificate the Node.js trust store accepts. The shipped `.env.example` files and `tools/` examples no longer disable verification. The server refuses to start when `DB2i_IGNORE_UNAUTHORIZED=true` is set together with `DB2i_SERVER_CERT_FILE` or `DB2i_CA_FILE` in any mode (before, only the built-in sign-on refused it), and it refuses a certificate file that is empty or holds no PEM certificate. With the deprecated IBM i HTTP auth, the env PEM applies only to sign-ons to `DB2i_HOST` when that variable is set, so other hosts in `IBMI_AUTH_ALLOWED_HOSTS` keep Node's trust store. The built-in IBM i sign-on is unchanged: it already verified by default without TOFU.

### Improvements

* **A slow statement no longer interrupts others.** When a statement times out while the pool's other connections are answering, the pool closes only that statement's connection. When nothing answered meanwhile, it closes the pool as before. ([#286](https://github.com/IBM/ibmi-mcp-server/pull/286))

### Bug Fixes

* **Recovery from ended IBM i jobs.** When the job behind a Mapepire connection ends (`ENDJOB` or an IPL), the pool retries the refused statement once on a new connection. Before, every later statement failed with "Not connected". ([#286](https://github.com/IBM/ibmi-mcp-server/pull/286))
* **Dependency security alerts.** Updates `ws`, `protobufjs` and other packages with known vulnerabilities. ([#274](https://github.com/IBM/ibmi-mcp-server/pull/274), [#292](https://github.com/IBM/ibmi-mcp-server/pull/292), [#294](https://github.com/IBM/ibmi-mcp-server/pull/294))
