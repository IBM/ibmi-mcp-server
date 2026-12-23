/**
 * @fileoverview The CLI side of basic-query-only mode: the flags that
 * override a system's `basicQueryOnly` for one command, the flags that were
 * removed with read-only mode, and the settings a command's connection gets.
 *
 * Basic-query-only is enforced by the IBM i Mapepire server on the
 * connection: with it, the server refuses everything but SELECT / WITH over
 * tables and views with unqualified built-in functions.
 *
 * @module cli/utils/basic-query-only
 */

import { Command, Option } from "commander";
import { MIGRATION_GUIDE_URL } from "../config/schema.js";
import type { OutputFormat, ResolvedSystem } from "../config/types.js";
import { ErrorCode, ExitCode, UsageError } from "./exit-codes.js";
import { renderError } from "../formatters/output.js";
import { resolveSystem } from "../config/resolver.js";

/**
 * Adds `--basic-query-only` / `--no-basic-query-only`, and the removed
 * `--read-only` / `--no-read-only` (hidden, refused with a message).
 */
export function addBasicQueryOnlyOptions(command: Command): Command {
  return command
    .option(
      "--basic-query-only",
      "Connect in basic-query-only mode: the server allows only queries (default: the system's basicQueryOnly, true)",
    )
    .option(
      "--no-basic-query-only",
      "Connect without basic-query-only mode, to run statements that change data",
    )
    .addOption(new Option("--read-only").hideHelp())
    .addOption(new Option("--no-read-only").hideHelp());
}

/** The error for a removed read-only flag in `opts`, if one was given. */
export function removedReadOnlyFlag(
  opts: Record<string, unknown>,
): UsageError | undefined {
  if (opts["readOnly"] === true) {
    return new UsageError(
      `--read-only was removed in 0.8.0; use --basic-query-only (the default). See ${MIGRATION_GUIDE_URL}`,
    );
  }
  if (opts["readOnly"] === false) {
    return new UsageError(
      `--no-read-only was removed in 0.8.0; use --no-basic-query-only. See ${MIGRATION_GUIDE_URL}`,
    );
  }
  return undefined;
}

/**
 * Refuses a removed read-only flag: renders the error and sets the usage
 * exit code. Returns whether it did.
 */
export function refuseRemovedReadOnlyFlag(
  format: OutputFormat,
  opts: Record<string, unknown>,
): boolean {
  const error = removedReadOnlyFlag(opts);
  if (!error) {
    return false;
  }
  renderError(error, format, undefined, ErrorCode.USAGE_ERROR);
  process.exitCode = ExitCode.USAGE;
  return true;
}

/**
 * The system with `--basic-query-only` / `--no-basic-query-only` applied:
 * the flag, when given, overrides the system's `basicQueryOnly` for this
 * command, in both directions.
 */
export function withBasicQueryOnlyFlag(
  resolved: ResolvedSystem,
  opts: Record<string, unknown>,
): ResolvedSystem {
  const flag = opts["basicQueryOnly"];
  if (typeof flag !== "boolean") {
    return resolved;
  }
  return { ...resolved, config: { ...resolved.config, basicQueryOnly: flag } };
}

/**
 * Adds `--basic-query-only` / `--no-basic-query-only` only (commands that
 * never had the read-only flags).
 */
export function addBasicQueryOnlyFlags(command: Command): Command {
  return command
    .option(
      "--basic-query-only",
      "Connect in basic-query-only mode (default: the system's basicQueryOnly, true)",
    )
    .option("--no-basic-query-only", "Connect without basic-query-only mode");
}

/**
 * Refuses `ibmi validate`, `ibmi describe` or `ibmi related` before anything
 * connects, when the system cannot run them (see
 * {@link fullAccessUnavailable}): renders the error and sets the usage exit
 * code. Returns whether it did. A system that cannot be resolved is left to
 * the connection, which reports it.
 */
export function refuseWithoutFullAccess(
  format: OutputFormat,
  opts: Record<string, unknown>,
  command: string,
): boolean {
  let resolved: ResolvedSystem;
  try {
    resolved = withBasicQueryOnlyFlag(
      resolveSystem(opts["system"] as string | undefined),
      opts,
    );
  } catch {
    return false;
  }
  const error = fullAccessUnavailable(resolved, command);
  if (!error) {
    return false;
  }
  renderError(error, format, undefined, ErrorCode.USAGE_ERROR);
  process.exitCode = ExitCode.USAGE;
  return true;
}

/**
 * The error for `ibmi validate`, `ibmi describe` and `ibmi related` when
 * they cannot run: their fixed statements need a connection without
 * basic-query-only, and the system turns that off.
 */
export function fullAccessUnavailable(
  resolved: ResolvedSystem,
  command: string,
): UsageError | undefined {
  const { basicQueryOnly, builtinFullAccessTools } = resolved.config;
  if (!basicQueryOnly || builtinFullAccessTools) {
    return undefined;
  }
  return new UsageError(
    `ibmi ${command} needs a connection without basic-query-only; set builtinFullAccessTools: true for system '${resolved.name}', or run it with --no-basic-query-only.`,
  );
}
