/**
 * Tool Definitions Barrel Export
 *
 * Centralized export of all factory pattern tool definitions.
 * Includes the default text-to-SQL toolset (controlled by IBMI_ENABLE_DEFAULT_TOOLS)
 * alongside always-available tools.
 *
 * @module tools/definitions
 */

import { config } from "../../config/index.js";
import {
  BASIC_QUERY_ONLY_ENV,
  BUILTIN_FULL_ACCESS_TOOLS_ENV,
  requestsBasicQueryOnly,
} from "../services/basicQueryOnly.js";
import { executeSqlTool } from "./executeSql.tool.js";
import { generateSqlTool } from "./generateSql.tool.js";
import { listSchemasTool } from "./listSchemas.tool.js";
import { listTablesInSchemaTool } from "./listTablesInSchema.tool.js";
import { getTableColumnsTool } from "./getTableColumns.tool.js";
import { validateQueryTool } from "./validateQuery.tool.js";
import { getRelatedObjectsTool } from "./getRelatedObjects.tool.js";

/**
 * Whether the built-in pool is basic-query-only: `IBMI_BASIC_QUERY_ONLY`, or
 * `DB2i_JDBC_OPTIONS` sending `access=read only` anyway.
 */
export function builtinPoolIsBasicQueryOnly(): boolean {
  return (
    config.basicQueryOnly || requestsBasicQueryOnly(config.db2iJdbcOptions)
  );
}

/**
 * Whether a built-in tool whose statements basic-query-only refuses can run:
 * the built-in pool is not basic-query-only, or the full-access built-in
 * pool is turned on.
 */
function fullAccessAvailable(): boolean {
  return !builtinPoolIsBasicQueryOnly() || config.builtinFullAccessTools;
}

/** Every built-in tool the current settings would offer, before the basic-query-only filter. */
function candidateTools() {
  const defaultTools = config.ibmi_enableDefaultTools
    ? [
        listSchemasTool,
        listTablesInSchemaTool,
        getTableColumnsTool,
        getRelatedObjectsTool,
        validateQueryTool,
      ]
    : [];

  return [
    executeSqlTool, // Controlled by IBMI_ENABLE_EXECUTE_SQL or IBMI_ENABLE_DEFAULT_TOOLS
    generateSqlTool, // Always available (describe_sql_object)
    ...defaultTools, // Conditionally included default toolset
  ];
}

/**
 * Returns all tool definitions for automated registration.
 *
 * This is a function (not a constant) because the config values it depends on
 * (e.g., ibmi_enableDefaultTools) may be set by CLI argument overrides that
 * run after ES module evaluation. A top-level constant would capture the
 * pre-override defaults and miss CLI flags like --builtin-tools.
 *
 * The default text-to-SQL toolset is enabled via IBMI_ENABLE_DEFAULT_TOOLS
 * or --builtin-tools CLI flag (default: false). These tools provide schema
 * discovery and query validation for LLM workflows:
 *   list_schemas → list_tables_in_schema → get_table_columns → get_related_objects → validate_query → execute_sql
 *
 * A tool marked `requiresFullAccess` (its fixed statements are a CALL or a
 * schema-qualified IBM i service) is left out while the built-in pool is
 * basic-query-only, unless IBMI_BUILTIN_FULL_ACCESS_TOOLS runs it on the
 * full-access built-in pool.
 *
 * To add a new tool:
 * 1. Create the tool definition file (e.g., myTool.tool.ts)
 * 2. Import it above
 * 3. Add it to the returned array
 */
export function getAllToolDefinitions() {
  const fullAccess = fullAccessAvailable();
  return candidateTools().filter(
    (tool) => fullAccess || !tool.requiresFullAccess,
  );
}

/**
 * The startup line about the built-in tools that basic-query-only affects,
 * or `undefined` when there is nothing to say.
 */
export function builtinFullAccessNotice(): string | undefined {
  if (!builtinPoolIsBasicQueryOnly()) {
    return undefined;
  }
  const affected = candidateTools()
    .filter((tool) => tool.requiresFullAccess)
    .map((tool) => tool.name);
  if (affected.length === 0) {
    return undefined;
  }
  const names = affected.join(", ");
  return config.builtinFullAccessTools
    ? `${names} run on the full-access built-in pool (access=read call), because ${BUILTIN_FULL_ACCESS_TOOLS_ENV}=true.`
    : `Not registering ${names}: the built-in pool is basic-query-only, and mapepire-server would refuse their statements. Set ${BUILTIN_FULL_ACCESS_TOOLS_ENV}=true to run them on a separate connection without basic-query-only, or ${BASIC_QUERY_ONLY_ENV}=false.`;
}
