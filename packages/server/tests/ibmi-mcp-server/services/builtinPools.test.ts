/**
 * @fileoverview The two built-in pools of IBMiConnectionPool: what each
 * sends as JDBC `access`, when the full-access one is used, and its errors.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type mapepire from "@ibm/mapepire-js";

type PoolOptions = ConstructorParameters<typeof mapepire.Pool>[0];

const { pools, MockPool, getVersion, init } = vi.hoisted(() => {
  const getVersion = vi.fn();
  const init = vi.fn();
  const pools: Array<{ options: PoolOptions }> = [];
  const MockPool = vi.fn(function (options: PoolOptions) {
    const queryInstance = {
      execute: vi.fn().mockResolvedValue({ success: true, data: [{ A: 1 }] }),
      fetchMore: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const query = vi.fn(() => queryInstance);
    const pool = {
      options,
      init,
      end: vi.fn(),
      hasSpace: vi.fn(() => false),
      waitForJob: vi.fn(),
      query,
      jobs: [
        {
          getStatus: () => "ready",
          query,
          getRunningCount: () => 0,
          getVersion,
        },
      ],
    };
    pools.push(pool);
    return pool;
  });
  return { pools, MockPool, getVersion, init };
});

vi.mock("@ibm/mapepire-js", () => ({
  default: { Pool: MockPool, getRootCertificate: vi.fn() },
}));

import "../../../src/utils/index.js";
import { IBMiConnectionPool } from "../../../src/ibmi-mcp-server/services/connectionPool.js";
import { mapepireVersionGate } from "../../../src/ibmi-mcp-server/services/basicQueryOnly.js";

const ENV_KEYS = [
  "DB2i_HOST",
  "DB2i_USER",
  "DB2i_PASS",
  "DB2i_SSH_KEY",
  "DB2i_JDBC_OPTIONS",
  "IBMI_BASIC_QUERY_ONLY",
  "IBMI_BUILTIN_FULL_ACCESS_TOOLS",
];
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

describe("built-in pools", () => {
  beforeEach(() => {
    for (const key of ENV_KEYS) delete process.env[key];
    process.env.DB2i_HOST = "test-host";
    process.env.DB2i_USER = "testuser";
    process.env.DB2i_PASS = "testpass";
    IBMiConnectionPool.setPoolSize({ startingSize: 1, maxSize: 1 });
    pools.length = 0;
    MockPool.mockClear();
    init.mockReset().mockResolvedValue(undefined);
    getVersion
      .mockReset()
      .mockResolvedValue({ success: true, version: "2.6.0" });
    mapepireVersionGate.reset();
  });

  afterEach(async () => {
    await IBMiConnectionPool.close();
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  it("the built-in pool is basic-query-only by default", async () => {
    await IBMiConnectionPool.executeQuery("VALUES 1");

    expect(pools).toHaveLength(1);
    expect(pools[0]!.options.opts).toEqual({ access: "read only" });
    expect(getVersion).toHaveBeenCalledTimes(1);
  });

  it("the built-in pool defaults to access=read call with IBMI_BASIC_QUERY_ONLY=false", async () => {
    process.env.IBMI_BASIC_QUERY_ONLY = "false";

    await IBMiConnectionPool.executeQuery("VALUES 1");

    expect(pools[0]!.options.opts).toEqual({ access: "read call" });
    expect(getVersion).not.toHaveBeenCalled();
  });

  it("keeps an explicit access when the built-in pool is not basic-query-only", async () => {
    process.env.IBMI_BASIC_QUERY_ONLY = "false";
    process.env.DB2i_JDBC_OPTIONS = "access=all;naming=system";

    await IBMiConnectionPool.executeQuery("VALUES 1");

    expect(pools[0]!.options.opts).toEqual({ access: "all", naming: "system" });
  });

  it("refuses a conflicting access in DB2i_JDBC_OPTIONS", async () => {
    process.env.DB2i_JDBC_OPTIONS = "access=all";

    await expect(IBMiConnectionPool.executeQuery("VALUES 1")).rejects.toThrow(
      "Conflicting JDBC option access=all for the built-in pool (DB2i_JDBC_OPTIONS)",
    );
    expect(pools).toHaveLength(0);
  });

  it("opens the full-access pool on its first statement, with access=read call", async () => {
    await IBMiConnectionPool.executeQuery("VALUES 1");
    expect(pools).toHaveLength(1);

    await IBMiConnectionPool.executeQuery("CALL X", [], undefined, undefined, {
      fullAccess: true,
    });

    expect(pools).toHaveLength(2);
    expect(pools[1]!.options.opts).toEqual({ access: "read call" });
    // Only the basic-query-only pool asks for the version.
    expect(getVersion).toHaveBeenCalledTimes(1);
  });

  it("uses the one built-in pool for fullAccess when basic-query-only is off", async () => {
    process.env.IBMI_BASIC_QUERY_ONLY = "false";

    await IBMiConnectionPool.executeQuery("VALUES 1");
    await IBMiConnectionPool.executeQuery("CALL X", [], undefined, undefined, {
      fullAccess: true,
    });

    expect(pools).toHaveLength(1);
  });

  it("opens the full-access pool as it does any other: mapepire-server refuses statements, not the connection", async () => {
    await IBMiConnectionPool.executeQuery("VALUES 1");

    await expect(
      IBMiConnectionPool.executeQuery("CALL X", [], undefined, undefined, {
        fullAccess: true,
      }),
    ).resolves.toBeDefined();
  });

  it("reports an init failure of the full-access pool as it is", async () => {
    // Its own credentials: an init failure holds back the pool's sign-on key.
    process.env.DB2i_USER = "failinguser";
    await IBMiConnectionPool.executeQuery("VALUES 1");
    init.mockRejectedValueOnce(new Error("Only basic queries are allowed"));

    const error = await IBMiConnectionPool.executeQuery(
      "CALL X",
      [],
      undefined,
      undefined,
      { fullAccess: true },
    ).catch((e: unknown) => e as Error);

    expect((error as Error).message).not.toMatch(
      /only accepts basic-query-only connections/,
    );
  });

  it("fails closed when the built-in pool's server is older than 2.6.0", async () => {
    getVersion.mockResolvedValue({ success: true, version: "2.5.1" });

    await expect(IBMiConnectionPool.executeQuery("VALUES 1")).rejects.toThrow(
      "mapepire-server 2.5.1 < required 2.6.0 for basic-query-only (the built-in pool)",
    );
  });
});
