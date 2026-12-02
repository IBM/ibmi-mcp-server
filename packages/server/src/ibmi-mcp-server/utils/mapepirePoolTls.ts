/**
 * @fileoverview Resolve Mapepire TLS material for service-account / YAML pools.
 *
 * Verify mode uses Node's trust store, or an explicit PEM from
 * `DB2i_SERVER_CERT_FILE` / `DB2i_CA_FILE` (or per-source YAML equivalents).
 * It never fetches a certificate from the live peer (no TOFU).
 *
 * Pool semantics (Mapepire `DaemonServer.ca`): both env/YAML PEMs are passed
 * as Node `ca` with hostname verification still on. That is trust-anchor /
 * CA behavior, not the built-in sign-on's `DB2i_SERVER_CERT_FILE` pin (exact
 * certificate bytes, hostname not checked). Prefer a CA bundle or a cert
 * whose SAN/CN matches the host for pools.
 */

import {
  expandSettingPath,
  readSettingFile,
} from "@/mcp-server/transports/http/settingFile.js";

export interface MapepirePoolTlsPaths {
  /** Path from `DB2i_SERVER_CERT_FILE` or YAML `server-cert-file`. */
  serverCertFile?: string;
  /** Path from `DB2i_CA_FILE` or YAML `ca-file`. */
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

/**
 * Load a PEM trust anchor for Mapepire pools (`DaemonServer.ca`).
 *
 * Preference: explicit `paths` (per-source YAML) → env files → `undefined`
 * (Node trust store). Returns `undefined` when `ignoreUnauthorized` is true.
 */
export function mapepireCaPem(options: {
  ignoreUnauthorized?: boolean;
  paths?: MapepirePoolTlsPaths;
  env?: NodeJS.ProcessEnv;
}): string | undefined {
  if (options.ignoreUnauthorized) {
    return undefined;
  }

  const env = options.env ?? process.env;
  // Per-source YAML paths win over process env so multi-host tool packs can
  // pin different Mapepire trust material.
  const serverCertFile =
    options.paths?.serverCertFile?.trim() ||
    env.DB2i_SERVER_CERT_FILE?.trim() ||
    undefined;
  const caFile =
    options.paths?.caFile?.trim() || env.DB2i_CA_FILE?.trim() || undefined;

  if (serverCertFile) {
    const label = options.paths?.serverCertFile
      ? "server-cert-file"
      : "DB2i_SERVER_CERT_FILE";
    return readSettingFile(label, expandSettingPath(serverCertFile)).toString(
      "utf8",
    );
  }
  if (caFile) {
    const label = options.paths?.caFile ? "ca-file" : "DB2i_CA_FILE";
    return readSettingFile(label, expandSettingPath(caFile)).toString("utf8");
  }
  return undefined;
}

/**
 * PEM from process env only (singleton pool / HTTP auth).
 */
export function mapepireCaPemFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  return mapepireCaPem({
    ignoreUnauthorized: mapepireIgnoreUnauthorizedFromEnv(env),
    env,
  });
}
