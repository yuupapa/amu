import {
  type CommandId,
  type NodeId,
  OrchestratorMcpFailure,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { derive } from "@t3tools/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

interface Request {
  readonly commandId: CommandId;
  readonly caller: ThreadId;
  readonly botId: ProjectId;
  readonly prompt: string;
}

export class BotDelegation extends Context.Service<
  BotDelegation,
  {
    readonly assertIndependent: (caller: ThreadId) => Effect.Effect<void, OrchestratorMcpFailure>;
    readonly start: (
      request: Request,
      dispatch: (id: NodeId) => Effect.Effect<void, OrchestratorMcpFailure>,
    ) => Effect.Effect<NodeId, OrchestratorMcpFailure>;
  }
>()("t3/amu/bots/BotDelegation") {}

const readFailed = () =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: "依頼の状態を確認できませんでした。",
  });
const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const assertIndependent = Effect.fn("BotDelegation.assertIndependent")(function* (
    caller: ThreadId,
  ) {
    // A fork has lineage but no task. Earlier top-level MCP launches recorded
    // the caller on their first message only. UNION also stops cycles.
    const nested = yield* sql`
      WITH RECURSIVE ancestors(id) AS (
        VALUES (${caller})
        UNION
        SELECT task.thread_id FROM ancestors
        JOIN orchestration_v2_projection_subagents task ON task.child_thread_id = ancestors.id
        UNION
        SELECT json_extract(thread.payload_json, '$.lineage.parentThreadId') FROM ancestors
        JOIN orchestration_v2_projection_threads thread ON thread.thread_id = ancestors.id
        UNION
        SELECT (
          SELECT json_extract(message.payload_json, '$.senderThreadId')
          FROM orchestration_v2_projection_messages message
          WHERE message.thread_id = thread.thread_id AND message.role = 'user'
          ORDER BY message.created_at, message.message_id LIMIT 1
        ) FROM ancestors
        JOIN orchestration_v2_projection_threads thread ON thread.thread_id = ancestors.id
        WHERE json_extract(thread.payload_json, '$.creationSource') = 'mcp'
          AND json_extract(thread.payload_json, '$.lineage.parentThreadId') IS NULL
      )
      SELECT 1 FROM ancestors
      JOIN orchestration_v2_projection_subagents task ON task.child_thread_id = ancestors.id
      WHERE json_extract(task.payload_json, '$.botProjectId') IS NOT NULL LIMIT 1
    `.pipe(Effect.mapError(readFailed));
    if (nested.length)
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message:
          "Bot が引き受けた仕事から、別の Bot への再依頼、独立したチャットの開始、他のチャットの変更はできません。",
      });
  });
  // Parent locks are per thread. Serialize only admission through the existing
  // command commit, never the child run. The projection survives reconnects.
  const gate = yield* Semaphore.make(1);
  const start: BotDelegation["Service"]["start"] = Effect.fn("BotDelegation.start")(function* (
    input,
    dispatch,
  ) {
    yield* assertIndependent(input.caller);
    const taskId = derive.delegatedTaskNode({ commandId: input.commandId });
    const [prior] = yield* sql<{ thread_id: string; bot: string; prompt: string }>`
     SELECT thread_id, json_extract(payload_json,'$.botProjectId') AS bot, json_extract(payload_json,'$.prompt') AS prompt
     FROM orchestration_v2_projection_subagents WHERE subagent_id=${taskId}
   `.pipe(Effect.mapError(readFailed));
    if (prior) {
      if (
        prior.thread_id !== input.caller ||
        prior.bot !== input.botId ||
        prior.prompt !== input.prompt
      ) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "同じ依頼番号が別の仕事に使われています。",
        });
      }
      return taskId;
    }
    const live = yield* sql`SELECT 1 FROM orchestration_v2_projection_subagents
     WHERE origin='app_owned' AND status IN ('pending','running','waiting')
     AND json_extract(payload_json,'$.botProjectId') IS NOT NULL LIMIT 2`.pipe(
      Effect.mapError(readFailed),
    );
    if (live.length >= 2)
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "今は2件が作業中です。どちらかが終わってから、もう一度頼んでください。",
      });
    yield* dispatch(taskId);
    return taskId;
  }, gate.withPermits(1));
  return BotDelegation.of({ start, assertIndependent });
});
export const layer = Layer.effect(BotDelegation, make);
