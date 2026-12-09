/**
 * @fileoverview config.poolTimeouts.queryTimeoutMs reads
 * MCP_POOL_QUERY_TIMEOUT_MS at each use, so the CLI can set it after the
 * config module is imported.
 */

import { afterEach, describe, expect, it } from "vitest";
import { config } from "../../src/config/index.js";

describe("config.poolTimeouts.queryTimeoutMs", () => {
  const original = process.env.MCP_POOL_QUERY_TIMEOUT_MS;

  afterEach(() => {
    if (original === undefined) delete process.env.MCP_POOL_QUERY_TIMEOUT_MS;
    else process.env.MCP_POOL_QUERY_TIMEOUT_MS = original;
  });

  it("defaults to 30000 when the variable is unset", () => {
    delete process.env.MCP_POOL_QUERY_TIMEOUT_MS;
    expect(config.poolTimeouts.queryTimeoutMs).toBe(30_000);
  });

  it("reads a value set after the module was imported", () => {
    process.env.MCP_POOL_QUERY_TIMEOUT_MS = "120000";
    expect(config.poolTimeouts.queryTimeoutMs).toBe(120_000);
    process.env.MCP_POOL_QUERY_TIMEOUT_MS = "0";
    expect(config.poolTimeouts.queryTimeoutMs).toBe(0);
  });

  it("keeps the startup value when the variable is invalid", () => {
    process.env.MCP_POOL_QUERY_TIMEOUT_MS = "abc";
    expect(config.poolTimeouts.queryTimeoutMs).toBe(30_000);
  });
});
