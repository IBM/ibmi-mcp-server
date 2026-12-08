# Changelog

Changes to `@ibm/ibmi-mcp-server`. The server is versioned separately from the `ibmi` CLI, and each release is tagged `v<version>`. Releases from before the split, when one version covered both packages, are in the [repository changelog](../../CHANGELOG.md).

## Unreleased

### ⚠ BREAKING CHANGES

* **The Mapepire TLS certificate is verified by default.** `DB2i_IGNORE_UNAUTHORIZED` and the YAML source field `ignore-unauthorized` now default to `false`. Before, an unset setting accepted any certificate, so anyone on the network path between the server and the IBM i could read the IBM i credentials and the SQL traffic. Deployments that connect to a Mapepire daemon with a self-signed certificate must now set `DB2i_IGNORE_UNAUTHORIZED=true` (and `ignore-unauthorized: true` on YAML sources) explicitly, or install a certificate that the Node.js trust store accepts. The shipped `.env.example` files and `tools/` examples no longer disable verification. The built-in IBM i sign-on is unchanged: it already verified by default.
