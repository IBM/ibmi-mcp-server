#!/usr/bin/env node

/**
 * @fileoverview Entry point for the IBM i CLI (`ibmi`).
 * Provides a human-friendly and agent-friendly command-line interface to IBM i systems,
 * reusing the same tool infrastructure as the MCP server.
 * @module cli/index
 */

import { createProgram } from "./program.js";

/**
 * Main entry point.
 */
async function main(): Promise<void> {
  // Removed with read-only mode: refused, so that nobody who relied on it
  // runs without the protection they expected.
  if (process.env.IBMI_EXECUTE_SQL_READONLY !== undefined) {
    process.stderr.write(
      "Error: IBMI_EXECUTE_SQL_READONLY was removed in 0.8.0: use IBMI_BASIC_QUERY_ONLY (default true) instead; read-only enforcement moved from this server to the mapepire-server connection. See https://ibm-d95bab6e.mintlify.app/migration/basic-query-only\n",
    );
    process.exitCode = 2;
    return;
  }

  const program = createProgram();

  try {
    await program.parseAsync(process.argv);
  } catch (err) {
    // Commander handles most errors, but catch anything unexpected
    process.stderr.write(
      `Error: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1; // Top-level catch uses code 1 (general)
  }
}

main();
