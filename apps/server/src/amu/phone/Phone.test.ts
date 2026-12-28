import { it, expect } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as SqlClient from "effect/sql/SqlClient";
import * as Layer from "effect/Layer";
import * as Sqlite from "../../persistence/Sqlite.ts";
import { makePhone } from "./Phone.ts";
it.effect(
  "reads only matching open cards and existing assistant videos on a migrated database",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;
      const service = yield* makePhone;
      const threadId = ThreadId.make("child");
      const requestId = RuntimeRequestId.make("ask");
      const at = "1970-01-01T00:00:00.000Z";
      yield* sql`INSERT INTO orchestration_v2_projection_runtime_requests(runtime_request_id,thread_id,node_id,kind,status,created_at,payload_json) VALUES (${requestId},${threadId},'n','user_input','pending',${at},'{"nativeRequestRef":"hidden","responseCapability":{"type":"live","providerSessionId":"s"}}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items(turn_item_id,thread_id,node_id,ordinal,type,status,updated_at,payload_json) VALUES ('question',${threadId},'n',1,'user_input_request','waiting',${at},'{"type":"user_input_request","requestId":"ask","questions":[{"id":"q","question":"続ける？","initialAnswer":"hidden","options":[]}]}'),('secret',${threadId},'n',2,'secret_request','waiting',${at},'{"value":"hidden"}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_runs(run_id,thread_id,ordinal,provider,status,requested_at,payload_json) VALUES ('active',${threadId},1,'codex','waiting',${at},'{}')`;
      yield* sql`UPDATE orchestration_v2_projection_turn_items SET run_id='active' WHERE turn_item_id='secret'`;
      const cards = yield* service.inbox({
        threads: [
          { threadId, requestId },
          { threadId: ThreadId.make("other"), requestId },
        ],
      });
      expect(cards.map((c) => c.kind)).toEqual(["question", "secret"]);
      expect(cards).toEqual([
        {
          threadId,
          requestId,
          at,
          kind: "question",
          questionId: "q",
          text: "続ける？",
          options: [],
          custom: true,
        },
        { threadId, requestId: "secret", at, kind: "secret", text: "秘密情報の入力が必要です" },
      ]);
      yield* sql`UPDATE orchestration_v2_projection_runs SET status='completed' WHERE run_id='active'`;
      expect(
        yield* service.inbox({
          threads: [{ threadId, requestId: RuntimeRequestId.make("secret") }],
        }),
      ).toEqual([cards[0]]);
      const choices = "\nA. はい\nB. いいえ\nC. その他（自由入力）";
      for (const [text, optional] of [
        ["指示待ち token: hidden" + choices, false],
        ["指示待ち" + "長".repeat(16001) + choices, false],
        ["返信は任意 password=hidden" + choices, true],
        ["指示待ち token: hidden", null],
        ["token: hidden" + choices.replace("はい", "指示待ち"), null],
      ] as const) {
        yield* sql`INSERT OR REPLACE INTO orchestration_v2_projection_messages(message_id,thread_id,role,streaming,created_at,updated_at,payload_json) VALUES ('redact','redact','assistant',0,${at},${at},${JSON.stringify({ text })})`;
        const id = ThreadId.make("redact");
        expect(yield* service.inbox({ threads: [{ threadId: id }] })).toEqual(
          optional === null
            ? []
            : [
                {
                  threadId: id,
                  at,
                  kind: "chat",
                  text: "チャットで内容を確認してください",
                  optional,
                },
              ],
        );
      }
      const dir = yield* fs.makeTempDirectoryScoped();
      const path = dir + "/試写.mp4";
      yield* fs.writeFileString(path, "test");
      const payload = '{"text":"![動画](' + path + ") [なし](" + dir + '/absent.mov)"}';
      yield* sql`INSERT INTO orchestration_v2_projection_messages(message_id,thread_id,role,streaming,created_at,updated_at,payload_json) VALUES ('video',${threadId},'assistant',0,${at},${at},${payload}),('old','other','assistant',0,'1969-10-01',${at},${payload}),('user','other','user',0,${at},${at},${payload})`;
      const videos = () =>
        service.videos({ threads: [{ threadId }, { threadId: ThreadId.make("other") }] });
      const first = yield* videos();
      expect(first).toEqual([
        {
          threadId,
          path,
          name: "試写.mp4",
          bytes: 4,
          at,
          revision: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
      ]);
      expect(yield* videos()).toEqual(first);
      // Same message, path and byte count. The replacement must not
      // inherit the original draft.
      yield* fs.writeFileString(path + ".next", "next");
      yield* fs.rename(path + ".next", path);
      const [replacement] = yield* videos();
      expect(replacement?.revision).toBeTruthy();
      expect(replacement?.revision).not.toBe(first[0]?.revision);
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(Sqlite.layerMemory, NodeServices.layer))),
);

it.effect(
  "returns all 27 pending requests once across 10 threads, even with stale or repeated shell hints",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const service = yield* makePhone;
      const at = "1970-01-01T00:00:00.000Z";
      const entries = Array.from({ length: 27 }, (_, i) => ({
        threadId: ThreadId.make("thread-" + (i % 10)),
        requestId: RuntimeRequestId.make("request-" + i),
      }));
      for (const { threadId, requestId } of entries) {
        const payload = JSON.stringify({
          type: "user_input_request",
          requestId,
          questions: [{ id: "q", question: "次に進む？", options: [] }],
        });
        yield* sql`INSERT INTO orchestration_v2_projection_runtime_requests(runtime_request_id,thread_id,node_id,kind,status,created_at,payload_json)
        VALUES (${requestId},${threadId},${requestId},'user_input','pending',${at},'{"responseCapability":{"type":"live","providerSessionId":"s"}}')`;
        yield* sql`INSERT INTO orchestration_v2_projection_turn_items(turn_item_id,thread_id,node_id,ordinal,type,status,updated_at,payload_json)
        VALUES (${requestId},${threadId},${requestId},1,'user_input_request','waiting',${at},${payload})`;
      }
      const hints = entries.slice(0, 10);
      const read = () =>
        service.inbox({ threads: [...hints, ...hints, { threadId: entries[0]!.threadId }] });
      const all = yield* read();
      expect(all).toHaveLength(27);
      for (const entry of entries)
        expect(all).toContainEqual(expect.objectContaining({ ...entry, kind: "question" }));
      yield* sql`UPDATE orchestration_v2_projection_runtime_requests SET status='resolved' WHERE runtime_request_id='request-0'`;
      const remaining = yield* read();
      expect(remaining).toHaveLength(26);
      expect(remaining.filter((card) => card.threadId === entries[0]!.threadId)).toHaveLength(2);
      yield* sql`UPDATE orchestration_v2_projection_runtime_requests SET status='resolved'`;
      expect(yield* read()).toEqual([]);
    }).pipe(Effect.provide(Layer.merge(Sqlite.layerMemory, NodeServices.layer))),
);

it.effect("separates required, optional and unavailable inputs even within the same thread", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const service = yield* makePhone;
    const threadId = ThreadId.make("mixed");
    const at = "1970-01-01T00:00:00.000Z";
    for (const [id, capability] of [
      ["required", { type: "live", providerSessionId: "s" }],
      ["optional", { type: "message" }],
      ["compound", { type: "message" }],
      ["expired", { type: "not_resumable", reason: "hidden" }],
      ["unknown", { type: "future" }],
      ["missing", undefined],
    ] as const) {
      const q = { id: "q", question: "どちら？", options: [] };
      const payload = JSON.stringify({
        type: "user_input_request",
        requestId: id,
        questions: id === "compound" ? [q, { ...q, id: "q2" }] : [q],
      });
      yield* sql`INSERT INTO orchestration_v2_projection_runtime_requests(runtime_request_id,thread_id,node_id,kind,status,created_at,payload_json)
        VALUES (${id},${threadId},${id},'user_input','pending',${at},${JSON.stringify({ responseCapability: capability })})`;
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items(turn_item_id,thread_id,node_id,ordinal,type,status,updated_at,payload_json)
        VALUES (${id},${threadId},${id},1,'user_input_request','waiting',${at},${payload})`;
    }
    const cards = yield* service.inbox({
      threads: [{ threadId, requestId: RuntimeRequestId.make("required") }],
    });
    expect(cards).toHaveLength(6);
    expect(cards.filter((card) => !card.optional && !card.unavailable)).toMatchObject([
      { requestId: "required", kind: "question", questionId: "q" },
    ]);
    expect(cards.filter((card) => card.optional)).toMatchObject([
      { requestId: "optional", kind: "question", questionId: "q" },
      { requestId: "compound", kind: "chat", questionCount: 2 },
    ]);
    const unavailable = cards.filter((card) => card.unavailable);
    expect(unavailable.map((card) => card.requestId)).toEqual(["unknown", "missing", "expired"]);
    for (const card of unavailable) {
      expect(card.kind).toBe("chat");
      expect(card.optional).toBeUndefined();
      expect(card.questionId).toBeUndefined();
      expect(card.options).toBeUndefined();
      expect(card.text).not.toContain("hidden");
    }
  }).pipe(Effect.provide(Layer.merge(Sqlite.layerMemory, NodeServices.layer))),
);

it.effect("deduplicates regular choices and checks only the latest message per thread", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const service = yield* makePhone;
    const at = "1970-01-01T00:00:00.000Z";
    const threadId = ThreadId.make("direct");
    const read = () => service.inbox({ threads: [{ threadId }, { threadId }] });
    const text = "返信は任意\nA. はい\nB. いいえ\nC. その他（自由入力）";
    yield* sql`INSERT INTO orchestration_v2_projection_messages(message_id,thread_id,role,streaming,created_at,updated_at,payload_json)
      VALUES ('latest',${threadId},'assistant',0,${at},${at},${JSON.stringify({ text })})`;
    expect(yield* read()).toEqual([
      { threadId, at, messageId: "latest", kind: "reply", optional: true, text },
    ]);
    yield* sql`INSERT INTO orchestration_v2_projection_messages(message_id,thread_id,role,streaming,created_at,updated_at,payload_json)
      VALUES ('answer',${threadId},'user',0,${at},${at},'{}')`;
    expect(yield* read()).toEqual([]);
  }).pipe(Effect.provide(Layer.merge(Sqlite.layerMemory, NodeServices.layer))),
);

it.effect("only presents the exact, safe operation for a pending approval", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const service = yield* makePhone;
    const threadId = ThreadId.make("review");
    const requestId = RuntimeRequestId.make("allow");
    const at = "2026-12-27T00:00:00.000Z";
    const read = () => service.inbox({ threads: [{ threadId, requestId }] });
    const insert = (
      id: string,
      fields: Record<string, unknown>,
      turn = "turn",
      nativeId = "op",
      driver = "codex",
    ) => {
      const payload = {
        providerTurnId: turn,
        nativeItemRef: { nativeId, driver, strength: "strong" },
        ...fields,
      };
      return sql`INSERT OR REPLACE INTO orchestration_v2_projection_turn_items(turn_item_id,thread_id,node_id,provider_turn_id,ordinal,type,status,updated_at,payload_json) VALUES (${id},${threadId},${id === "approval" ? "approval" : "tool"},${turn},1,${String(fields.type)},'waiting',${at},${JSON.stringify(payload)})`;
    };
    const live = JSON.stringify({ responseCapability: { type: "live", providerSessionId: "s" } });
    yield* sql`INSERT INTO orchestration_v2_projection_runtime_requests(runtime_request_id,thread_id,node_id,kind,status,created_at,payload_json) VALUES (${requestId},${threadId},'approval','command','pending',${at},${live})`;
    const request = {
      type: "approval_request",
      requestId,
      requestKind: "command",
      prompt: "保存します",
    };
    const command = { type: "command_execution", input: "/bin/zsh -lc 'touch demo'" };
    const chat = [{ threadId, requestId, at, kind: "chat", text: "チャットで確認してください" }];
    yield* insert("approval", request);
    expect(yield* read()).toEqual(chat);
    yield* insert("other", command, "turn", "wrong");
    yield* insert("past", command, "past");
    yield* insert("driver", command, "turn", "op", "claudeAgent");
    expect(yield* read()).toEqual(chat);
    for (const input of [" ", "token=private", "x".repeat(16001)]) {
      yield* insert("tool", { ...command, input });
      expect(yield* read()).toEqual(chat);
    }
    for (const input of [command.input, "echo " + "長".repeat(1500)]) {
      yield* insert("tool", { ...command, input });
      expect(yield* read()).toMatchObject([
        { kind: "approval", text: request.prompt, operation: { kind: "command", value: input } },
      ]);
    }
    yield* sql`UPDATE orchestration_v2_projection_runtime_requests SET provider_turn_id='past'`;
    expect(yield* read()).toEqual(chat);
    yield* sql`UPDATE orchestration_v2_projection_runtime_requests SET provider_turn_id='turn',
      payload_json='{"nativeRequestRef":{"driver":"claudeAgent"},"responseCapability":{"type":"live","providerSessionId":"s"}}'`;
    expect(yield* read()).toEqual(chat);
    for (const type of ["not_resumable", "message", "unknown"]) {
      yield* sql`UPDATE orchestration_v2_projection_runtime_requests
        SET payload_json=${JSON.stringify({ responseCapability: { type } })}`;
      const [card] = yield* read();
      expect(card).toMatchObject({ kind: "chat", unavailable: true });
      expect(card?.operation).toBeUndefined();
    }
    yield* sql`UPDATE orchestration_v2_projection_runtime_requests SET payload_json=${live}`;
    yield* sql`INSERT INTO orchestration_v2_projection_turn_items(turn_item_id,thread_id,node_id,provider_turn_id,ordinal,type,status,updated_at,payload_json)
      SELECT 'conflicting',thread_id,node_id,provider_turn_id,2,type,status,updated_at,payload_json
      FROM orchestration_v2_projection_turn_items WHERE turn_item_id='approval'`;
    expect(yield* read()).toMatchObject([{ kind: "chat" }]);
    yield* sql`UPDATE orchestration_v2_projection_turn_items SET node_id='elsewhere' WHERE turn_item_id='conflicting'`;
    yield* insert("duplicate", command);
    expect(yield* read()).toEqual(chat);
    yield* insert("duplicate", command, "different");
    yield* insert("approval", { ...request, prompt: "password=private" });
    expect(yield* read()).toEqual(chat);
    yield* insert("approval", { ...request, requestKind: "file-change" });
    yield* insert("tool", { type: "file_change", fileName: "first.ts" });
    expect(yield* read()).toEqual(chat);
    yield* sql`UPDATE orchestration_v2_projection_runtime_requests SET kind='file-change' WHERE runtime_request_id=${requestId}`;
    expect(yield* read()).toMatchObject([
      { kind: "chat", operation: { kind: "file", value: "first.ts" } },
    ]);
    yield* insert(
      "approval",
      { ...request, requestKind: "file-change" },
      "turn",
      "edit",
      "claudeAgent",
    );
    yield* insert(
      "tool",
      { type: "file_change", fileName: "src/page.ts" },
      "turn",
      "edit",
      "claudeAgent",
    );
    expect(yield* read()).toMatchObject([
      { kind: "approval", operation: { kind: "file", value: "src/page.ts" } },
    ]);
    yield* insert(
      "tool",
      { type: "file_change", fileName: "Edit result" },
      "turn",
      "edit",
      "claudeAgent",
    );
    expect(yield* read()).toEqual(chat);
  }).pipe(Effect.provide(Layer.merge(Sqlite.layerMemory, NodeServices.layer))),
);
