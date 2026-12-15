/**
 * Execute SQL Tool
 *
 * Executes SQL queries on IBM i database with optional security restrictions.
 * Migrated from 3-file pattern to factory pattern.
 *
 * @module executeSql.tool
 * @feature 001-tool-factory
 */

import { z } from "zod";
import type { ContentBlock } from "@modelcontextprotocol/server";
import { JsonRpcErrorCode, McpError } from "../../types-global/errors.js";
import {
  getRequestContext,
  requestContextService,
  type RequestContext,
} from "../../utils/index.js";
import { logger } from "../../utils/internal/logger.js";
import { SqlSecurityValidator } from "../utils/security/sqlSecurityValidator.js";
import {
  logOperationStart,
  logOperationSuccess,
} from "../../utils/internal/logging-helpers.js";
import { executeQueryWithPagination } from "../services/queryRouter.js";
import { requestsBasicQueryOnly } from "../services/basicQueryOnly.js";
import { defineTool } from "../../mcp-server/tools/utils/tool-factory.js";
import type { SdkContext } from "../../mcp-server/tools/utils/types.js";
import { config } from "../../config/index.js";

// =============================================================================
// Constants & Configuration
// =============================================================================

const TOOL_NAME = "execute_sql";

/**
 * Whether the built-in pool is basic-query-only: IBMI_BASIC_QUERY_ONLY, or
 * DB2i_JDBC_OPTIONS sending access=read only anyway. The tool's description
 * and hints say what its connection lets it run.
 */
const BUILTIN_BASIC_QUERY_ONLY =
  config.basicQueryOnly || requestsBasicQueryOnly(config.db2iJdbcOptions);

/**
 * The tool's description, which says what the built-in pool lets it run.
 * @param basicQueryOnly - Whether the built-in pool is basic-query-only
 */
export function executeSqlDescription(basicQueryOnly: boolean): string {
  return basicQueryOnly
    ? "Executes a SQL query on the IBM i database and returns the results. The connection is basic-query-only: only SELECT or WITH over tables and views, with unqualified built-in functions, is allowed, and the server refuses anything else."
    : "Executes a SQL statement on the IBM i database and returns the results. The connection is not basic-query-only, so statements can change data: by default the driver allows only SELECT and CALL (access=read call), but a called procedure can still write.";
}

/**
 * Configuration for the execute SQL tool
 */
export interface ExecuteSqlToolConfig {
  enabled: boolean;
  description?: string;
  security?: {
    maxQueryLength?: number;
  };
}

/**
 * Default tool configuration
 * What a statement may do is decided by the built-in pool's connection:
 * basic-query-only unless IBMI_BASIC_QUERY_ONLY=false.
 *
 * Enabled when:
 * - IBMI_ENABLE_EXECUTE_SQL=true (explicit override), OR
 * - IBMI_ENABLE_DEFAULT_TOOLS=true (part of default text-to-SQL toolset)
 */
let toolConfig: ExecuteSqlToolConfig = {
  enabled: config.ibmi_enableExecuteSql || config.ibmi_enableDefaultTools,
  security: {
    maxQueryLength: 10000,
  },
};

/**
 * Configure the execute SQL tool
 * @param config - Configuration options
 */
export function configureExecuteSqlTool(
  config: Partial<ExecuteSqlToolConfig>,
): void {
  const context =
    getRequestContext() ??
    requestContextService.createRequestContext({
      operation: "ConfigureExecuteSqlTool",
    });
  logOperationStart(context, "Configuring Execute SQL tool", {
    config,
    toolName: TOOL_NAME,
  });

  // Merge with existing config
  toolConfig = {
    ...toolConfig,
    ...config,
    security: {
      ...toolConfig.security,
      ...config.security,
    },
  };

  logOperationSuccess(context, "Execute SQL tool configuration updated", {
    enabled: toolConfig.enabled,
    maxQueryLength: toolConfig.security?.maxQueryLength,
  });
}

/**
 * Get the current configuration for the execute SQL tool
 * @returns Current tool configuration
 */
export function getExecuteSqlConfig(): ExecuteSqlToolConfig {
  return toolConfig;
}

// =============================================================================
// Schemas
// =============================================================================

/**
 * Input schema for executing SQL queries
 */
const ExecuteSqlInputSchema = z.object({
  sql: z
    .string()
    .min(1, "SQL query cannot be empty.")
    .max(10000, "SQL query exceeds maximum length of 10000 characters.")
    .describe("The SQL query to execute on the IBM i database."),
});

/**
 * Output schema for SQL execution results
 */
const ExecuteSqlResponseSchema = z.object({
  success: z.boolean().describe("Whether the query executed successfully."),
  data: z
    .array(z.record(z.string(), z.unknown()))
    .optional()
    .describe("Array of result rows if query was successful."),
  rowCount: z
    .number()
    .optional()
    .describe("Number of rows returned by the query."),
  executionTime: z
    .number()
    .optional()
    .describe("Query execution time in milliseconds."),
  truncated: z
    .boolean()
    .optional()
    .describe(
      "True when the result set hit the IBMI_PAGINATION_MAX_ROWS safety cap and was clipped. The returned rows are a prefix of the full result — raise the cap or narrow the query to see more.",
    ),
  metadata: z
    .object({
      columns: z
        .array(
          z.object({
            name: z.string().describe("Column name"),
            type: z.string().describe("Column data type"),
          }),
        )
        .optional()
        .describe("Column metadata for the result set."),
    })
    .optional()
    .describe("Additional metadata about the query results."),
  error: z
    .object({
      code: z.string().describe("Error code"),
      message: z.string().describe("Error message"),
      details: z
        .record(z.string(), z.unknown())
        .optional()
        .describe("Error details"),
    })
    .optional()
    .describe("Error information if the query failed."),
});

type ExecuteSqlInput = z.infer<typeof ExecuteSqlInputSchema>;
type ExecuteSqlResponse = z.infer<typeof ExecuteSqlResponseSchema>;

// =============================================================================
// Security Validation
// =============================================================================

/**
 * Checks the statement's length against the tool's limit. Which statements
 * may run at all is decided by the built-in pool's connection: on a
 * basic-query-only connection, mapepire-server refuses anything but a basic
 * query.
 * @param sql - SQL query to validate
 * @param appContext - Request context for logging
 * @throws McpError if query violates security restrictions
 */
function validateSqlSecurity(sql: string, appContext: RequestContext): void {
  const config = getExecuteSqlConfig();

  const securityConfig = {
    maxQueryLength: config.security?.maxQueryLength ?? 10000,
  };

  SqlSecurityValidator.validateQuery(sql, securityConfig, appContext);
}

// =============================================================================
// Business Logic
// =============================================================================

/**
 * Core logic for executing SQL queries
 * Validates security restrictions and executes the query
 */
async function executeSqlLogic(
  params: ExecuteSqlInput,
  appContext: RequestContext,
  _sdkContext: SdkContext,
): Promise<ExecuteSqlResponse> {
  // Sanitize SQL: Remove trailing semicolons (statement terminators)
  // IBM i SQL execution expects pure SQL without terminators
  const sanitizedSql = params.sql.trim().replace(/;+\s*$/, "");

  logger.debug(
    {
      ...appContext,
      toolInput: params,
      sanitized: sanitizedSql !== params.sql,
    },
    "Processing execute SQL logic.",
  );

  const startTime = Date.now();

  try {
    // Length limit. What the statement may do is up to the connection.
    validateSqlSecurity(sanitizedSql, appContext);

    // Execute the query with sanitized SQL. Fetch size and the overall
    // row cap are controlled by IBMI_PAGINATION_* env vars at the
    // service layer, so execute_sql inherits the same ceiling as any
    // YAML tool that paginates.
    const result = await executeQueryWithPagination(
      sanitizedSql,
      [],
      appContext,
    );

    const executionTime = Date.now() - startTime;

    if (!result.success) {
      // Return error response that matches schema
      return {
        success: false,
        executionTime,
        error: {
          code: String(JsonRpcErrorCode.DatabaseError),
          message: "SQL query execution failed",
          details: {
            sql: sanitizedSql,
            sqlReturnCode: result.sql_rc,
          },
        },
      };
    }

    // Type assertion for result data - we know this is an array of records from the database
    const typedData = result.data as Record<string, unknown>[] | undefined;

    const response: ExecuteSqlResponse = {
      success: true,
      data: typedData,
      rowCount: typedData?.length ?? 0,
      executionTime,
      truncated: result.truncated,
      metadata:
        typedData && typedData.length > 0 && typedData[0]
          ? {
              columns: Object.keys(typedData[0]).map((key) => ({
                name: key,
                type: typeof typedData[0]![key],
              })),
            }
          : undefined,
    };

    logger.debug(
      {
        ...appContext,
        rowCount: response.rowCount,
        executionTime,
        hasData: !!response.data,
      },
      "SQL query executed successfully.",
    );

    return response;
  } catch (error) {
    const executionTime = Date.now() - startTime;

    logger.error(
      {
        ...appContext,
        error: error instanceof Error ? error.message : String(error),
        sql: sanitizedSql,
        executionTime,
      },
      "SQL query execution failed.",
    );

    // Return error response that matches schema instead of throwing
    if (error instanceof McpError) {
      return {
        success: false,
        executionTime,
        error: {
          code: String(error.code),
          message: error.message,
          details: error.details,
        },
      };
    }

    // Handle unexpected errors
    return {
      success: false,
      executionTime,
      error: {
        code: String(JsonRpcErrorCode.DatabaseError),
        message: `SQL query execution failed: ${error instanceof Error ? error.message : String(error)}`,
        details: {
          sql: sanitizedSql,
          originalError: error instanceof Error ? error.name : "Unknown",
        },
      },
    };
  }
}

// =============================================================================
// Custom Response Formatter
// =============================================================================

const executeSqlResponseFormatter = (
  result: ExecuteSqlResponse,
): ContentBlock[] => {
  if (!result.success) {
    // Format error response
    const errorMessage = result.error?.message || "SQL query execution failed";
    const errorDetails = result.error?.details
      ? `\n\nDetails:\n${JSON.stringify(result.error.details, null, 2)}`
      : "";

    return [
      {
        type: "text",
        text: `Error: ${errorMessage}${errorDetails}`,
      },
    ];
  }

  // Format the result as a table-like JSON representation
  const resultJson = JSON.stringify(result.data, null, 2);

  // Surface pagination truncation so callers (including LLMs consuming the
  // text block) know the result is a prefix of the full set — otherwise
  // downstream analysis operates on silently-clipped data.
  const truncationNotice = result.truncated
    ? `\n\n⚠️  Result truncated at ${result.rowCount} rows (IBMI_PAGINATION_MAX_ROWS cap). Raise the cap or narrow the query to see more.`
    : "";

  return [
    {
      type: "text",
      text: `SQL query executed successfully.\n\nRows returned: ${result.rowCount}\nExecution time: ${result.executionTime}ms${truncationNotice}\n\nResults:\n${resultJson}`,
    },
  ];
};

// =============================================================================
// Tool Definition
// =============================================================================

export const executeSqlTool = defineTool({
  name: TOOL_NAME,
  title: "Execute SQL",
  description:
    toolConfig.description || executeSqlDescription(BUILTIN_BASIC_QUERY_ONLY),
  inputSchema: ExecuteSqlInputSchema,
  outputSchema: ExecuteSqlResponseSchema,
  logic: executeSqlLogic,
  responseFormatter: executeSqlResponseFormatter,
  annotations: {
    // The built-in pool decides: basic-query-only refuses anything but a
    // basic query; without it a statement can change data.
    readOnlyHint: BUILTIN_BASIC_QUERY_ONLY,
    destructiveHint: !BUILTIN_BASIC_QUERY_ONLY,
    openWorldHint: !BUILTIN_BASIC_QUERY_ONLY,
  },
  enabled: () =>
    toolConfig.enabled ||
    config.ibmi_enableExecuteSql ||
    config.ibmi_enableDefaultTools, // Check both toolConfig and live config for CLI override support
});
