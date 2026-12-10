import { describe, it, expect, afterEach, vi } from "vitest";
import { connectSystem } from "../../src/utils/connection.js";
import type { ResolvedSystem } from "../../src/config/types.js";

describe("connectSystem", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    // Restore original env vars
    process.env = { ...originalEnv };
  });

  const testSystem: ResolvedSystem = {
    name: "test",
    config: {
      host: "test400.example.com",
      port: 8076,
      user: "TESTUSER",
      password: "testpass",
      readOnly: false,
      confirm: false,
      timeout: 60,
      maxRows: 5000,
      ignoreUnauthorized: true,
      // These tests cover the DB2i_* variables, not the session
      keepSession: false,
    },
    source: "flag",
  };

  const verifyingSystem: ResolvedSystem = {
    ...testSystem,
    config: { ...testSystem.config, ignoreUnauthorized: false },
  };

  it("should set DB2i_HOST env var", async () => {
    const cleanup = await connectSystem(testSystem);
    expect(process.env.DB2i_HOST).toBe("test400.example.com");
    await cleanup();
  });

  it("should set DB2i_PORT env var", async () => {
    const cleanup = await connectSystem(testSystem);
    expect(process.env.DB2i_PORT).toBe("8076");
    await cleanup();
  });

  it("should set a non-default DB2i_PORT from system config", async () => {
    const system: ResolvedSystem = {
      ...testSystem,
      config: { ...testSystem.config, port: 8077 },
    };
    const cleanup = await connectSystem(system);
    expect(process.env.DB2i_PORT).toBe("8077");
    await cleanup();
  });

  it("should set DB2i_USER env var", async () => {
    const cleanup = await connectSystem(testSystem);
    expect(process.env.DB2i_USER).toBe("TESTUSER");
    await cleanup();
  });

  it("should set DB2i_PASS env var", async () => {
    const cleanup = await connectSystem(testSystem);
    expect(process.env.DB2i_PASS).toBe("testpass");
    await cleanup();
  });

  it("should set DB2i_IGNORE_UNAUTHORIZED env var", async () => {
    const cleanup = await connectSystem(testSystem);
    expect(process.env.DB2i_IGNORE_UNAUTHORIZED).toBe("true");
    await cleanup();
  });

  it("should set ignoreUnauthorized to false when configured", async () => {
    const cleanup = await connectSystem(verifyingSystem);
    expect(process.env.DB2i_IGNORE_UNAUTHORIZED).toBe("false");
    await cleanup();
  });

  it("should set DB2i_CA_FILE from the system's caFile", async () => {
    process.env.DB2i_SERVER_CERT_FILE = "/stale/server.pem";
    const system: ResolvedSystem = {
      ...verifyingSystem,
      config: { ...verifyingSystem.config, caFile: "/etc/ibmi/dev-ca.pem" },
    };
    const cleanup = await connectSystem(system);
    expect(process.env.DB2i_CA_FILE).toBe("/etc/ibmi/dev-ca.pem");
    expect(process.env.DB2i_SERVER_CERT_FILE).toBeUndefined();
    await cleanup();
  });

  describe("with a certificate file in the shell", () => {
    /** Loads the module as the CLI does at start, with the shell's file set. */
    async function loadWithShellCaFile() {
      vi.resetModules();
      process.env.DB2i_CA_FILE = "/shell/ca.pem";
      return import("../../src/utils/connection.js");
    }

    afterEach(() => {
      vi.resetModules();
    });

    it("gives it to a verifying system that has no caFile", async () => {
      const { connectSystem } = await loadWithShellCaFile();
      const cleanup = await connectSystem(verifyingSystem);
      expect(process.env.DB2i_CA_FILE).toBe("/shell/ca.pem");
      await cleanup();
    });

    it("keeps it from a system that does not verify, and returns it to the next one", async () => {
      const { connectSystem } = await loadWithShellCaFile();

      const cleanup = await connectSystem(testSystem);
      expect(process.env.DB2i_CA_FILE).toBeUndefined();
      await cleanup();

      const cleanupNext = await connectSystem(verifyingSystem);
      expect(process.env.DB2i_CA_FILE).toBe("/shell/ca.pem");
      await cleanupNext();
    });

    it("gives no file to an SSH system", async () => {
      await loadWithShellCaFile();
      const { systemTrustFiles } =
        await import("../../src/config/trust-files.js");
      expect(
        systemTrustFiles({ ...verifyingSystem.config, sshKey: "~/.ssh/id" }),
      ).toEqual({});
    });
  });

  it("should expand env var references in password", async () => {
    process.env.MY_TEST_PASS = "expanded-password";
    const system: ResolvedSystem = {
      ...testSystem,
      config: { ...testSystem.config, password: "${MY_TEST_PASS}" },
    };
    const cleanup = await connectSystem(system);
    expect(process.env.DB2i_PASS).toBe("expanded-password");
    await cleanup();
  });

  it("should return a cleanup function", async () => {
    const cleanup = await connectSystem(testSystem);
    expect(typeof cleanup).toBe("function");
    // Cleanup should not throw even without a real pool
    await expect(cleanup()).resolves.toBeUndefined();
  });

  it("should run as the current user with no credentials for --as-current", async () => {
    process.env.DB2i_HOST = "stale.example.com";
    process.env.DB2i_USER = "STALE";
    process.env.DB2i_PASS = "stale";
    process.env.DB2i_SSH_KEY = "/stale/key";
    const current: ResolvedSystem = {
      name: "*CURRENT",
      // No password: connectSystem must not try to resolve or prompt for one.
      config: { ...testSystem.config, host: "localhost", password: undefined },
      source: "current-user",
    };

    const cleanup = await connectSystem(current);

    expect(process.env.DB2i_AS_CURRENT).toBe("true");
    expect(process.env.DB2i_HOST).toBeUndefined();
    expect(process.env.DB2i_USER).toBeUndefined();
    expect(process.env.DB2i_PASS).toBeUndefined();
    expect(process.env.DB2i_SSH_KEY).toBeUndefined();
    await expect(cleanup()).resolves.toBeUndefined();
  });

  it("should clear the current-user marker for any other system", async () => {
    process.env.DB2i_AS_CURRENT = "true";
    const cleanup = await connectSystem(testSystem);
    expect(process.env.DB2i_AS_CURRENT).toBeUndefined();
    await cleanup();
  });
});
