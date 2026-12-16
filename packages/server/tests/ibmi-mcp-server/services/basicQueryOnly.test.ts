/**
 * @fileoverview Tests for the basic-query-only settings, the JDBC `access`
 * rules, refusal recognition and the mapepire-server version gate.
 */

import { describe, it, expect } from "vitest";
import type { JDBCOptions } from "@ibm/mapepire-js";
import {
  applyBasicQueryOnly,
  applyBuiltinBasicQueryOnly,
  basicQueryRefusalError,
  BASIC_QUERY_REFUSAL_MESSAGE,
  basicQueryOnlyStartupProblem,
  alternateBuiltinJdbcOptions,
  builtinConnectionIsBasicQueryOnly,
  builtinFullAccessProblem,
  removedToolSettingProblems,
  isBasicQueryRefusal,
  MapepireVersionError,
  MapepireVersionGate,
  meetsMinimumMapepireVersion,
  parseMapepireVersion,
  removedSettingProblem,
  requestsBasicQueryOnly,
  resolveBuiltinFullAccessTools,
  resolveServerBasicQueryOnly,
} from "../../../src/ibmi-mcp-server/services/basicQueryOnly.js";
import {
  JsonRpcErrorCode,
  McpError,
} from "../../../src/types-global/errors.js";

const OWNER = "source 'ibmi-system' (YAML jdbc-options / DB2i_JDBC_OPTIONS)";

describe("resolveServerBasicQueryOnly", () => {
  it.each([
    [undefined, true],
    ["", true],
    ["   ", true],
    ["true", true],
    ["1", true],
    ["no", true],
    ["off", true],
    ["fasle", true],
    ["false", false],
    ["FALSE", false],
    [" False ", false],
    ["0", false],
  ])("IBMI_BASIC_QUERY_ONLY=%j → %s", (value, expected) => {
    expect(resolveServerBasicQueryOnly({ IBMI_BASIC_QUERY_ONLY: value })).toBe(
      expected,
    );
  });
});

describe("resolveBuiltinFullAccessTools", () => {
  it.each([
    [undefined, false],
    ["", false],
    ["yes", false],
    ["on", false],
    ["false", false],
    ["true", true],
    [" TRUE ", true],
    ["1", true],
  ])("IBMI_BUILTIN_FULL_ACCESS_TOOLS=%j → %s", (value, expected) => {
    expect(
      resolveBuiltinFullAccessTools({ IBMI_BUILTIN_FULL_ACCESS_TOOLS: value }),
    ).toBe(expected);
  });
});

describe("applyBasicQueryOnly", () => {
  it("adds access=read only when basic-query-only and no access is set", () => {
    expect(applyBasicQueryOnly(undefined, true, OWNER)).toEqual({
      access: "read only",
    });
    expect(
      applyBasicQueryOnly({ naming: "system" } as JDBCOptions, true, OWNER),
    ).toEqual({ naming: "system", access: "read only" });
  });

  it("treats an empty access as unset", () => {
    expect(
      applyBasicQueryOnly(
        { access: " " } as unknown as JDBCOptions,
        true,
        OWNER,
      ),
    ).toEqual({ access: "read only" });
    expect(
      applyBasicQueryOnly(
        { access: "" } as unknown as JDBCOptions,
        false,
        OWNER,
      ),
    ).toBeUndefined();
  });

  it("accepts an explicit read only in any case or spacing", () => {
    const options = { ACCESS: " Read Only " } as unknown as JDBCOptions;
    expect(applyBasicQueryOnly(options, true, OWNER)).toEqual(options);
  });

  it.each(["all", "read call", "ALL"])(
    "refuses access=%s on a basic-query-only pool",
    (value) => {
      const call = () =>
        applyBasicQueryOnly(
          { access: value } as unknown as JDBCOptions,
          true,
          OWNER,
        );
      expect(call).toThrow(McpError);
      expect(call).toThrow(
        `Conflicting JDBC option access=${value} for ${OWNER}: basic-query-only mode sends access=read only. Remove access from those JDBC options, or turn basic-query-only off for this pool (basic-query-only: false on the YAML source, or IBMI_BASIC_QUERY_ONLY=false server-wide). See https://ibm-d95bab6e.mintlify.app/migration/basic-query-only`,
      );
      try {
        call();
      } catch (error) {
        expect((error as McpError).code).toBe(
          JsonRpcErrorCode.ConfigurationError,
        );
      }
    },
  );

  it("adds nothing when the pool is not basic-query-only", () => {
    expect(applyBasicQueryOnly(undefined, false, OWNER)).toBeUndefined();
    expect(
      applyBasicQueryOnly({ naming: "sql" } as JDBCOptions, false, OWNER),
    ).toEqual({ naming: "sql" });
  });

  it("passes any access through when the pool is not basic-query-only", () => {
    for (const access of ["all", "read call", "read only"]) {
      expect(
        applyBasicQueryOnly({ access } as JDBCOptions, false, OWNER),
      ).toEqual({ access });
    }
  });

  it("does not change the options it was given", () => {
    const options = { naming: "system" } as JDBCOptions;
    applyBasicQueryOnly(options, true, OWNER);
    expect(options).toEqual({ naming: "system" });
  });
});

describe("applyBuiltinBasicQueryOnly", () => {
  it("adds access=read only when basic-query-only", () => {
    expect(applyBuiltinBasicQueryOnly(undefined, true, OWNER)).toEqual({
      access: "read only",
    });
  });

  it("defaults to access=read call when not basic-query-only", () => {
    expect(applyBuiltinBasicQueryOnly(undefined, false, OWNER)).toEqual({
      access: "read call",
    });
    expect(
      applyBuiltinBasicQueryOnly(
        { naming: "sql" } as JDBCOptions,
        false,
        OWNER,
      ),
    ).toEqual({ naming: "sql", access: "read call" });
  });

  it("keeps an explicit access when not basic-query-only", () => {
    expect(
      applyBuiltinBasicQueryOnly(
        { access: "all" } as JDBCOptions,
        false,
        OWNER,
      ),
    ).toEqual({ access: "all" });
  });

  it("refuses a conflicting access when basic-query-only", () => {
    expect(() =>
      applyBuiltinBasicQueryOnly({ access: "all" } as JDBCOptions, true, OWNER),
    ).toThrow(/Conflicting JDBC option access=all/);
  });
});

describe("requestsBasicQueryOnly", () => {
  it("is true only for access=read only", () => {
    expect(requestsBasicQueryOnly(undefined)).toBe(false);
    expect(requestsBasicQueryOnly({} as JDBCOptions)).toBe(false);
    expect(requestsBasicQueryOnly({ access: "read call" } as JDBCOptions)).toBe(
      false,
    );
    expect(requestsBasicQueryOnly({ access: "all" } as JDBCOptions)).toBe(
      false,
    );
    expect(
      requestsBasicQueryOnly({ Access: "READ ONLY" } as unknown as JDBCOptions),
    ).toBe(true);
  });
});

describe("removedSettingProblem", () => {
  it.each(["true", "false", ""])(
    "names IBMI_EXECUTE_SQL_READONLY=%j and its replacement",
    (value) => {
      expect(removedSettingProblem({ IBMI_EXECUTE_SQL_READONLY: value })).toBe(
        "IBMI_EXECUTE_SQL_READONLY was removed in 0.8.0: use IBMI_BASIC_QUERY_ONLY (default true) instead; read-only enforcement moved from this server to the mapepire-server connection. See https://ibm-d95bab6e.mintlify.app/migration/basic-query-only",
      );
    },
  );

  it("is undefined when no removed setting is present", () => {
    expect(removedSettingProblem({ IBMI_BASIC_QUERY_ONLY: "true" })).toBe(
      undefined,
    );
  });
});

describe("builtinFullAccessProblem", () => {
  const readOnly = { access: "read only" } as JDBCOptions;

  it("refuses DB2i_JDBC_OPTIONS access=read only with the setting on", () => {
    expect(
      builtinFullAccessProblem(readOnly, {
        IBMI_BUILTIN_FULL_ACCESS_TOOLS: "true",
      }),
    ).toBe(
      "IBMI_BUILTIN_FULL_ACCESS_TOOLS=true runs validate_query, describe_sql_object and get_related_objects on a connection without basic-query-only, but DB2i_JDBC_OPTIONS sets access=read only. Remove access from DB2i_JDBC_OPTIONS, or turn IBMI_BUILTIN_FULL_ACCESS_TOOLS off.",
    );
  });

  it("refuses it with IBMI_BASIC_QUERY_ONLY=false too: access=read only keeps the pool basic-query-only", () => {
    expect(
      builtinFullAccessProblem(readOnly, {
        IBMI_BUILTIN_FULL_ACCESS_TOOLS: "true",
        IBMI_BASIC_QUERY_ONLY: "false",
      }),
    ).toMatch(/^IBMI_BUILTIN_FULL_ACCESS_TOOLS=true runs validate_query/);
  });

  it("has no problem when the setting is off or access is not read only", () => {
    expect(builtinFullAccessProblem(readOnly, {})).toBeUndefined();
    expect(
      builtinFullAccessProblem(undefined, {
        IBMI_BUILTIN_FULL_ACCESS_TOOLS: "true",
      }),
    ).toBeUndefined();
  });
});

describe("builtinConnectionIsBasicQueryOnly", () => {
  const readOnly = { access: "read only" } as JDBCOptions;

  it.each([
    [undefined, {}, true],
    [undefined, { IBMI_BASIC_QUERY_ONLY: "false" }, false],
    [readOnly, { IBMI_BASIC_QUERY_ONLY: "false" }, true],
    [readOnly, {}, true],
    [
      { access: "all" } as JDBCOptions,
      { IBMI_BASIC_QUERY_ONLY: "false" },
      false,
    ],
  ])("%j with %j is %s", (options, env, expected) => {
    expect(builtinConnectionIsBasicQueryOnly(options, env)).toBe(expected);
  });
});

describe("alternateBuiltinJdbcOptions", () => {
  const readOnly = { access: "read only" } as JDBCOptions;

  it("has no access when the primary connection is basic-query-only", () => {
    expect(alternateBuiltinJdbcOptions(undefined, {})).toEqual({});
  });

  it("is basic-query-only when the primary connection is not", () => {
    expect(
      alternateBuiltinJdbcOptions(undefined, {
        IBMI_BASIC_QUERY_ONLY: "false",
      }),
    ).toEqual({ access: "read only" });
  });

  it("throws when DB2i_JDBC_OPTIONS sends access=read only: the alternate could not leave basic-query-only", () => {
    expect(() => alternateBuiltinJdbcOptions(readOnly, {})).toThrow(
      /keeps the alternate sign-on connection basic-query-only/,
    );
    expect(() =>
      alternateBuiltinJdbcOptions(readOnly, { IBMI_BASIC_QUERY_ONLY: "false" }),
    ).toThrow(/keeps the alternate sign-on connection basic-query-only/);
  });

  it("throws when another access conflicts with a basic-query-only alternate", () => {
    expect(() =>
      alternateBuiltinJdbcOptions({ access: "all" } as JDBCOptions, {
        IBMI_BASIC_QUERY_ONLY: "false",
      }),
    ).toThrow(/Conflicting JDBC option access=all/);
  });
});

describe("basicQueryOnlyStartupProblem", () => {
  it("reports a removed setting first", () => {
    expect(
      basicQueryOnlyStartupProblem({ access: "all" } as JDBCOptions, {
        IBMI_EXECUTE_SQL_READONLY: "false",
      }),
    ).toMatch(/^IBMI_EXECUTE_SQL_READONLY was removed in 0.8.0/);
  });

  it("reports a DB2i_JDBC_OPTIONS access that conflicts with basic-query-only", () => {
    expect(
      basicQueryOnlyStartupProblem({ access: "all" } as JDBCOptions, {}),
    ).toMatch(
      /^Conflicting JDBC option access=all for the built-in pool \(DB2i_JDBC_OPTIONS\)/,
    );
    expect(
      basicQueryOnlyStartupProblem({ access: "all" } as JDBCOptions, {
        IBMI_BASIC_QUERY_ONLY: "false",
      }),
    ).toBeUndefined();
  });

  it("reports access=read only with IBMI_BUILTIN_FULL_ACCESS_TOOLS=true", () => {
    expect(
      basicQueryOnlyStartupProblem({ access: "read only" } as JDBCOptions, {
        IBMI_BUILTIN_FULL_ACCESS_TOOLS: "true",
      }),
    ).toMatch(/^IBMI_BUILTIN_FULL_ACCESS_TOOLS=true runs validate_query/);
  });

  it("is undefined for the defaults", () => {
    expect(basicQueryOnlyStartupProblem(undefined, {})).toBeUndefined();
  });
});

describe("removedToolSettingProblems", () => {
  it("names each tool that sets security.readOnly, with its source", () => {
    expect(
      removedToolSettingProblems({
        tools: {
          a: { source: "s1", security: { readOnly: true } },
          b: { source: "s2", security: { maxQueryLength: 10 } },
          c: { security: { readOnly: false } },
        },
      }),
    ).toEqual([
      "tools.a.security.readOnly was removed in 0.8.0: basic-query-only is now set on the source (sources.s1.basic-query-only, default true). See https://ibm-d95bab6e.mintlify.app/migration/basic-query-only",
      "tools.c.security.readOnly was removed in 0.8.0: basic-query-only is now set on the source (sources.<source>.basic-query-only, default true). See https://ibm-d95bab6e.mintlify.app/migration/basic-query-only",
    ]);
  });

  it("ignores documents without tools", () => {
    expect(removedToolSettingProblems(null)).toEqual([]);
    expect(removedToolSettingProblems({ sources: {} })).toEqual([]);
    expect(removedToolSettingProblems({ tools: "x" })).toEqual([]);
  });
});

describe("isBasicQueryRefusal", () => {
  it("recognizes the refusal text in any case", () => {
    expect(
      isBasicQueryRefusal(new Error("Only basic queries are allowed")),
    ).toBe(true);
    expect(
      isBasicQueryRefusal(
        new Error("ONLY BASIC QUERIES ARE ALLOWED, 42505, -99999"),
      ),
    ).toBe(true);
  });

  it("recognizes SQLSTATE 42505 with vendor code -99999", () => {
    expect(isBasicQueryRefusal(new Error("Refused, 42505, -99999"))).toBe(true);
  });

  it("does not take SQLSTATE 42505 alone for a refusal", () => {
    expect(
      isBasicQueryRefusal(
        new Error("Connection authorization failure, 42505, -4214"),
      ),
    ).toBe(false);
  });

  it("looks through the cause chain and a wrapped original message", () => {
    const cause = new Error("Only basic queries are allowed, 42505, -99999");
    expect(
      isBasicQueryRefusal(new Error("Error in ExecuteQuery", { cause })),
    ).toBe(true);
    expect(
      isBasicQueryRefusal(
        new McpError(JsonRpcErrorCode.DatabaseError, "Error in ExecuteQuery", {
          originalMessage: "Only basic queries are allowed",
        }),
      ),
    ).toBe(true);
  });

  it("recognizes an already translated refusal", () => {
    expect(isBasicQueryRefusal(basicQueryRefusalError("ibmi-system"))).toBe(
      true,
    );
  });

  it("is false for other errors", () => {
    expect(
      isBasicQueryRefusal(new Error("SQL0204 not found, 42704, -204")),
    ).toBe(false);
    expect(isBasicQueryRefusal(undefined)).toBe(false);
    expect(isBasicQueryRefusal("something")).toBe(false);
  });
});

describe("basicQueryRefusalError", () => {
  it("is a Forbidden error with fixed details and no SQL", () => {
    const error = basicQueryRefusalError("ibmi-system");
    expect(error.code).toBe(JsonRpcErrorCode.Forbidden);
    expect(error.message).toBe(BASIC_QUERY_REFUSAL_MESSAGE);
    expect(error.details).toEqual({
      category: "security",
      violation: "BASIC_QUERY_ONLY",
      basicQueryOnly: true,
      sqlState: "42505",
      source: "ibmi-system",
    });
  });
});

describe("mapepire-server version", () => {
  it.each([
    ["2.6.0", [2, 6, 0]],
    ["v2.6.0", [2, 6, 0]],
    ["2.6", [2, 6, 0]],
    ["2.6.0-SNAPSHOT", [2, 6, 0]],
    [" 3 ", [3, 0, 0]],
  ])("parses %j", (text, parts) => {
    expect(parseMapepireVersion(text)).toEqual(parts);
  });

  it.each([undefined, null, "", "garbage", "version 2.6.0"])(
    "does not parse %j",
    (text) => {
      expect(parseMapepireVersion(text)).toBeUndefined();
    },
  );

  it.each([
    ["2.6.0", true],
    ["2.6.1", true],
    ["2.10.0", true],
    ["3.0.0", true],
    ["2.6.0-SNAPSHOT", true],
    ["2.5.1", false],
    ["2.5.99", false],
    ["1.9.0", false],
    ["garbage", false],
    [undefined, false],
  ])("%j meets the minimum: %s", (version, expected) => {
    expect(meetsMinimumMapepireVersion(version)).toBe(expected);
  });
});

describe("MapepireVersionGate", () => {
  it("passes a new enough server and caches the success per host:port", async () => {
    const gate = new MapepireVersionGate();
    let reads = 0;
    const read = async () => {
      reads++;
      return "2.6.0";
    };
    await expect(
      gate.require("ibmi:8076", "source 'a'", read),
    ).resolves.toEqual({ version: "2.6.0", cached: false });
    await expect(
      gate.require("ibmi:8076", "source 'b'", read),
    ).resolves.toEqual({ cached: true });
    expect(reads).toBe(1);
    await gate.require("other:8076", "source 'c'", read);
    expect(reads).toBe(2);
  });

  it("fails closed on an older server and does not cache the failure", async () => {
    const gate = new MapepireVersionGate();
    const old = async () => "2.5.1";
    await expect(
      gate.require("ibmi:8076", "source 'ibmi-system'", old),
    ).rejects.toThrow(
      "mapepire-server 2.5.1 < required 2.6.0 for basic-query-only (source 'ibmi-system'). Upgrade mapepire-server on the IBM i, or turn basic-query-only off for this pool (basic-query-only: false on the YAML source, or IBMI_BASIC_QUERY_ONLY=false). See https://ibm-d95bab6e.mintlify.app/migration/basic-query-only",
    );
    // An upgraded server is picked up without a restart.
    await expect(
      gate.require("ibmi:8076", "source 'ibmi-system'", async () => "2.6.0"),
    ).resolves.toEqual({ version: "2.6.0", cached: false });
  });

  it("fails closed when the version is missing or unparseable", async () => {
    const gate = new MapepireVersionGate();
    await expect(
      gate.require("ibmi:8076", "source 'x'", async () => undefined),
    ).rejects.toThrow(/mapepire-server \(unknown\) < required 2.6.0/);
    await expect(
      gate.require("ibmi:8076", "source 'x'", async () => "dev-build"),
    ).rejects.toBeInstanceOf(MapepireVersionError);
  });

  it("fails closed when the version cannot be read", async () => {
    const gate = new MapepireVersionGate();
    const failing = async () => {
      throw new TypeError("Unknown request type: getversion");
    };
    const outcome = gate.require("ibmi:8076", "source 'x'", failing);
    await expect(outcome).rejects.toThrow(
      "Could not read the mapepire-server version for source 'x' (TypeError); basic-query-only needs 2.6.0 or later, so the connection was not used. See https://ibm-d95bab6e.mintlify.app/migration/basic-query-only",
    );
    await expect(
      gate.require("ibmi:8076", "source 'x'", failing),
    ).rejects.toMatchObject({ code: JsonRpcErrorCode.InitializationFailed });
  });
});
