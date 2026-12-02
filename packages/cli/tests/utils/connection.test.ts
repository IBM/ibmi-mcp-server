import { describe, it, expect, afterEach } from "vitest";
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
    },
    source: "flag",
  };

  function clearCertEnv(): void {
    delete process.env.DB2i_SERVER_CERT_FILE;
    delete process.env.DB2i_CA_FILE;
  }

  it("should set DB2i_HOST env var", async () => {
    clearCertEnv();
    const cleanup = await connectSystem(testSystem);
    expect(process.env.DB2i_HOST).toBe("test400.example.com");
    await cleanup();
  });

  it("should set DB2i_PORT env var", async () => {
    clearCertEnv();
    const cleanup = await connectSystem(testSystem);
    expect(process.env.DB2i_PORT).toBe("8076");
    await cleanup();
  });

  it("should set a non-default DB2i_PORT from system config", async () => {
    clearCertEnv();
    const system: ResolvedSystem = {
      ...testSystem,
      config: { ...testSystem.config, port: 8077 },
    };
    const cleanup = await connectSystem(system);
    expect(process.env.DB2i_PORT).toBe("8077");
    await cleanup();
  });

  it("should set DB2i_USER env var", async () => {
    clearCertEnv();
    const cleanup = await connectSystem(testSystem);
    expect(process.env.DB2i_USER).toBe("TESTUSER");
    await cleanup();
  });

  it("should set DB2i_PASS env var", async () => {
    clearCertEnv();
    const cleanup = await connectSystem(testSystem);
    expect(process.env.DB2i_PASS).toBe("testpass");
    await cleanup();
  });

  it("should set DB2i_IGNORE_UNAUTHORIZED env var", async () => {
    clearCertEnv();
    const cleanup = await connectSystem(testSystem);
    expect(process.env.DB2i_IGNORE_UNAUTHORIZED).toBe("true");
    await cleanup();
  });

  it("should set ignoreUnauthorized to false when configured", async () => {
    const system: ResolvedSystem = {
      ...testSystem,
      config: { ...testSystem.config, ignoreUnauthorized: false },
    };
    const cleanup = await connectSystem(system);
    expect(process.env.DB2i_IGNORE_UNAUTHORIZED).toBe("false");
    await cleanup();
  });

  it("refuses ignoreUnauthorized when a cert env file is set", async () => {
    process.env.DB2i_CA_FILE = "/tmp/ca.pem";
    await expect(connectSystem(testSystem)).rejects.toThrow(
      /DB2i_CA_FILE.*contradict/,
    );
  });

  it("should expand env var references in password", async () => {
    clearCertEnv();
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
    clearCertEnv();
    const cleanup = await connectSystem(testSystem);
    expect(typeof cleanup).toBe("function");
    // Cleanup should not throw even without a real pool
    await expect(cleanup()).resolves.toBeUndefined();
  });
});
