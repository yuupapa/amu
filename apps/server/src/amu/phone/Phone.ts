import { replyChoices } from "@t3tools/shared/replyChoices";
import { makeVideos } from "./videos.ts";
import { MessageId, PhoneError, type PhoneCard, type PhoneThreads } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { itemSchema, type OperationRow, presentRequest, safeText } from "./cards.ts";

const decodeItem = Schema.decodeEffect(Schema.fromJsonString(itemSchema));
export const makePhone = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const inbox = Effect.fn("Phone.inbox")(
    function* ({ threads }: PhoneThreads) {
      const cards: PhoneCard[] = [];
      const since = DateTime.formatIso(DateTime.subtract(yield* DateTime.now, { days: 14 }));
      for (const { threadId, requestId } of threads) {
        if (requestId) {
          const [request] = yield* sql<{
            created_at: string;
            node_id: string;
          }>`SELECT created_at,node_id FROM orchestration_v2_projection_runtime_requests WHERE thread_id=${threadId} AND runtime_request_id=${requestId} AND status='pending' LIMIT 1`;
          if (!request) {
            const [secret] = yield* sql<{
              updated_at: string;
            }>`SELECT updated_at FROM orchestration_v2_projection_turn_items WHERE thread_id=${threadId} AND turn_item_id=${requestId} AND type='secret_request' AND status='waiting' LIMIT 1`;
            if (secret)
              cards.push({
                threadId,
                at: secret.updated_at,
                ...presentRequest({ type: "secret_request" }),
              });
            continue;
          }
          const [item] = yield* sql<{
            payload_json: string;
          }>`SELECT payload_json FROM (SELECT type,payload_json FROM orchestration_v2_projection_turn_items INDEXED BY orchestration_v2_projection_turn_items_node_ordinal_idx WHERE node_id=${request.node_id} AND thread_id=${threadId} ORDER BY ordinal DESC,turn_item_id DESC LIMIT 256) WHERE type IN ('approval_request','user_input_request') AND json_extract(payload_json,'$.requestId')=${requestId} LIMIT 1`;
          const approval = item ? yield* decodeItem(item.payload_json) : { type: "chat" };
          const ref = approval.nativeItemRef;
          const turn = approval.providerTurnId;
          const operations =
            approval.type === "approval_request" &&
            turn?.trim() &&
            ref?.strength === "strong" &&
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
            at: request.created_at,
            requestId,
            ...presentRequest(approval, operations),
          });
        } else {
          const [row] = yield* sql<{
            message_id: string;
            created_at: string;
            role: string;
            streaming: number;
            text: string;
          }>`SELECT message_id,created_at,role,streaming,json_extract(payload_json,'$.text') AS text FROM orchestration_v2_projection_messages WHERE thread_id=${threadId} AND created_at>=${since} ORDER BY created_at DESC,rowid DESC LIMIT 1`;
          if (
            row?.role !== "assistant" ||
            row.streaming ||
            !row.text ||
            !/指示待ち|返信は任意/.test(row.text)
          )
            continue;
          const parsed = replyChoices(row.text);
          if (!parsed) continue;
          const text = safeText(row.text);
          cards.push(
            text === null
              ? {
                  threadId,
                  at: row.created_at,
                  kind: "chat",
                  optional: parsed.optional,
                  text: "チャットで内容を確認してください",
                }
              : {
                  threadId,
                  messageId: MessageId.make(row.message_id),
                  at: row.created_at,
                  kind: "reply",
                  text,
                },
          );
        }
      }
      return cards;
    },
    Effect.mapError(() => new PhoneError()),
  );
  return { inbox, videos: yield* makeVideos };
});
