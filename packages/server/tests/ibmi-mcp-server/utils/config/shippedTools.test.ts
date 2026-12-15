/**
 * @fileoverview The repository's own tools/ directory must load with the
 * default settings, and next to the built-in tools.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { fileURLToPath } from "url";

import { config } from "../../../../src/config/index.js";
import { getAllToolDefinitions } from "../../../../src/ibmi-mcp-server/tools/index.js";
import { ToolConfigBuilder } from "../../../../src/ibmi-mcp-server/utils/config/toolConfigBuilder.js";

const TOOLS_DIR = fileURLToPath(
  new URL("../../../../../../tools", import.meta.url),
);
const CREDENTIALS = ["DB2i_HOST", "DB2i_USER", "DB2i_PASS"];

describe("the shipped tools/ directory", () => {
  const original = {
    mergeOptions: { ...config.yamlMergeOptions },
    enableDefaultTools: config.ibmi_enableDefaultTools,
    env: Object.fromEntries(
      CREDENTIALS.map((name) => [name, process.env[name]]),
    ),
  };

  beforeAll(() => {
    // The documented defaults, whatever a local .env says.
    Object.assign(config.yamlMergeOptions, {
      mergeArrays: true,
      allowDuplicateTools: false,
      allowDuplicateSources: false,
      validateMerged: true,
    });
    for (const name of CREDENTIALS) {
      process.env[name] = `test-${name}`;
    }
  });

  afterAll(() => {
    Object.assign(config.yamlMergeOptions, original.mergeOptions);
    config.ibmi_enableDefaultTools = original.enableDefaultTools;
    for (const name of CREDENTIALS) {
      if (original.env[name] === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = original.env[name];
      }
    }
  });

  it("loads as a whole with the default settings", async () => {
    const { config: merged, resolvedFilePaths } =
      await ToolConfigBuilder.fromPath(TOOLS_DIR);

    expect(resolvedFilePaths.length).toBeGreaterThan(1);
    expect(Object.keys(merged.toolsets ?? {})).toEqual(
      expect.arrayContaining(["performance", "text2sql", "developer_tools"]),
    );
  });

  it("runs only the audited tools on sources without basic-query-only", async () => {
    // The tools whose statements basic-query-only refuses (a schema-qualified
    // IBM i service, a CALL, or a write). Every other shipped tool must stay
    // on a basic-query-only source; adding one here is a decision.
    const OPTED_OUT: Record<string, string> = {
      find_least_recently_used_objects: "ibmi-services",
      find_stale_objects: "ibmi-services",
      find_dependent_objects: "ibmi-services",
      find_dependent_objects_by_type: "ibmi-services",
      get_table_statistics: "ibmi-services",
      system_status: "ibmi-services",
      system_activity: "ibmi-services",
      memory_pools: "ibmi-services",
      active_job_info: "ibmi-services",
      analyze_library_list_security: "ibmi-services",
      find_vulnerable_libraries: "ibmi-services",
      check_library_security: "ibmi-services",
      list_db_files_readable_by_any_user: "ibmi-services",
      list_db_files_writable_by_any_user: "ibmi-services",
      list_db_files_deletable_by_any_user: "ibmi-services",
      list_db_files_updatable_by_any_user: "ibmi-services",
      list_db_files_exposed_to_trigger_attack: "ibmi-services",
      check_command_audit_settings: "ibmi-services",
      list_files_exposed_to_rename_attack: "ibmi-services",
      list_adopted_authority_programs_with_public_access: "ibmi-services",
      describe_object: "ibmi-services",
      repopulate_special_authority_detail: "ibmi-admin",
      execute_impersonation_lockdown: "ibmi-admin",
    };

    const { config: merged } = await ToolConfigBuilder.fromPath(TOOLS_DIR);
    const sources = merged.sources ?? {};
    const optedOut = Object.fromEntries(
      Object.entries(merged.tools ?? {})
        .filter(
          ([, tool]) => sources[tool.source]?.["basic-query-only"] === false,
        )
        .map(([name, tool]) => [name, tool.source]),
    );

    expect(optedOut).toEqual(OPTED_OUT);
  });

  it("defines no tool with the name of a built-in tool", async () => {
    config.ibmi_enableDefaultTools = true;
    const builtinNames = getAllToolDefinitions().map((tool) => tool.name);

    const { config: merged } = await ToolConfigBuilder.fromPath(TOOLS_DIR);

    expect(
      Object.keys(merged.tools ?? {}).filter((name) =>
        builtinNames.includes(name),
      ),
    ).toEqual([]);
  });
});
