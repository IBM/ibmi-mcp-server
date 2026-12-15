/**
 * @fileoverview Multi-source connection manager for YAML-based tools
 * Manages multiple named IBM i connection pools based on YAML source configurations
 *
 * @module src/services/yaml-sources/sourceManager
 */

import { BindingValue, QueryResult } from "@ibm/mapepire-js";
import type { JDBCOptions } from "@ibm/mapepire-js";
import { config } from "@/config/index.js";
import {
  SourceConfig,
  SqlToolSecurityConfig,
  DEFAULT_MAPEPIRE_PORT,
} from "@/ibmi-mcp-server/schemas/index.js";
import { ErrorHandler, logger } from "@/utils/internal/index.js";
import {
  requestContextService,
  RequestContext,
} from "@/utils/internal/requestContext.js";
import { JsonRpcErrorCode, McpError } from "@/types-global/errors.js";
import { sshCredentialsEqual } from "./sshSession.js";
import {
  BaseConnectionPool,
  PoolConnectionConfig,
  PoolHealthStatus,
} from "./baseConnectionPool.js";
import { mapepireCaPem } from "../utils/mapepirePoolTls.js";
import {
  applyBasicQueryOnly,
  withoutAccess,
  BASIC_QUERY_ONLY_ENV,
  BASIC_QUERY_ONLY_SOURCE_KEY,
  requestsBasicQueryOnly,
} from "./basicQueryOnly.js";

/**
 * Multi-source connection manager
 * Manages multiple named IBM i connection pools for YAML-based tools
 */
export class SourceManager extends BaseConnectionPool<string> {
  private static instance: SourceManager | undefined;
  private sourceConfigs: Map<string, SourceConfig> = new Map();

  /**
   * Whether a source asks for basic-query-only mode: its own
   * `basic-query-only`, else `IBMI_BASIC_QUERY_ONLY`.
   */
  static isBasicQueryOnly(sourceConfig: SourceConfig): boolean {
    return sourceConfig[BASIC_QUERY_ONLY_SOURCE_KEY] ?? config.basicQueryOnly;
  }

  /**
   * Whether a source's connections end up basic-query-only: it asks for the
   * mode, or its JDBC options (YAML `jdbc-options`, then `DB2i_JDBC_OPTIONS`)
   * send `access=read only` anyway.
   */
  static sendsBasicQueryOnly(sourceConfig: SourceConfig): boolean {
    return (
      SourceManager.isBasicQueryOnly(sourceConfig) ||
      requestsBasicQueryOnly(
        sourceConfig["jdbc-options"] as JDBCOptions | undefined,
      )
    );
  }

  protected override poolOwner(sourceName: string): string {
    return `source '${sourceName}'`;
  }

  protected override basicQueryOnlyEnforcedRemedy(sourceName: string): string {
    return `Set ${BASIC_QUERY_ONLY_SOURCE_KEY}: true on source '${sourceName}', or remove ${BASIC_QUERY_ONLY_SOURCE_KEY}: false so it follows ${BASIC_QUERY_ONLY_ENV} (default true).`;
  }

  /**
   * Get the singleton instance of the SourceManager
   */
  static getInstance(): SourceManager {
    if (!SourceManager.instance) {
      SourceManager.instance = new SourceManager();
    }
    return SourceManager.instance;
  }

  /**
   * Compare effective pool connection settings for YAML auto-reload reuse.
   * Returns true when an existing live pool can be kept.
   */
  private static poolConfigsEqual(
    a: PoolConnectionConfig,
    b: PoolConnectionConfig,
  ): boolean {
    if (
      a.host !== b.host ||
      a.user !== b.user ||
      a.password !== b.password ||
      (a.port ?? DEFAULT_MAPEPIRE_PORT) !== (b.port ?? DEFAULT_MAPEPIRE_PORT) ||
      (a.ignoreUnauthorized ?? false) !== (b.ignoreUnauthorized ?? false) ||
      (a.ca ?? "") !== (b.ca ?? "") ||
      !sshCredentialsEqual(a.ssh, b.ssh)
    ) {
      return false;
    }

    // JDBCOptions is a flat key/value bag; JSON equality is sufficient.
    return (
      JSON.stringify(a.jdbcOptions ?? null) ===
      JSON.stringify(b.jdbcOptions ?? null)
    );
  }

  /**
   * Register a new source configuration.
   * On re-registration (YAML auto-reload), keeps the existing pool when
   * connection settings are unchanged; otherwise closes the old pool first
   * so Mapepire jobs are not leaked.
   * @param sourceName - Name of the source
   * @param sourceConfig - Source configuration from YAML
   * @param context - Request context for logging
   */
  async registerSource(
    sourceName: string,
    sourceConfig: SourceConfig,
    context?: RequestContext,
  ): Promise<void> {
    const operationContext =
      context ||
      requestContextService.createRequestContext({
        operation: "RegisterSource",
        sourceName,
      });

    return ErrorHandler.tryCatch(
      async () => {
        logger.info(
          {
            ...operationContext,
            host: sourceConfig.host,
            port: sourceConfig.port ?? DEFAULT_MAPEPIRE_PORT,
            user: sourceConfig.user.substring(0, 3) + "***", // Mask username for security
          },
          `Registering source: ${sourceName}`,
        );

        // ENV overrides YAML: operators can enforce a fleet-wide JDBC config
        // without editing YAML files per deployment. Shallow merge is
        // sufficient — JDBCOptions is a flat object with no nested fields.
        //
        // `as JDBCOptions` cast: Zod's `.passthrough()` infers
        // `{ libraries?: string[] } & { [key: string]: unknown }`, which is
        // structurally compatible but not identical to the interface.
        const yamlJdbc = sourceConfig["jdbc-options"] as
          | JDBCOptions
          | undefined;
        // DB2i_JDBC_OPTIONS without its access, which belongs to the
        // built-in pools.
        const envJdbc = withoutAccess(config.db2iJdbcOptions);
        const basicQueryOnly = SourceManager.isBasicQueryOnly(sourceConfig);
        // access=read only when the source is basic-query-only; a
        // conflicting access is a configuration error, not a silent override.
        const mergedJdbc = applyBasicQueryOnly(
          yamlJdbc || envJdbc
            ? { ...(yamlJdbc ?? {}), ...(envJdbc ?? {}) }
            : undefined,
          basicQueryOnly,
          `source '${sourceName}' (YAML jdbc-options)`,
        );
        if (!basicQueryOnly && requestsBasicQueryOnly(mergedJdbc)) {
          logger.warning(
            { ...operationContext, sourceName },
            `Source '${sourceName}' sets ${BASIC_QUERY_ONLY_SOURCE_KEY}: false, but its JDBC options still send access=read only, so mapepire-server keeps the pool basic-query-only.`,
          );
        }

        // A source connects over SSH when it has an SSH key: its own `ssh-key`
        // or else DB2i_SSH_KEY. It connects to its own host as its own user.
        // The key is the only SSH credential; the password is never sent.
        let sshCreds: PoolConnectionConfig["ssh"];
        try {
          sshCreds = config.sshFor({
            host: sourceConfig.host,
            user: sourceConfig.user,
            keyPath: sourceConfig["ssh-key"],
            hostKeySha256: sourceConfig["ssh-host-key-sha256"],
          });
        } catch (error) {
          throw new McpError(
            JsonRpcErrorCode.ConfigurationError,
            `Source '${sourceName}': SSH configuration could not be read: ${error instanceof Error ? error.message : String(error)}`,
            { sourceName },
          );
        }
        if (!sshCreds && !sourceConfig.password) {
          throw new McpError(
            JsonRpcErrorCode.ConfigurationError,
            `Source '${sourceName}' has no credential. Set 'password' (Mapepire daemon), or 'ssh-key' on the source or DB2i_SSH_KEY in the environment (SSH).`,
            { sourceName },
          );
        }
        if (sshCreds) {
          logger.info(
            {
              ...operationContext,
              sourceName,
              sshHost: sshCreds.host,
              sshPort: sshCreds.port,
              keyFrom: sourceConfig["ssh-key"] ? "ssh-key" : "DB2i_SSH_KEY",
            },
            `Source '${sourceName}' will connect over SSH (password and Mapepire port not used)`,
          );
        }

        const ignoreUnauthorized = sourceConfig["ignore-unauthorized"] ?? false;
        // Per-source server-cert-file / ca-file only (no DB2i_*_FILE inherit):
        // Node's ca replaces default roots, so a global env PEM would break
        // other hosts. Omitted YAML ignore-unauthorized also does not inherit
        // DB2i_IGNORE_UNAUTHORIZED.
        const ca =
          !ignoreUnauthorized && !sshCreds
            ? mapepireCaPem({
                ignoreUnauthorized,
                paths: {
                  serverCertFile: sourceConfig["server-cert-file"],
                  caFile: sourceConfig["ca-file"],
                },
              })
            : undefined;

        if (ignoreUnauthorized && !sshCreds) {
          logger.warning(
            operationContext,
            `TLS certificate verification is disabled for source '${sourceName}'. ` +
              "ignore-unauthorized skips Mapepire certificate checks. " +
              "Set ignore-unauthorized: false with ca-file / server-cert-file, " +
              "or use a certificate Node.js trusts.",
          );
        }

        // Convert YAML source to pool connection config
        const poolConfig: PoolConnectionConfig = {
          host: sourceConfig.host,
          user: sourceConfig.user,
          password: sshCreds ? "" : (sourceConfig.password ?? ""),
          port: sourceConfig.port,
          ignoreUnauthorized,
          ...(ca ? { ca } : {}),
          ...(mergedJdbc && Object.keys(mergedJdbc).length > 0
            ? { jdbcOptions: mergedJdbc }
            : {}),
          ...(sshCreds ? { ssh: sshCreds } : {}),
        };

        const existing = this.pools.get(sourceName);
        if (
          existing &&
          SourceManager.poolConfigsEqual(existing.config, poolConfig)
        ) {
          // Keep the live Mapepire pool; only refresh the YAML source snapshot.
          this.sourceConfigs.set(sourceName, sourceConfig);
          logger.info(
            operationContext,
            `Source unchanged, keeping existing pool: ${sourceName}`,
          );
          return;
        }

        if (existing) {
          logger.info(
            operationContext,
            `Source connection settings changed, closing existing pool: ${sourceName}`,
          );
          await this.closePool(sourceName, operationContext);
        }

        // Store the original source config for reference
        this.sourceConfigs.set(sourceName, sourceConfig);

        // Store the pool config for lazy initialization (don't initialize yet)
        this.pools.set(sourceName, {
          pool: null,
          isInitialized: false,
          isConnecting: false,
          healthStatus: "unknown",
          config: poolConfig,
          lastActivityAt: new Date(),
          inFlight: new Map(),
        });

        logger.info(
          operationContext,
          `Source registered successfully: ${sourceName}`,
        );
      },
      {
        operation: "RegisterSource",
        context: operationContext,
        errorCode: JsonRpcErrorCode.ConfigurationError,
      },
    );
  }

  /**
   * Execute a SQL query on a specific source
   * @param sourceName - Name of the source to query
   * @param query - SQL query string
   * @param params - Query parameters
   * @param context - Request context for logging
   */
  async executeQuery<T = unknown>(
    sourceName: string,
    query: string,
    params?: BindingValue[],
    context?: RequestContext,
    securityConfig?: SqlToolSecurityConfig,
    rowsToFetch?: number,
  ): Promise<QueryResult<T>> {
    return super.executeQuery<T>(
      sourceName,
      query,
      params,
      context,
      securityConfig,
      rowsToFetch,
    );
  }

  /**
   * Execute a SQL query with automatic pagination on a specific source
   * Fetches all available rows via repeated fetchMore calls (bounded by
   * the base pool's safety cap, IBMI_PAGINATION_MAX_ROWS).
   * @param sourceName - Name of the source to query
   * @param query - SQL query string
   * @param params - Query parameters
   * @param context - Request context for logging
   * @param securityConfig - Optional security configuration
   */
  async executeQueryWithPagination(
    sourceName: string,
    query: string,
    params?: BindingValue[],
    context?: RequestContext,
    fetchSize?: number,
    securityConfig?: SqlToolSecurityConfig,
  ) {
    return super.executeQueryWithPagination(
      sourceName,
      query,
      params,
      context,
      fetchSize,
      securityConfig,
    );
  }

  /**
   * Close all connection pools gracefully
   * @param context - Request context for logging
   */
  async closeAllSources(context?: RequestContext): Promise<void> {
    await super.closeAllPools(context);
    // Clean up all source configs
    this.sourceConfigs.clear();
  }

  /**
   * Graceful shutdown: close all pools and clear source configs.
   * @param context - Request context for logging
   */
  async shutdown(context?: RequestContext): Promise<void> {
    await super.shutdown(context);
    this.sourceConfigs.clear();
  }

  /**
   * Get list of registered source names
   */
  getRegisteredSources(): string[] {
    return this.getRegisteredPools();
  }

  /**
   * Get a lightweight health summary for all sources.
   * Reads cached pool state only — no SQL queries executed.
   * Suitable for health probe endpoints.
   */
  getHealthSummary(): Record<
    string,
    {
      initialized: boolean;
      connecting: boolean;
      healthStatus: PoolHealthStatus;
      lastActivityAt?: Date;
    }
  > {
    const summary: Record<
      string,
      {
        initialized: boolean;
        connecting: boolean;
        healthStatus: PoolHealthStatus;
        lastActivityAt?: Date;
      }
    > = {};

    for (const sourceName of this.getRegisteredPools()) {
      const poolStatus = this.getPoolStatus(sourceName);
      if (poolStatus) {
        summary[sourceName] = poolStatus;
      }
    }

    return summary;
  }
}
