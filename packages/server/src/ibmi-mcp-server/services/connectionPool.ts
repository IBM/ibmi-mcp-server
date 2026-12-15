/**
 * @fileoverview IBM i connection pool management using mapepire-js
 * This module provides the built-in connection pools for IBM i DB2 database
 * operations. Credentials are provided by the MCP client via environment
 * variables.
 *
 * There are two built-in pools, with the same credentials:
 * - the built-in pool, basic-query-only unless `IBMI_BASIC_QUERY_ONLY=false`
 *   (then `access=read call` unless `DB2i_JDBC_OPTIONS` sets `access`);
 * - the full-access built-in pool, never basic-query-only
 *   (`access=read call` unless `DB2i_JDBC_OPTIONS` sets `access`), for the
 *   built-in tools that basic-query-only refuses. It is opened on its first
 *   statement only.
 *
 * @module src/services/mapepire/connectionPool
 */

import { BindingValue, QueryResult, QueryMetaData } from "@ibm/mapepire-js";
import { config } from "@/config/index.js";
import { logger } from "@/utils/internal/logger.js";
import { ErrorHandler } from "@/utils/internal/errorHandler.js";
import {
  requestContextService,
  RequestContext,
} from "@/utils/internal/requestContext.js";
import { JsonRpcErrorCode, McpError } from "@/types-global/errors.js";
import {
  BaseConnectionPool,
  PoolConnectionConfig,
} from "./baseConnectionPool.js";
import { mapepireCaPemFromEnv } from "../utils/mapepirePoolTls.js";
import {
  applyBuiltinBasicQueryOnly,
  BUILTIN_FULL_ACCESS_TOOLS_ENV,
} from "./basicQueryOnly.js";

// Identifiers of the two built-in pools
const IBM_I_POOL_ID = Symbol("ibmi-singleton-pool");
const IBM_I_FULL_ACCESS_POOL_ID = Symbol("ibmi-full-access-pool");

type BuiltinPoolId = typeof IBM_I_POOL_ID | typeof IBM_I_FULL_ACCESS_POOL_ID;

/** Which built-in pool a statement runs on. */
export interface BuiltinPoolOptions {
  /**
   * Run on the full-access built-in pool (never basic-query-only) instead of
   * the built-in pool.
   */
  fullAccess?: boolean;
}

/**
 * IBM i connection pool manager with lazy initialization
 * Credentials are provided by MCP client via environment variables
 */
export class IBMiConnectionPool extends BaseConnectionPool<BuiltinPoolId> {
  private static instance: IBMiConnectionPool | undefined;

  /** Size of the Mapepire pool, when set with {@link setPoolSize}. */
  private static poolSize:
    | Pick<PoolConnectionConfig, "startingSize" | "maxSize" | "growWhenBusy">
    | undefined;

  /**
   * Sets the number of jobs of the Mapepire pool, and when it adds one,
   * before its first query. Without it the pool uses the base defaults (2,
   * growing to 10, adding a job once one runs three statements). The ibmi
   * CLI's session host starts with one job and adds one as soon as two
   * commands run at once.
   */
  static setPoolSize(
    size: Pick<
      PoolConnectionConfig,
      "startingSize" | "maxSize" | "growWhenBusy"
    >,
  ): void {
    this.poolSize = size;
  }

  protected override describePool(poolId: BuiltinPoolId): string {
    return poolId === IBM_I_FULL_ACCESS_POOL_ID
      ? "builtin-full-access"
      : "builtin";
  }

  protected override poolOwner(poolId: BuiltinPoolId): string {
    return poolId === IBM_I_FULL_ACCESS_POOL_ID
      ? "the full-access built-in pool"
      : "the built-in pool";
  }

  protected override basicQueryOnlyEnforcedRemedy(
    poolId: BuiltinPoolId,
  ): string {
    return poolId === IBM_I_FULL_ACCESS_POOL_ID
      ? `Turn ${BUILTIN_FULL_ACCESS_TOOLS_ENV} off: the tools it runs need a connection without basic-query-only.`
      : "Set IBMI_BASIC_QUERY_ONLY=true.";
  }

  /**
   * The JDBC options of a built-in pool: `DB2i_JDBC_OPTIONS`, with
   * `access=read only` when it is basic-query-only, else `access=read call`
   * unless `access` is set.
   */
  private static builtinJdbcOptions(
    poolId: BuiltinPoolId,
  ): Pick<PoolConnectionConfig, "jdbcOptions"> {
    const fullAccess = poolId === IBM_I_FULL_ACCESS_POOL_ID;
    const jdbcOptions = applyBuiltinBasicQueryOnly(
      config.db2iJdbcOptions,
      fullAccess ? false : config.basicQueryOnly,
      fullAccess
        ? "the full-access built-in pool (DB2i_JDBC_OPTIONS)"
        : "the built-in pool (DB2i_JDBC_OPTIONS)",
    );
    return jdbcOptions ? { jdbcOptions } : {};
  }

  private static poolIdFor(options?: BuiltinPoolOptions): BuiltinPoolId {
    // With basic-query-only off, the built-in pool already runs what the
    // full-access pool would: one pool is enough.
    return options?.fullAccess && config.basicQueryOnly
      ? IBM_I_FULL_ACCESS_POOL_ID
      : IBM_I_POOL_ID;
  }

  /**
   * Get the singleton instance
   */
  private static getInstance(): IBMiConnectionPool {
    if (!this.instance) {
      this.instance = new IBMiConnectionPool();
    }
    return this.instance;
  }

  /**
   * Initialize a built-in pool using credentials from config
   * Called automatically on its first query if not already initialized
   */
  private static async ensureInitialized(poolId: BuiltinPoolId): Promise<void> {
    const instance = this.getInstance();
    const poolState = instance.pools.get(poolId);

    if (poolState && poolState.isInitialized) {
      return;
    }

    const label = instance.describePool(poolId);
    const context = requestContextService.createRequestContext({
      operation: "InitializeIBMiConnectionPool",
      pool: label,
    });

    try {
      // An SSH key (DB2i_SSH_KEY) means SSH: a lease on the shared ssh-single
      // session, no daemon needed and DB2i_PASS is not used.
      const ssh = config.db2iSsh;
      if (ssh) {
        logger.info(
          { ...context, host: ssh.host, port: ssh.port, transport: "ssh" },
          "Initializing IBM i connection pool (SSH transport)",
        );
        await instance.initializePool(
          poolId,
          {
            host: ssh.host,
            user: ssh.username,
            password: "",
            ssh,
            ...this.builtinJdbcOptions(poolId),
          },
          context,
        );
        logger.info(context, "IBM i connection pool initialized successfully");
        return;
      }

      // Check if Db2i configuration is available
      if (!config.db2i) {
        throw new McpError(
          JsonRpcErrorCode.ConfigurationError,
          "Db2i configuration not found. Please ensure DB2i_HOST and DB2i_USER are set, with DB2i_PASS (Mapepire daemon) or DB2i_SSH_KEY (SSH).",
          { configSection: "db2i" },
        );
      }

      const { host, port, user, password, ignoreUnauthorized } = config.db2i;
      const ca = mapepireCaPemFromEnv();

      logger.info(
        {
          ...context,
          host,
          port,
          user: user.substring(0, 3) + "***", // Mask username for security
          ignoreUnauthorized,
          hasCustomCa: Boolean(ca),
        },
        "Initializing IBM i connection pool",
      );

      if (ignoreUnauthorized) {
        logger.warning(
          context,
          "DB2i_IGNORE_UNAUTHORIZED disables Mapepire TLS verification: " +
            "credentials and SQL may be sent to an unverified peer. Set " +
            "DB2i_SERVER_CERT_FILE or DB2i_CA_FILE to verify, or use a " +
            "certificate Node.js trusts.",
        );
      }

      // Convert config to pool connection config
      const poolConfig: PoolConnectionConfig = {
        host,
        port,
        user,
        password,
        ignoreUnauthorized,
        ...(ca ? { ca } : {}),
        ...this.poolSize,
        ...this.builtinJdbcOptions(poolId),
      };

      // Initialize the pool using base class
      await instance.initializePool(poolId, poolConfig, context);

      logger.info(context, "IBM i connection pool initialized successfully");
    } catch (error) {
      const handledError = ErrorHandler.handleError(error, {
        operation: "InitializeIBMiConnectionPool",
        context,
        errorCode: JsonRpcErrorCode.InitializationFailed,
        critical: true,
      });

      throw handledError;
    }
  }

  /**
   * Execute a SQL query with automatic pagination to fetch all results
   * Uses the query/execute/fetchMore pattern for large result sets
   */
  static async executeQueryWithPagination(
    query: string,
    params?: BindingValue[],
    context?: RequestContext,
    fetchSize?: number,
    options?: BuiltinPoolOptions,
  ): Promise<{
    data: unknown[];
    success: boolean;
    sql_rc?: unknown;
    execution_time?: number;
    metadata?: QueryMetaData;
    truncated: boolean;
  }> {
    const operationContext =
      context ||
      requestContextService.createRequestContext({
        operation: "ExecuteQueryWithPagination",
      });

    const poolId = this.poolIdFor(options);
    await this.ensureInitialized(poolId);
    const instance = this.getInstance();
    return instance.executeQueryWithPagination(
      poolId,
      query,
      params,
      operationContext,
      fetchSize,
    );
  }

  /**
   * Execute a SQL query against the IBM i database
   * Automatically initializes the pool if not already done
   */
  static async executeQuery(
    query: string,
    params?: BindingValue[],
    context?: RequestContext,
    rowsToFetch?: number,
    options?: BuiltinPoolOptions,
  ): Promise<QueryResult<unknown>> {
    const operationContext =
      context ||
      requestContextService.createRequestContext({
        operation: "ExecuteQuery",
      });

    const poolId = this.poolIdFor(options);
    await this.ensureInitialized(poolId);
    const instance = this.getInstance();
    return instance.executeQuery(
      poolId,
      query,
      params,
      operationContext,
      undefined,
      rowsToFetch,
    );
  }

  /**
   * Close the built-in pools gracefully
   */
  static async close(): Promise<void> {
    const context = requestContextService.createRequestContext({
      operation: "CloseConnectionPool",
    });

    const instance = this.getInstance();
    const poolIds: BuiltinPoolId[] = [IBM_I_POOL_ID, IBM_I_FULL_ACCESS_POOL_ID];
    for (const poolId of poolIds) {
      const poolState = instance.pools.get(poolId);
      if (poolState && poolState.pool) {
        logger.info(
          context,
          `Closing IBM i connection pool: ${instance.describePool(poolId)}`,
        );
        await instance.closePool(poolId, context);
        logger.info(context, "IBM i connection pool closed successfully");
      }
    }
  }
}
