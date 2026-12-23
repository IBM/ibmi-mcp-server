/**
 * @fileoverview `ibmi describe <objects>` command — generate DDL for SQL objects.
 * Accepts a comma-delimited list of LIBRARY.OBJECT references and returns
 * the CREATE statement for each using the QSYS2.GENERATE_SQL service.
 * @module cli/commands/describe
 */

import { Command } from "commander";
import { getFormat, withConnection } from "../utils/command-helpers.js";
import {
  addBasicQueryOnlyFlags,
  refuseWithoutFullAccess,
} from "../utils/basic-query-only.js";
import { OBJECT_TYPES, type SdkContext } from "@ibm/ibmi-mcp-server/tools";
import { ExitCode, UsageError } from "../utils/exit-codes.js";

/**
 * Parse a qualified object reference into library and name.
 * "SAMPLE.EMPLOYEE" → { library: "SAMPLE", name: "EMPLOYEE" }
 * "EMPLOYEE"        → { name: "EMPLOYEE" } (library defaults at tool level)
 */
function parseObjectRef(ref: string): { library?: string; name: string } {
  const parts = ref.trim().split(".");
  if (parts.length > 2) {
    throw new UsageError(
      `Invalid object reference "${ref}". Expected LIBRARY.OBJECT or OBJECT.`,
    );
  }
  if (parts.length === 2) {
    return { library: parts[0]!.toUpperCase(), name: parts[1]!.toUpperCase() };
  }
  return { name: parts[0]!.toUpperCase() };
}

export function registerDescribeCommand(program: Command): void {
  const command = program
    .command("describe <objects>")
    .description(
      "Generate DDL for one or more SQL objects (comma-separated LIBRARY.OBJECT)",
    )
    .option(
      "--type <type>",
      `Object type: ${OBJECT_TYPES.join(", ")}`,
      "TABLE",
    );
  addBasicQueryOnlyFlags(command).action(
    async (objects: string, opts, cmd: Command) => {
      // CALL QSYS2.GENERATE_SQL needs a connection without basic-query-only.
      if (
        refuseWithoutFullAccess(
          getFormat(cmd),
          cmd.optsWithGlobals(),
          "describe",
        )
      ) {
        return;
      }
      const objectType = (opts["type"] as string).toUpperCase();
      if (!OBJECT_TYPES.includes(objectType as (typeof OBJECT_TYPES)[number])) {
        process.stderr.write(
          `Error: Invalid --type "${opts["type"]}". Valid types: ${OBJECT_TYPES.join(", ")}\n`,
        );
        process.exitCode = ExitCode.USAGE;
        return;
      }

      const refs = objects
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

      if (refs.length === 0) {
        process.stderr.write("Error: No objects specified.\n");
        process.exitCode = ExitCode.USAGE;
        return;
      }

      await withConnection(
        cmd,
        "describe_sql_object",
        async (_resolved, ctx) => {
          const { generateSqlTool } =
            await import("@ibm/ibmi-mcp-server/tools");
          const logicFn = generateSqlTool.logic;

          const data: Record<string, unknown>[] = [];
          let failed = 0;

          for (const ref of refs) {
            const parsed = parseObjectRef(ref);
            const result = await logicFn(
              {
                object_name: parsed.name,
                object_library: parsed.library ?? "QSYS2",
                object_type: objectType as (typeof OBJECT_TYPES)[number],
              },
              ctx,
              {} as SdkContext,
            );

            const qualifiedName = parsed.library
              ? `${parsed.library}.${parsed.name}`
              : parsed.name;

            if (result.success && result.sql) {
              data.push({
                OBJECT: qualifiedName,
                TYPE: objectType,
                DDL: result.sql,
              });
            } else {
              failed++;
              data.push({
                OBJECT: qualifiedName,
                TYPE: objectType,
                DDL: `ERROR: ${result.error?.message ?? "DDL generation failed"}`,
              });
            }
          }

          return {
            data,
            meta: { rowCount: data.length },
            // Per-object errors are reported as rows; when nothing could be
            // described the command as a whole has failed
            exitCode: failed === refs.length ? ExitCode.QUERY : undefined,
          };
        },
      );
    },
  );
}
