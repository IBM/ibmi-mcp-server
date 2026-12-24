/**
 * @fileoverview Central output controller for the IBM i CLI.
 * Handles TTY detection, format routing, and consistent output rendering.
 *
 * Supports two JSON output modes:
 * - **Envelope** (default): `{ok, system, host, command, data, meta}` — full result in one object
 * - **NDJSON** (--stream): One JSON object per row, newline-delimited — for piped workflows
 *
 * @module cli/formatters/output
 */

import { writeFileSync } from "fs";
import { tableFormatter } from "@ibm/ibmi-mcp-server/formatting";
import type { OutputFormat, ResolvedSystem } from "../config/types.js";
import { classifyError, type ErrorCodeValue } from "../utils/exit-codes.js";
import type { MultiSystemResult } from "../utils/multi-connection.js";

/** Module-level output file path set by --output global option. */
let outputFilePath: string | undefined;
let outputBuffer: string[] | undefined;

/**
 * Set the output file path. When set, all output is buffered and written
 * to the file on `finalizeOutput()`.
 */
export function setOutputFile(filePath: string | undefined): void {
  outputFilePath = filePath;
  outputBuffer = filePath ? [] : undefined;
}

/**
 * Finalize file output — write buffered content to file and print confirmation to stderr.
 */
export function finalizeOutput(): void {
  if (outputBuffer && outputFilePath) {
    writeFileSync(outputFilePath, outputBuffer.join(""), "utf-8");
    process.stderr.write(`Output written to ${outputFilePath}\n`);
    outputBuffer = undefined;
    outputFilePath = undefined;
  }
}

/** Write to the current output destination (file buffer or stdout). */
function writeOutput(data: string): void {
  if (outputBuffer) {
    outputBuffer.push(data);
  } else {
    process.stdout.write(data);
  }
}

/** Result metadata for output rendering. */
export interface OutputMeta {
  /** Number of rows returned. */
  rowCount: number;
  /** Whether more rows exist beyond the current result. */
  hasMore?: boolean;
  /**
   * Human-readable hint shown in the table footer when hasMore is true.
   * Overrides the default "(more available — use --limit/--offset)" text
   * so commands that have no --limit/--offset flags can offer relevant
   * guidance (e.g. raising an env var or narrowing the query).
   */
  truncationHint?: string;
  /** Time taken for the query in milliseconds. */
  elapsedMs?: number;
  /** The resolved system used for this command. */
  system?: ResolvedSystem;
  /** The command name (e.g., "schemas", "sql", "tool:system_status"). */
  command?: string;
}

/**
 * Detect the appropriate output format.
 *
 * Priority: --raw → --format → config format → TTY auto-detect (table/json).
 */
export function detectFormat(
  explicitFormat?: OutputFormat,
  raw?: boolean,
  configFormat?: OutputFormat,
): OutputFormat {
  if (raw) return "json";
  if (explicitFormat) return explicitFormat;
  if (configFormat) return configFormat;
  return process.stdout.isTTY ? "table" : "json";
}

/**
 * Render query results to stdout in the specified format.
 */
export function renderOutput(
  data: Record<string, unknown>[],
  format: OutputFormat,
  meta?: OutputMeta,
): void {
  switch (format) {
    case "json":
      renderJson(data, meta);
      break;
    case "csv":
      renderCsv(data);
      break;
    case "markdown":
      renderTable(data, "markdown", meta);
      break;
    case "table":
    default:
      renderTable(data, "grid", meta);
      break;
  }
}

/**
 * Render results as NDJSON (newline-delimited JSON) for streaming.
 * Each row is a separate JSON object on its own line.
 * Agents and tools like `jq` can process rows incrementally.
 */
export function renderNdjson(data: Record<string, unknown>[]): void {
  for (const row of data) {
    writeOutput(JSON.stringify(row) + "\n");
  }
}

/**
 * Render as JSON envelope to stdout.
 */
function renderJson(data: Record<string, unknown>[], meta?: OutputMeta): void {
  const output = {
    ok: true,
    ...(meta?.system
      ? { system: meta.system.name, host: meta.system.config.host }
      : {}),
    ...(meta?.command ? { command: meta.command } : {}),
    data,
    meta: {
      rows: meta?.rowCount ?? data.length,
      hasMore: meta?.hasMore ?? false,
      ...(meta?.elapsedMs !== undefined ? { elapsed_ms: meta.elapsedMs } : {}),
    },
  };
  writeOutput(JSON.stringify(output, null, 2) + "\n");
}

/**
 * Render as CSV to stdout.
 */
function renderCsv(data: Record<string, unknown>[]): void {
  if (data.length === 0) return;

  const headers = Object.keys(data[0]!);

  // Header row
  writeOutput(headers.map(escapeCsvField).join(",") + "\n");

  // Data rows
  for (const row of data) {
    const values = headers.map((h) => {
      const val = row[h];
      if (val === null || val === undefined) return "";
      return typeof val === "object" ? JSON.stringify(val) : String(val);
    });
    writeOutput(values.map(escapeCsvField).join(",") + "\n");
  }
}

function escapeCsvField(field: string): string {
  if (/[",\r\n]/.test(field)) {
    return `"${field.replace(/"/g, '""')}"`;
  }
  return field;
}

/**
 * Render as a formatted table to stdout.
 */
function renderTable(
  data: Record<string, unknown>[],
  style: "grid" | "markdown",
  meta?: OutputMeta,
): void {
  if (data.length === 0) {
    writeOutput("No results.\n");
    return;
  }

  // No column width cap: the formatter's default would cut cells at 50 chars
  const table = tableFormatter.format(data, {
    style,
    headerStyle: "uppercase",
    maxWidth: Infinity,
  });
  writeOutput(table + "\n");

  // Footer with metadata
  const parts: string[] = [];
  if (meta?.system) {
    parts.push(`[${meta.system.name}] ${meta.system.config.host}`);
  }
  if (meta?.rowCount !== undefined) {
    parts.push(`${meta.rowCount} row${meta.rowCount !== 1 ? "s" : ""}`);
  }
  if (meta?.hasMore) {
    parts.push(
      meta.truncationHint ?? "(more available — use --limit/--offset)",
    );
  }
  if (meta?.elapsedMs !== undefined) {
    parts.push(`${(meta.elapsedMs / 1000).toFixed(2)}s`);
  }

  if (parts.length > 0) {
    writeOutput(parts.join(" · ") + "\n");
  }
}

/**
 * Render an error to stderr. In JSON mode, outputs structured error JSON to stdout
 * with an error code for programmatic consumption.
 */
export function renderError(
  error: Error,
  format: OutputFormat,
  system?: ResolvedSystem,
  errorCode?: ErrorCodeValue,
): void {
  if (format === "json") {
    const classified = classifyError(error);
    const output = {
      ok: false,
      ...(system ? { system: system.name } : {}),
      error: {
        code: errorCode ?? classified.errorCode,
        message: error.message,
      },
    };
    writeOutput(JSON.stringify(output, null, 2) + "\n");
  } else {
    process.stderr.write(`Error: ${error.message}\n`);
  }
}

// =============================================================================
// Multi-system output
// =============================================================================

// Reserve one alias across the whole result so a later row cannot overwrite it.
function systemRowFormatter(
  results: MultiSystemResult[],
  key: "SYSTEM" | "_system",
) {
  const columns = new Set<string>();
  for (const result of results) {
    for (const row of result.data) {
      for (const name of Object.keys(row)) columns.add(name);
    }
  }
  const base = key === "SYSTEM" ? "QUERY_SYSTEM" : "_query_system";
  let alias = base;
  for (let n = 2; columns.has(alias); n++) alias = `${base}_${n}`;

  return (system: string, row: Record<string, unknown>) => {
    if (!Object.hasOwn(row, key)) return { [key]: system, ...row };
    const { [key]: value, ...rest } = row;
    return { [key]: system, [alias]: value, ...rest };
  };
}

/**
 * Render results from multiple systems.
 * Prepends a SYSTEM column to every row so results are distinguishable.
 */
export function renderMultiSystemOutput(
  results: MultiSystemResult[],
  format: OutputFormat,
): void {
  const formatRow = systemRowFormatter(results, "SYSTEM");
  const merged: Record<string, unknown>[] = [];
  for (const r of results) {
    if (r.error) {
      merged.push({ SYSTEM: r.system, ERROR: r.error });
    } else {
      for (const row of r.data) {
        merged.push(formatRow(r.system, row));
      }
    }
  }

  if (format === "json") {
    renderMultiSystemJson(results, merged);
    return;
  }

  // CSV and table renderers take their columns from the first row, so give
  // every row the same columns: SYSTEM, the data columns, then ERROR.
  const columns = new Set<string>();
  let hasErrorColumn = false;
  for (const row of merged) {
    for (const key of Object.keys(row)) {
      if (key === "ERROR") hasErrorColumn = true;
      else columns.add(key);
    }
  }
  if (hasErrorColumn) columns.add("ERROR");
  const rows = merged.map((row) => {
    const normalized: Record<string, unknown> = {};
    for (const key of columns) normalized[key] = row[key] ?? null;
    return normalized;
  });

  switch (format) {
    case "csv":
      renderCsv(rows);
      break;
    case "markdown":
      renderTable(rows, "markdown");
      break;
    case "table":
    default:
      renderTable(rows, "grid", {
        rowCount: rows.length,
      });
      renderMultiSystemFooter(results);
      break;
  }
}

/** JSON envelope for multi-system results. */
function renderMultiSystemJson(
  results: MultiSystemResult[],
  merged: Record<string, unknown>[],
): void {
  const totalRows = results.reduce((sum, r) => sum + r.rowCount, 0);
  const output = {
    ok: results.every((r) => !r.error),
    data: merged,
    systems: results.map((r) => ({
      system: r.system,
      host: r.host,
      rows: r.rowCount,
      elapsed_ms: r.elapsedMs,
      ...(r.hasMore ? { hasMore: true } : {}),
      ...(r.error ? { error: r.error } : {}),
    })),
    meta: {
      total_rows: totalRows,
      systems_queried: results.length,
      systems_ok: results.filter((r) => !r.error).length,
      systems_failed: results.filter((r) => r.error).length,
    },
  };
  writeOutput(JSON.stringify(output, null, 2) + "\n");
}

/** Footer for multi-system table output showing per-system stats. */
function renderMultiSystemFooter(results: MultiSystemResult[]): void {
  const parts: string[] = [];
  for (const r of results) {
    if (r.error) {
      parts.push(`[${r.system}] ERROR`);
    } else {
      parts.push(
        `[${r.system}] ${r.rowCount} row${r.rowCount !== 1 ? "s" : ""}${r.hasMore ? " (truncated)" : ""} · ${(r.elapsedMs / 1000).toFixed(2)}s`,
      );
    }
  }
  writeOutput(parts.join("  ") + "\n");
}

/**
 * Render multi-system NDJSON. Each row gets a _system field.
 */
export function renderMultiSystemNdjson(results: MultiSystemResult[]): void {
  const formatRow = systemRowFormatter(results, "_system");
  for (const r of results) {
    if (r.error) {
      writeOutput(
        JSON.stringify({ _system: r.system, _error: r.error }) + "\n",
      );
    } else {
      for (const row of r.data) {
        writeOutput(JSON.stringify(formatRow(r.system, row)) + "\n");
      }
    }
  }
}

/**
 * Render a simple message to stdout (e.g., success confirmation).
 */
export function renderMessage(message: string, format: OutputFormat): void {
  if (format === "json") {
    writeOutput(JSON.stringify({ ok: true, message }) + "\n");
  } else {
    writeOutput(message + "\n");
  }
}
