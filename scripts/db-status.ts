/**
 * Report the state of the PostgreSQL database named by DATABASE_URL: which
 * migrations have landed, whether the connecting user can actually read each
 * table, how many rows are present, and when the data was last imported.
 *
 *   npm run db:status
 *
 * Migrations are applied by hand with psql. This script exists so that "did
 * the migration run?" is a question with a one-command answer instead of a
 * guess.
 *
 * It never prints a credential: only host, port, database and user.
 */
import type { Sql } from "postgres";

import { openScriptDb } from "./lib/script-db.ts";
import { describeDbError, sqlState } from "../src/lib/db/sql.ts";
import { DATASETS, REFERENCE_SHEET } from "../src/lib/rbi/dataset.ts";

const MIGRATIONS = [
  "0001_baseline_schema",
  "0002_verification_schema",
  "0003_lenderlens_schema",
] as const;

/** Columns introduced by 0002 that prove the migration actually ran. */
const REQUIRED_COLUMNS: Record<string, readonly string[]> = {
  registered_nbfc: ["name_core", "cin_normalized", "email_domains", "alternate_names", "source_file"],
  registered_arc: ["name_core", "cin_normalized", "email_domains", "source_file"],
  cancelled_company: ["name_core", "source_file"],
  cancelled_record: ["section", "company_name_core", "source_file"],
  rbi_bank: ["slug", "category", "hostnames", "websites", "source_file"],
};

const RPC_FUNCTIONS = [
  "search_registered_nbfc_by_name",
  "search_registered_arc_by_name",
  "search_cancelled_company_by_name",
  "search_cancelled_record_by_name",
  "search_rbi_bank_by_name",
] as const;

interface TableStatus {
  readonly table: string;
  readonly reachable: boolean;
  readonly rowCount: number | null;
  readonly missingColumns: readonly string[];
  readonly problem: string | null;
  readonly datasetAsOf: string | null;
}

async function checkTable(
  sql: Sql,
  table: string,
  requiredColumns: readonly string[],
): Promise<TableStatus> {
  let rowCount: number;
  try {
    const [row] = await sql<{ n: number }[]>`select count(*)::int as n from ${sql(`public.${table}`)}`;
    rowCount = row?.n ?? 0;
  } catch (error) {
    const code = sqlState(error);
    return {
      table,
      reachable: false,
      rowCount: null,
      missingColumns: requiredColumns,
      datasetAsOf: null,
      problem:
        code === "42501"
          ? "permission denied — the DATABASE_URL user cannot read this table"
          : code === "42P01"
            ? "table does not exist — apply the migrations in supabase/migrations/"
            : describeDbError(error),
    };
  }

  const columns = await sql<{ column_name: string }[]>`
    select column_name from information_schema.columns
    where table_schema = 'public' and table_name = ${table}
  `;
  const presentColumns = new Set(columns.map((column) => column.column_name));
  const missingColumns = requiredColumns.filter((column) => !presentColumns.has(column));

  let datasetAsOf: string | null = null;
  if (presentColumns.has("dataset_as_of") && rowCount > 0) {
    const [row] = await sql<{ as_of: string | null }[]>`
      select dataset_as_of::text as as_of from ${sql(`public.${table}`)} limit 1
    `;
    datasetAsOf = row?.as_of ?? null;
  }

  return {
    table,
    reachable: true,
    rowCount,
    missingColumns,
    datasetAsOf,
    problem:
      rowCount === 0
        ? "empty — run `npm run import:rbi`"
        : missingColumns.length > 0
          ? "missing columns from migration 0002"
          : null,
  };
}

async function checkRpc(sql: Sql, name: string): Promise<string | null> {
  try {
    await sql`
      select * from ${sql(`public.${name}`)}(
        ${"ZZZ NONEXISTENT ZZZ"}::text, ${"ZZZ NONEXISTENT ZZZ"}::text, ${0.9}::real, ${1}::integer
      )
    `;
    return null;
  } catch (error) {
    if (sqlState(error) === "42883") return "not defined — run migration 0002";
    return describeDbError(error);
  }
}

async function checkMigrations(sql: Sql): Promise<Set<string>> {
  try {
    const rows = await sql<{ version: string }[]>`select version from public.schema_migrations`;
    return new Set(rows.map((row) => row.version));
  } catch {
    return new Set();
  }
}

function symbol(ok: boolean): string {
  return ok ? "OK  " : "FAIL";
}

async function main(): Promise<void> {
  const client = openScriptDb();
  try {
    await report(client);
  } finally {
    await client.end();
  }
}

async function report(client: Sql): Promise<void> {
  const [server] = await client<{ db: string; usr: string; host: string | null; port: number | null }[]>`
    select current_database() as db, current_user as usr,
           host(inet_server_addr()) as host, inet_server_port() as port
  `;
  const extensions = await client<{ extname: string }[]>`select extname from pg_extension order by extname`;

  console.log("LenderLens :: database status");
  console.log(
    `  database: ${server?.db} as ${server?.usr}` +
      (server?.host ? ` on ${server.host}:${server.port}` : " (local socket)"),
  );
  console.log(`  extensions: ${extensions.map((row) => row.extname).join(", ") || "(none)"}`);
  console.log("");

  const applied = await checkMigrations(client);
  console.log("Migrations");
  for (const migration of MIGRATIONS) {
    const ok = applied.has(migration);
    console.log(`  ${symbol(ok)}  ${migration}${ok ? "" : "  <- not recorded as applied"}`);
  }

  console.log("\nTables");
  const statuses: TableStatus[] = [];
  for (const dataset of DATASETS) {
    const status = await checkTable(
      client,
      dataset.table,
      REQUIRED_COLUMNS[dataset.table] ?? [],
    );
    statuses.push(status);

    const ok = status.reachable && status.problem === null;
    const count = status.rowCount === null ? "?" : status.rowCount.toLocaleString("en-IN");
    console.log(`  ${symbol(ok)}  ${dataset.table.padEnd(20)} rows: ${count.padStart(8)}` +
      (status.datasetAsOf ? `   as of ${status.datasetAsOf}` : ""));
    if (status.problem) console.log(`        ${status.problem}`);
    if (status.missingColumns.length > 0) {
      console.log(`        missing: ${status.missingColumns.join(", ")}`);
    }
  }

  // Tables added by 0003, checked the same way as the workbook tables.
  for (const table of ["rbi_bank"]) {
    const status = await checkTable(client, table, REQUIRED_COLUMNS[table] ?? []);
    statuses.push(status);
    const ok = status.reachable && status.problem === null;
    const count = status.rowCount === null ? "?" : status.rowCount.toLocaleString("en-IN");
    console.log(
      `  ${symbol(ok)}  ${table.padEnd(20)} rows: ${count.padStart(8)}` +
        (status.datasetAsOf ? `   fetched ${status.datasetAsOf}` : ""),
    );
    if (status.problem) console.log(`        ${status.problem}`);
    if (status.missingColumns.length > 0) {
      console.log(`        missing: ${status.missingColumns.join(", ")}`);
    }
  }

  for (const table of [REFERENCE_SHEET.table, "import_runs", "ml_model", "verification_event"]) {
    const status = await checkTable(client, table, []);
    const ok = status.reachable;
    const count = status.rowCount === null ? "?" : status.rowCount.toLocaleString("en-IN");
    console.log(`  ${symbol(ok)}  ${table.padEnd(20)} rows: ${count.padStart(8)}`);
    if (status.problem && !status.problem.startsWith("empty")) {
      console.log(`        ${status.problem}`);
    }
  }

  console.log("\nSearch functions");
  let rpcOk = true;
  for (const name of RPC_FUNCTIONS) {
    const problem = await checkRpc(client, name);
    if (problem) rpcOk = false;
    console.log(`  ${symbol(problem === null)}  ${name}`);
    if (problem) console.log(`        ${problem}`);
  }

  const everythingReady =
    applied.size === MIGRATIONS.length &&
    rpcOk &&
    statuses.every((status) => status.reachable && status.problem === null);

  console.log("");
  if (everythingReady) {
    console.log("Ready. Run `npm run dev` and open http://localhost:3000");
  } else {
    console.log("Not ready yet. Next steps:");
    if (applied.size < MIGRATIONS.length || !rpcOk) {
      console.log("  1-3. Apply each migration in order with psql, e.g.");
      console.log('       psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/0001_baseline_schema.sql');
      console.log("       then 0002_verification_schema.sql and 0003_lenderlens_schema.sql");
    }
    if (statuses.some((status) => (status.rowCount ?? 0) === 0)) {
      console.log("  5. Run `npm run import:rbi`  (needs `npm run build:data` first)");
      console.log("  6. Run `npm run ml:publish`  (needs `npm run ml:all` first)");
    }
  }

  process.exitCode = everythingReady ? 0 : 1;
}

main().catch((error: unknown) => {
  console.error("db:status failed");
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
