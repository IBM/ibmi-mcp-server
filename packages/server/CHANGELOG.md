# Changelog

Changes to `@ibm/ibmi-mcp-server`. The server is versioned separately from the `ibmi` CLI, and each release is tagged `v<version>`. Releases from before the split, when one version covered both packages, are in the [repository changelog](../../CHANGELOG.md).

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
