import { BotError, type ProjectId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Files from "./BotFiles.ts";

export const ensureBotRegistry = (sql: SqlClient.SqlClient) =>
  // Keep the fork's tables out of upstream's numbered migration sequence.
  sql`CREATE TABLE IF NOT EXISTS amu_bots (
    project_id TEXT PRIMARY KEY, create_request_id TEXT NOT NULL UNIQUE, home_thread_id TEXT, runtime_mode TEXT NOT NULL,
    look_around_task_id TEXT, created_at TEXT NOT NULL
  )`.pipe(Effect.mapError((cause) => new BotError({ reason: "database", cause })));

export class BotContext extends Context.Service<
  BotContext,
  {
    readonly forTurn: (projectId: ProjectId) => Effect.Effect<string, BotError>;
  }
>()("t3/amu/bots/BotContext") {}

// Resolve at delivery time, including queued messages and resumed chats.
// The provider receives the profile, but it never enters the stored transcript.
export const layer = Layer.effect(
  BotContext,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* ensureBotRegistry(sql).pipe(Effect.orDie);
    const files = yield* Files.BotFiles;
    return BotContext.of({
      forTurn: Effect.fn("BotContext.forTurn")(function* (projectId: ProjectId) {
        const [row] = yield* sql<{ workspace_root: string }>`SELECT p.workspace_root FROM amu_bots b
    JOIN projection_projects p ON p.project_id=b.project_id
    WHERE b.project_id=${projectId} AND p.deleted_at IS NULL`.pipe(
          Effect.mapError((cause) => new BotError({ reason: "database", cause })),
        );
        return row ? yield* files.context(row.workspace_root) : "";
      }),
    });
  }),
).pipe(Layer.provide(Files.layer));
