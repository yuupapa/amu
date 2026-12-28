import { BotError, type ProjectId, type ProviderThreadId, type ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Files from "./BotFiles.ts";
import { suggestionContext } from "./BotSuggestions.ts";
import { isLookAroundThread } from "./lookAround.ts";

export const ensureBotRegistry = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    // Keep the fork's tables out of upstream's numbered migration sequence.
    yield* sql`CREATE TABLE IF NOT EXISTS amu_phone_marks (
      thread_id TEXT PRIMARY KEY, action TEXT CHECK(action IN ('later','confirm')),
      version TEXT, at TEXT NOT NULL, until_at TEXT
    )`;
    yield* sql`CREATE TABLE IF NOT EXISTS amu_bots (
    project_id TEXT PRIMARY KEY, create_request_id TEXT NOT NULL UNIQUE, home_thread_id TEXT, runtime_mode TEXT NOT NULL,
    look_around_task_id TEXT, created_at TEXT NOT NULL, appearance TEXT
  )`;
    const hasAppearance = sql<{ name: string }>`PRAGMA table_info(amu_bots)`.pipe(
      Effect.map((rows) => rows.some((row) => row.name === "appearance")),
    );
    if (!(yield* hasAppearance)) {
      // Another connection may add the column between the check and ALTER.
      yield* sql`ALTER TABLE amu_bots ADD COLUMN appearance TEXT`.pipe(
        Effect.catch((cause) =>
          Effect.gen(function* () {
            if (!(yield* hasAppearance)) return yield* cause;
          }),
        ),
      );
    }
  }).pipe(Effect.mapError((cause) => new BotError({ reason: "database", cause })));

const encodeKey = Schema.encodeSync(
  Schema.fromJsonString(Schema.Array(Schema.NullOr(Schema.String))),
);

interface Destination {
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly providerThreadId: ProviderThreadId;
  readonly nativeId: string | null | undefined;
  readonly sessionId: string;
  readonly compacted: boolean;
  readonly command: boolean;
}

export class BotContext extends Context.Service<
  BotContext,
  {
    readonly forTurn: (destination: Destination) => Effect.Effect<
      | {
          readonly text: string;
          readonly accepted: Effect.Effect<void>;
        }
      | "native-command"
      | undefined,
      BotError
    >;
  }
>()("t3/amu/bots/BotContext") {}

// Keep only fingerprints in memory. A restart or eviction causes a fresh
// delivery. A refused prompt must never suppress the next attempt.
export const layer = Layer.effect(
  BotContext,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* ensureBotRegistry(sql).pipe(Effect.orDie);
    const files = yield* Files.BotFiles;
    const crypto = yield* Crypto.Crypto;
    const delivered = new Map<ProviderThreadId, string>();
    const databaseError = (cause: unknown) => new BotError({ reason: "database", cause });
    return BotContext.of({
      forTurn: Effect.fn("BotContext.forTurn")(function* (dest: Destination) {
        const { projectId, threadId, providerThreadId } = dest;
        if (dest.compacted) delivered.delete(providerThreadId);
        const [row] = yield* sql<{
          workspace_root: string;
          create_request_id: string;
        }>`SELECT p.workspace_root,b.create_request_id FROM amu_bots b
          JOIN projection_projects p ON p.project_id=b.project_id
          WHERE b.project_id=${projectId} AND p.deleted_at IS NULL`.pipe(
          Effect.mapError(databaseError),
        );
        if (!row) return;
        // Let the command own the entire prompt, including its arguments.
        if (dest.command) return "native-command" as const;
        const profile = yield* files
          .context(row.workspace_root)
          .pipe(
            Effect.catch(() =>
              Effect.succeed("Bot の設定を読み取れませんでした。会話を続けてください。"),
            ),
          );
        const suggestions = isLookAroundThread(threadId)
          ? yield* suggestionContext(sql, projectId).pipe(Effect.orElseSucceed(() => ""))
          : "";
        const text = suggestions ? profile + "\n\n" + suggestions : profile;
        // Both automatic and explicit compactions emit an item. Read just its
        // identity, since the startup projection omits earlier turns' items.
        const [compact] = yield* sql<{ turn_item_id: string }>`SELECT turn_item_id
          FROM orchestration_v2_projection_turn_items WHERE thread_id=${threadId}
          AND provider_thread_id=${providerThreadId} AND type='compaction' AND status='completed'
          ORDER BY ordinal DESC, turn_item_id DESC LIMIT 1`.pipe(Effect.mapError(databaseError));
        const digest = yield* crypto
          .digest("SHA-256", Buffer.from(text))
          .pipe(Effect.orElseSucceed(() => null));
        if (!digest) return { text, accepted: Effect.void };
        const key = encodeKey([
          row.create_request_id,
          threadId,
          dest.sessionId,
          dest.nativeId ?? null,
          compact?.turn_item_id ?? null,
          Buffer.from(digest).toString("hex"),
        ]);
        if (delivered.get(providerThreadId) === key) return;
        return {
          text,
          accepted: Effect.sync(() => {
            delivered.delete(providerThreadId);
            if (delivered.size >= 1024) delivered.delete(delivered.keys().next().value!);
            delivered.set(providerThreadId, key);
          }),
        };
      }),
    });
  }),
).pipe(Layer.provide(Files.layer));
