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
      yield* sql`INSERT INTO orchestration_v2_projection_runtime_requests(runtime_request_id,thread_id,node_id,kind,status,created_at,payload_json) VALUES (${requestId},${threadId},'n','user_input','pending',${at},'{"nativeRequestRef":"hidden"}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items(turn_item_id,thread_id,node_id,ordinal,type,status,updated_at,payload_json) VALUES ('question',${threadId},'n',1,'user_input_request','waiting',${at},'{"type":"user_input_request","requestId":"ask","questions":[{"id":"q","question":"続ける？","initialAnswer":"hidden","options":[]}]}'),('secret',${threadId},'n',2,'secret_request','waiting',${at},'{"value":"hidden"}')`;
      const cards = yield* service.inbox({
        threads: [
          { threadId, requestId },
          { threadId, requestId: RuntimeRequestId.make("secret") },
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
        { threadId, at, kind: "secret", text: "秘密情報の入力が必要です" },
      ]);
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
      expect(
        yield* service.videos({ threads: [{ threadId }, { threadId: ThreadId.make("other") }] }),
      ).toEqual([{ threadId, path, name: "試写.mp4", bytes: 4, at }]);
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(Sqlite.layerMemory, NodeServices.layer))),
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
    yield* sql`INSERT INTO orchestration_v2_projection_runtime_requests(runtime_request_id,thread_id,node_id,kind,status,created_at,payload_json) VALUES (${requestId},${threadId},'approval','command','pending',${at},'{}')`;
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
    yield* insert("duplicate", command);
    expect(yield* read()).toEqual(chat);
    yield* insert("duplicate", command, "different");
    yield* insert("approval", { ...request, prompt: "password=private" });
    expect(yield* read()).toEqual(chat);
    yield* insert("approval", { ...request, requestKind: "file-change" });
    yield* insert("tool", { type: "file_change", fileName: "first.ts" });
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
