/**
 * @fileoverview IBMiConnectionPool.setPoolSize: the size given before the
 * first query reaches the Mapepire pool.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type mapepire from "@ibm/mapepire-js";

type PoolOptions = ConstructorParameters<typeof mapepire.Pool>[0];

const { mockPoolInstance, MockPool } = vi.hoisted(() => {
  const mockQueryInstance = {
    execute: vi.fn().mockResolvedValue({ success: true, data: [{ A: 1 }] }),
    fetchMore: vi.fn(),
    close: vi.fn().mockResolvedValue(undefined),
  };
  const query = vi.fn(() => mockQueryInstance);
  const mockPoolInstance = {
    init: vi.fn().mockResolvedValue(undefined),
    end: vi.fn(),
    hasSpace: vi.fn(() => false),
    waitForJob: vi.fn(),
    query,
    jobs: [
      {
        getStatus: () => "ready",
        query,
        getRunningCount: () => 0,
        // The built-in pool is basic-query-only and checks the version.
        getVersion: async () => ({ success: true, version: "2.6.0" }),
      },
    ],
  };
  return {
    mockPoolInstance,
    MockPool: vi.fn(function (_options: PoolOptions) {
      return mockPoolInstance;
    }),
  };
});

vi.mock("@ibm/mapepire-js", () => ({
  default: { Pool: MockPool, getRootCertificate: vi.fn() },
}));

import "../../../src/utils/index.js";
import { IBMiConnectionPool } from "../../../src/ibmi-mcp-server/services/connectionPool.js";

const ENV_KEYS = ["DB2i_HOST", "DB2i_USER", "DB2i_PASS", "DB2i_SSH_KEY"];
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

describe("IBMiConnectionPool.setPoolSize", () => {
  beforeEach(() => {
    process.env.DB2i_HOST = "test-host";
    process.env.DB2i_USER = "testuser";
    process.env.DB2i_PASS = "testpass";
    delete process.env.DB2i_SSH_KEY;
    MockPool.mockClear();
    mockPoolInstance.init.mockClear();
  });

  afterEach(async () => {
    await IBMiConnectionPool.close();
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  it("opens a pool of one job when the size is one", async () => {
    IBMiConnectionPool.setPoolSize({ startingSize: 1, maxSize: 1 });

    await IBMiConnectionPool.executeQuery("VALUES 1");

    expect(MockPool).toHaveBeenCalledTimes(1);
    const options = MockPool.mock.calls[0]![0];
    expect(options.maxSize).toBe(1);
    expect(options.startingSize).toBe(1);
    // One sign-on only: no second init() for further starting jobs
    expect(mockPoolInstance.init).toHaveBeenCalledTimes(1);
  });
});
