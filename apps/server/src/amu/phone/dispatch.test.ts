import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "../../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../orchestration-v2/testkit/ProviderReplayHarness.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for metadata controls"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "control-reads" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

it.effect("accepts one of two concurrent answers and rejects another tap", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("thread:control-dispatch");
    // The test clock gives both answers the same timestamp as the original reply.
    const now = DateTime.makeUnsafe(0);
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-control"),
      threadId,
      projectId: ProjectId.make("project:control-dispatch"),
      title: "Before",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* sql`INSERT INTO orchestration_v2_projection_messages
(message_id,thread_id,role,streaming,created_at,updated_at,payload_json)
VALUES ('choice',${threadId},'assistant',0,${DateTime.formatIso(now)},${DateTime.formatIso(now)},'{}')`;
    const answer = (id: string) =>
      Effect.exit(
        orchestrator.dispatch({
          type: "message.dispatch",
          threadId,
          commandId: CommandId.make(id),
          messageId: MessageId.make(id),
          expectedReplyId: MessageId.make("choice"),
          text: id,
          attachments: [],
          createdBy: "user",
          creationSource: "web",
          dispatchMode: { type: "queue_after_active" },
        }),
      );
    const results = yield* Effect.all([answer("A"), answer("B")], { concurrency: 2 });
    assert.equal(results.filter((r) => r._tag === "Success").length, 1);
    assert.equal((yield* answer("C"))._tag, "Failure");
    assert.equal(yield* projections.getMessageCount(threadId), 2);
  }).pipe(Effect.provide(layerTest)),
);
