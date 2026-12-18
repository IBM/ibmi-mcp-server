/**
 * @fileoverview `ibmi system` commands for managing IBM i system configurations.
 * Provides list, show, add, remove, default, test, status and disconnect
 * subcommands.
 * @module cli/commands/system
 */

import { Command, Option } from "commander";
import * as readline from "readline";
import {
  loadConfig,
  upsertSystem,
  removeSystem,
  setDefaultSystem,
  getUserConfigPath,
  getProjectConfigPath,
  type SystemConfig,
} from "../config/index.js";
import {
  renderOutput,
  renderError,
  renderMessage,
} from "../formatters/output.js";
import {
  ErrorCode,
  ExitCode,
  UsageError,
  classifyError,
} from "../utils/exit-codes.js";
import { MIGRATION_GUIDE_URL } from "../config/schema.js";
import { connectSystem } from "../utils/connection.js";
import { getFormat, createCliContext } from "../utils/command-helpers.js";
import { sessionTechnique } from "../session/paths.js";

/** Result of a connection test. */
interface ConnectionTestResult {
  NAME: string;
  HOST: string;
  PORT: number;
  USER: string;
  STATUS: string;
  ERROR?: string;
  [key: string]: unknown;
}

/** "ssh · tcp", "ssh · cli" or "mapepire". */
function transportOf(sys: SystemConfig): string {
  return sys.sshKey ? `ssh · ${sessionTechnique(sys)}` : "mapepire";
}

/** Seconds as m:ss. */
function minutes(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * Test connectivity to an IBM i system by opening a new connection (never
 * an open session), running a trivial query, and closing it.
 */
async function testSystemConnection(
  name: string,
  sys: SystemConfig,
): Promise<ConnectionTestResult> {
  const base = { NAME: name, HOST: sys.host, PORT: sys.port, USER: sys.user };

  let cleanup: (() => Promise<void>) | undefined;
  try {
    const resolved = {
      name,
      config: sys,
      source: "flag" as const,
    };
    cleanup = await connectSystem(resolved, { fresh: true });

    // connectSystem only stages credentials — the pool connects on first query
    const { IBMiConnectionPool } =
      await import("@ibm/ibmi-mcp-server/services");
    await IBMiConnectionPool.executeQuery(
      "SELECT 1 FROM SYSIBM.SYSDUMMY1",
      [],
      createCliContext("system_test"),
    );

    return { ...base, STATUS: "connected" };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ...base, STATUS: "error", ERROR: msg };
  } finally {
    if (cleanup) await cleanup();
  }
}

/**
 * Register all `ibmi system` subcommands.
 */
export function registerSystemCommand(program: Command): void {
  const system = program
    .command("system")
    .description("Manage IBM i system connections");

  // ── ibmi system list ──
  system
    .command("list")
    .description("List all configured systems")
    .action((_opts, cmd: Command) => {
      const format = getFormat(cmd);
      try {
        const config = loadConfig();
        const systems = Object.entries(config.systems);

        if (systems.length === 0) {
          renderMessage(
            "No systems configured. Run: ibmi system add <name>",
            format,
          );
          return;
        }

        const data = systems.map(([name, sys]) => ({
          NAME: name,
          HOST: sys.host,
          USER: sys.user,
          PORT: sys.port,
          TRANSPORT: transportOf(sys),
          BASIC_QUERY_ONLY: sys.basicQueryOnly ? "yes" : "no",
          VERIFY_TLS: sys.ignoreUnauthorized ? "no" : "yes",
          DEFAULT: name === config.default ? "✓" : "",
        }));

        renderOutput(data, format, { rowCount: data.length });
      } catch (err) {
        renderError(
          err instanceof Error ? err : new Error(String(err)),
          format,
        );
        process.exitCode = ExitCode.GENERAL;
      }
    });

  // ── ibmi system show <name> ──
  system
    .command("show <name>")
    .description("Show configuration for a system")
    .action((name: string, _opts, cmd: Command) => {
      const format = getFormat(cmd);
      try {
        const config = loadConfig();
        const sys = config.systems[name];
        if (!sys) {
          throw new Error(`System "${name}" not found. Run: ibmi system list`);
        }

        const data = [
          { PROPERTY: "host", VALUE: sys.host },
          { PROPERTY: "port", VALUE: String(sys.port) },
          { PROPERTY: "user", VALUE: sys.user },
          { PROPERTY: "password", VALUE: sys.password ? "****" : "(not set)" },
          { PROPERTY: "transport", VALUE: transportOf(sys) },
          ...(sys.sshKey
            ? [
                { PROPERTY: "sshKey", VALUE: sys.sshKey },
                {
                  PROPERTY: "sshHostKeySha256",
                  VALUE:
                    sys.sshHostKeySha256 ?? "(not set: host key not verified)",
                },
              ]
            : []),
          { PROPERTY: "keepSession", VALUE: String(sys.keepSession !== false) },
          { PROPERTY: "defaultSchema", VALUE: sys.defaultSchema ?? "(none)" },
          { PROPERTY: "basicQueryOnly", VALUE: String(sys.basicQueryOnly) },
          {
            PROPERTY: "builtinFullAccessTools",
            VALUE: String(sys.builtinFullAccessTools),
          },
          { PROPERTY: "confirm", VALUE: String(sys.confirm) },
          { PROPERTY: "timeout", VALUE: `${sys.timeout}s` },
          { PROPERTY: "maxRows", VALUE: String(sys.maxRows) },
          { PROPERTY: "verifyTls", VALUE: String(!sys.ignoreUnauthorized) },
          ...(sys.caFile ? [{ PROPERTY: "caFile", VALUE: sys.caFile }] : []),
          { PROPERTY: "description", VALUE: sys.description ?? "(none)" },
          {
            PROPERTY: "default",
            VALUE: name === config.default ? "yes" : "no",
          },
        ];

        renderOutput(data, format, { rowCount: data.length });
      } catch (err) {
        renderError(
          err instanceof Error ? err : new Error(String(err)),
          format,
        );
        process.exitCode = ExitCode.GENERAL;
      }
    });

  // ── ibmi system add <name> ──
  system
    .command("add <name>")
    .description("Add a new system configuration")
    .option("--host <host>", "IBM i hostname")
    .option("--port <port>", "Mapepire port", "8076")
    .option("--user <user>", "User profile")
    .option(
      "--password <password>",
      "Password (or use env var reference: ${MY_PASS})",
    )
    .option(
      "--ssh-key <path>",
      "Connect over SSH with this private key instead of the Mapepire daemon",
    )
    .option(
      "--ssh-host-key-sha256 <fingerprint>",
      "Expected SSH host key fingerprint (from ssh-keygen -lf)",
    )
    .addOption(
      new Option(
        "--ssh-technique <technique>",
        "JDBC technique over SSH (default: tcp)",
      ).choices(["tcp", "cli"]),
    )
    .option(
      "--no-keep-session",
      "Open a new connection for each command instead of keeping a session",
    )
    .option("--description <desc>", "Description")
    .option(
      "--basic-query-only",
      "Connect in basic-query-only mode: the server allows only queries (default)",
    )
    .option(
      "--no-basic-query-only",
      "Connect without basic-query-only mode, so statements can change data",
    )
    .option(
      "--builtin-full-access-tools",
      "Run validate, describe and related on a connection without basic-query-only (default)",
    )
    .option(
      "--no-builtin-full-access-tools",
      "Refuse validate, describe and related while basic-query-only is on",
    )
    .addOption(new Option("--read-only").hideHelp())
    .option("--default-schema <schema>", "Default schema/library")
    .option(
      "--verify-tls",
      "Verify the server's TLS certificate (default)",
      true,
    )
    .option("--no-verify-tls", "Accept any TLS certificate")
    .option(
      "--ca-file <path>",
      "PEM file to verify the server's TLS certificate against (a CA bundle or a self-signed certificate)",
    )
    .action(async (name: string, opts, cmd: Command) => {
      const format = getFormat(cmd);
      if (opts["readOnly"] === true) {
        renderError(
          new UsageError(
            `--read-only was removed in 0.8.0; use --basic-query-only (the default). See ${MIGRATION_GUIDE_URL}`,
          ),
          format,
          undefined,
          ErrorCode.USAGE_ERROR,
        );
        process.exitCode = ExitCode.USAGE;
        return;
      }
      try {
        let host = opts["host"] as string | undefined;
        let user = opts["user"] as string | undefined;

        // Interactive prompts for required fields
        if (!host || !user) {
          if (!process.stdin.isTTY) {
            throw new Error(
              "Missing required options --host and --user. In non-interactive mode, all options must be provided.",
            );
          }

          const rl = readline.createInterface({
            input: process.stdin,
            output: process.stderr,
          });

          const ask = (question: string): Promise<string> =>
            new Promise((resolve) => rl.question(question, resolve));

          if (!host) host = (await ask("Host: ")).trim();
          if (!user) user = (await ask("User: ")).trim();

          rl.close();

          // An empty answer would save a config that fails validation on load
          if (!host || !user) {
            throw new Error("Host and user are required.");
          }
        }

        const port = parseInt(opts["port"] as string, 10);
        if (isNaN(port) || port <= 0 || port > 65535) {
          throw new Error(
            `Invalid --port value: "${opts["port"]}". Must be a number between 1 and 65535.`,
          );
        }

        const caFile = opts["caFile"] as string | undefined;
        if (caFile && !(opts["verifyTls"] as boolean)) {
          throw new Error(
            "--ca-file says what to verify the certificate against, and --no-verify-tls turns verification off. Use one of them.",
          );
        }
        if (caFile && opts["sshKey"]) {
          throw new Error(
            "--ca-file applies to the Mapepire daemon: a system with --ssh-key does not use it.",
          );
        }

        const system: SystemConfig = {
          host,
          port,
          user,
          password: opts["password"] as string | undefined,
          ...(opts["sshKey"]
            ? {
                sshKey: opts["sshKey"] as string,
                ...(opts["sshHostKeySha256"]
                  ? { sshHostKeySha256: opts["sshHostKeySha256"] as string }
                  : {}),
                ...(opts["sshTechnique"]
                  ? { sshTechnique: opts["sshTechnique"] as "tcp" | "cli" }
                  : {}),
              }
            : {}),
          ...(opts["keepSession"] === false ? { keepSession: false } : {}),
          description: opts["description"] as string | undefined,
          defaultSchema: opts["defaultSchema"] as string | undefined,
          basicQueryOnly: opts["basicQueryOnly"] !== false,
          builtinFullAccessTools: opts["builtinFullAccessTools"] !== false,
          confirm: false,
          timeout: 60,
          maxRows: 5000,
          ignoreUnauthorized: !(opts["verifyTls"] as boolean),
          ...(caFile ? { caFile } : {}),
        };

        upsertSystem(name, system);
        renderMessage(
          `System "${name}" added. Config saved to ${getUserConfigPath()}`,
          format,
        );
      } catch (err) {
        renderError(
          err instanceof Error ? err : new Error(String(err)),
          format,
        );
        process.exitCode = ExitCode.GENERAL;
      }
    });

  // ── ibmi system remove <name> ──
  system
    .command("remove <name>")
    .description("Remove a system configuration")
    .action((name: string, _opts, cmd: Command) => {
      const format = getFormat(cmd);
      try {
        const removed = removeSystem(name);
        if (removed) {
          renderMessage(`System "${name}" removed.`, format);
        } else {
          throw new Error(`System "${name}" not found.`);
        }
      } catch (err) {
        renderError(
          err instanceof Error ? err : new Error(String(err)),
          format,
        );
        process.exitCode = ExitCode.GENERAL;
      }
    });

  // ── ibmi system default <name> ──
  system
    .command("default <name>")
    .description("Set the default system")
    .action((name: string, _opts, cmd: Command) => {
      const format = getFormat(cmd);
      try {
        setDefaultSystem(name);
        renderMessage(`Default system set to "${name}".`, format);
      } catch (err) {
        renderError(
          err instanceof Error ? err : new Error(String(err)),
          format,
        );
        process.exitCode = ExitCode.GENERAL;
      }
    });

  // ── ibmi system test [name] ──
  system
    .command("test [name]")
    .description("Test connectivity to a system")
    .option("--all", "Test all configured systems")
    .action(async (name: string | undefined, opts, cmd: Command) => {
      const format = getFormat(cmd);
      try {
        const config = loadConfig();

        if (opts["all"]) {
          const results = [];
          let hasFailure = false;
          for (const [sysName, sys] of Object.entries(config.systems)) {
            const result = await testSystemConnection(sysName, sys);
            results.push(result);
            if (result.STATUS === "error") hasFailure = true;
          }
          renderOutput(results, format, { rowCount: results.length });
          if (hasFailure) process.exitCode = ExitCode.GENERAL;
          return;
        }

        // Resolve which system to test
        const targetName =
          name ?? cmd.optsWithGlobals()["system"] ?? config.default;

        if (!targetName) {
          throw new Error("No system specified. Pass a name or set a default.");
        }

        const sys = config.systems[targetName];
        if (!sys) {
          throw new Error(`System "${targetName}" not found.`);
        }

        const result = await testSystemConnection(targetName, sys);
        renderOutput(
          [
            { PROPERTY: "system", VALUE: result.NAME },
            { PROPERTY: "host", VALUE: `${result.HOST}:${result.PORT}` },
            { PROPERTY: "user", VALUE: result.USER },
            { PROPERTY: "status", VALUE: result.STATUS },
            ...(result.ERROR
              ? [{ PROPERTY: "error", VALUE: result.ERROR }]
              : []),
          ],
          format,
          { rowCount: 1 },
        );

        if (result.STATUS === "error") {
          process.exitCode = ExitCode.GENERAL;
        }
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        const classified = classifyError(error);
        renderError(error, format, undefined, classified.errorCode);
        process.exitCode = classified.exitCode;
      }
    });

  // ── ibmi system status ──
  system
    .command("status")
    .description("Show the transport and session of each system")
    .action(async (_opts, cmd: Command) => {
      const format = getFormat(cmd);
      try {
        const config = loadConfig();
        const { listSessions, currentSocket } =
          await import("../session/client.js");
        const sessions = await listSessions();
        const shown = new Set<string>();

        const data = Object.entries(config.systems).map(([name, sys]) => {
          let session = "-";
          let pid: number | undefined;
          if (sys.keepSession === false) {
            session = "off";
          } else {
            const socket = currentSocket({
              name,
              config: sys,
              source: "flag",
            });
            // A system whose password is typed at each command: its socket
            // depends on that password, so match on the name
            const open = sessions.find((s) =>
              socket ? s.socket === socket : s.info.system === name,
            );
            if (open) {
              shown.add(open.socket);
              pid = open.info.pid;
              session =
                open.info.state === "open"
                  ? `open · idle ${minutes(open.info.idleSeconds)} of ${minutes(open.info.idleTimeoutSeconds)}`
                  : "starting";
            } else {
              session = "closed";
            }
          }
          return {
            SYSTEM: name,
            TRANSPORT: transportOf(sys),
            SESSION: session,
            PID: pid ?? "",
          };
        });

        // Sessions opened with other settings, or from DB2i_* variables
        for (const open of sessions) {
          if (shown.has(open.socket)) continue;
          data.push({
            SYSTEM: open.info.system,
            TRANSPORT: open.info.technique
              ? `${open.info.transport ?? "ssh"} · ${open.info.technique}`
              : open.info.transport,
            SESSION: `open · earlier settings · idle ${minutes(open.info.idleSeconds)} of ${minutes(open.info.idleTimeoutSeconds)}`,
            PID: open.info.pid,
          });
        }

        if (data.length === 0) {
          renderMessage(
            "No systems configured. Run: ibmi system add <name>",
            format,
          );
          return;
        }
        renderOutput(data, format, { rowCount: data.length });
      } catch (err) {
        renderError(
          err instanceof Error ? err : new Error(String(err)),
          format,
        );
        process.exitCode = ExitCode.GENERAL;
      }
    });

  // ── ibmi system disconnect [name] ──
  system
    .command("disconnect [name]")
    .description("Close the session of a system")
    .option("--all", "Close the sessions of all systems")
    .action(async (name: string | undefined, opts, cmd: Command) => {
      const format = getFormat(cmd);
      try {
        if (!name && !opts["all"]) {
          throw new UsageError("Pass a system name, or --all.");
        }
        const { listSessions, stopSession } =
          await import("../session/client.js");
        const targets = (await listSessions()).filter(
          (s) => opts["all"] || s.info.system === name,
        );
        for (const target of targets) await stopSession(target.socket);

        if (targets.length === 0) {
          renderMessage(
            opts["all"]
              ? "No sessions are open."
              : `No session is open for system "${name}".`,
            format,
          );
        } else if (opts["all"]) {
          renderMessage(
            `Closed ${targets.length} session${targets.length === 1 ? "" : "s"}.`,
            format,
          );
        } else {
          renderMessage(`Closed the session for ${name}.`, format);
        }
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        const classified = classifyError(error);
        renderError(error, format, undefined, classified.errorCode);
        process.exitCode = classified.exitCode;
      }
    });

  // ── ibmi system config-path ──
  system
    .command("config-path")
    .description("Show config file paths")
    .action((_opts, cmd: Command) => {
      const format = getFormat(cmd);
      renderOutput(
        [
          { SCOPE: "user", PATH: getUserConfigPath() },
          { SCOPE: "project", PATH: getProjectConfigPath() },
        ],
        format,
        { rowCount: 2 },
      );
    });
}
