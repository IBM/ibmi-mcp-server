import { describe, it, expect, vi, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import path from "path";

// No config file: systems come from the DB2i_* variables, whatever the
// developer's own ~/.ibmi/config.yaml says.
vi.mock("../../src/config/loader.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/config/loader.js")>()),
  loadConfig: () => ({ systems: {} }),
}));

import { createProgram } from "../../src/program.js";

describe("ibmi describe command", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });

  it("should register the describe command with correct description", () => {
    const program = createProgram();
    const cmd = program.commands.find((c) => c.name() === "describe");
    expect(cmd).toBeDefined();
    expect(cmd?.description()).toBe(
      "Generate DDL for one or more SQL objects (comma-separated LIBRARY.OBJECT)",
    );
  });

  it("should have --type option with default TABLE", () => {
    const program = createProgram();
    const cmd = program.commands.find((c) => c.name() === "describe");
    const typeOpt = cmd?.options.find((o) => o.long === "--type");
    expect(typeOpt).toBeDefined();
    expect(typeOpt?.defaultValue).toBe("TABLE");
  });

  it.each([
    ["describe", ["describe", "MYLIB.MYTABLE"]],
    ["validate", ["validate", "SELECT 1 FROM SYSIBM.SYSDUMMY1"]],
    ["related", ["related", "MYLIB", "MYTABLE"]],
  ])(
    "refuses %s before connecting when the system turns builtinFullAccessTools off",
    async (command, args) => {
      const saved = { ...process.env };
      // No user config: the system comes from the DB2i_* variables.
      const home = mkdtempSync(path.join(tmpdir(), "ibmi-describe-"));
      Object.assign(process.env, {
        HOME: home,
        DB2i_HOST: "env400.example.com",
        DB2i_USER: "ENVUSER",
        DB2i_PASS: "env-pass",
        IBMI_BUILTIN_FULL_ACCESS_TOOLS: "false",
      });
      delete process.env.IBMI_SYSTEM;
      delete process.env.IBMI_BASIC_QUERY_ONLY;
      let output = "";
      const writeErr = process.stderr.write;
      const writeOut = process.stdout.write;
      process.stderr.write = ((chunk: string) => {
        output += String(chunk);
        return true;
      }) as typeof process.stderr.write;
      process.stdout.write = ((chunk: string) => {
        output += String(chunk);
        return true;
      }) as typeof process.stdout.write;
      const connection = await import("../../src/utils/connection.js");
      const connect = vi.spyOn(connection, "connectSystem");
      try {
        const program = createProgram();
        program.exitOverride();
        await program.parseAsync(["node", "ibmi", ...args]);
      } finally {
        process.stderr.write = writeErr;
        process.stdout.write = writeOut;
        for (const name of Object.keys(process.env)) {
          if (!(name in saved)) delete process.env[name];
        }
        Object.assign(process.env, saved);
        rmSync(home, { recursive: true, force: true });
      }

      expect(output).toContain(
        `ibmi ${command} needs a connection without basic-query-only`,
      );
      expect(process.exitCode).toBe(2);
      expect(connect).not.toHaveBeenCalled();
    },
  );

  it("should have 1 required argument: objects", () => {
    const program = createProgram();
    const cmd = program.commands.find((c) => c.name() === "describe");
    const args = cmd?.registeredArguments;
    expect(args).toHaveLength(1);
    expect(args?.[0]?.name()).toBe("objects");
    expect(args?.[0]?.required).toBe(true);
  });

  it("should write invalid type error to stderr for bad --type", async () => {
    const stderrWrites: string[] = [];
    const originalStderrWrite = process.stderr.write;
    process.stderr.write = ((chunk: string) => {
      stderrWrites.push(chunk);
      return true;
    }) as typeof process.stderr.write;

    try {
      const program = createProgram();
      program.exitOverride();
      await program.parseAsync([
        "node",
        "ibmi",
        "describe",
        "MYLIB.MYTABLE",
        "--type",
        "BOGUS",
      ]);

      expect(stderrWrites.join("")).toContain("Invalid --type");
    } finally {
      process.stderr.write = originalStderrWrite;
    }
  });

  it("should be included in the completion COMMANDS array", async () => {
    const writes: string[] = [];
    const original = process.stdout.write;
    process.stdout.write = ((chunk: string) => {
      writes.push(chunk);
      return true;
    }) as typeof process.stdout.write;

    try {
      const program = createProgram();
      program.exitOverride();
      await program.parseAsync(["node", "ibmi", "completion", "bash"]);
      const output = writes.join("");
      expect(output).toContain("describe");
    } finally {
      process.stdout.write = original;
    }
  });
});
