import { PhoneError, type PhoneMark, type SetPhoneMarkInput, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// A private annotation must never settle a thread or resolve its outstanding
// requests. One record per thread also bounds storage across repeated deferrals.
export const makePhoneMarks = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Use the same visible run as ProjectionStore (ignore a held queue).
  // Recheck in the writing statement, not only on the device displaying it.
  const confirmableRun = sql`(
    SELECT CASE WHEN r.status = 'completed' AND r.completed_at IS NOT NULL THEN r.run_id END
    FROM orchestration_v2_projection_runs r
    WHERE r.thread_id = t.thread_id
      AND NOT (r.status = 'queued' AND json_extract(r.payload_json, '$.queueHeld') IS 1)
    ORDER BY r.ordinal DESC, r.run_id DESC LIMIT 1
  )`;
  const noPending = sql`NOT EXISTS (
    SELECT 1 FROM orchestration_v2_projection_runtime_requests req
    WHERE req.thread_id = t.thread_id AND req.status = 'pending'
  ) AND NOT EXISTS (
    SELECT 1 FROM orchestration_v2_projection_runs r
    CROSS JOIN orchestration_v2_projection_turn_items i
      INDEXED BY orchestration_v2_projection_turn_items_thread_run_idx
    WHERE r.thread_id = t.thread_id AND r.status IN ('preparing','starting','running','waiting')
      AND i.thread_id = t.thread_id AND i.run_id = r.run_id
      AND i.type = 'secret_request' AND i.status = 'waiting'
  )`;

  const marks = Effect.fn("Phone.marks")(
    function* () {
      const now = DateTime.formatIso(yield* DateTime.now);
      const rows = yield* sql<{
        thread_id: string;
        action: PhoneMark["action"];
        version: string;
        at: string;
        until_at: string | null;
      }>`SELECT m.thread_id,m.action,m.version,m.at,m.until_at
        FROM amu_phone_marks m
        JOIN orchestration_v2_projection_threads t ON t.thread_id = m.thread_id
        WHERE t.deleted_at IS NULL AND t.archived_at IS NULL
          AND ((m.action = 'later' AND m.until_at > ${now})
            OR (m.action = 'confirm' AND m.version = ${confirmableRun} AND ${noPending}))
        ORDER BY m.at DESC, m.thread_id`;
      return rows.map((row): PhoneMark => ({
        threadId: ThreadId.make(row.thread_id),
        action: row.action,
        version: row.version,
        at: row.at,
        ...(row.until_at ? { until: row.until_at } : {}),
      }));
    },
    Effect.mapError(() => new PhoneError()),
  );

  const setMark = Effect.fn("Phone.setMark")(
    function* ({ threadId, action, version, runId }: SetPhoneMarkInput) {
      const now = yield* DateTime.now;
      const at = DateTime.formatIso(now);
      if (action === "restore" || action === "undo") {
        const [restored] = yield* sql`UPDATE amu_phone_marks
          SET action = NULL, version = NULL, at = ${at}, until_at = NULL
          WHERE thread_id = ${threadId} AND version = ${version}
            AND action = ${action === "restore" ? "later" : "confirm"}
            AND EXISTS (SELECT 1 FROM orchestration_v2_projection_threads t
              WHERE t.thread_id = ${threadId} AND t.archived_at IS NULL AND t.deleted_at IS NULL)
          RETURNING thread_id`;
        if (!restored) return yield* new PhoneError();
        return;
      }

      if (action === "confirm" && version !== runId) return yield* new PhoneError();
      const until = action === "later" ? DateTime.formatIso(DateTime.add(now, { hours: 1 })) : null;
      const [saved] = yield* sql`INSERT INTO amu_phone_marks(thread_id,action,version,at,until_at)
        SELECT t.thread_id,${action},${version},${at},${until}
        FROM orchestration_v2_projection_threads t
        WHERE t.thread_id = ${threadId} AND t.archived_at IS NULL AND t.deleted_at IS NULL
          AND (${action} = 'later' OR (${version} = ${confirmableRun} AND ${noPending}))
        ON CONFLICT(thread_id) DO UPDATE SET
          action = excluded.action, version = excluded.version, at = excluded.at, until_at = excluded.until_at
        RETURNING thread_id`;
      if (!saved) return yield* new PhoneError();
    },
    Effect.mapError(() => new PhoneError()),
  );
  return { marks, setMark };
});
