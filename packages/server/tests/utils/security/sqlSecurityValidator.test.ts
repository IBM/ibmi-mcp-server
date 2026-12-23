/**
 * @fileoverview SqlSecurityValidator: a tool's maximum query length and
 * forbidden keywords. Which statements may run is decided by mapepire-server
 * on basic-query-only connections, so the validator no longer looks at
 * statement types.
 */

import { describe, it, expect } from "vitest";
import { SqlSecurityValidator } from "../../../src/ibmi-mcp-server/utils/security/sqlSecurityValidator.js";
import {
  McpError,
  JsonRpcErrorCode,
} from "../../../src/types-global/errors.js";
import { createRequestContext } from "../../../src/utils/internal/requestContext.js";

describe("SqlSecurityValidator", () => {
  const context = createRequestContext();

  const refusal = (query: string, config: object): McpError => {
    try {
      SqlSecurityValidator.validateQuery(query, config, context);
    } catch (error) {
      return error as McpError;
    }
    throw new Error(`expected '${query}' to be refused`);
  };

  describe("Query Length Validation", () => {
    it("allows queries under the maximum length", () => {
      expect(() =>
        SqlSecurityValidator.validateQuery(
          "SELECT * FROM users",
          { maxQueryLength: 100 },
          context,
        ),
      ).not.toThrow();
    });

    it("rejects queries over the maximum length", () => {
      const error = refusal("SELECT * FROM users WHERE id = 1", {
        maxQueryLength: 10,
      });
      expect(error).toBeInstanceOf(McpError);
      expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
      expect(error.message).toContain("exceeds maximum length of 10");
    });

    it("defaults the maximum length to 10000", () => {
      expect(() =>
        SqlSecurityValidator.validateQuery("x".repeat(10000), {}, context),
      ).not.toThrow();
      expect(refusal("x".repeat(10001), {}).message).toContain(
        "exceeds maximum length of 10000",
      );
    });
  });

  describe("Forbidden Keywords Validation", () => {
    it("rejects a forbidden keyword in the SQL", () => {
      const error = refusal("DROP TABLE users", {
        forbiddenKeywords: ["DROP"],
      });
      expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
      expect(error.message).toContain("Forbidden keyword");
      expect(error.message).toContain("DROP");
      expect(error.details?.["violations"]).toEqual([
        "Forbidden keyword: DROP",
      ]);
    });

    it("matches keywords in any case", () => {
      expect(
        refusal("delete from users", { forbiddenKeywords: ["DELETE"] }),
      ).toBeInstanceOf(McpError);
      expect(
        refusal("DELETE FROM users", { forbiddenKeywords: ["delete"] }),
      ).toBeInstanceOf(McpError);
    });

    it("allows a forbidden keyword inside a string literal", () => {
      expect(() =>
        SqlSecurityValidator.validateQuery(
          "SELECT 'DROP' AS action",
          { forbiddenKeywords: ["DROP"] },
          context,
        ),
      ).not.toThrow();
    });

    it("handles escaped quotes in string literals", () => {
      expect(() =>
        SqlSecurityValidator.validateQuery(
          "SELECT 'can''t UPDATE this' AS message",
          { forbiddenKeywords: ["UPDATE"] },
          context,
        ),
      ).not.toThrow();
    });

    it("rejects any of several forbidden keywords", () => {
      const config = { forbiddenKeywords: ["DROP", "DELETE", "TRUNCATE"] };
      for (const query of [
        "DROP TABLE users",
        "DELETE FROM users",
        "TRUNCATE TABLE users",
      ]) {
        expect(refusal(query, config)).toBeInstanceOf(McpError);
      }
    });

    it("allows everything when no keywords are forbidden", () => {
      expect(() =>
        SqlSecurityValidator.validateQuery(
          "SELECT * FROM users",
          { forbiddenKeywords: [] },
          context,
        ),
      ).not.toThrow();
    });
  });

  describe("No statement-type checks", () => {
    it.each([
      "INSERT INTO t VALUES (1)",
      "UPDATE t SET a = 1",
      "DELETE FROM t",
      "DROP TABLE t",
      "CALL QSYS2.QCMDEXC('DSPLIBL')",
      "SELECT QSYS2.QCMDEXC('DSPLIBL') FROM SYSIBM.SYSDUMMY1",
      "SELECT * FROM TABLE(QSYS2.ACTIVE_JOB_INFO()) X",
    ])("leaves %s to the connection", (query) => {
      expect(() =>
        SqlSecurityValidator.validateQuery(query, {}, context),
      ).not.toThrow();
    });
  });
});
