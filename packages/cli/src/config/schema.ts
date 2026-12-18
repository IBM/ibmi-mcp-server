/**
 * @fileoverview Zod schemas for validating CLI configuration files.
 * @module cli/config/schema
 */

import { z } from "zod";

/** The migration guide named by the errors for removed settings. */
export const MIGRATION_GUIDE_URL =
  "https://ibm-d95bab6e.mintlify.app/migration/basic-query-only";

/**
 * Default Mapepire daemon port.
 * Keep in sync with server `DEFAULT_MAPEPIRE_PORT` / mapepire-js `DEFAULT_PORT`.
 */
export const DEFAULT_MAPEPIRE_PORT = 8076;

/**
 * Shared Mapepire port constraints (env legacy fallback + ~/.ibmi config).
 * Keep in sync with server `MapepirePortSchema`.
 */
export const MapepirePortSchema = z.coerce
  .number()
  .int()
  .min(1)
  .max(65535)
  .describe("Mapepire daemon port (default: 8076)");

/** Blank env/config port values default to {@link DEFAULT_MAPEPIRE_PORT}. */
export const MapepirePortEnvSchema = z.preprocess(
  (val) => (val === "" || val === undefined || val === null ? undefined : val),
  MapepirePortSchema.default(DEFAULT_MAPEPIRE_PORT),
);

/** Schema for a single system configuration entry. */
export const SystemConfigSchema = z
  .object({
    description: z.string().optional(),
    host: z.string().min(1, "host is required"),
    port: MapepirePortEnvSchema,
    user: z.string().min(1, "user is required"),
    password: z.string().optional(),
    sshKey: z.string().min(1, "sshKey cannot be empty").optional(),
    sshHostKeySha256: z
      .string()
      .min(1, "sshHostKeySha256 cannot be empty")
      .optional(),
    sshTechnique: z.enum(["tcp", "cli"]).optional(),
    keepSession: z.boolean().optional(),
    defaultSchema: z.string().optional(),
    // Removed in 0.8.0: kept only to refuse it with a message that names
    // the replacement, instead of dropping it silently.
    readOnly: z.unknown().optional(),
    basicQueryOnly: z.boolean().default(true),
    builtinFullAccessTools: z.boolean().default(true),
    confirm: z.boolean().default(false),
    timeout: z.coerce.number().int().positive().default(60),
    maxRows: z.coerce.number().int().positive().default(5000),
    ignoreUnauthorized: z.boolean().default(false),
    caFile: z.string().min(1, "caFile cannot be empty").optional(),
    tools: z.array(z.string()).optional(),
  })
  .refine((system) => !(system.ignoreUnauthorized && system.caFile), {
    path: ["caFile"],
    message:
      "caFile says what to verify the certificate against, and ignoreUnauthorized: true turns verification off. Remove one of them.",
  })
  .refine((system) => system.readOnly === undefined, {
    path: ["readOnly"],
    message: `readOnly was removed in 0.8.0: use basicQueryOnly (default true); the IBM i Mapepire server now refuses anything other than a basic query. See ${MIGRATION_GUIDE_URL}`,
  });

/** Valid output format values. */
const OutputFormatEnum = z.enum(["table", "json", "csv", "markdown"]);

/** Schema for the full CLI config file. */
export const CliConfigSchema = z.object({
  default: z.string().optional(),
  format: OutputFormatEnum.optional(),
  systems: z.record(z.string(), SystemConfigSchema).default({}),
});

/** Validate that the default system references an existing system. */
export function validateConfig(
  config: z.infer<typeof CliConfigSchema>,
): string[] {
  const errors: string[] = [];

  if (config.default && !config.systems[config.default]) {
    errors.push(
      `Default system "${config.default}" is not defined in systems. Available: ${Object.keys(config.systems).join(", ") || "(none)"}`,
    );
  }

  return errors;
}
