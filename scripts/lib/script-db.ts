/**
 * PostgreSQL connection for the standalone scripts (import, publish, status).
 *
 * Kept separate from src/lib/db/client.ts, which is guarded by `server-only`
 * and therefore cannot be imported by a plain `tsx` process. Callers must
 * `await sql.end()` when finished, or the open socket keeps the process alive.
 */
import postgres, { type Sql } from "postgres";

import { requireDatabaseUrl } from "./script-env.ts";

export function openScriptDb(): Sql {
  return postgres(requireDatabaseUrl(), {
    max: 4,
    connect_timeout: 10,
    onnotice: () => {},
    connection: { application_name: "lenderlens-scripts" },
  });
}
