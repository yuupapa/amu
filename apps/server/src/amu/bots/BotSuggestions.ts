import {
  BotError,
  type BotSuggestion,
  type BotSuggestionItem,
  CommandId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as Receipts from "../../orchestration-v2/CommandReceiptStore.ts";

export const commandFor = (id: string, attempt = 0) =>
  CommandId.make("bot-suggestion:" + id + (attempt === 0 ? "" : ":retry:" + attempt));
const databaseError = (cause: unknown) => new BotError({ reason: "database", cause });

// Mutations share BotService's lock with home repair, detachment and schedule changes.
export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const receipts = yield* Receipts.CommandReceiptStoreV2;
  const uuid = (yield* Crypto.Crypto).randomUUIDv4.pipe(Effect.orDie);
  yield* sql`CREATE TABLE IF NOT EXISTS amu_bot_suggestions(
    id TEXT PRIMARY KEY,project_id TEXT NOT NULL,title TEXT NOT NULL,reason TEXT NOT NULL,prompt TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('open','accepted','dismissed')),created_at TEXT NOT NULL
  )`.pipe(Effect.mapError(databaseError));
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS amu_bot_suggestions_unique
    ON amu_bot_suggestions(project_id,title) WHERE status IN ('open','dismissed')`.pipe(
    Effect.mapError(databaseError),
  );
  const save = Effect.fn("BotSuggestions.save")(function* (
    botId: ProjectId,
    items: readonly BotSuggestionItem[],
  ) {
    if (!items.length || items.length > 5) return yield* new BotError({ reason: "invalid" });
    const createdAt = DateTime.formatIso(yield* DateTime.now);
    const inserted = yield* sql
      .withTransaction(
        Effect.forEach(items, (item) =>
          Effect.gen(function* () {
            const id = yield* uuid;
            return yield* sql`INSERT INTO amu_bot_suggestions(id,project_id,title,reason,prompt,status,created_at)
        VALUES (${id},${botId},${item.title},${item.reason},${item.prompt},'open',${createdAt})
        ON CONFLICT DO NOTHING RETURNING id`;
          }),
        ),
      )
      .pipe(Effect.mapError(databaseError));
    return inserted.flat().length;
  });
  const list = (botId: ProjectId) =>
    sql<BotSuggestion>`SELECT id,project_id AS botId,title,reason,prompt,created_at AS createdAt
    FROM amu_bot_suggestions WHERE project_id=${botId} AND status='open' ORDER BY created_at DESC,rowid`.pipe(
      Effect.mapError(databaseError),
    );
  const setDismissed = (id: string, dismissed: boolean) =>
    sql`UPDATE amu_bot_suggestions SET status=${dismissed ? "dismissed" : "open"}
      WHERE id=${id} AND status IN ('open','dismissed') RETURNING id`.pipe(
      Effect.mapError(databaseError),
      Effect.flatMap((rows) =>
        rows.length ? Effect.void : Effect.fail(new BotError({ reason: "not-found" })),
      ),
    );
  // A rejected command is permanently rejected by the orchestrator. Only move
  // to the next id when rejection is durable, never on a lost response.
  const nextAttempt = Effect.fn("BotSuggestions.nextAttempt")(function* (id: string) {
    for (let attempt = 0; ; attempt++) {
      const commandId = commandFor(id, attempt);
      const prior = Option.getOrNull(
        yield* receipts.getByCommandId(commandId).pipe(Effect.mapError(databaseError)),
      );
      if (prior?.status !== "rejected") return { commandId, prior };
    }
  });
  const accept = Effect.fn("BotSuggestions.accept")(function* (
    id: string,
    send: (
      botId: ProjectId,
      prompt: string,
      commandId: CommandId,
    ) => Effect.Effect<ThreadId, BotError>,
  ) {
    const [row] = yield* sql<{
      project_id: ProjectId;
      prompt: string;
      status: string;
    }>`SELECT project_id,prompt,status FROM amu_bot_suggestions WHERE id=${id}`.pipe(
      Effect.mapError(databaseError),
    );
    if (!row || row.status === "dismissed") return yield* new BotError({ reason: "not-found" });
    // The message and its receipt commit together. A lost response or a crash
    // before the UPDATE must never send it again, even to a newly repaired home.
    const { commandId, prior } = yield* nextAttempt(id);
    if (row.status === "accepted" && prior?.status !== "accepted")
      return yield* new BotError({ reason: "conflict" });
    const home =
      prior?.status === "accepted"
        ? prior.threadId
        : yield* send(row.project_id, row.prompt, commandId);
    yield* sql`UPDATE amu_bot_suggestions SET status='accepted' WHERE id=${id} AND status='open'`.pipe(
      Effect.mapError(databaseError),
    );
    return home;
  });
  return {
    save,
    list,
    accept,
    dismiss: (id: string) => setDismissed(id, true),
    restore: (id: string) => setDismissed(id, false),
  };
});
