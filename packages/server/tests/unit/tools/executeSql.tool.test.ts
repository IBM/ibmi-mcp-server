/**
 * Unit tests for executeSql.tool.ts
 *
 * Drives the real execute_sql logic (executeSqlTool.logic) with a mocked
 * connection pool and checks that it:
 * - Sends the statement once, without asking IBM i for its type first
 * - Leaves what the statement may do to the connection (basic-query-only)
 * - Enforces the maximum query length before anything is sent
 * - Reports a basic-query-only refusal as a security error
 * - Strips trailing semicolons before execution
 *
 * @module tests/unit/tools/executeSql.tool.test
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { JsonRpcErrorCode } from "../../../src/types-global/errors.js";
import { createRequestContext } from "../../../src/utils/internal/requestContext.js";

// Mock the IBMiConnectionPool before importing the module
vi.mock("../../../src/ibmi-mcp-server/services/connectionPool.js", () => ({
  IBMiConnectionPool: {
    executeQuery: vi.fn(),
    executeQueryWithPagination: vi.fn(),
  },
}));

// Mock the logger
vi.mock("../../../src/utils/internal/logger.js", () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
  },
}));

// Mock config for tests — must include all fields accessed by transitive imports
vi.mock("../../../src/config/index.js", () => ({
  config: {
    ibmi_enableDefaultTools: false,
    ibmi_enableExecuteSql: true,
    basicQueryOnly: true,
    builtinFullAccessTools: false,
    logLevel: "debug",
    logsPath: null,
    environment: "test",
    mcpServerName: "test-server",
    mcpServerVersion: "0.0.0",
    rateLimit: {
      enabled: false,
      maxRequests: 100,
      windowMs: 900_000,
      skipInDevelopment: true,
    },
    openTelemetry: {
      enabled: false,
    },
    // Not the built-in OAuth sign-on: statements go to the service pool.
    oauth: { builtin: false },
  },
}));

// Now import the modules after mocks are set up
import { IBMiConnectionPool } from "../../../src/ibmi-mcp-server/services/connectionPool.js";
import {
  executeSqlTool,
  configureExecuteSqlTool,
  executeSqlDescription,
} from "../../../src/ibmi-mcp-server/tools/executeSql.tool.js";

const mockSdkContext = {} as Parameters<typeof executeSqlTool.logic>[2];

describe("execute_sql", () => {
  const context = createRequestContext();
  const mockExecuteQuery = vi.mocked(IBMiConnectionPool.executeQuery);
  const mockExecuteQueryWithPagination = vi.mocked(
    IBMiConnectionPool.executeQueryWithPagination,
  );

  const RESULT_ROWS = [{ CUSNUM: 1 }, { CUSNUM: 2 }];

  /** Run the real tool logic */
  const run = (sql: string) =>
    executeSqlTool.logic({ sql }, context, mockSdkContext);

  beforeEach(() => {
    vi.clearAllMocks();
    configureExecuteSqlTool({ security: { maxQueryLength: 10000 } });
    mockExecuteQueryWithPagination.mockResolvedValue({
      data: RESULT_ROWS,
      success: true,
      sql_rc: 0,
      execution_time: 1,
      truncated: false,
    });
  });

  describe("execution", () => {
    it("sends the statement once and returns its rows", async () => {
      const result = await run("SELECT * FROM QIWS.QCUSTCDT");

      expect(result.success).toBe(true);
      expect(result.data).toEqual(RESULT_ROWS);
      expect(mockExecuteQueryWithPagination).toHaveBeenCalledTimes(1);
      expect(mockExecuteQueryWithPagination.mock.calls[0]![0]).toBe(
        "SELECT * FROM QIWS.QCUSTCDT",
      );
    });

    it("does not ask IBM i for the statement type first", async () => {
      await run("SELECT * FROM QIWS.QCUSTCDT");

      expect(mockExecuteQuery).not.toHaveBeenCalled();
      const sent = mockExecuteQueryWithPagination.mock.calls.map((c) => c[0]);
      expect(sent.join(" ")).not.toContain("PARSE_STATEMENT");
    });

    it("strips trailing semicolons before execution", async () => {
      await run("SELECT 1 FROM SYSIBM.SYSDUMMY1;;  ");

      expect(mockExecuteQueryWithPagination.mock.calls[0]![0]).toBe(
        "SELECT 1 FROM SYSIBM.SYSDUMMY1",
      );
    });

    it("leaves a write to the connection instead of refusing it itself", async () => {
      const result = await run("DELETE FROM QIWS.QCUSTCDT");

      expect(result.success).toBe(true);
      expect(mockExecuteQueryWithPagination.mock.calls[0]![0]).toBe(
        "DELETE FROM QIWS.QCUSTCDT",
      );
    });

    it("reports a failed query as a database error", async () => {
      mockExecuteQueryWithPagination.mockRejectedValue(
        new Error("SQL0204 - USERS not found"),
      );

      const result = await run("SELECT * FROM users");

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe(String(JsonRpcErrorCode.DatabaseError));
      expect(result.error?.message).toContain("SQL0204");
    });
  });

  describe("basic-query-only refusal", () => {
    it("reports it as a security error without the SQL", async () => {
      mockExecuteQueryWithPagination.mockRejectedValue(
        new Error("Only basic queries are allowed, 42505, -99999"),
      );

      const result = await run("DELETE FROM SECRET.PAYROLL");

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe(String(JsonRpcErrorCode.Forbidden));
      expect(result.error?.message).toBe(
        "Statement refused by mapepire-server basic-query-only mode. Only basic queries are allowed: SELECT or WITH over tables and views, with unqualified built-in functions.",
      );
      expect(result.error?.details).toEqual({
        category: "security",
        violation: "BASIC_QUERY_ONLY",
        basicQueryOnly: true,
        sqlState: "42505",
        source: "builtin",
      });
      expect(JSON.stringify(result.error)).not.toContain("PAYROLL");
    });
  });

  describe("maximum query length", () => {
    it("refuses a statement over the limit before anything is sent", async () => {
      configureExecuteSqlTool({ security: { maxQueryLength: 20 } });

      const result = await run("SELECT * FROM QIWS.QCUSTCDT WHERE 1 = 1");

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe(String(JsonRpcErrorCode.ValidationError));
      expect(result.error?.message).toContain("exceeds maximum length of 20");
      expect(mockExecuteQueryWithPagination).not.toHaveBeenCalled();
    });
  });

  describe("description and annotations", () => {
    it("follow the built-in pool being basic-query-only", () => {
      expect(executeSqlTool.description).toBe(executeSqlDescription(true));
      expect(executeSqlTool.annotations).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      });
    });

    it("say what each mode allows", () => {
      expect(executeSqlDescription(true)).toContain("basic-query-only");
      expect(executeSqlDescription(true)).toContain("refuses anything else");
      expect(executeSqlDescription(false)).toContain("not basic-query-only");
      expect(executeSqlDescription(false)).toContain("access=read call");
    });
  });
});
