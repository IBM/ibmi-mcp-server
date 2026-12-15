/**
 * @fileoverview The CLI side of basic-query-only mode: the per-command flag,
 * the removed read-only flags, the settings a connection gets, the session
 * identity, and the YAML loader's refusal of security.readOnly.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import type { ResolvedSystem } from "../../src/config/types.js";
import {
  fullAccessUnavailable,
  removedReadOnlyFlag,
  withBasicQueryOnlyFlag,
} from "../../src/utils/basic-query-only.js";
import { UsageError } from "../../src/utils/exit-codes.js";

const system = (
  config: Partial<ResolvedSystem["config"]> = {},
): ResolvedSystem => ({
  name: "dev",
  source: "flag",
  config: {
    host: "dev400.example.com",
    port: 8076,
    user: "DEV",
    password: "pw",
    basicQueryOnly: true,
    builtinFullAccessTools: true,
    confirm: false,
    timeout: 60,
    maxRows: 5000,
    ignoreUnauthorized: true,
    keepSession: false,
    ...config,
  },
});

describe("withBasicQueryOnlyFlag", () => {
  it("keeps the system's setting without the flag", () => {
    const resolved = system({ basicQueryOnly: false });
    expect(withBasicQueryOnlyFlag(resolved, {})).toBe(resolved);
  });

  it("overrides the system's setting in both directions", () => {
    expect(
      withBasicQueryOnlyFlag(system({ basicQueryOnly: true }), {
        basicQueryOnly: false,
      }).config.basicQueryOnly,
    ).toBe(false);
    expect(
      withBasicQueryOnlyFlag(system({ basicQueryOnly: false }), {
        basicQueryOnly: true,
      }).config.basicQueryOnly,
    ).toBe(true);
  });

  it("does not change the system it was given", () => {
    const resolved = system();
    withBasicQueryOnlyFlag(resolved, { basicQueryOnly: false });
    expect(resolved.config.basicQueryOnly).toBe(true);
  });
});

describe("removedReadOnlyFlag", () => {
  it("names the replacement of --read-only and --no-read-only", () => {
    expect(removedReadOnlyFlag({ readOnly: true })).toEqual(
      new UsageError(
        "--read-only was removed in 0.8.0; use --basic-query-only (the default). See https://ibm-d95bab6e.mintlify.app/migration/basic-query-only",
      ),
    );
    expect(removedReadOnlyFlag({ readOnly: false })?.message).toBe(
      "--no-read-only was removed in 0.8.0; use --no-basic-query-only. See https://ibm-d95bab6e.mintlify.app/migration/basic-query-only",
    );
    expect(removedReadOnlyFlag({})).toBeUndefined();
  });
});

describe("fullAccessUnavailable", () => {
  it("refuses only when basic-query-only is on and builtinFullAccessTools is off", () => {
    expect(
      fullAccessUnavailable(
        system({ builtinFullAccessTools: false }),
        "describe",
      )?.message,
    ).toBe(
      "ibmi describe needs a connection without basic-query-only; set builtinFullAccessTools: true for system 'dev', or run it with --no-basic-query-only.",
    );
    expect(fullAccessUnavailable(system(), "describe")).toBeUndefined();
    expect(
      fullAccessUnavailable(
        system({ basicQueryOnly: false, builtinFullAccessTools: false }),
        "describe",
      ),
    ).toBeUndefined();
  });
});

describe("applySystemEnv", () => {
  const saved = { ...process.env };

  afterEach(() => {
    for (const name of Object.keys(process.env)) {
      if (!(name in saved)) delete process.env[name];
    }
    Object.assign(process.env, saved);
    vi.resetModules();
  });

  /** applySystemEnv of a fresh module, which reads the shell's options at load. */
  async function applyWith(shellOptions: string | undefined) {
    if (shellOptions === undefined) delete process.env.DB2i_JDBC_OPTIONS;
    else process.env.DB2i_JDBC_OPTIONS = shellOptions;
    vi.resetModules();
    return (await import("../../src/utils/connection.js")).applySystemEnv;
  }

  it("hands the server the system's basic-query-only settings", async () => {
    const applySystemEnv = await applyWith(undefined);

    applySystemEnv(system({ builtinFullAccessTools: false }), "pw");

    expect(process.env.IBMI_BASIC_QUERY_ONLY).toBe("true");
    expect(process.env.IBMI_BUILTIN_FULL_ACCESS_TOOLS).toBe("false");
    expect(process.env.DB2i_JDBC_OPTIONS).toBeUndefined();
  });

  it("adds access=all without basic-query-only: the user means to write", async () => {
    const applySystemEnv = await applyWith(undefined);
    applySystemEnv(system({ basicQueryOnly: false }), "pw");
    expect(process.env.IBMI_BASIC_QUERY_ONLY).toBe("false");
    expect(process.env.DB2i_JDBC_OPTIONS).toBe("access=all");
  });

  it("appends access=all to the shell's options, and keeps an access the shell sets", async () => {
    let applySystemEnv = await applyWith("naming=system;");
    applySystemEnv(system({ basicQueryOnly: false }), "pw");
    expect(process.env.DB2i_JDBC_OPTIONS).toBe("naming=system;access=all");

    applySystemEnv = await applyWith("naming=system; Access=read call");
    applySystemEnv(system({ basicQueryOnly: false }), "pw");
    expect(process.env.DB2i_JDBC_OPTIONS).toBe(
      "naming=system; Access=read call",
    );
  });

  it("gives each system its own options in one process", async () => {
    const applySystemEnv = await applyWith("naming=system");
    applySystemEnv(system({ basicQueryOnly: false }), "pw");
    applySystemEnv(system({ basicQueryOnly: true }), "pw");
    expect(process.env.DB2i_JDBC_OPTIONS).toBe("naming=system");
  });
});

describe("session identity", () => {
  const saved = { ...process.env };
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), "ibmi-bqo-"));
    process.env.HOME = home;
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    for (const name of Object.keys(process.env)) {
      if (!(name in saved)) delete process.env[name];
    }
    Object.assign(process.env, saved);
  });

  it("differs with basic-query-only and builtinFullAccessTools", async () => {
    const { sessionFiles } = await import("../../src/session/paths.js");
    const resolved = system({ keepSession: true });

    process.env.IBMI_BASIC_QUERY_ONLY = "true";
    process.env.IBMI_BUILTIN_FULL_ACCESS_TOOLS = "true";
    const on = sessionFiles(resolved, "1.0.0", "pw").socket;
    process.env.IBMI_BASIC_QUERY_ONLY = "false";
    const off = sessionFiles(resolved, "1.0.0", "pw").socket;
    process.env.IBMI_BUILTIN_FULL_ACCESS_TOOLS = "false";
    const noFullAccess = sessionFiles(resolved, "1.0.0", "pw").socket;

    expect(new Set([on, off, noFullAccess]).size).toBe(3);
  });
});

describe("YAML tools", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "ibmi-bqo-yaml-"));
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it.each(["true", "false"])(
    "refuses security.readOnly: %s with its replacement",
    async (value) => {
      const { loadYamlTools } = await import("../../src/utils/yaml-loader.js");
      const file = path.join(dir, "tools.yaml");
      writeFileSync(
        file,
        `tools:\n  old_tool:\n    source: ibmi-system\n    description: d\n    statement: SELECT 1 FROM SYSIBM.SYSDUMMY1\n    security:\n      readOnly: ${value}\n`,
      );

      expect(() => loadYamlTools([file])).toThrow(
        "tools.old_tool.security.readOnly was removed in 0.8.0: basic-query-only is now set on the source (sources.ibmi-system.basic-query-only, default true). See https://ibm-d95bab6e.mintlify.app/migration/basic-query-only",
      );
    },
  );
});
