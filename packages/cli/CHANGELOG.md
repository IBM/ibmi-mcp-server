# Changelog

Changes to `@ibm/ibmi-cli`. The CLI is versioned separately from the MCP server, and each release is tagged `cli-v<version>`. Releases from before the split, when one version covered both packages, are in the [repository changelog](../../CHANGELOG.md).

## Unreleased

### ⚠ BREAKING CHANGES

* **The Mapepire TLS certificate is verified by default, without trusting a live-fetched peer certificate.** `ignoreUnauthorized` now defaults to `false` in the system config schema, `ibmi system add` verifies the certificate unless `--no-verify-tls` is given, and the implicit system built from `DB2i_*` variables verifies it unless `DB2i_IGNORE_UNAUTHORIZED` is `true` (or `1`). Before, an unset setting accepted any certificate, so anyone on the network path between the CLI and the IBM i could read the IBM i credentials and the SQL traffic. Existing systems that store `ignoreUnauthorized: true` keep it. A system can name its own trust file with `caFile` (`ibmi system add --ca-file`); a system without one uses `DB2i_SERVER_CERT_FILE` / `DB2i_CA_FILE` from the shell, and a system that connects over SSH or stores `ignoreUnauthorized: true` uses neither.
