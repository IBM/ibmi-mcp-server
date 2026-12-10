/**
 * @fileoverview Which file the Mapepire certificate of a system is verified
 * against.
 *
 * @module cli/config/trust-files
 */

import type { SystemConfig } from "./types.js";

/**
 * Certificate files from the shell, read when the CLI starts. A system
 * without `caFile` gets these back, not the file of a system connected
 * earlier in the same process (`ibmi system test --all`).
 */
const SHELL_TLS = {
  serverCertFile: process.env.DB2i_SERVER_CERT_FILE?.trim() || undefined,
  caFile: process.env.DB2i_CA_FILE?.trim() || undefined,
};

/**
 * The file the Mapepire certificate of a system is verified against: its own
 * `caFile`, or else the one in the shell (`DB2i_SERVER_CERT_FILE` before
 * `DB2i_CA_FILE`). A system that connects over SSH or does not verify the
 * certificate has none, whatever the shell holds.
 */
export function systemTrustFiles(config: SystemConfig): {
  serverCertFile?: string;
  caFile?: string;
} {
  if (config.sshKey || config.ignoreUnauthorized) return {};
  if (config.caFile) return { caFile: config.caFile };
  if (SHELL_TLS.serverCertFile) {
    return { serverCertFile: SHELL_TLS.serverCertFile };
  }
  return SHELL_TLS.caFile ? { caFile: SHELL_TLS.caFile } : {};
}
