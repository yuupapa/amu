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
  // Parent locks are per thread. Serialize only admission through the existing
  // command commit, never the child run. The projection survives reconnects.
  const gate = yield* Semaphore.make(1);
  const start: BotDelegation["Service"]["start"] = Effect.fn("BotDelegation.start")(function* (
    input,
    dispatch,
  ) {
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
    const nested = yield* sql`SELECT 1 FROM orchestration_v2_projection_subagents
     WHERE child_thread_id=${input.caller} AND json_extract(payload_json,'$.botProjectId') IS NOT NULL LIMIT 1`.pipe(
      Effect.mapError(readFailed),
    );
    if (nested.length)
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "別の Bot から引き受けた仕事を再依頼することはできません。",
      });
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
  return BotDelegation.of({ start });
});
export const layer = Layer.effect(BotDelegation, make);
