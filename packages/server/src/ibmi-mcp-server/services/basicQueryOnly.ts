/**
 * @fileoverview Basic-query-only mode: the settings, the JDBC `access`
 * property that turns it on, the mapepire-server version it needs, and how a
 * refusal is recognized.
 *
 * mapepire-server (2.6.0 and later) puts a connection that sends the JDBC
 * property `access=read only` in basic-query-only mode. It then checks every
 * statement itself and refuses anything other than a `SELECT` / `WITH` over
 * tables and views with unqualified built-in functions. This server does not
 * check statements for that: it only decides which connections ask for the
 * mode. The functions here are the only code that reads or writes `access`.
 *
 * @module src/ibmi-mcp-server/services/basicQueryOnly
 */

import type { JDBCOptions } from "@ibm/mapepire-js";
import { JsonRpcErrorCode, McpError } from "@/types-global/errors.js";

/** Server-wide setting. On unless set to `false` or `0`. */
export const BASIC_QUERY_ONLY_ENV = "IBMI_BASIC_QUERY_ONLY";

/**
 * Runs the built-in tools that basic-query-only refuses on a second built-in
 * pool without it. Off unless set to `true` or `1`.
 */
export const BUILTIN_FULL_ACCESS_TOOLS_ENV = "IBMI_BUILTIN_FULL_ACCESS_TOOLS";

/** Per-source YAML key; a source without it follows the server-wide value. */
export const BASIC_QUERY_ONLY_SOURCE_KEY = "basic-query-only";

/** First mapepire-server release that maps `access=read only` to basic-query-only. */
export const MIN_MAPEPIRE_BQO_VERSION = "2.6.0";

/** The release that replaced read-only mode with basic-query-only mode. */
export const BASIC_QUERY_ONLY_RELEASE = "0.8.0";

/** Migration guide named by the errors for removed settings and conflicts. */
export const MIGRATION_GUIDE_URL =
  "https://ibm-d95bab6e.mintlify.app/migration/basic-query-only";

/** The page that explains basic-query-only mode. */
export const BASIC_QUERY_ONLY_DOCS_URL =
  "https://ibm-d95bab6e.mintlify.app/server-config/basic-query-only";

/** JDBC property that selects the driver's access mode. */
export const ACCESS = "access";
/** The `access` value that turns on basic-query-only mode. */
export const ACCESS_READ_ONLY = "read only";
/**
 * The `access` default of a built-in pool that is not basic-query-only: the
 * driver allows `SELECT` and `CALL` and refuses DML and DDL sent directly. It
 * does not limit what a called procedure does.
 */
export const ACCESS_READ_CALL = "read call";
/** The `access` value that allows every statement. */
export const ACCESS_ALL = "all";

/** Source name used in errors and logs for the full-access built-in pool. */
export const BUILTIN_FULL_ACCESS_SOURCE = "builtin-full-access";

/** Source name used in errors and logs for the built-in pool. */
export const BUILTIN_SOURCE = "builtin";

type Env = Record<string, string | undefined>;

/**
 * `IBMI_BASIC_QUERY_ONLY`, failing closed: unset or blank means on, and only
 * `false` or `0` (any case, any spacing) turn it off. A typo never removes the
 * protection.
 */
export function resolveServerBasicQueryOnly(env: Env = process.env): boolean {
  const value = env[BASIC_QUERY_ONLY_ENV]?.trim().toLowerCase();
  if (!value) {
    return true;
  }
  return !(value === "false" || value === "0");
}

/**
 * `IBMI_BUILTIN_FULL_ACCESS_TOOLS`, failing closed the other way: only `true`
 * or `1` (any case, any spacing) turn it on.
 */
export function resolveBuiltinFullAccessTools(env: Env = process.env): boolean {
  const value = env[BUILTIN_FULL_ACCESS_TOOLS_ENV]?.trim().toLowerCase();
  return value === "true" || value === "1";
}

/** The key of `access` in `options`, matched the way mapepire-server matches it. */
function accessKey(options: Record<string, unknown>): string | undefined {
  return Object.keys(options).find(
    (key) => key.trim().toLowerCase() === ACCESS,
  );
}

function normalizedAccess(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toLowerCase();
}

/** `options` without an empty `access`, which counts as unset. */
function withoutEmptyAccess(
  options: JDBCOptions | undefined,
): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...(options ?? {}) };
  const key = accessKey(copy);
  if (key !== undefined && normalizedAccess(copy[key]) === "") {
    delete copy[key];
  }
  return copy;
}

function asOptions(options: Record<string, unknown>): JDBCOptions | undefined {
  return Object.keys(options).length > 0 ? (options as JDBCOptions) : undefined;
}

/**
 * `options` without `access`. `DB2i_JDBC_OPTIONS` is merged into every YAML
 * source, but its `access` belongs to the built-in pools: a source's access
 * comes from its own `basic-query-only` and `jdbc-options` only. Otherwise
 * `access=all` (to let execute_sql write) would reach every source, and a
 * source with `basic-query-only: true` could not load beside it.
 */
export function withoutAccess(
  options: JDBCOptions | undefined,
): JDBCOptions | undefined {
  if (!options) {
    return undefined;
  }
  const copy: Record<string, unknown> = { ...options };
  const key = accessKey(copy);
  if (key !== undefined) {
    delete copy[key];
  }
  return asOptions(copy);
}

/**
 * Whether `options` send `access=read only`, which makes mapepire-server keep
 * the connection basic-query-only whatever this server's settings say.
 */
export function requestsBasicQueryOnly(
  options: JDBCOptions | undefined,
): boolean {
  if (!options) {
    return false;
  }
  const record = options as Record<string, unknown>;
  const key = accessKey(record);
  return (
    key !== undefined && normalizedAccess(record[key]) === ACCESS_READ_ONLY
  );
}

/**
 * Whether the built-in connection is basic-query-only: `IBMI_BASIC_QUERY_ONLY`
 * is on, or `DB2i_JDBC_OPTIONS` sends `access=read only` anyway (which makes
 * mapepire-server keep it basic-query-only whatever the setting says). The one
 * answer every part of the server uses.
 *
 * @param jdbcOptions - The parsed `DB2i_JDBC_OPTIONS`
 */
export function builtinConnectionIsBasicQueryOnly(
  jdbcOptions: JDBCOptions | undefined,
  env: Env = process.env,
): boolean {
  return (
    resolveServerBasicQueryOnly(env) || requestsBasicQueryOnly(jdbcOptions)
  );
}

/**
 * The JDBC options of the alternate connection of a built-in sign-on: the
 * opposite of what the primary connection is ({@link builtinConnectionIsBasicQueryOnly}).
 * Without basic-query-only it gets no `access` of its own (the signed-on user's
 * authority).
 *
 * @param jdbcOptions - The parsed `DB2i_JDBC_OPTIONS`
 * @throws {McpError} `ConfigurationError` when the options make that
 *   impossible: `access=read only` would keep the alternate basic-query-only,
 *   and another `access` conflicts with a basic-query-only alternate.
 */
export function alternateBuiltinJdbcOptions(
  jdbcOptions: JDBCOptions | undefined,
  env: Env = process.env,
): JDBCOptions {
  const basicQueryOnly = !builtinConnectionIsBasicQueryOnly(jdbcOptions, env);
  const options =
    applyBasicQueryOnly(
      jdbcOptions,
      basicQueryOnly,
      "the alternate sign-on connections (DB2i_JDBC_OPTIONS)",
    ) ?? {};
  if (!basicQueryOnly && requestsBasicQueryOnly(options)) {
    throw new McpError(
      JsonRpcErrorCode.ConfigurationError,
      `DB2i_JDBC_OPTIONS sets access=${ACCESS_READ_ONLY}, which keeps the alternate sign-on connection basic-query-only, but it must run without basic-query-only. Remove access from DB2i_JDBC_OPTIONS. See ${MIGRATION_GUIDE_URL}`,
    );
  }
  return options as JDBCOptions;
}

/**
 * The JDBC options of a pool, with `access=read only` added when it is
 * basic-query-only.
 *
 * @param options - Merged JDBC options (YAML `jdbc-options` and `DB2i_JDBC_OPTIONS`)
 * @param basicQueryOnly - Whether the pool must be basic-query-only
 * @param owner - Where the options come from, for the error, e.g.
 *   `source 'ibmi-system' (YAML jdbc-options)`
 * @returns The options to send, or `undefined` when there are none
 * @throws {McpError} `ConfigurationError` when the pool is basic-query-only
 *   and `access` is set to anything other than `read only`
 */
export function applyBasicQueryOnly(
  options: JDBCOptions | undefined,
  basicQueryOnly: boolean,
  owner: string,
): JDBCOptions | undefined {
  const resolved = withoutEmptyAccess(options);
  if (!basicQueryOnly) {
    return asOptions(resolved);
  }
  const key = accessKey(resolved);
  if (key === undefined) {
    resolved[ACCESS] = ACCESS_READ_ONLY;
    return asOptions(resolved);
  }
  if (normalizedAccess(resolved[key]) !== ACCESS_READ_ONLY) {
    throw new McpError(
      JsonRpcErrorCode.ConfigurationError,
      `Conflicting JDBC option ${key}=${String(resolved[key])} for ${owner}: basic-query-only mode sends access=${ACCESS_READ_ONLY}. Remove access from those JDBC options, or turn basic-query-only off for this pool (${BASIC_QUERY_ONLY_SOURCE_KEY}: false on the YAML source, or ${BASIC_QUERY_ONLY_ENV}=false server-wide). See ${MIGRATION_GUIDE_URL}`,
    );
  }
  return asOptions(resolved);
}

/**
 * {@link applyBasicQueryOnly} for a built-in pool. When it is not
 * basic-query-only and the options set no `access`, it gets
 * `access=read call`, so `execute_sql` cannot write unless `access` is set
 * explicitly (for example `access=all`).
 *
 * @throws {McpError} As {@link applyBasicQueryOnly}
 */
export function applyBuiltinBasicQueryOnly(
  options: JDBCOptions | undefined,
  basicQueryOnly: boolean,
  owner: string,
): JDBCOptions | undefined {
  const resolved = applyBasicQueryOnly(options, basicQueryOnly, owner);
  if (basicQueryOnly) {
    return resolved;
  }
  const record: Record<string, unknown> = { ...(resolved ?? {}) };
  if (accessKey(record) === undefined) {
    record[ACCESS] = ACCESS_READ_CALL;
  }
  return asOptions(record);
}

/**
 * Environment variables removed in {@link BASIC_QUERY_ONLY_RELEASE}, with
 * what replaces them. Setting one, to any value, stops the server, so an
 * operator who relied on it is never silently left without protection.
 */
const REMOVED_ENV: Readonly<Record<string, string>> = {
  IBMI_EXECUTE_SQL_READONLY: `use ${BASIC_QUERY_ONLY_ENV} (default true) instead; read-only enforcement moved from this server to the mapepire-server connection`,
};

/**
 * The startup error for a removed read-only setting, or `undefined` when none
 * is set.
 */
export function removedSettingProblem(
  env: Env = process.env,
): string | undefined {
  for (const [name, replacement] of Object.entries(REMOVED_ENV)) {
    if (env[name] !== undefined) {
      return `${name} was removed in ${BASIC_QUERY_ONLY_RELEASE}: ${replacement}. See ${MIGRATION_GUIDE_URL}`;
    }
  }
  return undefined;
}

/**
 * The load errors for YAML tool settings removed in
 * {@link BASIC_QUERY_ONLY_RELEASE}, read from the YAML document before it is
 * validated (so they are reported instead of an "unrecognized key"). A tool
 * that set `security.readOnly`, to any value, stops the file from loading.
 *
 * @param document - The parsed YAML document
 */
export function removedToolSettingProblems(document: unknown): string[] {
  const tools = (document as { tools?: unknown } | null)?.tools;
  if (!tools || typeof tools !== "object") {
    return [];
  }
  const problems: string[] = [];
  for (const [name, tool] of Object.entries(tools as Record<string, unknown>)) {
    const security = (tool as { security?: unknown } | null)?.security;
    if (
      security &&
      typeof security === "object" &&
      Object.prototype.hasOwnProperty.call(security, "readOnly")
    ) {
      const source = (tool as { source?: unknown }).source;
      const sourceName = typeof source === "string" ? source : "<source>";
      problems.push(
        `tools.${name}.security.readOnly was removed in ${BASIC_QUERY_ONLY_RELEASE}: basic-query-only is now set on the source (sources.${sourceName}.${BASIC_QUERY_ONLY_SOURCE_KEY}, default true). See ${MIGRATION_GUIDE_URL}`,
      );
    }
  }
  return problems;
}

/**
 * The startup error for a `DB2i_JDBC_OPTIONS` that `IBMI_BUILTIN_FULL_ACCESS_TOOLS`
 * cannot work with, or `undefined`. The full-access built-in pool exists to
 * run without basic-query-only; `access=read only` would make it
 * basic-query-only again and every call on it would be refused, whatever
 * `IBMI_BASIC_QUERY_ONLY` says.
 */
export function builtinFullAccessProblem(
  jdbcOptions: JDBCOptions | undefined,
  env: Env = process.env,
): string | undefined {
  if (
    !resolveBuiltinFullAccessTools(env) ||
    !requestsBasicQueryOnly(jdbcOptions)
  ) {
    return undefined;
  }
  return `${BUILTIN_FULL_ACCESS_TOOLS_ENV}=true runs validate_query, describe_sql_object and get_related_objects on a connection without basic-query-only, but DB2i_JDBC_OPTIONS sets access=${ACCESS_READ_ONLY}. Remove access from DB2i_JDBC_OPTIONS, or turn ${BUILTIN_FULL_ACCESS_TOOLS_ENV} off.`;
}

/**
 * What stops the server from starting, for the basic-query-only settings:
 * a removed setting, a `DB2i_JDBC_OPTIONS` `access` that conflicts with
 * `IBMI_BASIC_QUERY_ONLY`, or one that `IBMI_BUILTIN_FULL_ACCESS_TOOLS`
 * cannot work with. `undefined` when there is nothing.
 *
 * @param jdbcOptions - The parsed `DB2i_JDBC_OPTIONS`
 */
export function basicQueryOnlyStartupProblem(
  jdbcOptions: JDBCOptions | undefined,
  env: Env = process.env,
): string | undefined {
  const removed = removedSettingProblem(env);
  if (removed) {
    return removed;
  }
  try {
    applyBuiltinBasicQueryOnly(
      jdbcOptions,
      resolveServerBasicQueryOnly(env),
      "the built-in pool (DB2i_JDBC_OPTIONS)",
    );
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return builtinFullAccessProblem(jdbcOptions, env);
}

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

/** Text mapepire-server sends when basic-query-only mode refuses a request. */
const REFUSAL_TEXT = "only basic queries are allowed";

/**
 * SQLSTATE and vendor code mapepire-server sends with a refusal. mapepire-js
 * and the sign-on client report a failed statement as
 * `"<message>, <sqlstate>, <code>"`. SQLSTATE 42505 alone is not enough: Db2
 * also uses it for connection authorization failures.
 */
const REFUSAL_STATE_AND_CODE = /,\s*42505\s*,\s*-99999\s*$/;

/** SQLSTATE reported in a refusal's details. */
export const BASIC_QUERY_REFUSAL_SQLSTATE = "42505";

/** The text of the error a tool call gets for a refused statement. */
export const BASIC_QUERY_REFUSAL_MESSAGE =
  "Statement refused by mapepire-server basic-query-only mode. Only basic queries are allowed: SELECT or WITH over tables and views, with unqualified built-in functions.";

function messagesOf(error: unknown): string[] {
  const messages: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && !seen.has(current)) {
    seen.add(current);
    if (current instanceof Error) {
      messages.push(current.message);
      if (current instanceof McpError) {
        const original = current.details?.["originalMessage"];
        if (typeof original === "string") {
          messages.push(original);
        }
      }
      current = (current as { cause?: unknown }).cause;
    } else if (typeof current === "string") {
      messages.push(current);
      current = undefined;
    } else {
      current = undefined;
    }
  }
  return messages;
}

/**
 * Whether mapepire-server's basic-query-only mode refused the request: a
 * statement that is not a basic query.
 *
 * mapepire-server never refuses a connection for not asking for the mode.
 * When the IBM i enforces it (`--bqo`, or an `allowbasiconly` rule), a
 * connection that did not ask is made basic-query-only, and its statements
 * are refused one by one.
 *
 * A refusal is a normal answer from a healthy connection. It must not evict a
 * pool, start a cool-down, or count as a rejected sign-on.
 */
export function isBasicQueryRefusal(error: unknown): boolean {
  if (error instanceof McpError && error.details?.["basicQueryOnly"] === true) {
    return true;
  }
  return messagesOf(error).some(
    (message) =>
      message.toLowerCase().includes(REFUSAL_TEXT) ||
      REFUSAL_STATE_AND_CODE.test(message),
  );
}

/**
 * The error a tool call gets for a refused statement. Neither the submitted
 * SQL nor mapepire-server's text is included.
 *
 * @param source - The YAML source whose connection refused it, or
 *   {@link BUILTIN_SOURCE} / {@link BUILTIN_FULL_ACCESS_SOURCE}
 */
export function basicQueryRefusalError(source: string): McpError {
  return new McpError(JsonRpcErrorCode.Forbidden, BASIC_QUERY_REFUSAL_MESSAGE, {
    category: "security",
    violation: "BASIC_QUERY_ONLY",
    basicQueryOnly: true,
    sqlState: BASIC_QUERY_REFUSAL_SQLSTATE,
    source,
  });
}

// ---------------------------------------------------------------------------
// mapepire-server version
// ---------------------------------------------------------------------------

/** How long reading the server version may take. */
export const VERSION_READ_TIMEOUT_MS = 15_000;

const VERSION_PATTERN = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/;

/**
 * Parses `2.6.0`, `v2.6.0`, `2.6` or `2.6.0-SNAPSHOT` into
 * `[major, minor, patch]`; `undefined` when the text does not start with a
 * version.
 */
export function parseMapepireVersion(
  version: string | undefined | null,
): [number, number, number] | undefined {
  if (typeof version !== "string") {
    return undefined;
  }
  const match = VERSION_PATTERN.exec(version.trim());
  if (!match) {
    return undefined;
  }
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
}

/** Whether `version` is {@link MIN_MAPEPIRE_BQO_VERSION} or later; unparseable is `false`. */
export function meetsMinimumMapepireVersion(
  version: string | undefined | null,
): boolean {
  const parts = parseMapepireVersion(version);
  const minimum = parseMapepireVersion(MIN_MAPEPIRE_BQO_VERSION)!;
  if (!parts) {
    return false;
  }
  for (let i = 0; i < 3; i++) {
    if (parts[i] !== minimum[i]) {
      return parts[i]! > minimum[i]!;
    }
  }
  return true;
}

/** Thrown when a basic-query-only connection's server cannot enforce the mode. */
export class MapepireVersionError extends McpError {
  constructor(message: string) {
    super(JsonRpcErrorCode.InitializationFailed, message, {
      mapepireVersionCheck: true,
    });
    this.name = "MapepireVersionError";
    // McpError resets the prototype to its own; restore this class's.
    Object.setPrototypeOf(this, MapepireVersionError.prototype);
  }
}

/** The outcome of {@link MapepireVersionGate.require}. */
export interface VersionCheckOutcome {
  /** The version the server reported; `undefined` when a cached check passed. */
  version?: string;
  /** Whether an earlier successful check for this `host:port` was reused. */
  cached: boolean;
}

/**
 * Enforces {@link MIN_MAPEPIRE_BQO_VERSION} on basic-query-only connections.
 *
 * An older mapepire-server accepts `access=read only` but applies only
 * driver-level read-only, without the statement checks, so a
 * basic-query-only connection to it fails closed. Only a successful check is
 * remembered (per `host:port`): a rebuilt pool does not check a good server
 * again, and an upgraded server is picked up without a restart.
 */
export class MapepireVersionGate {
  private readonly verified = new Set<string>();

  /**
   * @param target - `host:port` of the Mapepire server
   * @param owner - Which pool, for messages, e.g. `source 'ibmi-system'`
   * @param readVersion - Reads the version from the open connection
   * @throws {MapepireVersionError} When the version is older than the minimum,
   *   or cannot be read
   */
  async require(
    target: string,
    owner: string,
    readVersion: () => Promise<string | undefined>,
  ): Promise<VersionCheckOutcome> {
    if (this.verified.has(target)) {
      return { cached: true };
    }
    let version: string | undefined;
    try {
      version = await withTimeout(readVersion(), VERSION_READ_TIMEOUT_MS);
    } catch (error) {
      const kind = error instanceof Error && error.name ? error.name : "Error";
      throw new MapepireVersionError(
        `Could not read the mapepire-server version for ${owner} (${kind}); basic-query-only needs ${MIN_MAPEPIRE_BQO_VERSION} or later, so the connection was not used. See ${MIGRATION_GUIDE_URL}`,
      );
    }
    if (!meetsMinimumMapepireVersion(version)) {
      throw new MapepireVersionError(
        `mapepire-server ${version?.trim() || "(unknown)"} < required ${MIN_MAPEPIRE_BQO_VERSION} for basic-query-only (${owner}). Upgrade mapepire-server on the IBM i, or turn basic-query-only off for this pool (${BASIC_QUERY_ONLY_SOURCE_KEY}: false on the YAML source, or ${BASIC_QUERY_ONLY_ENV}=false). See ${MIGRATION_GUIDE_URL}`,
      );
    }
    this.verified.add(target);
    return { version: version!.trim(), cached: false };
  }

  /** Forgets every successful check. For tests. */
  reset(): void {
    this.verified.clear();
  }
}

/** The process-wide version gate. */
export const mapepireVersionGate = new MapepireVersionGate();

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error("Timed out reading the mapepire-server version");
      error.name = "TimeoutError";
      reject(error);
    }, ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
