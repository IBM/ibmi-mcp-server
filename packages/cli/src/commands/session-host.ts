/**
 * @fileoverview `ibmi session-host`: the hidden command a CLI command starts
 * as a detached process to hold the session of one system. It reads the
 * system and its socket from the environment (see `SESSION_ENV`), and the
 * password of a Mapepire system from its standard input.
 *
 * @module cli/commands/session-host
 */

import { appendFileSync } from "fs";
import { Command } from "commander";
import type { ResolvedSystem } from "../config/types.js";
import { applySystemEnv } from "../utils/connection.js";
import { createCliContext } from "../utils/command-helpers.js";
import { SESSION_ENV } from "../session/client.js";
import { startSessionHost } from "../session/host.js";
import { sessionTechnique } from "../session/paths.js";
import { getVersion } from "../version.js";

/** Default idle time before a session closes: 5 minutes, as for the server pool (`MCP_POOL_IDLE_TIMEOUT_MS`). */
const DEFAULT_IDLE_SECONDS = 300;

/** Default number of SQL jobs a Mapepire session may open. */
export const DEFAULT_POOL_SIZE = 4;

/**
 * Most SQL jobs of a Mapepire session (`IBMI_SESSION_POOL_SIZE`). An SSH
 * session always has one.
 */
export function sessionPoolSize(): number {
  const size = Number(process.env.IBMI_SESSION_POOL_SIZE);
  return Number.isInteger(size) && size > 0 ? size : DEFAULT_POOL_SIZE;
}

function idleTimeoutMs(): number {
  const seconds = Number(process.env.IBMI_SESSION_IDLE_SECONDS);
  return (
    (Number.isInteger(seconds) && seconds > 0
      ? seconds
      : DEFAULT_IDLE_SECONDS) * 1000
  );
}

/** Everything on standard input, which the starting command then closes. */
async function readStdin(): Promise<string> {
  let text = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) text += chunk as string;
  return text;
}

async function runSessionHost(): Promise<void> {
  const resolved = JSON.parse(
    process.env[SESSION_ENV.system] ?? "null",
  ) as ResolvedSystem | null;
  const socketPath = process.env[SESSION_ENV.socket];
  const logPath = process.env[SESSION_ENV.log];
  if (!resolved?.config || !socketPath || !logPath) {
    process.stderr.write("ibmi session-host is started by other commands.\n");
    process.exitCode = 2;
    return;
  }

  const log = (message: string) => {
    try {
      appendFileSync(logPath, `${new Date().toISOString()} ${message}\n`, {
        mode: 0o600,
      });
    } catch {
      // A log that cannot be written does not stop the session
    }
  };

  const ssh = Boolean(resolved.config.sshKey);
  const password = ssh ? undefined : await readStdin();

  // Set before the server code reads its configuration
  applySystemEnv(resolved, password || undefined);
  const { IBMiConnectionPool } = await import("@ibm/ibmi-mcp-server/services");
  // One job to start with, and one more as soon as two commands run at once
  const poolSize = ssh ? 1 : sessionPoolSize();
  IBMiConnectionPool.setPoolSize({
    startingSize: 1,
    maxSize: poolSize,
    growWhenBusy: 0,
  });

  let host: Awaited<ReturnType<typeof startSessionHost>>;
  try {
    host = await startSessionHost({
      socketPath,
      info: {
        system: resolved.name,
        host: resolved.config.host,
        user: resolved.config.user,
        transport: ssh ? "ssh" : "mapepire",
        ...(ssh ? { technique: sessionTechnique(resolved.config) } : {}),
        version: getVersion(),
      },
      idleTimeoutMs: idleTimeoutMs(),
      sharedJob: poolSize === 1,
      connect: async () => {
        // A basic query: the connection may be basic-query-only.
        await IBMiConnectionPool.executeQuery(
          "SELECT 1 FROM SYSIBM.SYSDUMMY1",
          [],
          createCliContext("session_open"),
        );
      },
      execute: (request) => {
        const ctx = createCliContext(request.toolName ?? "session_query");
        const params = request.params as Parameters<
          typeof IBMiConnectionPool.executeQuery
        >[1];
        // The full-access built-in pool opens on its first statement.
        const pool = request.fullAccess ? [{ fullAccess: true }] : [];
        return request.paginate
          ? IBMiConnectionPool.executeQueryWithPagination(
              request.sql,
              params,
              ctx,
              request.rowsToFetch,
              ...pool,
            )
          : IBMiConnectionPool.executeQuery(
              request.sql,
              params,
              ctx,
              request.rowsToFetch,
              ...pool,
            );
      },
      close: () => IBMiConnectionPool.close(),
      log,
      onStopped: (exitCode) => process.exit(exitCode),
    });
  } catch (error) {
    // Another session host listens on this socket already
    if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") return;
    log(`could not listen: ${(error as Error).message}`);
    process.exitCode = 1;
    return;
  }

  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(signal, () => void host.stop(signal));
  }
}

/** Registers the hidden `ibmi session-host` command. */
export function registerSessionHostCommand(program: Command): void {
  program
    .command("session-host", { hidden: true })
    .description("Hold the session of a system (started by other commands)")
    .action(runSessionHost);
}
