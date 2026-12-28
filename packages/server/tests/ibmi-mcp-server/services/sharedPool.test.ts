/**
 * @fileoverview A pool whose connections serve several callers at once, as
 * the CLI's session host does: when it adds a connection, and what a slow
 * statement on one connection does to the statements on the others.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A mapepire job that tracks its running statements like the real one. */
function fakeJob(execute: () => Promise<unknown>) {
  let running = 0;
  const job = {
    status: "ready",
    getStatus: () => job.status,
    getRunningCount: () => running,
    query: vi.fn(() => ({
      execute: vi.fn(async () => {
        running++;
        job.status = "busy";
        try {
          return await execute();
        } finally {
          running--;
          if (job.status === "busy" && running === 0) job.status = "ready";
        }
      }),
      fetchMore: vi.fn(() => new Promise(() => {})),
      close: vi.fn().mockResolvedValue(undefined),
    })),
    close: vi.fn(async () => {
      job.status = "ended";
    }),
  };
  return job;
}

const { pools, MockPool } = vi.hoisted(() => {
  const pools: Array<Record<string, unknown> & { jobs: unknown[] }> = [];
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
import { config } from "../../../src/config/index.js";
import {
  BaseConnectionPool,
  type PoolConnectionConfig,
} from "../../../src/ibmi-mcp-server/services/baseConnectionPool.js";
import { JsonRpcErrorCode } from "../../../src/types-global/errors.js";

class TestPool extends BaseConnectionPool<string> {
  register(poolConfig: PoolConnectionConfig) {
    return this.initializePool("p", poolConfig, {} as never);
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
  maxSize: 4,
};

const ok = () =>
  Promise.resolve({ success: true, data: [{ A: 1 }], is_done: true });
const tick = () => new Promise((resolve) => setTimeout(resolve, 10));
const never = () => new Promise<never>(() => {});

/** The error a promise rejects with, without an unhandled rejection. */
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error("expected a rejection");
    },
    (error: { code?: unknown; message: string }) => error,
  );

describe("a pool shared by several callers", () => {
  const originalTimeout = config.poolTimeouts.queryTimeoutMs;

  beforeEach(() => {
    pools.length = 0;
    MockPool.mockClear();
  });
  afterEach(async () => {
    config.poolTimeouts.queryTimeoutMs = originalTimeout;
    vi.useRealTimers();
    await BaseConnectionPool.shutdownAll();
  });

  it("runs a second statement at once on a new connection with growWhenBusy 0", async () => {
    const busy = fakeJob(never);
    const added = fakeJob(ok);
    const jobs: unknown[] = [busy];
    const waitForJob = vi.fn(async () => {
      jobs.push(added);
      return added;
    });
    pools.push({ jobs, hasSpace: () => jobs.length < 4, waitForJob });
    const pool = new TestPool();
    await pool.register({ ...CONFIG, growWhenBusy: 0 });

    void pool.run("CALL SLOW()").catch(() => undefined);
    await tick();
    await expect(pool.run("VALUES 2")).resolves.toMatchObject({
      data: [{ A: 1 }],
    });
    expect(waitForJob).toHaveBeenCalledTimes(1);
    expect(added.query).toHaveBeenCalledTimes(1);
    expect(busy.query).toHaveBeenCalledTimes(1);
  });

  it("waits for three statements on one connection by default", async () => {
    const busy = fakeJob(never);
    const waitForJob = vi.fn(() => new Promise(() => {}));
    pools.push({ jobs: [busy], hasSpace: () => true, waitForJob });
    const pool = new TestPool();
    await pool.register(CONFIG);

    void pool.run("CALL SLOW()").catch(() => undefined);
    await tick();
    void pool.run("VALUES 2").catch(() => undefined);
    await tick();
    expect(waitForJob).not.toHaveBeenCalled();
  });

  it("closes only the connection of a slow statement while the others answer", async () => {
    vi.useFakeTimers();
    config.poolTimeouts.queryTimeoutMs = 1_000;
    const slow = fakeJob(never);
    const quick = fakeJob(ok);
    const end = vi.fn();
    pools.push({ jobs: [slow, quick], end });
    const pool = new TestPool();
    await pool.register(CONFIG);

    const timedOut = failure(pool.run("CALL SLOW()"));
    await vi.advanceTimersByTimeAsync(500);
    // Another caller's statement runs on the other connection and answers
    await expect(pool.run("VALUES 2")).resolves.toMatchObject({
      data: [{ A: 1 }],
    });
    await vi.advanceTimersByTimeAsync(501);

    expect((await timedOut).code).toBe(JsonRpcErrorCode.Timeout);
    expect(slow.close).toHaveBeenCalled();
    expect(end).not.toHaveBeenCalled();
    // The next statement runs on the connection that is left
    await expect(pool.run("VALUES 3")).resolves.toMatchObject({
      data: [{ A: 1 }],
    });
    expect(quick.query).toHaveBeenCalledTimes(2);
    expect(slow.query).toHaveBeenCalledTimes(1);
    expect(MockPool).toHaveBeenCalledTimes(1);
  });

  it("closes only the slow connection when another connection is still in the pool", async () => {
    vi.useFakeTimers();
    config.poolTimeouts.queryTimeoutMs = 1_000;
    const slow = fakeJob(never);
    const other = fakeJob(ok);
    const end = vi.fn();
    pools.push({ jobs: [slow, other], end });
    const pool = new TestPool();
    await pool.register(CONFIG);

    const timedOut = failure(pool.run("CALL SLOW()"));
    await vi.advanceTimersByTimeAsync(1_001);

    expect((await timedOut).code).toBe(JsonRpcErrorCode.Timeout);
    expect(slow.close).toHaveBeenCalled();
    expect(end).not.toHaveBeenCalled();
    await expect(pool.run("VALUES 2")).resolves.toMatchObject({
      data: [{ A: 1 }],
    });
    expect(other.query).toHaveBeenCalledTimes(1);
  });

  it("closes only the paged connection when its later page times out", async () => {
    vi.useFakeTimers();
    config.poolTimeouts.queryTimeoutMs = 1_000;
    // The first page arrives after 300 ms, the next one never does
    const paged = fakeJob(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () => resolve({ success: true, data: [{ A: 1 }], is_done: false }),
            300,
          ),
        ),
    );
    const other = fakeJob(ok);
    const end = vi.fn();
    pools.push({ jobs: [paged, other], end });
    const pool = new TestPool();
    await pool.register(CONFIG);

    const timedOut = failure(pool.runPaginated("SELECT * FROM BIG"));
    await vi.advanceTimersByTimeAsync(1_301);

    expect((await timedOut).code).toBe(JsonRpcErrorCode.Timeout);
    expect(paged.close).toHaveBeenCalled();
    expect(end).not.toHaveBeenCalled();
  });

  it("closes the whole pool when its last connection times out", async () => {
    vi.useFakeTimers();
    config.poolTimeouts.queryTimeoutMs = 1_000;
    const end = vi.fn();
    pools.push({ jobs: [fakeJob(never)], end });
    const pool = new TestPool();
    await pool.register(CONFIG);

    const timedOut = failure(pool.run("CALL SLOW()"));
    await vi.advanceTimersByTimeAsync(1_001);

    expect((await timedOut).code).toBe(JsonRpcErrorCode.Timeout);
    expect(end).toHaveBeenCalled();
  });

  it("gives statements that wait for one new connection different connections", async () => {
    const busy = fakeJob(never);
    const added = [fakeJob(never), fakeJob(never)];
    const jobs: unknown[] = [busy];
    let release!: () => void;
    const opened = new Promise<void>((resolve) => (release = resolve));
    const waitForJob = vi.fn(async () => {
      await opened;
      await tick();
      const job = added.shift()!;
      jobs.push(job);
      return job;
    });
    pools.push({ jobs, hasSpace: () => jobs.length < 4, waitForJob });
    const pool = new TestPool();
    await pool.register({ ...CONFIG, growWhenBusy: 0 });

    void pool.run("CALL SLOW(1)").catch(() => undefined);
    await tick();
    void pool.run("CALL SLOW(2)").catch(() => undefined);
    void pool.run("CALL SLOW(3)").catch(() => undefined);
    await tick();
    release();
    await vi.waitFor(() => expect(jobs).toHaveLength(3));
    await tick();

    // The two waited for the same new connection: one runs on it, and the
    // other waits for the next one instead of queuing behind a statement
    expect(busy.query).toHaveBeenCalledTimes(1);
    for (const job of jobs.slice(1) as Array<ReturnType<typeof fakeJob>>) {
      expect(job.query).toHaveBeenCalledTimes(1);
    }
  });
});
