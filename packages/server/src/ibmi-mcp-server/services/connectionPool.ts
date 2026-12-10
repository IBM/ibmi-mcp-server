/**
 * @fileoverview IBM i connection pool management using mapepire-js
 * This module provides a singleton connection pool for IBM i DB2 database operations.
 * Credentials are provided by the MCP client via environment variables.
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

// Singleton identifier for the IBM i connection pool
const IBM_I_POOL_ID = Symbol("ibmi-singleton-pool");

/**
 * IBM i connection pool manager with lazy initialization
 * Credentials are provided by MCP client via environment variables
 */
export class IBMiConnectionPool extends BaseConnectionPool<
  typeof IBM_I_POOL_ID
> {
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
   * Initialize the connection pool using credentials from config
   * Called automatically on first query if not already initialized
   */
  private static async ensureInitialized(): Promise<void> {
    const instance = this.getInstance();
    const poolState = instance.pools.get(IBM_I_POOL_ID);

    if (poolState && poolState.isInitialized) {
      return;
    }

    const context = requestContextService.createRequestContext({
      operation: "InitializeIBMiConnectionPool",
    });

    try {
      // DB2i_AS_CURRENT: run on this IBM i as the current user. Checked
      // first, because it needs no host, user or credential.
      if (config.db2iAsCurrent) {
        logger.info(
          { ...context, transport: "local" },
          "Initializing IBM i connection pool (local, current user)",
        );
        await instance.initializePool(
          IBM_I_POOL_ID,
          {
            host: "localhost",
            user: "",
            password: "",
            local: true,
            ...(config.db2iJdbcOptions
              ? { jdbcOptions: config.db2iJdbcOptions }
              : {}),
          },
          context,
        );
        logger.info(context, "IBM i connection pool initialized successfully");
        return;
      }

      // An SSH key (DB2i_SSH_KEY) means SSH: a lease on the shared ssh-single
      // session, no daemon needed and DB2i_PASS is not used.
      const ssh = config.db2iSsh;
      if (ssh) {
        logger.info(
          { ...context, host: ssh.host, port: ssh.port, transport: "ssh" },
          "Initializing IBM i connection pool (SSH transport)",
        );
        await instance.initializePool(
          IBM_I_POOL_ID,
          {
            host: ssh.host,
            user: ssh.username,
            password: "",
            ssh,
            ...(config.db2iJdbcOptions
              ? { jdbcOptions: config.db2iJdbcOptions }
              : {}),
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
        ...(config.db2i.jdbcOptions
          ? { jdbcOptions: config.db2i.jdbcOptions }
          : {}),
      };

      // Initialize the pool using base class
      await instance.initializePool(IBM_I_POOL_ID, poolConfig, context);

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

    await this.ensureInitialized();
    const instance = this.getInstance();
    return instance.executeQueryWithPagination(
      IBM_I_POOL_ID,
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
  ): Promise<QueryResult<unknown>> {
    const operationContext =
      context ||
      requestContextService.createRequestContext({
        operation: "ExecuteQuery",
      });

    await this.ensureInitialized();
    const instance = this.getInstance();
    return instance.executeQuery(
      IBM_I_POOL_ID,
      query,
      params,
      operationContext,
      undefined,
      rowsToFetch,
    );
  }

  /**
   * Close the connection pool gracefully
   */
  static async close(): Promise<void> {
    const context = requestContextService.createRequestContext({
      operation: "CloseConnectionPool",
    });

    const instance = this.getInstance();
    const poolState = instance.pools.get(IBM_I_POOL_ID);

    if (poolState && poolState.pool) {
      logger.info(context, "Closing IBM i connection pool");
      await instance.closePool(IBM_I_POOL_ID, context);
      logger.info(context, "IBM i connection pool closed successfully");
    }
  }
}
