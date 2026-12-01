import "server-only";

import postgres, { type Sql } from "postgres";

/**
 * The application's PostgreSQL connection pool.
 *
 * Configured by a single server-side variable, DATABASE_URL. There is
 * deliberately no NEXT_PUBLIC_ variant, and `server-only` makes importing this
 * file from a Client Component a build error, so the connection string (and
 * any password in it) cannot reach the browser bundle.
 *
 * The password may be left out of the URL; postgres.js then falls back to
 * PGPASSWORD, as psql does.
 *
 * The pool is created lazily so that a missing variable surfaces as a handled
 * error on the request that needs it rather than at build time, and it is kept
 * on globalThis so `next dev` hot reloads reuse it instead of leaking
 * connections.
 */

const globalForDb = globalThis as typeof globalThis & { __lenderlensSql?: Sql };

/** Whether DATABASE_URL is present, without attempting a connection. */
export function isDatabaseConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL?.trim());
}

export function getDb(): Sql {
  if (globalForDb.__lenderlensSql) return globalForDb.__lenderlensSql;

  const url = process.env.DATABASE_URL?.trim();
  if (!url) {
    throw new Error(
      "The database is not configured. Missing: DATABASE_URL. " +
        "Add it to .env.local (see .env.example).",
    );
  }

  const sql = postgres(url, {
    max: 5,
    idle_timeout: 20,
    // The database is never on a verification's critical path; fail fast
    // rather than hold a request open waiting for an unreachable server.
    connect_timeout: 5,
    onnotice: () => {},
    connection: { application_name: "lenderlens" },
  });

  globalForDb.__lenderlensSql = sql;
  return sql;
}
