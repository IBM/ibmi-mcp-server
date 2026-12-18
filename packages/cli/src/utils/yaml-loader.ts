/**
 * @fileoverview Lightweight YAML tool configuration loader for CLI.
 * Reads and parses YAML tool files without pulling in the full MCP server stack.
 * Used by discovery commands (ibmi tools, ibmi toolsets) and tool execution.
 * @module cli/utils/yaml-loader
 */

import { readFileSync, existsSync, statSync, readdirSync } from "fs";
import { resolve, join } from "path";
import { load as yamlLoad } from "js-yaml";

/** Parameter definition from a YAML tool config. */
export interface YamlToolParameter {
  name: string;
  type: "string" | "boolean" | "integer" | "float" | "array";
  description?: string;
  required?: boolean;
  default?: string | number | boolean | unknown[] | null;
  enum?: Array<string | number | boolean>;
  itemType?: "string" | "boolean" | "integer" | "float";
  min?: number;
  max?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
}

/** Security config from a YAML tool. */
export interface YamlToolSecurity {
  maxQueryLength?: number;
  forbiddenKeywords?: string[];
}

/** The migration guide named by the error for a removed setting. */
const MIGRATION_GUIDE_URL =
  "https://ibm-d95bab6e.mintlify.app/migration/basic-query-only";

/**
 * Refuses a tool that sets `security.readOnly`, removed in 0.8.0, with the
 * message the server gives: an operator who relied on it must not run
 * without the protection they expected.
 */
function rejectRemovedToolSettings(
  tools: Record<string, unknown> | undefined,
  filePath: string,
): void {
  const problems = Object.entries(tools ?? {})
    .filter(([, tool]) => {
      const security = (tool as { security?: unknown } | null)?.security;
      return (
        security !== null &&
        typeof security === "object" &&
        Object.prototype.hasOwnProperty.call(security, "readOnly")
      );
    })
    .map(([name, tool]) => {
      const source = (tool as { source?: unknown }).source;
      return `tools.${name}.security.readOnly was removed in 0.8.0: basic-query-only is now set on the source (sources.${typeof source === "string" ? source : "<source>"}.basic-query-only, default true). See ${MIGRATION_GUIDE_URL}`;
    });
  if (problems.length > 0) {
    throw new Error(
      `Invalid YAML tool file ${filePath}: ${problems.join("; ")}`,
    );
  }
}

/** A single tool definition loaded from YAML. */
export interface YamlToolConfig {
  source: string;
  description: string;
  statement?: string;
  parameters: YamlToolParameter[];
  security?: YamlToolSecurity;
  rowsToFetch?: number;
  fetchAllRows?: boolean;
  enabled?: boolean;
  annotations?: Record<string, unknown>;
}

/** Toolset definition from YAML. */
export interface YamlToolsetConfig {
  title?: string;
  description?: string;
  tools: string[];
}

/** Complete YAML tools configuration. */
export interface YamlToolsConfig {
  tools: Record<string, YamlToolConfig>;
  toolsets: Record<string, YamlToolsetConfig>;
  sources: Record<string, Record<string, unknown>>;
  metadata?: Record<string, unknown>;
}

/**
 * Interpolate ${ENV_VAR} references in a string.
 */
function interpolateEnvVars(content: string): string {
  return content.replace(/\$\{([^}]+)\}/g, (_, varName: string) => {
    return process.env[varName.trim()] ?? "";
  });
}

/**
 * Load and parse a single YAML tool file.
 * Performs env var interpolation but no Zod validation (lightweight).
 */
export function loadYamlFile(filePath: string): YamlToolsConfig {
  const resolved = resolve(filePath);
  if (!existsSync(resolved)) {
    throw new Error(`YAML tool file not found: ${resolved}`);
  }

  const content = readFileSync(resolved, "utf-8");
  const interpolated = interpolateEnvVars(content);
  // An empty or comment-only file parses to undefined/null
  const loaded = yamlLoad(interpolated) ?? {};
  if (typeof loaded !== "object" || Array.isArray(loaded)) {
    throw new Error(
      `Invalid YAML tool file (expected a mapping at the top level): ${resolved}`,
    );
  }
  const parsed = loaded as Record<string, unknown>;
  rejectRemovedToolSettings(
    parsed["tools"] as Record<string, unknown> | undefined,
    resolved,
  );

  return {
    tools: normalizeTools(
      parsed["tools"] as Record<string, unknown> | undefined,
    ),
    toolsets: normalizeToolsets(
      parsed["toolsets"] as Record<string, unknown> | undefined,
    ),
    sources: (parsed["sources"] ?? {}) as Record<
      string,
      Record<string, unknown>
    >,
    metadata: parsed["metadata"] as Record<string, unknown> | undefined,
  };
}

/**
 * Normalize raw tool entries to ensure parameters is always an array.
 */
function normalizeTools(
  raw: Record<string, unknown> | undefined,
): Record<string, YamlToolConfig> {
  if (!raw) return {};
  const result: Record<string, YamlToolConfig> = {};
  for (const [name, value] of Object.entries(raw)) {
    const tool = value as Record<string, unknown>;
    result[name] = {
      source: (tool["source"] as string) ?? "",
      description: (tool["description"] as string) ?? "",
      statement: tool["statement"] as string | undefined,
      parameters: Array.isArray(tool["parameters"])
        ? (tool["parameters"] as YamlToolParameter[])
        : [],
      security: tool["security"] as YamlToolSecurity | undefined,
      rowsToFetch: tool["rowsToFetch"] as number | undefined,
      fetchAllRows: tool["fetchAllRows"] as boolean | undefined,
      enabled: tool["enabled"] as boolean | undefined,
      annotations: tool["annotations"] as Record<string, unknown> | undefined,
    };
  }
  return result;
}

/**
 * Normalize raw toolset entries to ensure tools is always an array.
 */
function normalizeToolsets(
  raw: Record<string, unknown> | undefined,
): Record<string, YamlToolsetConfig> {
  if (!raw) return {};
  const result: Record<string, YamlToolsetConfig> = {};
  for (const [name, value] of Object.entries(raw)) {
    const toolset = (value ?? {}) as Record<string, unknown>;
    result[name] = {
      title: toolset["title"] as string | undefined,
      description: toolset["description"] as string | undefined,
      tools: Array.isArray(toolset["tools"])
        ? (toolset["tools"] as string[])
        : [],
    };
  }
  return result;
}

/**
 * Load YAML tools from one or more paths.
 * Accepts file paths, directories (scans for *.yaml/*.yml), or comma-separated lists.
 * Merges all configs together, with later files overriding earlier ones.
 */
export function loadYamlTools(paths: string[]): YamlToolsConfig {
  const merged: YamlToolsConfig = {
    tools: {},
    toolsets: {},
    sources: {},
  };

  for (const p of paths) {
    const resolved = resolve(p.trim());
    const filePaths = resolveToFiles(resolved);

    for (const filePath of filePaths) {
      const config = loadYamlFile(filePath);
      Object.assign(merged.tools, config.tools);
      Object.assign(merged.toolsets, config.toolsets);
      Object.assign(merged.sources, config.sources);
      if (config.metadata) {
        merged.metadata = { ...(merged.metadata ?? {}), ...config.metadata };
      }
    }
  }

  return merged;
}

/**
 * Resolve a path to a list of YAML files.
 * If it's a file, returns [file]. If directory, scans for *.yaml/*.yml recursively.
 */
function resolveToFiles(p: string): string[] {
  if (!existsSync(p)) {
    throw new Error(`Path not found: ${p}`);
  }

  const stat = statSync(p);
  if (stat.isFile()) {
    return [p];
  }

  if (stat.isDirectory()) {
    return scanDirectory(p);
  }

  return [];
}

/**
 * Recursively scan a directory for YAML files.
 */
function scanDirectory(dir: string): string[] {
  const results: string[] = [];
  const entries = readdirSync(dir, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...scanDirectory(fullPath));
    } else if (entry.isFile() && /\.ya?ml$/i.test(entry.name)) {
      results.push(fullPath);
    }
  }

  return results;
}

/**
 * Build a reverse map from tool name → toolset names.
 */
export function buildToolsetMap(
  toolsets: Record<string, YamlToolsetConfig>,
): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const [tsName, tsConfig] of Object.entries(toolsets)) {
    for (const toolName of tsConfig.tools) {
      const existing = map.get(toolName) ?? [];
      existing.push(tsName);
      map.set(toolName, existing);
    }
  }
  return map;
}
