/**
 * @fileoverview A connection whose IBM i job was ended while its WebSocket
 * stayed open: mapepire-server answers every statement with "Not connected".
 * The pool closes that connection and runs the statement once more on a new
 * one, instead of failing every later statement.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";

/** A mapepire job whose statements fail or succeed, as given. */
function fakeJob(execute: () => Promise<unknown>) {
  const job = {
    status: "ready",
    getStatus: () => job.status,
    getRunningCount: () => 0,
    query: vi.fn(() => ({
      execute: vi.fn(execute),
      fetchMore: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    })),
    close: vi.fn(async () => {
      job.status = "ended";
    }),
  };
  return job;
}

const { pools, MockPool } = vi.hoisted(() => {
  const pools: Array<{ jobs: unknown[] }> = [];
  return {
    pools,
    MockPool: vi.fn(function () {
      const next = pools.shift();
      if (!next) throw new Error("no more pools");
      return {
        init: vi.fn().mockResolvedValue(undefined),
        end: vi.fn(),
        hasSpace: () => false,
        waitForJob: vi.fn(),
        ...next,
      };
    }),
  };
});

vi.mock("@ibm/mapepire-js", () => ({
  default: { Pool: MockPool, getRootCertificate: vi.fn() },
}));

import "../../../src/utils/index.js";
import {
  BaseConnectionPool,
  type PoolConnectionConfig,
} from "../../../src/ibmi-mcp-server/services/baseConnectionPool.js";

class TestPool extends BaseConnectionPool<string> {
  register(config: PoolConnectionConfig) {
    return this.initializePool("p", config, {} as never);
  }
  run(sql: string) {
    return this.executeQuery("p", sql);
  }
  runPaginated(sql: string) {
    return this.executeQueryWithPagination("p", sql);
  }
}

const CONFIG: PoolConnectionConfig = {
  host: "test-host",
  user: "testuser",
  password: "testpass",
  startingSize: 1,
  maxSize: 1,
};

const notConnected = () => Promise.reject(new Error("Not connected, , 0"));
const ok = () =>
  Promise.resolve({ success: true, data: [{ A: 1 }], is_done: true });

describe("a connection whose IBM i job was ended", () => {
  beforeEach(() => {
    pools.length = 0;
    MockPool.mockClear();
  });

  it("is closed, and the statement runs on a new connection", async () => {
    const lost = fakeJob(notConnected);
    const fresh = fakeJob(ok);
    pools.push({ jobs: [lost] }, { jobs: [fresh] });
    const pool = new TestPool();
    await pool.register(CONFIG);

    await expect(pool.run("VALUES 1")).resolves.toMatchObject({
      data: [{ A: 1 }],
    });
    expect(lost.close).toHaveBeenCalled();
    expect(MockPool).toHaveBeenCalledTimes(2);
    expect(fresh.query).toHaveBeenCalledTimes(1);
  });

  it("is replaced for a paginated statement too", async () => {
    pools.push({ jobs: [fakeJob(notConnected)] }, { jobs: [fakeJob(ok)] });
    const pool = new TestPool();
    await pool.register(CONFIG);

    await expect(pool.runPaginated("VALUES 1")).resolves.toMatchObject({
      data: [{ A: 1 }],
    });
  });

  it("is retried once only", async () => {
    pools.push(
      { jobs: [fakeJob(notConnected)] },
      { jobs: [fakeJob(notConnected)] },
    );
    const pool = new TestPool();
    await pool.register(CONFIG);

    await expect(pool.run("VALUES 1")).rejects.toThrow(/Not connected/);
    expect(MockPool).toHaveBeenCalledTimes(2);
  });

  it("does not retry other errors", async () => {
    const failing = fakeJob(() =>
      Promise.reject(new Error("[SQL0204] NOPE in QGPL type *FILE not found.")),
    );
    pools.push({ jobs: [failing] });
    const pool = new TestPool();
    await pool.register(CONFIG);

    await expect(pool.run("SELECT * FROM NOPE")).rejects.toThrow(/SQL0204/);
    expect(failing.close).not.toHaveBeenCalled();
    expect(MockPool).toHaveBeenCalledTimes(1);
  });
});
