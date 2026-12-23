/**
 * @fileoverview The query router reports a statement mapepire-server's
 * basic-query-only mode refused as one `Forbidden` error, whichever
 * connection it ran on, without the SQL.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

const { Pool } = vi.hoisted(() => ({
  Pool: vi.fn(function () {
    throw new Error("a mapepire-js pool was constructed");
  }),
}));

vi.mock("@ibm/mapepire-js", () => ({
  default: { Pool, getRootCertificate: vi.fn() },
}));

import "../../../src/utils/index.js";
import { IBMiConnectionPool } from "../../../src/ibmi-mcp-server/services/connectionPool.js";
import {
  executeQuery,
  executeQueryWithPagination,
  setServiceQueryExecutor,
  type ServiceQueryExecutor,
} from "../../../src/ibmi-mcp-server/services/queryRouter.js";
import { SourceManager } from "../../../src/ibmi-mcp-server/services/sourceManager.js";
import {
  JsonRpcErrorCode,
  McpError,
} from "../../../src/types-global/errors.js";
import { requestContextService } from "../../../src/utils/internal/requestContext.js";

const ctx = requestContextService.createRequestContext({ operation: "Test" });

const SQL = "DELETE FROM SECRET.PAYROLL WHERE NAME = 'X'";

/** How a pool reports a refused statement: wrapped, Mapepire's text as cause. */
const wrappedRefusal = () =>
  new McpError(
    JsonRpcErrorCode.DatabaseError,
    "Error in ExecuteQuery: Only basic queries are allowed, 42505, -99999",
    {
      originalErrorName: "Error",
      originalMessage: "Only basic queries are allowed, 42505, -99999",
    },
    { cause: new Error("Only basic queries are allowed, 42505, -99999") },
  );

async function rejection(promise: Promise<unknown>): Promise<McpError> {
  try {
    await promise;
  } catch (error) {
    return error as McpError;
  }
  throw new Error("expected a rejection");
}

describe("query router refusal translation", () => {
  afterEach(() => {
    setServiceQueryExecutor(undefined);
    vi.restoreAllMocks();
  });

  it("reports a refusal on the built-in pool as Forbidden, without the SQL", async () => {
    vi.spyOn(IBMiConnectionPool, "executeQuery").mockRejectedValue(
      wrappedRefusal(),
    );

    const error = await rejection(executeQuery(SQL, [], ctx));

    expect(error).toBeInstanceOf(McpError);
    expect(error.code).toBe(JsonRpcErrorCode.Forbidden);
    expect(error.message).toBe(
      "Statement refused by mapepire-server basic-query-only mode. Only basic queries are allowed: SELECT or WITH over tables and views, with unqualified built-in functions.",
    );
    expect(error.details).toEqual({
      category: "security",
      violation: "BASIC_QUERY_ONLY",
      basicQueryOnly: true,
      sqlState: "42505",
      source: "builtin",
    });
    expect(
      JSON.stringify({ m: error.message, d: error.details }),
    ).not.toContain("PAYROLL");
  });

  it("names the YAML source whose connection refused it", async () => {
    const sources = new SourceManager();
    vi.spyOn(sources, "executeQueryWithPagination").mockRejectedValue(
      new Error("Only basic queries are allowed"),
    );

    const error = await rejection(
      executeQueryWithPagination(SQL, [], ctx, {
        source: "ibmi-system",
        sourceManager: sources,
      }),
    );

    expect(error.code).toBe(JsonRpcErrorCode.Forbidden);
    expect(error.details?.["source"]).toBe("ibmi-system");
  });

  it("translates a refusal that crossed the CLI session socket", async () => {
    // The session host sends code, message and details; the cause is lost.
    const executor = {
      executeQuery: vi.fn(async () => {
        throw new McpError(
          JsonRpcErrorCode.DatabaseError,
          "Error in ExecuteQuery: Only basic queries are allowed, 42505, -99999",
          { originalMessage: "Only basic queries are allowed, 42505, -99999" },
        );
      }),
      executeQueryWithPagination: vi.fn(),
    } as unknown as ServiceQueryExecutor;
    setServiceQueryExecutor(executor);

    const error = await rejection(executeQuery(SQL, [], ctx));

    expect(error.code).toBe(JsonRpcErrorCode.Forbidden);
    expect(error.details?.["basicQueryOnly"]).toBe(true);
  });

  it("leaves other database errors alone", async () => {
    const original = new McpError(
      JsonRpcErrorCode.DatabaseError,
      "Error in ExecuteQuery: SQL0204 X not found, 42704, -204",
    );
    vi.spyOn(IBMiConnectionPool, "executeQuery").mockRejectedValue(original);

    await expect(executeQuery("SELECT * FROM X", [], ctx)).rejects.toBe(
      original,
    );
  });

  it("does not take SQLSTATE 42505 alone for a refusal", async () => {
    const original = new Error("Authorization failure, 42505, -4214");
    vi.spyOn(IBMiConnectionPool, "executeQuery").mockRejectedValue(original);

    await expect(executeQuery("VALUES 1", [], ctx)).rejects.toBe(original);
  });

  it("still refuses a statement the tool's security settings reject before routing", async () => {
    const pool = vi.spyOn(IBMiConnectionPool, "executeQuery");

    await expect(
      executeQuery("SELECT 1 FROM X", [], ctx, {
        securityConfig: { maxQueryLength: 5 },
      }),
    ).rejects.toMatchObject({ code: JsonRpcErrorCode.ValidationError });
    expect(pool).not.toHaveBeenCalled();
  });
});
