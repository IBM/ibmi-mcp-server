/**
 * @fileoverview The built-in tools basic-query-only refuses
 * (describe_sql_object, get_related_objects, validate_query): when they are
 * registered, the startup notice, and where their statements run.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/ibmi-mcp-server/services/connectionPool.js", () => ({
  IBMiConnectionPool: {
    executeQuery: vi.fn(),
    executeQueryWithPagination: vi.fn(),
  },
}));

import "../../../src/utils/index.js";
import { config } from "../../../src/config/index.js";
import { IBMiConnectionPool } from "../../../src/ibmi-mcp-server/services/connectionPool.js";
import { executeQueryWithPagination } from "../../../src/ibmi-mcp-server/services/queryRouter.js";
import {
  builtinFullAccessNotice,
  getAllToolDefinitions,
} from "../../../src/ibmi-mcp-server/tools/index.js";
import { JsonRpcErrorCode } from "../../../src/types-global/errors.js";
import { requestContextService } from "../../../src/utils/internal/requestContext.js";

const ENV_KEYS = [
  "IBMI_BASIC_QUERY_ONLY",
  "IBMI_BUILTIN_FULL_ACCESS_TOOLS",
  "DB2i_JDBC_OPTIONS",
];
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const savedDefaultTools = config.ibmi_enableDefaultTools;

const FULL_ACCESS_TOOLS = [
  "describe_sql_object",
  "get_related_objects",
  "validate_query",
];

const names = () => getAllToolDefinitions().map((tool) => tool.name);

describe("built-in tools that need a connection without basic-query-only", () => {
  beforeEach(() => {
    for (const key of ENV_KEYS) delete process.env[key];
    config.ibmi_enableDefaultTools = true;
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    config.ibmi_enableDefaultTools = savedDefaultTools;
    vi.clearAllMocks();
  });

  describe("registration", () => {
    it("leaves them out by default", () => {
      expect(names()).not.toEqual(expect.arrayContaining(["validate_query"]));
      for (const name of FULL_ACCESS_TOOLS) {
        expect(names()).not.toContain(name);
      }
      expect(names()).toEqual(
        expect.arrayContaining([
          "execute_sql",
          "list_schemas",
          "list_tables_in_schema",
          "get_table_columns",
        ]),
      );
    });

    it("registers them with IBMI_BUILTIN_FULL_ACCESS_TOOLS=true", () => {
      process.env.IBMI_BUILTIN_FULL_ACCESS_TOOLS = "true";
      expect(names()).toEqual(expect.arrayContaining(FULL_ACCESS_TOOLS));
    });

    it("registers them when the built-in pool is not basic-query-only", () => {
      process.env.IBMI_BASIC_QUERY_ONLY = "false";
      expect(names()).toEqual(expect.arrayContaining(FULL_ACCESS_TOOLS));
    });

    it("leaves them out when DB2i_JDBC_OPTIONS keeps the built-in pool basic-query-only", () => {
      process.env.IBMI_BASIC_QUERY_ONLY = "false";
      process.env.DB2i_JDBC_OPTIONS = "access=read only";
      for (const name of FULL_ACCESS_TOOLS) {
        expect(names()).not.toContain(name);
      }
    });

    it("leaves describe_sql_object out even without --builtin-tools", () => {
      config.ibmi_enableDefaultTools = false;
      expect(names()).not.toContain("describe_sql_object");
      process.env.IBMI_BUILTIN_FULL_ACCESS_TOOLS = "true";
      expect(names()).toContain("describe_sql_object");
    });
  });

  describe("startup notice", () => {
    it("names the tools it leaves out and the settings that bring them back", () => {
      expect(builtinFullAccessNotice()).toBe(
        "Not registering describe_sql_object, get_related_objects, validate_query: the built-in pool is basic-query-only, and mapepire-server would refuse their statements. Set IBMI_BUILTIN_FULL_ACCESS_TOOLS=true to run them on a separate connection without basic-query-only, or IBMI_BASIC_QUERY_ONLY=false.",
      );
    });

    it("says where they run with IBMI_BUILTIN_FULL_ACCESS_TOOLS=true", () => {
      process.env.IBMI_BUILTIN_FULL_ACCESS_TOOLS = "true";
      expect(builtinFullAccessNotice()).toBe(
        "describe_sql_object, get_related_objects, validate_query run on the full-access built-in pool (access=read call), because IBMI_BUILTIN_FULL_ACCESS_TOOLS=true.",
      );
    });

    it("says nothing when the built-in pool is not basic-query-only", () => {
      process.env.IBMI_BASIC_QUERY_ONLY = "false";
      expect(builtinFullAccessNotice()).toBeUndefined();
    });
  });

  describe("routing", () => {
    const ctx = requestContextService.createRequestContext({ operation: "T" });
    const pool = vi.mocked(IBMiConnectionPool.executeQueryWithPagination);

    it("sends fullAccess statements to the full-access built-in pool", async () => {
      pool.mockResolvedValue({ success: true, data: [], truncated: false });

      await executeQueryWithPagination("CALL X", [], ctx, { fullAccess: true });
      await executeQueryWithPagination("VALUES 1", [], ctx);

      expect(pool.mock.calls[0]).toEqual([
        "CALL X",
        [],
        ctx,
        undefined,
        { fullAccess: true },
      ]);
      expect(pool.mock.calls[1]).toEqual(["VALUES 1", [], ctx]);
    });

    it("names the full-access pool in a refusal from it", async () => {
      pool.mockRejectedValue(new Error("Only basic queries are allowed"));

      await expect(
        executeQueryWithPagination("CALL X", [], ctx, { fullAccess: true }),
      ).rejects.toMatchObject({
        code: JsonRpcErrorCode.Forbidden,
        details: expect.objectContaining({ source: "builtin-full-access" }),
      });
    });
  });
});
