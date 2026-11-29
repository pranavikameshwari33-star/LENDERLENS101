/**
 * Query helpers shared by the server code and the standalone scripts.
 *
 * Deliberately free of `server-only`, environment variables and connection
 * state: callers pass in their own `postgres` client. src/lib/db/client.ts
 * owns the application's pool; scripts/lib/script-db.ts owns the scripts'.
 *
 * Every value reaches PostgreSQL as a bound parameter. Identifiers (table and
 * column names) go through `sql(...)`, which quotes them, and only ever come
 * from constants in this codebase — never from a request.
 */
import type { ISql } from "postgres";

export type JsonRow = Record<string, unknown>;

export interface InsertJsonRowsOptions {
  /**
   * Columns of a (non-partial) unique index. When given, a conflicting row is
   * updated in place instead of failing, which is what makes imports
   * idempotent.
   */
  readonly onConflict?: readonly string[];
}

/**
 * Insert (or upsert) rows into `table` in a single statement.
 *
 * The rows travel as ONE jsonb parameter and are expanded server-side with
 * `jsonb_populate_recordset`, so PostgreSQL converts each JSON value to its
 * column's real type (text[], jsonb, timestamptz, date, …) exactly as it would
 * for a literal. Only the columns present in the rows are written; everything
 * else keeps its column default.
 *
 * Returns the number of rows inserted or updated.
 */
export async function insertJsonRows(
  sql: ISql,
  table: string,
  rows: readonly JsonRow[],
  options: InsertJsonRowsOptions = {},
): Promise<number> {
  if (rows.length === 0) return 0;

  const columnSet = new Set<string>();
  for (const row of rows) for (const column of Object.keys(row)) columnSet.add(column);
  const columns = [...columnSet];

  const conflict = options.onConflict ?? [];
  const updates = columns.filter((column) => !conflict.includes(column));

  const onConflict =
    conflict.length === 0
      ? sql``
      : updates.length === 0
        ? sql`on conflict (${sql(conflict)}) do nothing`
        : sql`on conflict (${sql(conflict)}) do update set ${sql`,`.join(
            updates.map((column) => sql`${sql(column)} = excluded.${sql(column)}`),
          )}`;

  const result = await sql`
    insert into ${sql(table)} (${sql(columns)})
    select ${sql(columns)}
    from jsonb_populate_recordset(null::${sql(table)}, ${sql.json(rows as never)})
    ${onConflict}
  `;

  return result.count;
}

function errorCode(error: unknown): string | null {
  return typeof error === "object" && error !== null && "code" in error &&
    typeof (error as { code: unknown }).code === "string"
    ? (error as { code: string }).code
    : null;
}

/**
 * The PostgreSQL SQLSTATE of an error the SERVER returned (e.g. "42P01"), or
 * null for anything else.
 *
 * postgres.js gives every error a `code`, including connection failures
 * ("ECONNREFUSED", "CONNECT_TIMEOUT"), so a bare `code` does not mean the
 * server answered. Only a five-character SQLSTATE does — and callers rely on
 * that distinction to tell "reachable, schema missing" from "unreachable".
 */
export function sqlState(error: unknown): string | null {
  const code = errorCode(error);
  return code !== null && /^[0-9A-Z]{5}$/.test(code) ? code : null;
}

/** A database error as one line, without the query parameters (which may hold data). */
export function describeDbError(error: unknown): string {
  if (error instanceof Error) {
    const code = errorCode(error);
    if (!code) return error.message;
    return error.message ? `${code}: ${error.message}` : code;
  }
  return String(error);
}
