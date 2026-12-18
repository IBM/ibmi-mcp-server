/**
 * @fileoverview TypeScript types for the IBM i CLI configuration system.
 * @module cli/config/types
 */

/** Connection configuration for a single IBM i system. */
export interface SystemConfig {
  /** Human-readable description of this system. */
  description?: string;
  /** Hostname or IP address of the IBM i system. */
  host: string;
  /** Mapepire WebSocket port. Default: 8076. */
  port: number;
  /** User profile for authentication. */
  user: string;
  /** Password (supports ${ENV_VAR} expansion). Not used with `sshKey`. */
  password?: string;
  /**
   * Path to an SSH private key. When set, the system connects over SSH with
   * key authentication only, instead of the Mapepire daemon. A leading `~/`
   * is expanded.
   */
  sshKey?: string;
  /** Expected SSH host key fingerprint (`SHA256:<base64>` or 64 hex chars). */
  sshHostKeySha256?: string;
  /** JDBC technique of the SSH connection. Default: `tcp`. */
  sshTechnique?: "tcp" | "cli";
  /**
   * Keep a session open between commands, so that only the first command
   * connects. Default: `true`.
   */
  keepSession?: boolean;
  /** Default schema/library for queries. */
  defaultSchema?: string;
  /**
   * Ask the Mapepire server for basic-query-only connections: it then
   * refuses everything but SELECT / WITH over tables and views with
   * unqualified built-in functions. Default: `true`. `--no-basic-query-only`
   * overrides it for one command.
   */
  basicQueryOnly: boolean;
  /**
   * Run `ibmi validate`, `ibmi describe` and `ibmi related` on a second
   * connection without basic-query-only, while `basicQueryOnly` is on:
   * their fixed statements are a CALL or schema-qualified IBM i services,
   * which basic-query-only refuses. Default: `true`.
   */
  builtinFullAccessTools: boolean;
  /** Require interactive confirmation before executing queries. */
  confirm: boolean;
  /** Query execution timeout in seconds. */
  timeout: number;
  /** Maximum rows returned per query. */
  maxRows: number;
  /** Ignore unauthorized SSL certificates. */
  ignoreUnauthorized: boolean;
  /**
   * Path to a PEM file the Mapepire certificate is verified against: a CA
   * bundle, or the server's own self-signed certificate. The host name is
   * still checked. Not used with `sshKey`; not allowed with
   * `ignoreUnauthorized: true`.
   */
  caFile?: string;
  /** Additional YAML tool files for this system. */
  tools?: string[];
}

/** Full CLI configuration file structure. */
export interface CliConfig {
  /** Name of the default system to use. */
  default?: string;
  /** Default output format (table, json, csv, markdown). Overrides TTY auto-detection. */
  format?: OutputFormat;
  /** Named system configurations. */
  systems: Record<string, SystemConfig>;
}

/** Resolved system context for a CLI command execution. */
export interface ResolvedSystem {
  /** The system name (from config, "env" for legacy env vars). */
  name: string;
  /** The resolved system configuration. */
  config: SystemConfig;
  /** How this system was resolved. */
  source: "flag" | "env" | "config-default" | "legacy-env";
}

/** Output format options. */
export type OutputFormat = "table" | "json" | "csv" | "markdown";
