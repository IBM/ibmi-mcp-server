/**
 * @fileoverview Multi-system parallel execution for the IBM i CLI.
 * Creates a temporary SourceManager to run queries against multiple
 * systems in parallel using independent connection pools.
 * @module cli/utils/multi-connection
 */

import type { ResolvedSystem } from "../config/types.js";
import type { RequestContext } from "@ibm/ibmi-mcp-server/context";
import { resolvePassword } from "../config/credentials.js";
import { createCliContext, type CommandResult } from "./command-helpers.js";
import { systemTrustFiles } from "../config/trust-files.js";

/** The `access` that `DB2i_JDBC_OPTIONS` sets in the shell, if any. */
function shellAccess(): "all" | "read call" | "read only" | undefined {
  for (const pair of (process.env.DB2i_JDBC_OPTIONS ?? "").split(";")) {
    const eq = pair.indexOf("=");
    if (eq > 0 && pair.slice(0, eq).trim().toLowerCase() === "access") {
      const value = pair
        .slice(eq + 1)
        .trim()
        .toLowerCase();
      if (value === "all" || value === "read call" || value === "read only") {
        return value;
      }
    }
  }
  return undefined;
}

/** Result from a single system in a multi-system execution. */
export interface MultiSystemResult {
  system: string;
  host: string;
  data: Record<string, unknown>[];
  rowCount: number;
  elapsedMs: number;
  /** True when this system had more rows than were returned. */
  hasMore?: boolean;
  error?: string;
  /** True when `error` is a statement the system's basic-query-only mode refused. */
  refused?: boolean;
}

/**
 * Execute an action against multiple systems in parallel using SourceManager.
 *
 * Creates a temporary SourceManager instance with one pool per system,
 * fans out the action via Promise.allSettled, and cleans up all pools.
 */
export async function executeMultiSystem(
  systems: ResolvedSystem[],
  action: (
    sourceName: string,
    mgr: InstanceType<
      typeof import("@ibm/ibmi-mcp-server/services").SourceManager
    >,
    ctx: RequestContext,
  ) => Promise<CommandResult>,
): Promise<MultiSystemResult[]> {
  // Dynamic import to avoid pulling server modules into static CLI chain
  const { SourceManager } = await import("@ibm/ibmi-mcp-server/services");

  // Resolve passwords upfront (sequentially — interactive prompts can't interleave).
  // A system with an SSH key needs none: SSH uses key authentication only.
  const credentials: Map<string, string> = new Map();
  for (const sys of systems) {
    if (sys.config.sshKey) continue;
    const password = await resolvePassword(
      sys.name,
      sys.config.password,
      sys.config.user,
      sys.config.host,
    );
    credentials.set(sys.name, password);
  }

  // Each system's own config decides SSH; a key in the shell would apply to all
  delete process.env.DB2i_SSH_KEY;

  // Create a temporary SourceManager (not the singleton)
  const mgr = new SourceManager();

  try {
    // Register each system as a named source
    for (const sys of systems) {
      const trust = systemTrustFiles(sys.config);
      await mgr.registerSource(sys.name, {
        host: sys.config.host,
        user: sys.config.user,
        port: sys.config.port,
        "ignore-unauthorized": sys.config.ignoreUnauthorized,
        "basic-query-only": sys.config.basicQueryOnly,
        // Without basic-query-only the user means to write: access=all,
        // unless DB2i_JDBC_OPTIONS sets access (sources do not take it from
        // there, so it is passed on here).
        ...(sys.config.basicQueryOnly
          ? {}
          : { "jdbc-options": { access: shellAccess() ?? "all" } }),
        ...(trust.serverCertFile
          ? { "server-cert-file": trust.serverCertFile }
          : {}),
        ...(trust.caFile ? { "ca-file": trust.caFile } : {}),
        ...(sys.config.sshKey
          ? {
              "ssh-key": sys.config.sshKey,
              ...(sys.config.sshHostKeySha256
                ? { "ssh-host-key-sha256": sys.config.sshHostKeySha256 }
                : {}),
            }
          : { password: credentials.get(sys.name)! }),
      });
    }

    // Fan out in parallel
    const settled = await Promise.allSettled(
      systems.map(async (sys) => {
        const ctx = createCliContext(`multi_sql_${sys.name}`);
        const startTime = Date.now();
        const result = await action(sys.name, mgr, ctx);
        return {
          system: sys.name,
          host: sys.config.host,
          data: result.data,
          rowCount: result.data.length,
          elapsedMs: Date.now() - startTime,
          hasMore: result.meta?.hasMore === true,
        } satisfies MultiSystemResult;
      }),
    );

    // Map settled results
    return settled.map((outcome, i) => {
      if (outcome.status === "fulfilled") {
        return outcome.value;
      }
      const sys = systems[i]!;
      const { reason } = outcome;
      return {
        system: sys.name,
        host: sys.config.host,
        data: [],
        rowCount: 0,
        elapsedMs: 0,
        error: reason instanceof Error ? reason.message : String(reason),
        ...((reason as { details?: Record<string, unknown> } | undefined)
          ?.details?.["basicQueryOnly"] === true
          ? { refused: true }
          : {}),
      };
    });
  } finally {
    await mgr.closeAllSources();
  }
}
