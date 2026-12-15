/**
 * @fileoverview Configuration schema definitions
 * Zod schemas for validating YAML configurations, database sources, and tool definitions
 *
 * @module src/ibmi-mcp-server/schemas/config
 */

import { z } from "zod";
import {
  ResponseFormatSchema,
  MetadataSchema,
  ToolAnnotationsSchema,
  MapepirePortSchema,
} from "./common.js";

/**
 * SQL tool parameter schema for secure parameter binding
 *
 * The object schemas in this file are strict: a misspelled key in a YAML file
 * is an error, not a setting that is silently dropped.
 */
export const SqlToolParameterSchema = z
  .strictObject({
    name: z
      .string()
      .min(1, "Parameter name cannot be empty")
      .describe("Parameter name used in SQL statement"),
    type: z
      .enum(["string", "boolean", "integer", "float", "array"])
      .describe("Parameter data type for validation"),
    description: z
      .string()
      .optional()
      .describe("Human-readable parameter description"),
    default: z
      .union([
        z.string(),
        z.number(),
        z.boolean(),
        z.array(z.unknown()),
        z.null(),
      ])
      .optional()
      .describe("Default value when parameter is not provided"),
    required: z
      .boolean()
      .optional()
      .describe("Whether parameter is required (overrides default)"),
    itemType: z
      .enum(["string", "boolean", "integer", "float"])
      .optional()
      .describe("Array item type (only for array parameters)"),
    min: z.number().optional().describe("Minimum value for numeric types"),
    max: z.number().optional().describe("Maximum value for numeric types"),
    minLength: z
      .number()
      .optional()
      .describe("Minimum length for string/array types"),
    maxLength: z
      .number()
      .optional()
      .describe("Maximum length for string/array types"),
    enum: z
      .array(z.union([z.string(), z.number(), z.boolean()]))
      .optional()
      .describe("Valid values (enum validation)"),
    pattern: z
      .string()
      .optional()
      .describe("Custom validation pattern (regex for strings)"),
  })
  .describe("SQL tool parameter definition with validation constraints");

/**
 * Database source configuration schema
 * Supports IBM i DB2 connections with optional SSL configuration
 */
export const SourceConfigSchema = z
  .strictObject({
    host: z
      .string()
      .min(1, "Host cannot be empty")
      .describe("Database host address"),
    user: z
      .string()
      .min(1, "User cannot be empty")
      .describe("Database user name"),
    // Optional and nullable: a source that connects over SSH has no
    // password. A source with neither a password nor an SSH key is refused
    // below.
    password: z
      .string()
      .nullish()
      .describe(
        "Database password for the Mapepire daemon. Required unless the source connects over SSH (ssh-key or DB2i_SSH_KEY).",
      ),
    port: MapepirePortSchema.optional().describe(
      "Mapepire daemon port (default: 8076). Not used over SSH.",
    ),
    "basic-query-only": z
      .boolean()
      .optional()
      .describe(
        "Whether this source's connections ask mapepire-server for basic-query-only mode, in which it refuses everything but SELECT / WITH over tables and views with unqualified built-in functions. Default: IBMI_BASIC_QUERY_ONLY (true). Set false only for a source whose tools need CALL, schema-qualified IBM i services or writes.",
      ),
    "ssh-key": z
      .string()
      .min(1, "ssh-key cannot be empty")
      .optional()
      .describe(
        "Path to an SSH private key. When set, the source connects to its host as its user over SSH instead of the Mapepire daemon, and no password is used. Overrides DB2i_SSH_KEY.",
      ),
    "ssh-host-key-sha256": z
      .string()
      .min(1, "ssh-host-key-sha256 cannot be empty")
      .optional()
      .describe(
        "Expected SSH host key fingerprint of this host (SHA256:<base64> from ssh-keygen -lf, or 64 hex chars). Overrides DB2i_SSH_HOST_KEY_SHA256.",
      ),
    "ignore-unauthorized": z
      .boolean()
      .optional()
      .describe(
        "Skip Mapepire TLS verification (default false). Prefer ca-file / server-cert-file, or a certificate Node.js trusts",
      ),
    "server-cert-file": z
      .string()
      .min(1, "server-cert-file cannot be empty")
      .optional()
      .describe(
        "PEM file used as the Mapepire TLS trust anchor for this source (hostname still checked). Sources without this or ca-file use Node's trust store; DB2i_SERVER_CERT_FILE / DB2i_CA_FILE apply only to the singleton and HTTP-auth pools. Not together with ca-file or ignore-unauthorized: true",
      ),
    "ca-file": z
      .string()
      .min(1, "ca-file cannot be empty")
      .optional()
      .describe(
        "PEM CA bundle for Mapepire TLS for this source (hostname checked). Sources without this or server-cert-file use Node's trust store; DB2i_SERVER_CERT_FILE / DB2i_CA_FILE apply only to the singleton and HTTP-auth pools. Not together with server-cert-file or ignore-unauthorized: true",
      ),
    // `.passthrough()` lets any JDBCOption flow through without enumerating
    // 60+ properties in Zod. Tradeoff: typos (e.g., `librarys`) pass
    // validation and are silently forwarded to mapepire. Intentional — an
    // exhaustive enum would couple us to mapepire's type surface and break
    // on upstream additions.
    "jdbc-options": z
      .object({
        libraries: z
          .union([
            z.array(z.string().min(1)),
            z.string().transform((val) =>
              val
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean),
            ),
          ])
          .optional(),
      })
      .passthrough()
      .optional()
      .describe(
        "JDBC connection options passed to the mapepire connection pool. " +
          "Supports any mapepire JDBCOption (libraries, naming, date format, etc.). " +
          "The 'libraries' field accepts an array or comma-separated string. " +
          "Env var DB2i_JDBC_OPTIONS overrides these values per-source.",
      ),
  })
  .superRefine((source, ctx) => {
    // One credential: a password (Mapepire daemon) or an SSH key, which is
    // the source's own `ssh-key` or else DB2i_SSH_KEY.
    if (!source.password && !source["ssh-key"] && !process.env.DB2i_SSH_KEY) {
      ctx.addIssue({
        code: "custom",
        path: ["password"],
        message:
          "A source needs a password, or an SSH key (ssh-key on the source, or DB2i_SSH_KEY in the environment)",
      });
    }
    if (source["server-cert-file"] && source["ca-file"]) {
      ctx.addIssue({
        code: "custom",
        path: ["ca-file"],
        message:
          "Set server-cert-file (trust anchor PEM) or ca-file (CA bundle), not both",
      });
    }
    if (
      source["ignore-unauthorized"] === true &&
      (source["server-cert-file"] || source["ca-file"])
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["ignore-unauthorized"],
        message:
          "ignore-unauthorized: true turns verification off; remove server-cert-file / ca-file, or set ignore-unauthorized: false",
      });
    }
  })
  .describe("Database connection configuration");

/**
 * SQL tool security configuration schema. Extra checks only: which
 * statements may run is decided by the tool's source being
 * basic-query-only (`sources.<name>.basic-query-only`).
 */
export const SqlToolSecurityConfigSchema = z
  .strictObject({
    maxQueryLength: z
      .number()
      .optional()
      .describe("Maximum SQL query length in characters (default: 10000)"),
    forbiddenKeywords: z
      .array(z.string())
      .optional()
      .describe("SQL keywords the statement must not contain"),
  })
  .describe(
    "Extra checks on the tool's SQL. Whether it may write is set on its source (basic-query-only).",
  );

/**
 * SQL tool configuration schema
 * Defines a single executable SQL tool with metadata
 */
export const SqlToolConfigSchema = z
  .strictObject({
    enabled: z
      .boolean()
      .optional()
      .default(true)
      .describe(
        "Whether this tool is enabled and should be registered (default: true)",
      ),
    source: z
      .string()
      .min(1, "Source reference cannot be empty")
      .describe("Source name to connect to (references source key)"),
    description: z
      .string()
      .min(1, "Tool description cannot be empty")
      .describe("Clear, concise description of what the tool does"),
    statement: z
      .string()
      .regex(/\S/, "SQL statement cannot be empty")
      .describe("SQL statement with parameter placeholders (:param or ?)"),
    parameters: z
      .array(SqlToolParameterSchema)
      .optional()
      .describe("Parameter definitions for secure binding"),
    domain: z.string().optional().describe("Optional domain categorization"),
    category: z.string().optional().describe("Optional category within domain"),
    metadata: MetadataSchema.optional().describe(
      "Optional tool-specific metadata",
    ),
    responseFormat: ResponseFormatSchema.optional().describe(
      "Response format (default: json)",
    ),
    annotations: ToolAnnotationsSchema.optional().describe(
      "Optional annotations for MCP clients",
    ),
    security: SqlToolSecurityConfigSchema.optional().describe(
      "Security configuration for tool execution",
    ),
    tableFormat: z
      .enum(["markdown", "ascii", "grid", "compact"])
      .optional()
      .default("markdown")
      .describe(
        "Table formatting style for SQL results (default: markdown). Options: markdown (GitHub-style), ascii (plain text), grid (Unicode boxes), compact (minimal spacing)",
      ),
    maxDisplayRows: z
      .number()
      .int()
      .min(1, "maxDisplayRows must be at least 1")
      .max(1000, "maxDisplayRows cannot exceed 1000")
      .optional()
      .default(100)
      .describe(
        "Maximum number of rows to display in result tables (default: 100). Rows beyond this limit will show a truncation message",
      ),
    rowsToFetch: z
      .number()
      .int()
      .min(1, "rowsToFetch must be at least 1")
      .optional()
      .describe(
        "Rows to fetch from the database (default: mapepire's 100). Controls the actual query fetch, not display truncation. Without fetchAllRows, a single-shot row cap; with fetchAllRows: true, the number of rows per paginated fetch.",
      ),
    fetchAllRows: z
      .boolean()
      .optional()
      .describe(
        "When true, fetches all rows using paginated fetches (bounded by the IBMI_PAGINATION_MAX_ROWS safety ceiling, default 30000). rowsToFetch, when also set, is the per-fetch page size. Use sparingly — large result sets bloat LLM context.",
      ),

    // Legacy deprecated fields (for backward compatibility)
    readOnlyHint: z
      .boolean()
      .optional()
      .describe("@deprecated Use annotations.readOnlyHint instead"),
    destructiveHint: z
      .boolean()
      .optional()
      .describe("@deprecated Use annotations.destructiveHint instead"),
    idempotentHint: z
      .boolean()
      .optional()
      .describe("@deprecated Use annotations.idempotentHint instead"),
    openWorldHint: z
      .boolean()
      .optional()
      .describe("@deprecated Use annotations.openWorldHint instead"),
  })
  .describe("Individual SQL tool definition in YAML configuration");

/**
 * SQL toolset configuration schema
 * Groups of related tools for organization
 */
export const SqlToolsetConfigSchema = z
  .strictObject({
    title: z.string().optional().describe("Human-readable toolset title"),
    description: z.string().optional().describe("Toolset description"),
    tools: z
      .array(z.string().min(1, "Tool name cannot be empty"))
      .min(1, "Toolset must contain at least one tool")
      .describe("List of tool names in this toolset"),
    metadata: MetadataSchema.optional().describe("Optional toolset metadata"),
  })
  .describe("Toolset definition for grouping related tools");

/**
 * Complete SQL tools configuration schema
 * Root YAML configuration structure containing all sources, tools, and toolsets
 */
export const SqlToolsConfigSchema = z
  .strictObject({
    sources: z
      .record(
        z.string().min(1, "Source name cannot be empty"),
        SourceConfigSchema,
      )
      .optional()
      .describe("Database sources configuration"),

    tools: z
      .record(
        z.string().min(1, "Tool name cannot be empty"),
        SqlToolConfigSchema,
      )
      .optional()
      .describe("Tool definitions (SQL tools with predefined statements)"),

    toolsets: z
      .record(
        z.string().min(1, "Toolset name cannot be empty"),
        SqlToolsetConfigSchema,
      )
      .optional()
      .describe("Toolset definitions"),

    metadata: MetadataSchema.optional().describe("Optional global metadata"),
  })
  .refine((data) => data.sources || data.tools || data.toolsets, {
    message:
      "YAML file must contain at least one section: sources, tools, or toolsets",
  })
  .describe("Root YAML configuration structure");

// Inferred types for export
export type SqlToolParameter = z.infer<typeof SqlToolParameterSchema>;
export type SourceConfig = z.infer<typeof SourceConfigSchema>;
export type SqlToolSecurityConfig = z.infer<typeof SqlToolSecurityConfigSchema>;
export type SqlToolConfig = z.infer<typeof SqlToolConfigSchema>;
export type SqlToolsetConfig = z.infer<typeof SqlToolsetConfigSchema>;
export type SqlToolsConfig = z.infer<typeof SqlToolsConfigSchema>;
