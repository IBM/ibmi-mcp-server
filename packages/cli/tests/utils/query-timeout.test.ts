/**
 * @fileoverview A system's `timeout` (seconds) becomes the pool's query
 * timeout, MCP_POOL_QUERY_TIMEOUT_MS, unless the shell sets that variable.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import type { ResolvedSystem } from "../../src/config/types.js";

function makeSystem(name: string, timeout: number): ResolvedSystem {
  return {
    name,
    source: "flag",
    config: {
      host: `${name}.example.com`,
      port: 8076,
      user: "MYUSER",
      basicQueryOnly: true,
      builtinFullAccessTools: true,
      confirm: false,
      timeout,
      maxRows: 5000,
      ignoreUnauthorized: false,
    },
  };
}

/** Imports the modules fresh, so they read the shell value set now. */
async function load(shellValue?: string) {
  vi.resetModules();
  if (shellValue === undefined) delete process.env.MCP_POOL_QUERY_TIMEOUT_MS;
  else process.env.MCP_POOL_QUERY_TIMEOUT_MS = shellValue;
  const { applySystemEnv } = await import("../../src/utils/connection.js");
  const { sessionFiles } = await import("../../src/session/paths.js");
  return { applySystemEnv, sessionFiles };
}

describe("query timeout of a system", () => {
  const originalEnv = { ...process.env };
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), "ibmi-timeout-"));
    process.env.HOME = home;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    rmSync(home, { recursive: true, force: true });
    vi.doUnmock("child_process");
  });

  it("sets MCP_POOL_QUERY_TIMEOUT_MS from the system's timeout", async () => {
    const { applySystemEnv } = await load();
    applySystemEnv(makeSystem("a", 120), "pw");
    expect(process.env.MCP_POOL_QUERY_TIMEOUT_MS).toBe("120000");
    // The next system of the same command gets its own value
    applySystemEnv(makeSystem("b", 5), "pw");
    expect(process.env.MCP_POOL_QUERY_TIMEOUT_MS).toBe("5000");
  });

  it("keeps a value set in the shell", async () => {
    const { applySystemEnv } = await load("90000");
    applySystemEnv(makeSystem("a", 120), "pw");
    expect(process.env.MCP_POOL_QUERY_TIMEOUT_MS).toBe("90000");
  });

  it("treats a blank shell value as unset", async () => {
    const { applySystemEnv } = await load("");
    applySystemEnv(makeSystem("a", 120), "pw");
    expect(process.env.MCP_POOL_QUERY_TIMEOUT_MS).toBe("120000");
  });

  it("gives a new session when the timeout changes", async () => {
    const { sessionFiles } = await load();
    const sixty = sessionFiles(makeSystem("a", 60), "1.0.0").socket;
    expect(sessionFiles(makeSystem("a", 60), "1.0.0").socket).toBe(sixty);
    expect(sessionFiles(makeSystem("a", 120), "1.0.0").socket).not.toBe(sixty);
  });

  it("keeps the session when only the overridden timeout changes", async () => {
    const { sessionFiles } = await load("90000");
    expect(sessionFiles(makeSystem("a", 120), "1.0.0").socket).toBe(
      sessionFiles(makeSystem("a", 60), "1.0.0").socket,
    );
  });

  it("passes the timeout to the session host", async () => {
    const spawn = vi.fn((..._args: unknown[]) => ({
      once: vi.fn(),
      unref: vi.fn(),
    }));
    vi.doMock("child_process", () => ({ spawn }));
    const { applySystemEnv, sessionFiles } = await load();
    const { spawnSessionHost } = await import("../../src/session/client.js");
    const system = makeSystem("a", 45);

    applySystemEnv(system, undefined);
    spawnSessionHost(system, sessionFiles(system, "1.0.0"));

    const options = spawn.mock.calls[0]![2] as { env: NodeJS.ProcessEnv };
    expect(options.env.MCP_POOL_QUERY_TIMEOUT_MS).toBe("45000");
  });
});
