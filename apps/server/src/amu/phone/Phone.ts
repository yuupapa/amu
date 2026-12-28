import { replyChoices } from "@t3tools/shared/replyChoices";
import { makeVideos } from "./videos.ts";
import { makePhoneMarks } from "./marks.ts";
import {
  MessageId,
  PhoneError,
  RuntimeRequestId,
  ThreadId,
  type PhoneCard,
  type PhoneThreads,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { itemSchema, type OperationRow, presentRequest, safeText } from "./cards.ts";

const decodeItem = Schema.decodeUnknownOption(Schema.fromJsonString(itemSchema));

export const makePhone = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const pendingCards = Effect.fn("Phone.pendingCards")(function* (ids: readonly ThreadId[]) {
    const cards: PhoneCard[] = [];
    if (!ids.length) return cards;
    // Match the response path's (thread, node, request) key. A missing or
    // ambiguous item can be opened in chat, but cannot be answered here.
    const requests = yield* sql<{
      thread_id: string;
      runtime_request_id: string;
      created_at: string;
      kind: string;
      provider_turn_id: string | null;
      driver: string | null;
      capability: string | null;
      item: string | null;
    }>`SELECT r.thread_id, r.runtime_request_id, r.created_at, r.kind, r.provider_turn_id,
        CASE WHEN json_valid(r.payload_json) THEN json_extract(r.payload_json,'$.nativeRequestRef.driver') END AS driver,
        CASE WHEN json_valid(r.payload_json) THEN json_extract(r.payload_json,'$.responseCapability.type') END AS capability,
        CASE WHEN count(i.turn_item_id) = 1 AND i.status = 'waiting'
          AND i.type = json_extract(i.payload_json,'$.type')
          AND i.provider_turn_id IS json_extract(i.payload_json,'$.providerTurnId')
          THEN i.payload_json END AS item
      FROM orchestration_v2_projection_runtime_requests r
      LEFT JOIN orchestration_v2_projection_turn_items i
        INDEXED BY orchestration_v2_projection_turn_items_node_ordinal_idx
        ON i.node_id = r.node_id AND i.thread_id = r.thread_id
          AND i.type IN ('approval_request','user_input_request')
          AND json_extract(i.payload_json,'$.requestId') = r.runtime_request_id
      WHERE r.thread_id IN ${sql.in(ids)} AND r.status = 'pending'
      GROUP BY r.runtime_request_id
      ORDER BY r.created_at DESC, r.runtime_request_id DESC`;

    for (const row of requests) {
      const threadId = ThreadId.make(row.thread_id);
      const requestId = RuntimeRequestId.make(row.runtime_request_id);
      // Match ProjectionStore.summarizePendingRequest for every request, not
      // just the one shown in the thread shell. Only live approvals can resume.
      const optional = row.kind === "user_input" && row.capability === "message";
      if (!optional && row.capability !== "live") {
        cards.push({
          threadId,
          requestId,
          at: row.created_at,
          kind: "chat",
          unavailable: true,
          text: "この依頼には回答できません。元のチャットで確認してください。",
        });
        continue;
      }
      const item = Option.getOrUndefined(decodeItem(row.item));
      const ref = item?.nativeItemRef;
      const turn = item?.providerTurnId;
      const operations =
        row.capability === "live" &&
        item?.type === "approval_request" &&
        row.kind === item.requestKind &&
        turn?.trim() &&
        (!row.provider_turn_id || row.provider_turn_id === turn) &&
        ref?.strength === "strong" &&
        (!row.driver || row.driver === ref.driver) &&
        ref.nativeId?.trim()
          ? yield* sql<OperationRow>`
          SELECT type, CASE type WHEN 'command_execution' THEN json_extract(payload_json,'$.input')
            ELSE json_extract(payload_json,'$.fileName') END AS value
          FROM orchestration_v2_projection_turn_items INDEXED BY orchestration_v2_projection_turn_items_provider_turn_idx
          WHERE provider_turn_id=${turn} AND thread_id=${threadId}
            AND type IN ('command_execution','file_change')
            AND json_extract(payload_json,'$.providerTurnId')=${turn}
            AND json_extract(payload_json,'$.nativeItemRef.driver')=${ref.driver}
            AND json_extract(payload_json,'$.nativeItemRef.strength')='strong'
            AND json_extract(payload_json,'$.nativeItemRef.nativeId')=${ref.nativeId}
          LIMIT 2`
          : [];
      cards.push({
        threadId,
        at: row.created_at,
        requestId,
        ...(optional ? { optional: true } : {}),
        ...presentRequest(
          item &&
            (item.type === "approval_request" ||
              (item.type === "user_input_request" && row.kind === "user_input"))
            ? item
            : { type: "chat" },
          operations,
        ),
      });
    }

    // Secret requests are turn items outside the runtime request table. As
    // in ProjectionStore's shell, restrict the index lookup to active runs.
    const secrets = yield* sql<{ thread_id: string; turn_item_id: string; updated_at: string }>`
      SELECT i.thread_id, i.turn_item_id, i.updated_at
      FROM orchestration_v2_projection_runs r
      CROSS JOIN orchestration_v2_projection_turn_items i
        INDEXED BY orchestration_v2_projection_turn_items_thread_run_idx
      WHERE r.thread_id IN ${sql.in(ids)} AND r.status IN ('preparing','starting','running','waiting')
        AND i.thread_id = r.thread_id AND i.run_id = r.run_id
        AND i.type = 'secret_request' AND i.status = 'waiting' AND i.node_id IS NOT NULL
      ORDER BY i.updated_at DESC, i.turn_item_id DESC`;
    for (const row of secrets) {
      cards.push({
        threadId: ThreadId.make(row.thread_id),
        requestId: RuntimeRequestId.make(row.turn_item_id),
        at: row.updated_at,
        ...presentRequest({ type: "secret_request" }),
      });
    }
    return cards;
  });

  const inbox = Effect.fn("Phone.inbox")(
    function* ({ threads }: PhoneThreads) {
      // The shell carries only the latest id. Treat it as a hint to fetch
      // all live requests, even if that particular id has just been resolved.
      const pending = new Set(threads.filter((t) => t.requestId).map((t) => t.threadId));
      const cards = yield* pendingCards([...pending]);
      const plain = new Set(threads.map((t) => t.threadId).filter((id) => !pending.has(id)));
      if (!plain.size) return cards;
      const since = DateTime.formatIso(DateTime.subtract(yield* DateTime.now, { days: 14 }));
      // One indexed latest-message lookup per unique thread in a single
      // statement. Keep the tie break aligned with latestReplyId.
      const messages = yield* sql<{
        thread_id: string;
        message_id: string;
        created_at: string;
        text: string | null;
      }>`SELECT m.thread_id, m.message_id, m.created_at, json_extract(m.payload_json,'$.text') AS text
        FROM json_each(${JSON.stringify([...plain])}) target
        CROSS JOIN orchestration_v2_projection_messages m
        WHERE m.rowid = (
          SELECT rowid FROM orchestration_v2_projection_messages
          WHERE thread_id = target.value AND created_at >= ${since}
          ORDER BY created_at DESC, rowid DESC LIMIT 1
        ) AND m.role = 'assistant' AND m.streaming = 0
        AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runtime_requests r
          WHERE r.thread_id = m.thread_id AND r.status = 'pending'
        )`;
      for (const row of messages) {
        if (!row.text || !/指示待ち|返信は任意/.test(row.text)) continue;
        const parsed = replyChoices(row.text);
        if (!parsed) continue;
        const threadId = ThreadId.make(row.thread_id);
        const text = safeText(row.text);
        cards.push({
          threadId,
          at: row.created_at,
          optional: parsed.optional,
          ...(text === null
            ? { kind: "chat", text: "チャットで内容を確認してください" }
            : { kind: "reply", messageId: MessageId.make(row.message_id), text }),
        });
      }
      return cards;
    },
    Effect.mapError(() => new PhoneError()),
  );
  return { inbox, videos: yield* makeVideos, ...(yield* makePhoneMarks) };
});
