import { describe, it, expect } from "vitest";
import {
  CliConfigSchema,
  SystemConfigSchema,
  validateConfig,
} from "../../src/config/schema.js";

describe("SystemConfigSchema", () => {
  it.each([true, false])(
    "should refuse readOnly: %s with a message naming basicQueryOnly",
    (readOnly) => {
      const result = SystemConfigSchema.safeParse({
        host: "myhost.com",
        user: "MYUSER",
        readOnly,
      });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues).toEqual([
          expect.objectContaining({
            path: ["readOnly"],
            message:
              "readOnly was removed in 0.8.0: use basicQueryOnly (default true); the IBM i Mapepire server now refuses anything other than a basic query. See https://ibm-d95bab6e.mintlify.app/migration/basic-query-only",
          }),
        ]);
      }
    },
  );

  it("should validate a minimal system config", () => {
    const result = SystemConfigSchema.safeParse({
      host: "myhost.com",
      user: "MYUSER",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.port).toBe(8076);
      expect(result.data.basicQueryOnly).toBe(true);
      expect(result.data.builtinFullAccessTools).toBe(true);
      expect(result.data.timeout).toBe(60);
      expect(result.data.maxRows).toBe(5000);
      expect(result.data.ignoreUnauthorized).toBe(false);
    }
  });

  it("should validate a full system config", () => {
    const result = SystemConfigSchema.safeParse({
      description: "Production system",
      host: "prod400.example.com",
      port: 8077,
      user: "SVCACCT",
      password: "${PROD_PASSWORD}",
      defaultSchema: "PRODLIB",
      basicQueryOnly: false,
      builtinFullAccessTools: true,
      confirm: true,
      timeout: 30,
      maxRows: 1000,
      ignoreUnauthorized: false,
      tools: ["./tools/custom.yaml"],
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.basicQueryOnly).toBe(false);
      expect(result.data.port).toBe(8077);
      expect(result.data.tools).toEqual(["./tools/custom.yaml"]);
    }
  });

  it("should reject missing host", () => {
    const result = SystemConfigSchema.safeParse({ user: "TEST" });
    expect(result.success).toBe(false);
  });

  it("should reject missing user", () => {
    const result = SystemConfigSchema.safeParse({ host: "myhost.com" });
    expect(result.success).toBe(false);
  });

  it("should coerce string port to number", () => {
    const result = SystemConfigSchema.safeParse({
      host: "myhost.com",
      user: "TEST",
      port: "8077",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.port).toBe(8077);
    }
  });

  it("should accept an SSH system with no password", () => {
    const result = SystemConfigSchema.safeParse({
      host: "dev.example.com",
      user: "MYUSER",
      sshKey: "~/.ssh/id_ed25519",
      sshHostKeySha256: "SHA256:abc",
      sshTechnique: "cli",
      keepSession: false,
    });
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      sshKey: "~/.ssh/id_ed25519",
      sshTechnique: "cli",
      keepSession: false,
    });
  });

  it("should accept caFile, but not together with ignoreUnauthorized: true", () => {
    const system = { host: "h.example.com", user: "U", caFile: "/ca.pem" };
    expect(SystemConfigSchema.safeParse(system).success).toBe(true);
    expect(
      SystemConfigSchema.safeParse({ ...system, ignoreUnauthorized: true })
        .success,
    ).toBe(false);
  });

  it("should reject an unknown SSH technique and an empty key", () => {
    const base = { host: "h", user: "u" };
    expect(
      SystemConfigSchema.safeParse({ ...base, sshTechnique: "jdbc" }).success,
    ).toBe(false);
    expect(SystemConfigSchema.safeParse({ ...base, sshKey: "" }).success).toBe(
      false,
    );
  });
});

describe("CliConfigSchema", () => {
  it("should validate an empty config", () => {
    const result = CliConfigSchema.safeParse({});
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.systems).toEqual({});
    }
  });

  it("should validate a config with systems", () => {
    const result = CliConfigSchema.safeParse({
      default: "dev",
      systems: {
        dev: { host: "dev400.com", user: "DEV" },
        prod: { host: "prod400.com", user: "PROD", basicQueryOnly: false },
      },
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.default).toBe("dev");
      expect(Object.keys(result.data.systems)).toHaveLength(2);
    }
  });
});

describe("validateConfig", () => {
  it("should pass when default references valid system", () => {
    const config = CliConfigSchema.parse({
      default: "dev",
      systems: { dev: { host: "dev400.com", user: "DEV" } },
    });
    expect(validateConfig(config)).toEqual([]);
  });

  it("should fail when default references non-existent system", () => {
    const config = CliConfigSchema.parse({
      default: "missing",
      systems: { dev: { host: "dev400.com", user: "DEV" } },
    });
    const errors = validateConfig(config);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("missing");
  });

  it("should pass with no default set", () => {
    const config = CliConfigSchema.parse({
      systems: { dev: { host: "dev400.com", user: "DEV" } },
    });
    expect(validateConfig(config)).toEqual([]);
  });
});
