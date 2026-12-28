import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";
import * as Sqlite from "../../persistence/Sqlite.ts";
import { ensureBotRegistry } from "../bots/BotContext.ts";
import { makePhoneMarks } from "./marks.ts";

const threadId = ThreadId.make("direct");
const runId = RunId.make("run-1");
const at = "1970-01-01T00:00:00.000Z";

const setup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* ensureBotRegistry(sql);
  yield* sql`INSERT INTO orchestration_v2_projection_threads
    (thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json)
    VALUES (${threadId},'project','test','codex','approval-required','default',${at},${at},'{}')`;
  yield* sql`INSERT INTO orchestration_v2_projection_runs
    (run_id,thread_id,ordinal,provider,status,requested_at,completed_at,payload_json)
    VALUES (${runId},${threadId},1,'codex','completed',${at},${at},'{}')`;
  return { sql, ...(yield* makePhoneMarks) };
});

it.effect(
  "reads the saved confirmation after closing and reopening a temporary SQLite database",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const db = path.join(yield* fs.makeTempDirectoryScoped(), "test.sqlite");
      yield* setup.pipe(
        Effect.flatMap(({ setMark }) =>
          setMark({ threadId, action: "confirm", version: runId, runId }),
        ),
        Effect.provide(Sqlite.layerFromPath(db)),
      );
      const reloaded = yield* Effect.gen(function* () {
        yield* ensureBotRegistry(yield* SqlClient.SqlClient);
        return yield* (yield* makePhoneMarks).marks();
      }).pipe(Effect.provide(Sqlite.layerFromPath(db)));
      expect(reloaded).toEqual([{ threadId, action: "confirm", version: runId, at }]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "persists a one-hour reminder across service recreation without consuming an open question",
  () =>
    Effect.gen(function* () {
      const { sql, setMark, marks } = yield* setup;
      yield* sql`INSERT INTO orchestration_v2_projection_runtime_requests
      (runtime_request_id,thread_id,node_id,kind,status,created_at,payload_json)
      VALUES ('q',${threadId},'n','user_input','pending',${at},'{"responseCapability":{"type":"message"}}')`;
      expect(yield* marks()).toEqual([]);
      const input = { threadId, action: "later", version: "q" } as const;
      yield* setMark(input);
      const expected = { ...input, at, until: "1970-01-01T01:00:00.000Z" };
      yield* ensureBotRegistry(sql);
      const again = yield* makePhoneMarks;
      expect(yield* again.marks()).toEqual([expected]);
      expect(
        yield* Effect.flip(setMark({ threadId, action: "confirm", version: runId, runId })),
      ).toMatchObject({ _tag: "PhoneError" });
      expect(yield* sql`SELECT status FROM orchestration_v2_projection_runtime_requests`).toEqual([
        { status: "pending" },
      ]);
      expect(yield* sql`SELECT payload_json FROM orchestration_v2_projection_threads`).toEqual([
        { payload_json: "{}" },
      ]);
      yield* setMark({ ...input, version: "q+q2" });
      expect(yield* Effect.flip(setMark({ ...input, action: "restore" }))).toMatchObject({
        _tag: "PhoneError",
      });
      expect(yield* marks()).toEqual([{ ...expected, version: "q+q2" }]);
      yield* setMark({ ...input, version: "q+q2", action: "restore" });
      expect(yield* marks()).toEqual([]);
      yield* again.setMark(input);
      yield* TestClock.adjust("1 hour");
      expect(yield* marks()).toEqual([]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("binds confirmation to the newest finished run and undoes only the matching mark", () =>
  Effect.gen(function* () {
    const { sql, setMark, marks } = yield* setup;
    const input = { threadId, action: "confirm", version: runId, runId } as const;
    expect(yield* Effect.flip(setMark({ ...input, version: "other" }))).toMatchObject({
      _tag: "PhoneError",
    });
    expect(
      yield* Effect.flip(setMark({ threadId, action: "confirm", version: runId })),
    ).toMatchObject({ _tag: "PhoneError" });
    yield* setMark(input);
    expect(yield* marks()).toEqual([{ threadId, action: "confirm", version: runId, at }]);
    expect(yield* Effect.flip(setMark({ ...input, action: "restore" }))).toMatchObject({
      _tag: "PhoneError",
    });
    expect(
      yield* Effect.flip(setMark({ ...input, action: "undo", version: "other" })),
    ).toMatchObject({ _tag: "PhoneError" });
    yield* setMark({ ...input, action: "undo" });
    expect(yield* marks()).toEqual([]);
    yield* setMark(input);
    const newer = RunId.make("run-2");
    yield* sql`INSERT INTO orchestration_v2_projection_runs
      (run_id,thread_id,ordinal,provider,status,requested_at,payload_json)
      VALUES (${newer},${threadId},2,'codex','interrupted',${at},'{}')`;
    expect(yield* marks()).toEqual([]);
    for (const id of [runId, newer]) {
      expect(yield* Effect.flip(setMark({ ...input, runId: id, version: id }))).toMatchObject({
        _tag: "PhoneError",
      });
    }
    yield* sql`UPDATE orchestration_v2_projection_runs SET status='completed', completed_at=${at} WHERE run_id=${newer}`;
    yield* setMark({ ...input, runId: newer, version: newer });
    expect(yield* Effect.flip(setMark({ ...input, action: "undo" }))).toMatchObject({
      _tag: "PhoneError",
    });
    expect(yield* marks()).toEqual([{ threadId, action: "confirm", version: newer, at }]);
    yield* sql`UPDATE orchestration_v2_projection_threads SET archived_at=${at}`;
    expect(yield* marks()).toEqual([]);
    expect(
      yield* Effect.flip(setMark({ threadId, action: "later", version: "new" })),
    ).toMatchObject({ _tag: "PhoneError" });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
