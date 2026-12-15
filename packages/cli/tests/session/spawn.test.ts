/**
 * @fileoverview What a command hands to a new session host process.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import path from "path";

const { spawn, unref, stdin, kill } = vi.hoisted(() => {
  const unref = vi.fn();
  const kill = vi.fn();
  const stdin = { on: vi.fn(), end: vi.fn() };
  return {
    unref,
    stdin,
    kill,
    spawn: vi.fn(() => ({ unref, once: vi.fn(), stdin, kill })),
  };
});
vi.mock("child_process", () => ({ spawn }));

import { SESSION_ENV, spawnSessionHost } from "../../src/session/client.js";
import { sessionFiles } from "../../src/session/paths.js";
import type { ResolvedSystem } from "../../src/config/types.js";

describe("spawnSessionHost", () => {
  const system: ResolvedSystem = {
    name: "dev",
    source: "flag",
    config: {
      host: "dev.example.com",
      port: 8076,
      user: "MYUSER",
      password: "s3cret-pass",
      sshKey: "~/.ssh/id_ed25519",
      basicQueryOnly: true,
      builtinFullAccessTools: true,
      confirm: false,
      timeout: 60,
      maxRows: 5000,
      ignoreUnauthorized: true,
    },
  };

  it("starts a detached `ibmi session-host` with the system but not its password", () => {
    spawnSessionHost(system, { socket: "/run/dev.sock", log: "/run/dev.log" });

    const [command, args, options] = spawn.mock.calls[0] as unknown as [
      string,
      string[],
      { detached: boolean; stdio: string[]; env: Record<string, string> },
    ];
    expect(command).toBe(process.execPath);
    expect(args[0]).toMatch(/index\.js$/);
    expect(args[1]).toBe("session-host");
    expect(options).toMatchObject({
      detached: true,
      stdio: ["ignore", "ignore", "ignore"],
    });
    expect(stdin.end).not.toHaveBeenCalled();
    expect(unref).toHaveBeenCalled();

    const env = options.env;
    expect(env[SESSION_ENV.socket]).toBe("/run/dev.sock");
    expect(env[SESSION_ENV.log]).toBe("/run/dev.log");
    expect(env["MCP_POOL_IDLE_TIMEOUT_MS"]).toBe("0");
    const handed = JSON.parse(env[SESSION_ENV.system]!) as ResolvedSystem;
    expect(handed.config).toMatchObject({
      host: "dev.example.com",
      user: "MYUSER",
      sshKey: "~/.ssh/id_ed25519",
    });
    expect(env[SESSION_ENV.system]).not.toContain("s3cret-pass");
  });

  it("hands a Mapepire system's password over standard input only", () => {
    spawn.mockClear();
    const { sshKey: _key, ...config } = system.config;
    process.env.DB2i_PASS = "typed-password";
    process.env.PROD_PASS = "typed-password";
    spawnSessionHost(
      // As the config loader hands it over: ${PROD_PASS} already expanded
      { ...system, config: { ...config, password: "typed-password" } },
      { socket: "/run/prod.sock", log: "/run/prod.log" },
      "typed-password",
    );

    const [, , options] = spawn.mock.calls[0] as unknown as [
      string,
      string[],
      { stdio: string[]; env: Record<string, string> },
    ];
    expect(options.stdio[0]).toBe("pipe");
    expect(stdin.end).toHaveBeenCalledWith("typed-password");
    expect(JSON.stringify(options.env)).not.toContain("typed-password");
    expect(JSON.stringify(options.env)).not.toContain("s3cret-pass");
    expect(options.env).not.toHaveProperty("DB2i_PASS");
    expect(options.env).not.toHaveProperty("PROD_PASS");
    delete process.env.DB2i_PASS;
    delete process.env.PROD_PASS;
  });

  it("reports a host that could not be started as exited", () => {
    spawn.mockClear();
    const host = spawnSessionHost(system, {
      socket: "/run/dev.sock",
      log: "/run/dev.log",
    });
    expect(host()).toBe(false);

    // As when the OS refuses the new process (EAGAIN, EACCES)
    const child = spawn.mock.results[0]!.value as {
      once: ReturnType<typeof vi.fn>;
    };
    const onError = child.once.mock.calls.find(
      ([event]) => event === "error",
    )?.[1] as ((error: Error) => void) | undefined;
    expect(onError).toBeTypeOf("function");
    onError!(new Error("spawn EAGAIN"));
    expect(host()).toBe(true);
  });

  it("ends the host it started, unless that one has exited", () => {
    spawn.mockClear();
    kill.mockClear();
    const host = spawnSessionHost(system, {
      socket: "/run/dev.sock",
      log: "/run/dev.log",
    });
    host.kill();
    expect(kill).toHaveBeenCalledTimes(1);
  });
});

describe("sessionFiles", () => {
  const originalHome = process.env.HOME;
  let home: string;

  // The password digest keeps a secret under ~/.ibmi/run: never the real one
  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), "ibmi-paths-"));
    process.env.HOME = home;
  });
  afterEach(() => {
    process.env.HOME = originalHome;
    rmSync(home, { recursive: true, force: true });
  });

  const prod: ResolvedSystem = {
    name: "prod",
    source: "flag",
    config: {
      host: "prod.example.com",
      port: 8076,
      user: "PRODUSER",
      basicQueryOnly: true,
      builtinFullAccessTools: true,
      confirm: false,
      timeout: 60,
      maxRows: 5000,
      ignoreUnauthorized: true,
    },
  };

  it("gives a Mapepire system a new session for a new password, port or TLS setting", () => {
    const base = sessionFiles(prod, "1.0.0", "one").socket;
    expect(sessionFiles(prod, "1.0.0", "one").socket).toBe(base);
    expect(sessionFiles(prod, "1.0.0", "two").socket).not.toBe(base);
    expect(
      sessionFiles(
        { ...prod, config: { ...prod.config, port: 8077 } },
        "1.0.0",
        "one",
      ).socket,
    ).not.toBe(base);
    expect(
      sessionFiles(
        { ...prod, config: { ...prod.config, ignoreUnauthorized: false } },
        "1.0.0",
        "one",
      ).socket,
    ).not.toBe(base);
    expect(base).not.toContain("one");
  });

  it("gives a new session for another certificate file, or a changed one", () => {
    const verifying = (caFile?: string): ResolvedSystem => ({
      ...prod,
      config: { ...prod.config, ignoreUnauthorized: false, caFile },
    });
    const socketFor = (caFile?: string) =>
      sessionFiles(verifying(caFile), "1.0.0", "one").socket;
    const ca = path.join(home, "ca.pem");
    const other = path.join(home, "other.pem");
    writeFileSync(ca, "first");
    utimesSync(ca, 1000, 1000);
    writeFileSync(other, "first");
    utimesSync(other, 1000, 1000);

    const base = socketFor(ca);
    expect(socketFor(ca)).toBe(base);
    expect(socketFor(undefined)).not.toBe(base);
    expect(socketFor(other)).not.toBe(base);

    utimesSync(ca, 2000, 2000);
    expect(socketFor(ca)).not.toBe(base);
  });

  it("gives a new session for a certificate file in the shell", async () => {
    const verifying: ResolvedSystem = {
      ...prod,
      config: { ...prod.config, ignoreUnauthorized: false },
    };
    const socketWithShellFile = async (file: string) => {
      vi.resetModules();
      vi.stubEnv("DB2i_SERVER_CERT_FILE", "");
      vi.stubEnv("DB2i_CA_FILE", file);
      const paths = await import("../../src/session/paths.js");
      return paths.sessionFiles(verifying, "1.0.0", "one").socket;
    };
    try {
      const base = await socketWithShellFile("/shell/ca.pem");
      expect(await socketWithShellFile("/shell/ca.pem")).toBe(base);
      expect(await socketWithShellFile("/shell/other.pem")).not.toBe(base);
      expect(await socketWithShellFile("")).not.toBe(base);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it("makes the secret in one step and refuses an empty one", () => {
    sessionFiles(prod, "1.0.0", "one");
    const run = path.join(home, ".ibmi", "run");
    // No half-written file under another name is left behind
    expect(readdirSync(run)).toEqual(["secret"]);
    expect(statSync(path.join(run, "secret")).size).toBe(64);

    // An empty secret would key the digest with nothing
    writeFileSync(path.join(run, "secret"), "");
    expect(() => sessionFiles(prod, "1.0.0", "one")).toThrow(/is empty/);
  });

  it("keys the password digest with a secret of the user, kept private", () => {
    const base = sessionFiles(prod, "1.0.0", "one").socket;
    const secret = path.join(home, ".ibmi", "run", "secret");
    if (process.platform !== "win32") {
      expect(statSync(secret).mode & 0o777).toBe(0o600);
    }

    // Another user's secret gives another name for the same password
    writeFileSync(secret, "another-secret");
    expect(sessionFiles(prod, "1.0.0", "one").socket).not.toBe(base);
  });
});
