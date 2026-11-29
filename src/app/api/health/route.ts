import { NextResponse } from "next/server";

import { isEntityIndexBuilt, loadEntityIndex } from "@/lib/index/store";
import { areMetricsAvailable, loadModelMetrics } from "@/lib/ml/artifacts";
import { isModelBuilt, loadEntityMatchModel } from "@/lib/ml/model";
import { isPepperEphemeral } from "@/lib/security/rate-limit";
import { getDb, isDatabaseConfigured } from "@/lib/db/client";
import { describeDbError, sqlState } from "@/lib/db/sql";

/**
 * GET /api/health
 *
 * Answers "is this deployment actually set up?" without opening a dashboard:
 * which datasets are loaded, whether the model is present, whether PostgreSQL is
 * reachable, and whether the rate limiter has a configured pepper.
 *
 * It never reports a credential — only whether one is present. Nothing here
 * reveals a value, a key or a connection string.
 */

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(): Promise<Response> {
  const checks: Record<string, unknown> = {};
  let ready = true;

  // --- the entity index (required) ----------------------------------------
  if (!isEntityIndexBuilt()) {
    ready = false;
    checks.entityIndex = {
      ok: false,
      message: "Not built. Run `npm run build:data`.",
    };
  } else {
    try {
      const index = loadEntityIndex();
      checks.entityIndex = {
        ok: true,
        builtAt: index.builtAt,
        entities: index.entities.length,
        counts: index.countsByStanding,
        datasets: index.file.datasets.map((dataset) => ({
          key: dataset.key,
          label: dataset.label,
          count: dataset.count,
          asOf: dataset.asOf,
          asOfIsFetchDate: dataset.asOfIsFetchDate,
          source: dataset.sourceUrl ?? dataset.sourceFile,
        })),
      };
    } catch (error) {
      ready = false;
      checks.entityIndex = {
        ok: false,
        message: error instanceof Error ? error.message : "The entity index could not be read.",
      };
    }
  }

  // --- the model (required for full-strength matching) --------------------
  if (!isModelBuilt()) {
    ready = false;
    checks.model = { ok: false, message: "Not trained. Run `npm run ml:all`." };
  } else {
    try {
      const model = loadEntityMatchModel();
      checks.model = {
        ok: true,
        version: model.version,
        algorithm: model.algorithm,
        trainedAt: model.trainedAt,
        threshold: model.threshold,
        features: model.featureNames.length,
      };
    } catch (error) {
      ready = false;
      checks.model = {
        ok: false,
        message: error instanceof Error ? error.message : "The model could not be loaded.",
      };
    }
  }

  // --- the evaluation artifacts (required for the technical page) ---------
  const metrics = areMetricsAvailable() ? loadModelMetrics() : null;
  checks.metrics = metrics
    ? {
        ok: true,
        modelVersion: metrics.modelVersion,
        heldOutTestPairs: metrics.dataset.splits.test.pairs,
        precision: metrics.test.precision,
        recall: metrics.test.recall,
      }
    : { ok: false, message: "No evaluation artifact. Run `npm run ml:all`." };

  // --- PostgreSQL (optional at request time) ------------------------------
  if (!isDatabaseConfigured()) {
    checks.database = {
      ok: false,
      required: false,
      message:
        "Not configured (DATABASE_URL is not set). Verification still works: the database holds the " +
        "durable copy of the RBI corpus, the model registry and the audit log, none of which are on a " +
        "request's critical path.",
    };
  } else {
    try {
      const sql = getDb();

      // Each probe fails on its own, so a missing table is reported as a
      // missing schema rather than as an unreachable server.
      const [migrations, banks, models] = await Promise.allSettled([
        sql<{ version: string }[]>`select version from public.schema_migrations order by version`,
        sql<{ n: number }[]>`select count(*)::int as n from public.rbi_bank`,
        sql<{ model_version: string }[]>`
          select model_version from public.ml_model where is_active limit 1
        `,
      ]);

      // A connection failure rejects every probe the same way; surface it as one.
      if (migrations.status === "rejected" && sqlState(migrations.reason) === null) {
        throw migrations.reason;
      }

      const applied = migrations.status === "fulfilled"
        ? migrations.value.map((row) => row.version)
        : [];
      const bankRows = banks.status === "fulfilled" ? banks.value[0]?.n ?? 0 : 0;
      const schemaReady = migrations.status === "fulfilled" && banks.status === "fulfilled";

      checks.database = {
        ok: schemaReady,
        required: false,
        migrationsApplied: applied,
        bankRows,
        activeModel: models.status === "fulfilled" ? models.value[0]?.model_version ?? null : null,
        message: schemaReady
          ? bankRows > 0
            ? "Connected, schema applied, RBI data imported."
            : "Connected and schema applied, but no rows imported. Run `npm run import:rbi`."
          : "Reachable, but the schema has not been applied. Apply the files in " +
            "supabase/migrations/ with psql, then `npm run import:rbi`. " +
            "Verification is unaffected — it reads the compiled index on disk.",
      };
    } catch (error) {
      checks.database = {
        ok: false,
        required: false,
        message: error instanceof Error
          ? `Could not reach the database: ${describeDbError(error)}`
          : "Could not reach the database.",
      };
    }
  }

  // --- rate limiting -------------------------------------------------------
  checks.rateLimiter = {
    ok: true,
    pepperConfigured: !isPepperEphemeral(),
    message: isPepperEphemeral()
      ? "Using a per-process random pepper. Set RATE_LIMIT_PEPPER so buckets survive a restart."
      : "Using the configured RATE_LIMIT_PEPPER.",
  };

  return NextResponse.json(
    { ready, checks },
    { status: ready ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
