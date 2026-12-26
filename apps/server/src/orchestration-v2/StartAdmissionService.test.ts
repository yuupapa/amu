import {
  EventId,
  MessageId,
  NodeId,
  OrchestrationSettings,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { MemoryPressure, type MemoryPressureLevel } from "../resourceTelemetry/MemoryPressure.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as StartAdmission from "./StartAdmissionService.ts";

const providerInstanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId: providerInstanceId, model: "gpt-5" };
const decodeSettings = Schema.decodeSync(OrchestrationSettings);
const parentId = ThreadId.make("thread:admission-parent");

const layerDatabase = SqlitePersistence.layerMemory;
const layerStores = Layer.mergeAll(EventStore.layer, ProjectionStore.layer).pipe(
  Layer.provideMerge(layerDatabase),
);

const layerFor = (
  limit: number,
  pressure: Effect.Effect<MemoryPressureLevel> = Effect.succeed("normal"),
) =>
  Layer.mergeAll(StartAdmission.layer, EventSink.layer).pipe(
    Layer.provideMerge(layerStores),
    Layer.provide(Layer.succeed(MemoryPressure, MemoryPressure.of({ read: pressure }))),
    Layer.provide(
      ServerSettings.layerTest({ orchestration: { maxConcurrentDelegatedRuns: limit } }),
    ),
  );

const makeThread = (
  id: ThreadId,
  parent: ThreadId | null,
  now: DateTime.Utc,
): OrchestrationV2AppThread => ({
  createdBy: "user",
  creationSource: "web",
  id,
  projectId: ProjectId.make("project:admission"),
  title: id,
  providerInstanceId,
  modelSelection,
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: {
    parentThreadId: parent,
    relationshipToParent: parent === null ? null : "subagent",
    rootThreadId: parent ?? id,
  },
  forkedFrom: null,
  createdAt: now,
  updatedAt: now,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
});

/** A thread whose first run is about to start its provider. */
const seed = Effect.fn(function* (
  name: string,
  options: { readonly parent?: ThreadId | null; readonly createdBy?: "user" | "agent" } = {},
) {
  const sink = yield* EventSink.EventSinkV2;
  const now = yield* DateTime.now;
  const threadId = ThreadId.make(`thread:${name}`);
  const runId = RunId.make(`run:${name}`);
  const messageId = MessageId.make(`message:${name}`);
  const run: OrchestrationV2Run = {
    id: runId,
    threadId,
    ordinal: 1,
    providerInstanceId,
    modelSelection,
    providerThreadId: null,
    userMessageId: messageId,
    rootNodeId: NodeId.make(`node:${name}`),
    activeAttemptId: null,
    status: "starting",
    requestedAt: now,
    startedAt: null,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  };
  const events: ReadonlyArray<OrchestrationV2DomainEvent> = [
    {
      id: EventId.make(`event:${name}:thread`),
      type: "thread.created",
      threadId,
      occurredAt: now,
      payload: makeThread(threadId, options.parent === undefined ? parentId : options.parent, now),
    },
    {
      id: EventId.make(`event:${name}:message`),
      type: "message.updated",
      threadId,
      occurredAt: now,
      payload: {
        createdBy: options.createdBy ?? "agent",
        creationSource: "mcp",
        id: messageId,
        threadId,
        runId,
        nodeId: null,
        role: "user",
        text: "work",
        attachments: [],
        streaming: false,
        createdAt: now,
        updatedAt: now,
      },
    },
    {
      id: EventId.make(`event:${name}:run`),
      type: "run.created",
      threadId,
      runId,
      occurredAt: now,
      payload: run,
    },
  ];
  yield* sink.write({ events });
  return { threadId, runId, run };
});

const setStatus = Effect.fn(function* (
  run: OrchestrationV2Run,
  status: OrchestrationV2Run["status"],
) {
  const sink = yield* EventSink.EventSinkV2;
  const now = yield* DateTime.now;
  yield* sink.write({
    events: [
      {
        id: EventId.make(`event:${run.id}:${status}`),
        type: "run.updated",
        threadId: run.threadId,
        runId: run.id,
        occurredAt: now,
        payload: { ...run, status },
      },
    ],
  });
});

/** A message sent to a thread whose earlier run has not started yet. */
const queueMessage = Effect.fn(function* (behind: OrchestrationV2Run, createdBy: "user" | "agent") {
  const sink = yield* EventSink.EventSinkV2;
  const now = yield* DateTime.now;
  const { threadId } = behind;
  const runId = RunId.make(`${behind.id}:${createdBy}`);
  const messageId = MessageId.make(`${behind.userMessageId}:${createdBy}`);
  yield* sink.write({
    events: [
      {
        id: EventId.make(`event:${runId}:message`),
        type: "message.updated",
        threadId,
        occurredAt: now,
        payload: {
          createdBy,
          creationSource: createdBy === "user" ? "web" : "mcp",
          id: messageId,
          threadId,
          runId,
          nodeId: null,
          role: "user",
          text: "next",
          attachments: [],
          streaming: false,
          createdAt: now,
          updatedAt: now,
        },
      },
      {
        id: EventId.make(`event:${runId}:run`),
        type: "run.created",
        threadId,
        runId,
        occurredAt: now,
        payload: {
          ...behind,
          id: runId,
          ordinal: createdBy === "agent" ? 2 : 3,
          userMessageId: messageId,
          status: "queued",
        },
      },
    ],
  });
});

const limitHold = { type: "hold", reason: "limit", delayMs: 5_000 } as const;

it.effect("a burst of delegated starts never passes the limit", () =>
  Effect.gen(function* () {
    const admission = yield* StartAdmission.StartAdmissionService;
    yield* seed("admission-parent", { parent: null });
    const children = yield* Effect.forEach(["a", "b", "c", "d", "e"], (name) => seed(name));
    const decisions = yield* Effect.forEach(children, admission.admit, {
      concurrency: "unbounded",
    });
    assert.equal(decisions.filter((decision) => decision.type === "start").length, 2);
  }).pipe(Effect.provide(layerFor(2))),
);

it.effect("a finished run frees its slot for the oldest waiting run", () =>
  Effect.gen(function* () {
    const admission = yield* StartAdmission.StartAdmissionService;
    yield* seed("admission-parent", { parent: null });
    const [first, second, third] = yield* Effect.all([seed("a"), seed("b"), seed("c")]);
    assert.deepEqual(yield* admission.admit(first), { type: "start" });
    assert.deepEqual(yield* admission.admit(second), limitHold);
    yield* TestClock.adjust("1 second");
    assert.deepEqual(yield* admission.admit(third), limitHold);

    yield* setStatus(first.run, "completed");
    assert.deepEqual(yield* admission.admit(third), limitHold);
    assert.deepEqual(yield* admission.admit(second), { type: "start" });
    assert.deepEqual(yield* admission.admit(third), limitHold);
  }).pipe(Effect.provide(layerFor(1))),
);

it.effect("a stopped waiting run does not keep its place", () =>
  Effect.gen(function* () {
    const admission = yield* StartAdmission.StartAdmissionService;
    yield* seed("admission-parent", { parent: null });
    const [first, second, third] = yield* Effect.all([seed("a"), seed("b"), seed("c")]);
    yield* admission.admit(first);
    yield* admission.admit(second);
    yield* admission.admit(third);
    yield* setStatus(first.run, "completed");
    yield* setStatus(second.run, "interrupted");
    assert.deepEqual(yield* admission.admit(third), { type: "start" });
  }).pipe(Effect.provide(layerFor(1))),
);

it.effect("a delegated run's own helper does not wait for its parent's slot", () =>
  Effect.gen(function* () {
    const admission = yield* StartAdmission.StartAdmissionService;
    yield* seed("admission-parent", { parent: null });
    const worker = yield* seed("a");
    const helper = yield* seed("helper", { parent: worker.threadId });
    yield* admission.admit(worker);
    assert.deepEqual(yield* admission.admit(helper), { type: "start" });
  }).pipe(Effect.provide(layerFor(1))),
);

it.effect("work waits while memory is tight and starts once it recovers", () =>
  Effect.gen(function* () {
    const pressure = yield* Ref.make<MemoryPressureLevel>("warning");
    yield* Effect.gen(function* () {
      const admission = yield* StartAdmission.StartAdmissionService;
      yield* seed("admission-parent", { parent: null });
      const [first, second] = yield* Effect.all([seed("a"), seed("b")]);
      const memoryHold = { type: "hold", reason: "memory", delayMs: 15_000 } as const;
      assert.deepEqual(yield* admission.admit(first), memoryHold);
      yield* Ref.set(pressure, "normal");
      yield* TestClock.adjust("5 seconds");
      assert.deepEqual(yield* admission.admit(first), { type: "start" });
      // One at a time right after a recovery.
      assert.deepEqual(yield* admission.admit(second), memoryHold);
      yield* TestClock.adjust("15 seconds");
      assert.deepEqual(yield* admission.admit(second), { type: "start" });
    }).pipe(Effect.provide(layerFor(4, Ref.get(pressure))));
  }),
);

it.effect("a person's queued message releases the held run in front of it", () =>
  Effect.gen(function* () {
    const admission = yield* StartAdmission.StartAdmissionService;
    yield* seed("admission-parent", { parent: null });
    const [first, second] = yield* Effect.all([seed("a"), seed("b")]);
    const memoryHold = { type: "hold", reason: "memory", delayMs: 15_000 } as const;
    assert.deepEqual(yield* admission.admit(first), memoryHold);
    yield* queueMessage(first.run, "agent");
    assert.deepEqual(yield* admission.admit(first), memoryHold);
    yield* queueMessage(first.run, "user");
    assert.deepEqual(yield* admission.admit(first), { type: "start" });
    // Another thread's work still waits.
    assert.deepEqual(yield* admission.admit(second), memoryHold);
  }).pipe(Effect.provide(layerFor(4, Effect.succeed("critical")))),
);

it.effect("a retried start keeps its slot but still waits while memory is tight", () =>
  Effect.gen(function* () {
    const pressure = yield* Ref.make<MemoryPressureLevel>("normal");
    yield* Effect.gen(function* () {
      const admission = yield* StartAdmission.StartAdmissionService;
      yield* seed("admission-parent", { parent: null });
      const [first, second] = yield* Effect.all([seed("a"), seed("b")]);
      assert.deepEqual(yield* admission.admit(first), { type: "start" });
      assert.deepEqual(yield* admission.admit(second), limitHold);
      yield* Ref.set(pressure, "critical");
      assert.deepEqual(yield* admission.admit(first), {
        type: "hold",
        reason: "memory",
        delayMs: 15_000,
      });
      yield* Ref.set(pressure, "normal");
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(yield* admission.admit(second), limitHold);
      assert.deepEqual(yield* admission.admit(first), { type: "start" });
    }).pipe(Effect.provide(layerFor(1, Ref.get(pressure))));
  }),
);

it.effect("a restart in place is never held but takes a slot", () =>
  Effect.gen(function* () {
    const admission = yield* StartAdmission.StartAdmissionService;
    yield* seed("admission-parent", { parent: null });
    const [first, second, third] = yield* Effect.all([seed("a"), seed("b"), seed("c")]);
    yield* admission.admit(first);
    assert.deepEqual(yield* admission.admit({ ...second, replacesRunning: true }), {
      type: "start",
    });
    yield* setStatus(first.run, "completed");
    assert.deepEqual(yield* admission.admit(third), limitHold);
  }).pipe(Effect.provide(layerFor(1))),
);

it.effect("a run whose turn is over frees its slot before its checkpoint", () =>
  Effect.gen(function* () {
    const admission = yield* StartAdmission.StartAdmissionService;
    yield* seed("admission-parent", { parent: null });
    const [first, second] = yield* Effect.all([seed("a"), seed("b")]);
    yield* admission.admit(first);
    yield* setStatus(first.run, "running");
    assert.deepEqual(yield* admission.admit(second), limitHold);
    yield* setStatus(first.run, "waiting");
    assert.deepEqual(yield* admission.admit(second), { type: "start" });
  }).pipe(Effect.provide(layerFor(1))),
);

it.effect("a message from a person is never held", () =>
  Effect.gen(function* () {
    const admission = yield* StartAdmission.StartAdmissionService;
    yield* seed("admission-parent", { parent: null });
    const person = yield* seed("a", { createdBy: "user" });
    assert.deepEqual(yield* admission.admit(person), { type: "start" });
  }).pipe(Effect.provide(layerFor(1, Effect.succeed("critical")))),
);

it.effect("an ordinary thread is never held", () =>
  Effect.gen(function* () {
    const admission = yield* StartAdmission.StartAdmissionService;
    const ordinary = yield* seed("a", { parent: null });
    assert.deepEqual(yield* admission.admit(ordinary), { type: "start" });
  }).pipe(Effect.provide(layerFor(1, Effect.succeed("critical")))),
);

it.effect("a read failure starts the work", () =>
  Effect.gen(function* () {
    const admission = yield* StartAdmission.StartAdmissionService;
    assert.deepEqual(
      yield* admission.admit({
        threadId: ThreadId.make("thread:missing"),
        runId: RunId.make("run:missing"),
      }),
      { type: "start" },
    );
  }).pipe(Effect.provide(layerFor(1, Effect.succeed("critical")))),
);

it("start limits default to four runs and waiting on memory", () => {
  const settings = decodeSettings({});
  assert.equal(settings.maxConcurrentDelegatedRuns, 4);
  assert.isTrue(settings.holdStartsOnMemoryPressure);
});
