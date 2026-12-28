import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import { type ProviderAdapterV2 } from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { CodexProviderCapabilitiesV2 } from "../../orchestration-v2/Adapters/CodexAdapterV2.ts";
import { OrchestratorV2 } from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import { makePhone } from "./Phone.ts";

const instanceId = ProviderInstanceId.make("codex");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("Inbox tests must never launch a provider"),
} as ProviderAdapterV2["Service"];

const testLayer = Layer.mergeAll(
  NodeServices.layer,
  Sqlite.layerMemory,
  ProjectionStore.layer.pipe(Layer.provide(Sqlite.layerMemory)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "phone-inbox-responses" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: Sqlite.layerMemory, runEffectWorker: false },
  ),
);

const createThread = Effect.fn(function* (threadId: ThreadId) {
  const orchestrator = yield* OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create"),
    threadId,
    projectId: ProjectId.make("project"),
    title: "Inbox",
    modelSelection: { instanceId, model: "test" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
});

it.effect("accepts one of two concurrent answers without consuming the neighboring request", () =>
  Effect.gen(function* () {
    const orchestrator = yield* OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const phone = yield* makePhone;
    const threadId = ThreadId.make("pending");
    const now = yield* DateTime.now;
    yield* createThread(threadId);
    for (const ordinal of [1, 2]) {
      const requestId = RuntimeRequestId.make("ask-" + ordinal);
      const nodeId = NodeId.make("node-" + ordinal);
      yield* projections.apply({
        id: EventId.make(requestId),
        type: "runtime-request.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: requestId,
          nodeId,
          providerTurnId: null,
          nativeRequestRef: null,
          kind: "user_input",
          status: "pending",
          responseCapability: { type: "message" },
          createdAt: now,
          resolvedAt: null,
        },
      });
      yield* projections.apply({
        id: EventId.make("item-" + ordinal),
        type: "turn-item.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: TurnItemId.make("item-" + ordinal),
          threadId,
          runId: null,
          nodeId,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal,
          status: "waiting",
          title: null,
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          type: "user_input_request",
          requestId,
          questions: [{ id: "q", header: "質問", question: "選択 " + ordinal, options: [] }],
        },
      });
    }
    const hint = (yield* projections.getThreadShell(threadId))!.pendingRuntimeRequest!.id;
    const read = () => phone.inbox({ threads: [{ threadId, requestId: hint }] });
    const cards = yield* read();
    expect(cards).toHaveLength(2);
    expect(cards.every((card) => card.optional && !card.unavailable)).toBe(true);
    const older = cards.find((card) => card.requestId !== hint)!;
    expect(older.kind).toBe("question");
    const results = yield* Effect.forEach(
      ["pc", "mobile"],
      (device) =>
        Effect.exit(
          orchestrator.dispatch({
            type: "runtime-request.respond",
            commandId: CommandId.make(device),
            threadId: older.threadId,
            requestId: older.requestId!,
            answers: { [older.questionId!]: device },
          }),
        ),
      { concurrency: 2 },
    );
    expect(results.map((result) => result._tag).sort()).toEqual(["Failure", "Success"]);
    expect(yield* read()).toEqual([expect.objectContaining({ requestId: hint, kind: "question" })]);
    expect((yield* projections.getThreadRecords(threadId, ["messages"])).messages).toHaveLength(1);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("accepts a regular reply only once even when two devices read the same message", () =>
  Effect.gen(function* () {
    const orchestrator = yield* OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const phone = yield* makePhone;
    const threadId = ThreadId.make("plain");
    const now = yield* DateTime.now;
    yield* createThread(threadId);
    yield* projections.apply({
      id: EventId.make("prompt"),
      type: "message.updated",
      threadId,
      occurredAt: now,
      payload: {
        createdBy: "agent",
        creationSource: "provider",
        id: MessageId.make("prompt"),
        threadId,
        runId: null,
        nodeId: null,
        role: "assistant",
        text: "指示待ち\nA. はい\nB. いいえ\nC. その他（自由入力）",
        attachments: [],
        streaming: false,
        createdAt: now,
        updatedAt: now,
      },
    });
    const read = () => phone.inbox({ threads: [{ threadId }] });
    const [card] = yield* read();
    expect(card).toMatchObject({ kind: "reply", messageId: "prompt", optional: false });
    const results = yield* Effect.forEach(
      ["pc", "mobile"],
      (device) =>
        Effect.exit(
          orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(device),
            threadId,
            messageId: MessageId.make(device),
            expectedReplyId: card!.messageId!,
            text: device,
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
            createdBy: "user",
            creationSource: "web",
          }),
        ),
      { concurrency: 2 },
    );
    expect(results.map((result) => result._tag).sort()).toEqual(["Failure", "Success"]);
    expect(yield* read()).toEqual([]);
    expect((yield* projections.getThreadRecords(threadId, ["messages"])).messages).toHaveLength(2);
  }).pipe(Effect.provide(testLayer)),
);
