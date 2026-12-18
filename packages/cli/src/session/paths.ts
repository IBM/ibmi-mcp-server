/**
 * @fileoverview Where the session of a system lives: its socket and log
 * file under `~/.ibmi/run/`. The file name holds a digest of the settings the
 * session was opened with, so changed settings give a new session.
 *
 * @module cli/session/paths
 */

import { createHash, createHmac, randomBytes } from "crypto";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "fs";
import { homedir, userInfo } from "os";
import path from "path";
import { systemTrustFiles } from "../config/trust-files.js";
import type { ResolvedSystem, SystemConfig } from "../config/types.js";

/** The socket and log file of one session. */
export interface SessionFiles {
  /** Unix socket path, or a named pipe on Windows. */
  socket: string;
  log: string;
}

/** `~/.ibmi/run`. Read at each call, so tests can change `HOME`. */
export function runDir(): string {
  return path.join(homedir(), ".ibmi", "run");
}

/**
 * Where sockets go when a path under `~/.ibmi/run` is too long for a Unix
 * socket (about 104 bytes on macOS, 108 on Linux): `/tmp/ibmi-<uid>`.
 */
export function shortSocketDir(): string {
  const owner =
    typeof process.getuid === "function"
      ? String(process.getuid())
      : safeName(userInfo().username);
  return path.join("/tmp", `ibmi-${owner}`);
}

/** Longest Unix socket path used, in bytes. */
const MAX_SOCKET_PATH_BYTES = 100;

/**
 * Creates a directory with mode 0700, or makes sure an existing one has it.
 *
 * @throws if the directory belongs to another user: then another user could
 *   put a socket there that receives this user's SQL.
 */
export function ensurePrivateDir(dir: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32" && typeof process.getuid === "function") {
    // lstat: in /tmp another user can make the name a link to elsewhere
    const stat = lstatSync(dir);
    if (!stat.isDirectory()) {
      throw new Error(
        `${dir} is not a directory. Remove it, then run the command again.`,
      );
    }
    if (stat.uid !== process.getuid()) {
      throw new Error(
        `${dir} belongs to another user. Remove it, then run the command again.`,
      );
    }
    if ((stat.mode & 0o077) !== 0) chmodSync(dir, 0o700);
  }
  return dir;
}

/** Creates `~/.ibmi/run` with mode 0700. */
export function ensureRunDir(): string {
  return ensurePrivateDir(runDir());
}

/** Expands a leading `~/`. */
export function expandHome(filePath: string): string {
  return filePath === "~" || filePath.startsWith("~/")
    ? path.join(homedir(), filePath.slice(1))
    : filePath;
}

/** The JDBC technique of a system's SSH connection. Default: `tcp`. */
export function sessionTechnique(config: SystemConfig): "tcp" | "cli" {
  return (
    config.sshTechnique ??
    (process.env.DB2i_SSH_TECHNIQUE === "cli" ? "cli" : "tcp")
  );
}

/** `MCP_POOL_QUERY_TIMEOUT_MS` from the shell, read when the CLI starts. */
const SHELL_QUERY_TIMEOUT_MS =
  process.env.MCP_POOL_QUERY_TIMEOUT_MS || undefined;

/**
 * The query timeout of a system in milliseconds, as the value of
 * `MCP_POOL_QUERY_TIMEOUT_MS`. A value set in the shell wins over the
 * system's `timeout` (seconds).
 */
export function queryTimeoutMs(config: SystemConfig): string {
  return SHELL_QUERY_TIMEOUT_MS ?? String(config.timeout * 1000);
}

/**
 * A random secret of this OS user, in `~/.ibmi/run/secret` (mode 0600),
 * made on first use. Two commands that make it at once keep the first one.
 *
 * @throws if the secret is empty: the digest it keys would then be one that
 *   anyone can test guessed passwords against.
 */
function userSecret(): string {
  const dir = ensureRunDir();
  const file = path.join(dir, "secret");
  if (!existsSync(file)) {
    // Written in full under another name, then linked into place: a command
    // that starts meanwhile never reads a secret that is still empty
    const temp = path.join(
      dir,
      `secret.${process.pid}.${randomBytes(4).toString("hex")}`,
    );
    writeFileSync(temp, randomBytes(32).toString("hex"), {
      mode: 0o600,
      flag: "wx",
    });
    try {
      linkSync(temp, file);
    } catch (error) {
      // A file system without hard links: rename, where the last one wins
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        renameSync(temp, file);
      }
    } finally {
      rmSync(temp, { force: true });
    }
  }
  const secret = readFileSync(file, "utf8");
  if (!secret) {
    throw new Error(`${file} is empty. Remove it, then run the command again.`);
  }
  return secret;
}

/** When a file last changed: new content in the same file is a new session. */
function changedAt(file: string): number {
  try {
    return statSync(file).mtimeMs;
  } catch {
    // No file, or one that the session host reports as unreadable
    return 0;
  }
}

/**
 * Digest of everything that decides what a session connects to and how.
 * Two commands share a session only when it is equal.
 */
function settingsDigest(
  resolved: ResolvedSystem,
  version: string,
  password: string | undefined,
): string {
  const config = resolved.config;
  const keyPath = expandHome(config.sshKey ?? "");
  const trust = systemTrustFiles(config);
  const trustFile = trust.serverCertFile ?? trust.caFile;
  const trustPath = trustFile ? path.resolve(expandHome(trustFile)) : "";
  return createHash("sha256")
    .update(
      JSON.stringify([
        version,
        config.host.toLowerCase(),
        config.user.toUpperCase(),
        keyPath,
        changedAt(keyPath),
        config.sshHostKeySha256 ?? process.env.DB2i_SSH_HOST_KEY_SHA256 ?? null,
        sessionTechnique(config),
        process.env.DB2i_SSH_PORT ?? null,
        process.env.DB2i_JDBC_OPTIONS ?? null,
        // A basic-query-only session is never reused without it, or the
        // other way round (applySystemEnv sets these before a session).
        process.env.IBMI_BASIC_QUERY_ONLY ?? null,
        process.env.IBMI_BUILTIN_FULL_ACCESS_TOOLS ?? null,
        config.port,
        config.ignoreUnauthorized,
        trustPath,
        changedAt(trustPath),
        // A changed password is a new session. The socket name ends up
        // readable by others (every user can list Windows named pipes), so
        // the password goes in only as a digest keyed with a secret of this
        // user, which no one can test guessed passwords against.
        config.sshKey || !password
          ? null
          : createHmac("sha256", userSecret()).update(password).digest("hex"),
        // Read by the session host when a statement runs
        process.env.IBMI_PAGINATION_MAX_ROWS ?? null,
        process.env.IBMI_PAGINATION_DEFAULT_PAGE_SIZE ?? null,
        queryTimeoutMs(config),
        process.env.IBMI_SESSION_POOL_SIZE ?? null,
      ]),
    )
    .digest("hex")
    .slice(0, 12);
}

/** A system name as a file name part. */
function safeName(name: string): string {
  return name.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 40);
}

/** Prefix of the Windows named pipes of this OS user. */
export function pipePrefix(): string {
  return `ibmi-${safeName(userInfo().username)}-`;
}

/**
 * The socket and log file of the session for this system, CLI version and
 * password (`undefined` for an SSH system).
 */
export function sessionFiles(
  resolved: ResolvedSystem,
  version: string,
  password?: string,
): SessionFiles {
  const base = `${safeName(resolved.name)}-${settingsDigest(resolved, version, password)}`;
  const log = path.join(runDir(), `${base}.log`);
  if (process.platform === "win32") {
    return { socket: `\\\\.\\pipe\\${pipePrefix()}${base}`, log };
  }
  const socket = path.join(runDir(), `${base}.sock`);
  return Buffer.byteLength(socket) <= MAX_SOCKET_PATH_BYTES
    ? { socket, log }
    : { socket: path.join(shortSocketDir(), `${base}.sock`), log };
}
