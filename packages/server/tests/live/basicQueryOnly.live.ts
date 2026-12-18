/**
 * @fileoverview Basic-query-only mode against a real Mapepire server.
 *
 * Run with `npm run test:live -w @ibm/ibmi-mcp-server`. Every test skips
 * unless these are set (use a test system and a profile with no special
 * authority; nothing here writes):
 * - LIVE_MAPEPIRE_HOST, LIVE_MAPEPIRE_USER, LIVE_MAPEPIRE_PASS
 * - LIVE_MAPEPIRE_PORT (default 8076)
 * - LIVE_MAPEPIRE_CA_FILE, or LIVE_MAPEPIRE_IGNORE_UNAUTHORIZED=true
 * - LIVE_MAPEPIRE_OLD_HOST (optional): a mapepire-server older than 2.6.0,
 *   same credentials, to see a basic-query-only pool fail closed
 *
 * Statements go through the query router, as a tool's do, so a refusal
 * arrives the way a tool call sees it.
 */

import { afterAll, describe, expect, it } from "vitest";

import "../../src/utils/index.js";
import { SourceManager } from "../../src/ibmi-mcp-server/services/sourceManager.js";
import { executeQuery } from "../../src/ibmi-mcp-server/services/queryRouter.js";
import { JsonRpcErrorCode } from "../../src/types-global/errors.js";
import { requestContextService } from "../../src/utils/internal/requestContext.js";
import type { SourceConfig } from "../../src/ibmi-mcp-server/schemas/index.js";

const env = process.env;
const host = env.LIVE_MAPEPIRE_HOST;
const live = Boolean(host && env.LIVE_MAPEPIRE_USER && env.LIVE_MAPEPIRE_PASS);

const ctx = requestContextService.createRequestContext({
  operation: "BasicQueryOnlyLive",
});

function source(
  overrides: Partial<SourceConfig> & { host?: string } = {},
): SourceConfig {
  return {
    host: host ?? "",
    user: env.LIVE_MAPEPIRE_USER ?? "",
    password: env.LIVE_MAPEPIRE_PASS ?? "",
    port: Number(env.LIVE_MAPEPIRE_PORT ?? 8076),
    "ignore-unauthorized": env.LIVE_MAPEPIRE_IGNORE_UNAUTHORIZED === "true",
    ...(env.LIVE_MAPEPIRE_CA_FILE
      ? { "ca-file": env.LIVE_MAPEPIRE_CA_FILE }
      : {}),
    ...overrides,
  } as SourceConfig;
}

describe.skipIf(!live)(
  "basic-query-only against a live Mapepire server",
  () => {
    const sources = new SourceManager();
    const run = (name: string, sql: string) =>
      executeQuery(sql, [], ctx, { source: name, sourceManager: sources });

    afterAll(() => sources.closeAllSources());

    it("registers a basic-query-only source and one without it", async () => {
      await sources.registerSource("bqo", source());
      await sources.registerSource(
        "full",
        source({
          "basic-query-only": false,
          "jdbc-options": { access: "read call" },
        }),
      );
    });

    it("runs a basic query", async () => {
      const result = await run("bqo", "SELECT 1 AS ONE FROM SYSIBM.SYSDUMMY1");
      expect(result.success).toBe(true);
    });

    it.each([
      ["a write", "DELETE FROM QTEMP.NO_SUCH_TABLE"],
      [
        "a schema-qualified table function",
        "SELECT * FROM TABLE(QSYS2.ACTIVE_JOB_INFO()) X FETCH FIRST 1 ROWS ONLY",
      ],
      ["a CALL", "CALL QSYS2.QCMDEXC('DSPLIBL')"],
    ])("refuses %s as Forbidden, with basicQueryOnly", async (_kind, sql) => {
      await expect(run("bqo", sql)).rejects.toMatchObject({
        code: JsonRpcErrorCode.Forbidden,
        details: expect.objectContaining({
          basicQueryOnly: true,
          source: "bqo",
        }),
      });
    });

    it.each([
      [
        "the HTTP_SERVER_INFO view",
        "SELECT * FROM QSYS2.HTTP_SERVER_INFO FETCH FIRST 1 ROWS ONLY",
      ],
      [
        "unqualified JSON_TABLE",
        `SELECT * FROM JSON_TABLE('[{"a":1}]', '$[*]' COLUMNS(A INT PATH '$.a')) AS J`,
      ],
      // The four PTF currency tools stay on a basic-query-only source: this
      // view is built on IBM's HTTP functions.
      [
        "the SYSTOOLS.GROUP_PTF_CURRENCY view",
        "SELECT PTF_GROUP_ID FROM SYSTOOLS.GROUP_PTF_CURRENCY FETCH FIRST 1 ROWS ONLY",
      ],
    ])("allows %s, as the shipped tools assume", async (_kind, sql) => {
      const result = await run("bqo", sql);
      expect(result.success).toBe(true);
    });

    it("leaves a connection with access=read call without basic-query-only", async () => {
      // The built-in pool's default without basic-query-only relies on this.
      const result = await run(
        "full",
        "SELECT * FROM TABLE(QSYS2.ACTIVE_JOB_INFO()) X FETCH FIRST 1 ROWS ONLY",
      );
      expect(result.success).toBe(true);
    });
  },
);

describe.skipIf(!live || !env.LIVE_MAPEPIRE_OLD_HOST)(
  "basic-query-only against a mapepire-server older than 2.6.0",
  () => {
    const sources = new SourceManager();

    afterAll(() => sources.closeAllSources());

    it("fails closed", async () => {
      await sources.registerSource(
        "old",
        source({ host: env.LIVE_MAPEPIRE_OLD_HOST }),
      );
      await expect(
        executeQuery("SELECT 1 FROM SYSIBM.SYSDUMMY1", [], ctx, {
          source: "old",
          sourceManager: sources,
        }),
      ).rejects.toThrow(/required 2\.6\.0 for basic-query-only/);
    });
  },
);
