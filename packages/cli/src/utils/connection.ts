/**
 * @fileoverview Connection bridge for the IBM i CLI.
 * Maps resolved system config into DB2i_* environment variables that
 * IBMiConnectionPool reads via the global config singleton.
 *
 * The system of --as-current runs on the local IBM i as the current user,
 * with no credentials. A system with an SSH key connects over SSH with key
 * authentication only; any other system connects to the Mapepire daemon with its password. By
 * default the commands on a system share a session that stays open between
 * commands (see session/), so only the first command pays the connect.
 *
 * Must be called BEFORE the first query: the server's config reads the
 * DB2i_* env vars lazily, when the connection pool initializes.
 *
 * @module cli/utils/connection
 */

import { accessSync, constants } from "fs";
import { resolvePassword } from "../config/credentials.js";
import { systemTrustFiles } from "../config/trust-files.js";
import type { ResolvedSystem } from "../config/types.js";
import { expandHome } from "../session/paths.js";

export interface ConnectOptions {
  /** Connect in this process for this command only; use no session. */
  fresh?: boolean;
}

/**
 * SSH settings from the shell, read when the CLI starts. A system without
 * its own value gets these back, not the value of a system connected
 * earlier in the same process (`ibmi system test --all`).
 */
const SHELL_SSH = {
  hostKeySha256: process.env.DB2i_SSH_HOST_KEY_SHA256,
  technique: process.env.DB2i_SSH_TECHNIQUE,
};

function setOrDelete(name: string, value: string | undefined): void {
  if (value) process.env[name] = value;
  else delete process.env[name];
}

/**
 * Sets the DB2i_* variables the server code reads for this system. A system
 * with an SSH key gets no password: none is ever sent over SSH.
 */
export function applySystemEnv(
  resolved: ResolvedSystem,
  password: string | undefined,
): void {
  const config = resolved.config;
  if (resolved.source === "current-user") {
    // Local IBM i as the current user: no host, user or credential. Any
    // DB2i_* credentials in the shell are removed so they are not used.
    process.env.DB2i_AS_CURRENT = "true";
    for (const name of ["DB2i_HOST", "DB2i_USER", "DB2i_PASS", "DB2i_SSH_KEY"])
      delete process.env[name];
    return;
  }
  // A system connected earlier in this process may have set it
  delete process.env.DB2i_AS_CURRENT;
  process.env.DB2i_HOST = config.host;
  process.env.DB2i_PORT = config.port.toString();
  process.env.DB2i_USER = config.user;
  process.env.DB2i_IGNORE_UNAUTHORIZED = String(config.ignoreUnauthorized);
  // The system's own settings decide: a certificate file in the shell must
  // not reach a system that does not verify, or one with its own caFile.
  const trust = systemTrustFiles(config);
  setOrDelete("DB2i_SERVER_CERT_FILE", trust.serverCertFile);
  setOrDelete("DB2i_CA_FILE", trust.caFile);
  setOrDelete("DB2i_PASS", config.sshKey ? undefined : password);
  // A key in the shell must not turn a password system into an SSH one
  setOrDelete("DB2i_SSH_KEY", config.sshKey);
  setOrDelete(
    "DB2i_SSH_HOST_KEY_SHA256",
    config.sshHostKeySha256 ?? SHELL_SSH.hostKeySha256,
  );
  setOrDelete("DB2i_SSH_TECHNIQUE", config.sshTechnique ?? SHELL_SSH.technique);
}

/** Whether commands on this system share a session. */
export function usesSession(
  resolved: ResolvedSystem,
  options: ConnectOptions = {},
): boolean {
  return resolved.config.keepSession !== false && !options.fresh;
}

/**
 * Prepare the connection to a system and return a cleanup function.
 *
 * Without a session this opens nothing: the pool connects on the first
 * query. With one, the statements of this command go to the session host,
 * which is started here when the session is not open.
 */
export async function connectSystem(
  resolved: ResolvedSystem,
  options: ConnectOptions = {},
): Promise<() => Promise<void>> {
  const { sshKey } = resolved.config;
  if (sshKey) {
    try {
      accessSync(expandHome(sshKey), constants.R_OK);
    } catch {
      throw new Error(
        `Cannot read the SSH key of system "${resolved.name}": ${sshKey}`,
      );
    }
  }

  const password =
    sshKey || resolved.source === "current-user"
      ? undefined
      : await resolvePassword(
          resolved.name,
          resolved.config.password,
          resolved.config.user,
          resolved.config.host,
        );
  applySystemEnv(resolved, password);

  if (usesSession(resolved, options)) {
    const { connectSession, SessionUnavailableError } =
      await import("../session/client.js");
    const { setServiceQueryExecutor } =
      await import("@ibm/ibmi-mcp-server/services");
    try {
      const session = await connectSession(resolved, { password });
      setServiceQueryExecutor(session);
      return async () => {
        setServiceQueryExecutor(undefined);
        session.close();
      };
    } catch (error) {
      // No session host could start here (a read-only home, a sandbox that
      // allows no sockets or background processes): connect in this process
      if (!(error instanceof SessionUnavailableError)) throw error;
      process.stderr.write(
        `Warning: ${error.message}. Connecting for this command only.\n`,
      );
    }
  }

  // Return cleanup function
  return async () => {
    try {
      const { IBMiConnectionPool } =
        await import("@ibm/ibmi-mcp-server/services");
      await IBMiConnectionPool.close();
    } catch {
      // Ignore cleanup errors
    }
  };
}
