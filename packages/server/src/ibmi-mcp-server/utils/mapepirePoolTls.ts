/**
 * @fileoverview Resolve Mapepire TLS material for service-account / YAML pools.
 *
 * Verify mode uses Node's trust store, or an explicit PEM from
 * `DB2i_SERVER_CERT_FILE` / `DB2i_CA_FILE` (singleton / HTTP-auth pools) or
 * per-source YAML `server-cert-file` / `ca-file`. It never fetches a
 * certificate from the live peer (no TOFU).
 *
 * Pool semantics (Mapepire `DaemonServer.ca`): both env/YAML PEMs are passed
 * as Node `ca` with hostname verification still on. That is trust-anchor /
 * CA behavior, not the built-in sign-on's `DB2i_SERVER_CERT_FILE` pin (exact
 * certificate bytes, hostname not checked). Prefer a CA bundle or a cert
 * whose SAN/CN matches the host for pools.
 *
 * YAML sources and process env are separate pairs: when `paths` is passed,
 * only those fields are read (no env fallback), because Node's `ca` option
 * replaces the default trust store and a global env PEM would break other
 * hosts. Env PEMs apply only via {@link mapepireCaPemFromEnv}.
 */

import { X509Certificate } from "node:crypto";
import { readSettingFile } from "@/mcp-server/transports/http/settingFile.js";
import { JsonRpcErrorCode, McpError } from "@/types-global/errors.js";

export interface MapepirePoolTlsPaths {
  /** Path from YAML `server-cert-file`. */
  serverCertFile?: string;
  /** Path from YAML `ca-file`. */
  caFile?: string;
}

/**
 * Whether `DB2i_IGNORE_UNAUTHORIZED` opts out of Mapepire certificate
 * verification (`true` or `1` only).
 */
export function mapepireIgnoreUnauthorizedFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = env.DB2i_IGNORE_UNAUTHORIZED ?? "false";
  return raw === "true" || raw === "1";
}

function readPemPair(
  serverCertFile: string | undefined,
  caFile: string | undefined,
  labels: { server: string; ca: string },
): string | undefined {
  const server = serverCertFile?.trim() || undefined;
  const ca = caFile?.trim() || undefined;
  const label = server ? labels.server : labels.ca;
  const file = server ?? ca;
  if (!file) {
    return undefined;
  }
  const pem = readSettingFile(label, file).toString("utf8");
  // An empty file would otherwise mean "no file" to the callers, which then
  // verify against Node's whole trust store instead of the configured anchor.
  try {
    new X509Certificate(pem);
  } catch {
    throw new McpError(
      JsonRpcErrorCode.ConfigurationError,
      `${label}: ${file} does not hold a PEM certificate.`,
    );
  }
  return pem;
}

/**
 * The message for an environment that sets `DB2i_IGNORE_UNAUTHORIZED=true`
 * together with a certificate file, or `undefined` when it does not.
 *
 * The server checks this when it starts, not in the config schema: the `ibmi`
 * CLI imports the config module before it sets `DB2i_IGNORE_UNAUTHORIZED` for
 * the selected system, and a failed schema resets every setting to its
 * default.
 */
export function mapepireTlsContradiction(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (!mapepireIgnoreUnauthorizedFromEnv(env)) {
    return undefined;
  }
  const certificateSetting = env.DB2i_SERVER_CERT_FILE?.trim()
    ? "DB2i_SERVER_CERT_FILE"
    : env.DB2i_CA_FILE?.trim()
      ? "DB2i_CA_FILE"
      : undefined;
  return certificateSetting
    ? `DB2i_IGNORE_UNAUTHORIZED=true and ${certificateSetting} contradict each other: the first turns verification of the Mapepire certificate off, the second says what to verify it against. Remove one of them.`
    : undefined;
}

/**
 * Load a PEM trust anchor for Mapepire pools (`DaemonServer.ca`).
 *
 * When `paths` is set (YAML sources), only those fields are used — no process
 * env fallback. When `paths` is omitted, the env pair is used. Either way,
 * `undefined` means Node's trust store. Returns `undefined` when
 * `ignoreUnauthorized` is true.
 */
export function mapepireCaPem(options: {
  ignoreUnauthorized?: boolean;
  paths?: MapepirePoolTlsPaths;
  env?: NodeJS.ProcessEnv;
}): string | undefined {
  if (options.ignoreUnauthorized) {
    return undefined;
  }

  if (options.paths) {
    return readPemPair(options.paths.serverCertFile, options.paths.caFile, {
      server: "server-cert-file",
      ca: "ca-file",
    });
  }

  const env = options.env ?? process.env;
  return readPemPair(env.DB2i_SERVER_CERT_FILE, env.DB2i_CA_FILE, {
    server: "DB2i_SERVER_CERT_FILE",
    ca: "DB2i_CA_FILE",
  });
}

/**
 * PEM from process env only (singleton pool / HTTP auth).
 *
 * With `host` (HTTP auth, where the caller names the host), the PEM applies
 * only to `DB2i_HOST`: Node's `ca` replaces the default trust store, so the
 * PEM of one host would break every other allowed host. Without `DB2i_HOST`
 * there is no host to tie the PEM to and it applies to all of them.
 */
export function mapepireCaPemFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  host?: string,
): string | undefined {
  const pemHost = env.DB2i_HOST?.trim().toLowerCase();
  if (host !== undefined && pemHost && host.toLowerCase() !== pemHost) {
    return undefined;
  }
  return mapepireCaPem({
    ignoreUnauthorized: mapepireIgnoreUnauthorizedFromEnv(env),
    env,
  });
}
