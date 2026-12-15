/**
 * @fileoverview The one place a tool's SQL leaves from. Every built-in tool
 * and the YAML tool factory call `executeQuery` or
 * `executeQueryWithPagination` here, never a connection pool.
 *
 * - Built-in OAuth mode (`config.oauth.builtin`): the statement runs on the
 *   connection of the caller's own IBM i sign-on, named by the grant in the
 *   auth context. Without one it throws. No pool is looked up, so none is
 *   ever constructed.
 * - Every other mode: a statement without a `source` runs on the `DB2i_*`
 *   service pool; one with a `source` runs on the caller's authenticated pool
 *   when the auth context carries an IBM i token, else on that source's pool.
 *
 * @module src/ibmi-mcp-server/services/queryRouter
 */

import type { BindingValue, QueryResult } from "@ibm/mapepire-js";
import { config } from "@/config/index.js";
// Not the auth barrel: that also loads every authentication strategy.
import { authContext } from "@/mcp-server/transports/auth/lib/authContext.js";
import { JsonRpcErrorCode, McpError } from "@/types-global/errors.js";
import {
  requestContextService,
  type RequestContext,
} from "@/utils/internal/requestContext.js";
import type {
  GrantConnection,
  GrantId,
  GrantQueryExecutor,
  PaginatedQueryResult,
  QueryRouteOptions,
} from "../oauth/contracts.js";
import { SqlSecurityValidator } from "../utils/security/sqlSecurityValidator.js";
import { AuthenticatedPoolManager } from "./authenticatedPoolManager.js";
import {
  basicQueryRefusalError,
  BUILTIN_FULL_ACCESS_SOURCE,
  BUILTIN_SOURCE,
  isBasicQueryRefusal,
  requestsBasicQueryOnly,
} from "./basicQueryOnly.js";
import {
  IBMiConnectionPool,
  type BuiltinPoolOptions,
} from "./connectionPool.js";
import { SourceManager } from "./sourceManager.js";

/** `QueryRouteOptions`, and where the pools of the YAML sources are. */
export interface PoolRouteOptions extends QueryRouteOptions {
  /**
   * The pools `source` names: the YAML tool factory passes the manager it
   * was initialized with. Default: the `SourceManager` singleton.
   */
  sourceManager?: SourceManager;
}

/** The grant manager, in built-in OAuth mode once the transport has started. */
let grantExecutor: GrantQueryExecutor | undefined;

/** Registers the grant manager at startup; `undefined` removes it. */
export function setGrantQueryExecutor(
  executor: GrantQueryExecutor | undefined,
): void {
  grantExecutor = executor;
}

/**
 * Runs the statements that would go to the `DB2i_*` service pool somewhere
 * else. The `ibmi` CLI sets one to send them to the session host process
 * that holds the connection of a system. The MCP server never sets one.
 */
export interface ServiceQueryExecutor {
  executeQuery<T = unknown>(
    query: string,
    params?: BindingValue[],
    context?: RequestContext,
    rowsToFetch?: number,
    options?: BuiltinPoolOptions,
  ): Promise<QueryResult<T>>;
  executeQueryWithPagination(
    query: string,
    params?: BindingValue[],
    context?: RequestContext,
    rowsToFetch?: number,
    options?: BuiltinPoolOptions,
  ): Promise<PaginatedQueryResult>;
}

/**
 * Built-in sign-on: the YAML sources whose `basic-query-only` differs from
 * the signed-on users' primary connections, and so run on their alternate
 * connections. Set by the YAML tool processor each time the tools load.
 */
let alternateSources: ReadonlySet<string> = new Set();

/** Sets the sources that run on the alternate connection of a grant. */
export function setAlternateSources(names: Iterable<string>): void {
  alternateSources = new Set(names);
}

/**
 * Built-in sign-on: which of the caller's connections a statement runs on,
 * as the last argument of a grant call (`undefined` for the primary one).
 * The alternate one serves the sources whose setting differs, and the
 * built-in tools that need a connection without basic-query-only while the
 * primary one is basic-query-only.
 */
function grantConnection({
  source,
  fullAccess,
}: QueryRouteOptions): GrantConnection | undefined {
  if (source !== undefined) {
    return alternateSources.has(source) ? "alternate" : undefined;
  }
  return fullAccess && builtinConnectionIsBasicQueryOnly()
    ? "alternate"
    : undefined;
}

/** Whether a statement without a source goes to a basic-query-only connection. */
function builtinConnectionIsBasicQueryOnly(): boolean {
  return (
    config.basicQueryOnly || requestsBasicQueryOnly(config.db2iJdbcOptions)
  );
}

/**
 * Which built-in pool a statement without a source runs on, as the last
 * argument of a pool call: `undefined` for the built-in pool, so callers
 * that never ask for the full-access pool keep their argument list.
 */
function builtinPool({
  fullAccess,
}: QueryRouteOptions): BuiltinPoolOptions | undefined {
  return fullAccess ? { fullAccess: true } : undefined;
}

/** The service executor, when the `ibmi` CLI has set one. */
let serviceExecutor: ServiceQueryExecutor | undefined;

/** Sets the service executor; `undefined` removes it. */
export function setServiceQueryExecutor(
  executor: ServiceQueryExecutor | undefined,
): void {
  serviceExecutor = executor;
}

/**
 * Built-in OAuth mode: the caller's grant and what runs statements on it.
 *
 * @throws {McpError} `Unauthorized` when the request carries no grant or no
 *   grant manager is registered. There is nothing to fall back to.
 */
function callerGrant(): { executor: GrantQueryExecutor; grantId: GrantId } {
  const grantId = authContext.getStore()?.authInfo.extra?.grantId;
  if (!grantExecutor || typeof grantId !== "string" || grantId === "") {
    throw new McpError(
      JsonRpcErrorCode.Unauthorized,
      "This request has no IBM i sign-on. Sign on and retry.",
    );
  }
  return { executor: grantExecutor, grantId };
}

/**
 * The arguments up to the last one that is set, so that a pool is called
 * with the same argument list its callers passed before this module existed.
 */
function given<T extends unknown[]>(...args: T): T {
  while (args.length > 0 && args[args.length - 1] === undefined) {
    args.pop();
  }
  return args;
}

/**
 * Checks a statement against a tool's security settings before it is routed
 * anywhere: nothing is connected to, and no grant is looked up, for a
 * statement that is refused.
 */
function validate(
  query: string,
  { securityConfig }: QueryRouteOptions,
  context: RequestContext | undefined,
): void {
  if (securityConfig) {
    SqlSecurityValidator.validateQuery(
      query,
      securityConfig,
      context ??
        requestContextService.createRequestContext({
          operation: "ValidateRoutedQuery",
        }),
    );
  }
}

/**
 * The source a refusal names: the YAML source, or the built-in pool.
 */
function refusingSource({ source, fullAccess }: QueryRouteOptions): string {
  if (source !== undefined) {
    return source;
  }
  return fullAccess && config.basicQueryOnly
    ? BUILTIN_FULL_ACCESS_SOURCE
    : BUILTIN_SOURCE;
}

/**
 * Reports a statement mapepire-server's basic-query-only mode refused as one
 * `Forbidden` error, whichever connection it ran on. Other errors are
 * rethrown unchanged.
 */
function translateRefusal(error: unknown, options: QueryRouteOptions): never {
  if (isBasicQueryRefusal(error)) {
    throw basicQueryRefusalError(refusingSource(options));
  }
  throw error;
}

/**
 * Runs a statement and returns its one page of rows.
 *
 * @throws {McpError} `Unauthorized` in built-in OAuth mode when the caller
 *   has no grant or its connection is closed; `ValidationError` when
 *   `securityConfig` refuses the statement; `Forbidden` (with
 *   `details.basicQueryOnly`) when mapepire-server's basic-query-only mode
 *   refuses it; otherwise what the connection reports.
 */
export async function executeQuery<T = unknown>(
  query: string,
  params?: BindingValue[],
  context?: RequestContext,
  options: PoolRouteOptions = {},
): Promise<QueryResult<T>> {
  validate(query, options, context);
  try {
    return await routeQuery<T>(query, params, context, options);
  } catch (error) {
    translateRefusal(error, options);
  }
}

async function routeQuery<T>(
  query: string,
  params: BindingValue[] | undefined,
  context: RequestContext | undefined,
  options: PoolRouteOptions,
): Promise<QueryResult<T>> {
  const { source, securityConfig, rowsToFetch } = options;

  if (config.oauth.builtin) {
    const { executor, grantId } = callerGrant();
    return executor.executeQuery<T>(
      grantId,
      query,
      params,
      context,
      ...given(rowsToFetch, grantConnection(options)),
    );
  }
  if (source === undefined) {
    if (serviceExecutor) {
      return serviceExecutor.executeQuery<T>(
        query,
        params,
        context,
        ...given(rowsToFetch, builtinPool(options)),
      );
    }
    return IBMiConnectionPool.executeQuery(
      query,
      params,
      context,
      ...given(rowsToFetch, builtinPool(options)),
    ) as Promise<QueryResult<T>>;
  }
  const ibmiToken = authContext.getStore()?.authInfo.ibmiToken;
  if (ibmiToken) {
    return AuthenticatedPoolManager.getInstance().executeQuery<T>(
      ibmiToken,
      query,
      params,
      context,
      securityConfig,
      rowsToFetch,
    );
  }
  return (options.sourceManager ?? SourceManager.getInstance()).executeQuery<T>(
    source,
    query,
    params,
    context,
    ...given(securityConfig, rowsToFetch),
  );
}

/**
 * Runs a statement and fetches until it is done or
 * `IBMI_PAGINATION_MAX_ROWS` rows are in hand. `rowsToFetch` is the size of
 * each fetch.
 *
 * @throws {McpError} As `executeQuery`.
 */
export async function executeQueryWithPagination(
  query: string,
  params?: BindingValue[],
  context?: RequestContext,
  options: PoolRouteOptions = {},
): Promise<PaginatedQueryResult> {
  validate(query, options, context);
  try {
    return await routeQueryWithPagination(query, params, context, options);
  } catch (error) {
    translateRefusal(error, options);
  }
}

async function routeQueryWithPagination(
  query: string,
  params: BindingValue[] | undefined,
  context: RequestContext | undefined,
  options: PoolRouteOptions,
): Promise<PaginatedQueryResult> {
  const { source, securityConfig, rowsToFetch } = options;

  if (config.oauth.builtin) {
    const { executor, grantId } = callerGrant();
    return executor.executeQueryWithPagination(
      grantId,
      query,
      params,
      context,
      ...given(rowsToFetch, grantConnection(options)),
    );
  }
  if (source === undefined) {
    if (serviceExecutor) {
      return serviceExecutor.executeQueryWithPagination(
        query,
        params,
        context,
        ...given(rowsToFetch, builtinPool(options)),
      );
    }
    return IBMiConnectionPool.executeQueryWithPagination(
      query,
      params,
      context,
      ...given(rowsToFetch, builtinPool(options)),
    );
  }
  const ibmiToken = authContext.getStore()?.authInfo.ibmiToken;
  if (ibmiToken) {
    return AuthenticatedPoolManager.getInstance().executeQueryWithPagination(
      ibmiToken,
      query,
      params,
      context,
      rowsToFetch,
      securityConfig,
    );
  }
  return (
    options.sourceManager ?? SourceManager.getInstance()
  ).executeQueryWithPagination(
    source,
    query,
    params,
    context,
    rowsToFetch,
    securityConfig,
  );
}
