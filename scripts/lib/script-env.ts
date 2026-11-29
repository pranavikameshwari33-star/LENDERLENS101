/**
 * Environment loading for standalone scripts.
 *
 * `next dev` reads `.env.local` automatically, but a plain `tsx scripts/...`
 * process does not. Node 20.12+ ships `process.loadEnvFile`, so no dotenv
 * dependency is needed.
 *
 * Nothing in this file ever prints a secret value.
 */
import { existsSync } from "node:fs";
import path from "node:path";

let loaded = false;

export function loadLocalEnv(projectRoot: string = process.cwd()): void {
  if (loaded) return;

  // Later files win, matching Next.js' own precedence for local overrides.
  for (const file of [".env", ".env.local"]) {
    const fullPath = path.join(projectRoot, file);
    if (existsSync(fullPath)) process.loadEnvFile(fullPath);
  }

  loaded = true;
}

/**
 * Read DATABASE_URL, failing with an actionable message rather than a stack
 * trace when it is absent. The password may be omitted from the URL, in which
 * case postgres.js reads PGPASSWORD (or a pgpass file) exactly as psql does.
 */
export function requireDatabaseUrl(): string {
  loadLocalEnv();

  const url = process.env.DATABASE_URL?.trim();
  if (!url) {
    throw new Error(
      "Missing required environment variable: DATABASE_URL. " +
        "Add it to .env.local (see .env.example).",
    );
  }

  return url;
}

/**
 * Where the scripts are connected, for log lines — host, port and database
 * only. Never the user's password, and never the raw URL.
 */
export function describeDatabaseUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname}`;
  } catch {
    return "(unparseable DATABASE_URL)";
  }
}
