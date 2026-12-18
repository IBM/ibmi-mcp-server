/**
 * @fileoverview `ibmi session-host`, the real session host command, over a
 * real socket: what it takes from the environment, how it runs statements on
 * the server's connection pool, and how it stops. The pool is faked.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import path from "path";
import { Readable } from "stream";

const { pool } = vi.hoisted(() => ({
  pool: {
    executeQuery: vi.fn(async (sql: string) => ({
      success: true,
      data: [{ SQL: sql }],
    })),
    executeQueryWithPagination: vi.fn(async () => ({
      success: true,
      data: [{ A: 1 }, { A: 2 }],
      truncated: false,
    })),
    close: vi.fn(async () => {}),
    setPoolSize: vi.fn(),
  },
}));

vi.mock("@ibm/ibmi-mcp-server/services", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ibm/ibmi-mcp-server/services")>()),
  IBMiConnectionPool: pool,
}));

import { createProgram } from "../../src/program.js";
import { sessionPoolSize } from "../../src/commands/session-host.js";
import type { ResolvedSystem } from "../../src/config/types.js";
import {
  SESSION_ENV,
  connectSession,
  listSessions,
  stopSession,
  type SessionClient,
} from "../../src/session/client.js";
import { ensurePrivateDir, sessionFiles } from "../../src/session/paths.js";
import { getVersion } from "../../src/version.js";

const unix = process.platform !== "win32";

describe.runIf(unix)("ibmi session-host", () => {
  const originalEnv = { ...process.env };
  let home: string;
  let system: ResolvedSystem;
  let exit: ReturnType<typeof vi.spyOn>;
  let client: SessionClient | undefined;

  /**
   * The sessions of this test. listSessions() also lists the user's own
   * sessions in /tmp/ibmi-<uid>, which a test must not touch.
   */
  const ownSessions = async () =>
    (await listSessions()).filter((s) => s.socket.startsWith(home));
  const stopOwnSessions = async () => {
    for (const session of await ownSessions()) {
      await stopSession(session.socket);
    }
  };

  /**
   * Runs `ibmi session-host` with the environment a command hands over, and
   * the password on its standard input for a Mapepire system.
   */
  const startHost = async (password?: string) => {
    // As the command that starts a host has set them (applySystemEnv), before
    // it names the session: they are part of its identity.
    process.env.IBMI_BASIC_QUERY_ONLY = String(system.config.basicQueryOnly);
    process.env.IBMI_BUILTIN_FULL_ACCESS_TOOLS = String(
      system.config.builtinFullAccessTools,
    );
    const files = sessionFiles(system, getVersion(), password);
    if (password !== undefined) {
      Object.defineProperty(process, "stdin", {
        value: Readable.from([password]),
        configurable: true,
      });
    }
    ensurePrivateDir(path.dirname(files.socket));
    process.env[SESSION_ENV.system] = JSON.stringify(system);
    process.env[SESSION_ENV.socket] = files.socket;
    process.env[SESSION_ENV.log] = files.log;
    await createProgram().parseAsync(["node", "ibmi", "session-host"]);
    return files;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    home = mkdtempSync("/tmp/ibmi-h-");
    process.env.HOME = home;
    process.env.DB2i_PASS = "from-the-shell";
    const key = path.join(home, "id_test");
    writeFileSync(key, "fake-private-key");
    system = {
      name: "dev",
      source: "flag",
      config: {
        host: "dev.example.com",
        port: 8076,
        user: "MYUSER",
        sshKey: key,
        sshTechnique: "cli",
        basicQueryOnly: true,
        builtinFullAccessTools: true,
        confirm: false,
        timeout: 60,
        maxRows: 5000,
        ignoreUnauthorized: true,
      },
    };
    // The host ends its process when it stops
    exit = vi
      .spyOn(process, "exit")
      .mockImplementation((() => undefined) as never);
  });

  afterEach(async () => {
    client?.close();
    client = undefined;
    await stopOwnSessions();
    exit.mockRestore();
    for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
      process.removeAllListeners(signal);
    }
    // Restore the real environment in place: a new process.env object would
    // no longer reach os.homedir(), which the session paths use
    for (const name of Object.keys(process.env)) {
      if (!(name in originalEnv)) delete process.env[name];
    }
    Object.assign(process.env, originalEnv);
    rmSync(home, { recursive: true, force: true });
  });

  it("connects with the system it is handed, over SSH and without a password", async () => {
    await startHost();
    client = await connectSession(system, { spawnHost: vi.fn() });

    expect(pool.executeQuery).toHaveBeenCalledWith(
      "SELECT 1 FROM SYSIBM.SYSDUMMY1",
      [],
      expect.objectContaining({ toolName: "session_open" }),
    );
    expect(process.env).toMatchObject({
      DB2i_HOST: "dev.example.com",
      DB2i_USER: "MYUSER",
      DB2i_SSH_KEY: system.config.sshKey,
      DB2i_SSH_TECHNIQUE: "cli",
    });
    expect(process.env.DB2i_PASS).toBeUndefined();
    expect(client.info).toMatchObject({
      system: "dev",
      transport: "ssh",
      technique: "cli",
      idleTimeoutSeconds: 300,
    });
    // An SSH session has one SQL job
    expect(pool.setPoolSize).toHaveBeenCalledWith(
      expect.objectContaining({ maxSize: 1 }),
    );
  });

  it("sizes a Mapepire session's pool from IBMI_SESSION_POOL_SIZE", () => {
    expect(sessionPoolSize()).toBe(4);
    process.env.IBMI_SESSION_POOL_SIZE = "8";
    expect(sessionPoolSize()).toBe(8);
    process.env.IBMI_SESSION_POOL_SIZE = "0";
    expect(sessionPoolSize()).toBe(4);
  });

  it("connects a Mapepire system with the password from its standard input, on a pool of jobs", async () => {
    const realStdin = process.stdin;
    delete process.env.DB2i_PASS;
    const { sshKey: _key, sshTechnique: _technique, ...config } = system.config;
    system = { ...system, config };
    try {
      await startHost("typed-password");
      client = await connectSession(system, {
        spawnHost: vi.fn(),
        password: "typed-password",
      });
    } finally {
      Object.defineProperty(process, "stdin", {
        value: realStdin,
        configurable: true,
      });
    }

    expect(pool.setPoolSize).toHaveBeenCalledWith({
      startingSize: 1,
      maxSize: 4,
      growWhenBusy: 0,
    });
    expect(process.env.DB2i_PASS).toBe("typed-password");
    expect(process.env.DB2i_SSH_KEY).toBeUndefined();
    expect(client.info).toMatchObject({ system: "dev", transport: "mapepire" });
    expect(client.info.technique).toBeUndefined();
  });

  it("runs single-fetch and paginated statements on the pool", async () => {
    await startHost();
    client = await connectSession(system, { spawnHost: vi.fn() });

    await expect(
      client.executeQuery(
        "SELECT 1",
        ["p"],
        { toolName: "execute_sql" } as never,
        25,
      ),
    ).resolves.toEqual({ success: true, data: [{ SQL: "SELECT 1" }] });
    await expect(
      client.executeQueryWithPagination("SELECT 2", undefined, undefined, 500),
    ).resolves.toMatchObject({ data: [{ A: 1 }, { A: 2 }] });

    expect(pool.executeQuery).toHaveBeenLastCalledWith(
      "SELECT 1",
      ["p"],
      expect.objectContaining({ toolName: "execute_sql" }),
      25,
    );
    expect(pool.executeQueryWithPagination).toHaveBeenCalledWith(
      "SELECT 2",
      undefined,
      expect.anything(),
      500,
    );
  });

  it("runs fullAccess statements on the full-access built-in pool", async () => {
    await startHost();
    client = await connectSession(system, { spawnHost: vi.fn() });

    await client.executeQueryWithPagination(
      "CALL QSYS2.GENERATE_SQL(?)",
      ["T"],
      undefined,
      500,
      { fullAccess: true },
    );
    await client.executeQuery("SELECT 3", [], undefined, undefined, {
      fullAccess: true,
    });

    expect(pool.executeQueryWithPagination).toHaveBeenLastCalledWith(
      "CALL QSYS2.GENERATE_SQL(?)",
      ["T"],
      expect.anything(),
      500,
      { fullAccess: true },
    );
    expect(pool.executeQuery).toHaveBeenLastCalledWith(
      "SELECT 3",
      [],
      expect.anything(),
      undefined,
      { fullAccess: true },
    );
  });

  it("takes its idle time from IBMI_SESSION_IDLE_SECONDS, and ignores a bad value", async () => {
    process.env.IBMI_SESSION_IDLE_SECONDS = "90";
    await startHost();
    client = await connectSession(system, { spawnHost: vi.fn() });
    expect(client.info.idleTimeoutSeconds).toBe(90);
    client.close();
    await stopOwnSessions();

    process.env.IBMI_SESSION_IDLE_SECONDS = "soon";
    await startHost();
    client = await connectSession(system, { spawnHost: vi.fn() });
    expect(client.info.idleTimeoutSeconds).toBe(300);
  });

  it("closes the pool, removes its socket and exits when it is closed", async () => {
    const files = await startHost();
    client = await connectSession(system, { spawnHost: vi.fn() });

    await expect(stopSession(files.socket)).resolves.toBe(true);
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    expect(pool.close).toHaveBeenCalled();
    expect(await ownSessions()).toEqual([]);
  });

  it("does nothing when it is started by hand", async () => {
    delete process.env[SESSION_ENV.system];
    const stderr = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    await createProgram().parseAsync(["node", "ibmi", "session-host"]);
    expect(stderr).toHaveBeenCalledWith(
      expect.stringContaining("started by other commands"),
    );
    expect(process.exitCode).toBe(2);
    process.exitCode = undefined;
    stderr.mockRestore();
  });
});
