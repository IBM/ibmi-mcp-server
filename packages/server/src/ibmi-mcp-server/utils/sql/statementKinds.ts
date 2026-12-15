/**
 * @fileoverview Which statements in a SQL text are clearly not queries, for
 * the load-time warning about a tool that mapepire-server's basic-query-only
 * mode will refuse. A hint, not a check: the server decides.
 *
 * @module src/ibmi-mcp-server/utils/sql/statementKinds
 */

import Document from "@/ibmi-mcp-server/utils/language/document.js";
import { StatementType } from "@/ibmi-mcp-server/utils/language/types.js";

/**
 * Statement types that are never a query. Anything the parser does not
 * recognize (`Unknown`, for example `VALUES` or `REFRESH TABLE`) is left
 * out, so the warning has no false positives.
 */
const NON_QUERY_TYPES: ReadonlySet<StatementType> = new Set([
  StatementType.Insert,
  StatementType.Update,
  StatementType.Delete,
  StatementType.Merge,
  StatementType.Create,
  StatementType.Drop,
  StatementType.Alter,
  StatementType.Call,
  StatementType.Set,
  StatementType.Declare,
  StatementType.Begin,
]);

/**
 * The types of the statements in `sql` that are clearly not queries, in
 * upper case (for example `["CALL"]`). Empty when every statement is a
 * query, or when the text cannot be parsed.
 */
export function nonQueryStatementTypes(sql: string): string[] {
  try {
    const document = new Document(sql);
    return [
      ...new Set(
        document.statements
          .map((statement) => statement.type)
          .filter((type) => NON_QUERY_TYPES.has(type))
          .map((type) => String(type).toUpperCase()),
      ),
    ];
  } catch {
    return [];
  }
}
