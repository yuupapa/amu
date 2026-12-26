import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("Runs here never reach a provider"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
// No effect worker: runs stay unstarted, so no provider is needed.
const layerTest = ThreadManagementService.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      layerDatabase,
      ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
      ProviderReplayHarness.layerWithRegistry(
        { name: "worker-tasks" },
        ProviderAdapterRegistry.layerFromAdapters([adapter]),
        { databaseLayer: layerDatabase, runEffectWorker: false },
      ),
    ),
  ),
);

const parentThreadId = ThreadId.make("thread:worker-parent");

const startParent = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create:worker-parent"),
    threadId: parentThreadId,
    projectId: ProjectId.make("project:worker-tasks"),
    title: "Coordinator",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: "main",
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make("send:worker-parent"),
    threadId: parentThreadId,
    messageId: MessageId.make("message:worker-parent"),
    text: "Split the work.",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
});

const workspaceFor = (name: string) => ({
  worktreePath: `/worktrees/repo/amu-worker-${name}`,
  branch: `amu-worker/${name}`,
  baseCommit: "abc123",
  sourceHadUncommittedChanges: false,
});

const requestTask = (
  task: string,
  worker?: { readonly name: string | null; readonly maxConcurrentWorkers: number },
) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const parentRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs.at(-1)!;
    return yield* orchestrator.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make(`delegate:${task}`),
      parentThreadId,
      parentRunId: parentRun.id,
      parentNodeId: parentRun.rootNodeId!,
      task,
      modelSelection,
      runtimeMode: "auto",
      interactionMode: "default",
      completionWake: "always",
      ...(worker === undefined
        ? {}
        : {
            worker: {
              workspace: worker.name === null ? null : workspaceFor(worker.name),
              maxConcurrentWorkers: worker.maxConcurrentWorkers,
            },
          }),
      createdBy: "agent",
      creationSource: "mcp",
    });
  });

const taskFor = (prompt: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projection = yield* orchestrator.getThreadProjection(parentThreadId);
    return projection.subagents.find((candidate) => candidate.prompt === prompt)!;
  });

const report = (summary: string) =>
  Effect.gen(function* () {
    return {
      outcome: "succeeded" as const,
      summary,
      filesModified: ["src/a.ts"],
      commits: ["abc124"],
      reportPath: null,
      reportedAt: yield* DateTime.now,
    };
  });

it.effect("a worker's child thread runs in the worker's worktree, not the parent's", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* startParent;
    yield* requestTask("isolated work", { name: "a", maxConcurrentWorkers: 4 });
    yield* requestTask("plain delegation");

    const worker = yield* taskFor("isolated work");
    assert.deepEqual(worker.worker, { workspace: workspaceFor("a"), maxConcurrentWorkers: 4 });
    const child = yield* orchestrator.getThreadShell(worker.childThreadId!);
    assert.equal(child?.worktreePath, "/worktrees/repo/amu-worker-a");
    assert.equal(child?.branch, "amu-worker/a");

    // Plain delegations keep sharing the parent's checkout.
    const plain = yield* taskFor("plain delegation");
    assert.isUndefined(plain.worker);
    const plainChild = yield* orchestrator.getThreadShell(plain.childThreadId!);
    assert.equal(plainChild?.branch, "main");
    assert.isNull(plainChild?.worktreePath);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("the parent's lock enforces the live worker limit", () =>
  Effect.gen(function* () {
    yield* startParent;
    yield* requestTask("first worker", { name: "first", maxConcurrentWorkers: 2 });
    yield* requestTask("second worker", { name: null, maxConcurrentWorkers: 2 });
    const third = yield* Effect.exit(
      requestTask("third worker", { name: "third", maxConcurrentWorkers: 2 }),
    );
    assert.isTrue(Exit.isFailure(third));
    assert.include(String(Exit.isFailure(third) ? third.cause : ""), "limit of 2");
    // The limit counts workers only; plain delegations still start.
    yield* requestTask("plain delegation");
    assert.isDefined(yield* taskFor("plain delegation"));
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a worker reports once, and only for its own task", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* startParent;
    yield* requestTask("reporting worker", { name: "r", maxConcurrentWorkers: 4 });
    yield* requestTask("other worker", { name: "o", maxConcurrentWorkers: 4 });
    const task = yield* taskFor("reporting worker");
    const other = yield* taskFor("other worker");

    const impersonated = yield* Effect.exit(
      orchestrator.dispatch({
        type: "delegated_task.worker-report",
        commandId: CommandId.make("report:impersonated"),
        parentThreadId,
        taskId: task.id,
        workerThreadId: other.childThreadId!,
        report: yield* report("Not mine."),
      }),
    );
    assert.isTrue(Exit.isFailure(impersonated));

    yield* orchestrator.dispatch({
      type: "delegated_task.worker-report",
      commandId: CommandId.make("report:first"),
      parentThreadId,
      taskId: task.id,
      workerThreadId: task.childThreadId!,
      report: yield* report("Did it. Found it. Nothing left."),
    });
    const reported = yield* taskFor("reporting worker");
    assert.equal(reported.worker?.report?.summary, "Did it. Found it. Nothing left.");
    assert.deepEqual(reported.worker?.workspace, workspaceFor("r"));
    // Still running: the report does not end the child's run by itself.
    assert.equal(reported.status, "running");

    const again = yield* Effect.exit(
      orchestrator.dispatch({
        type: "delegated_task.worker-report",
        commandId: CommandId.make("report:second"),
        parentThreadId,
        taskId: task.id,
        workerThreadId: task.childThreadId!,
        report: yield* report("Second report."),
      }),
    );
    assert.isTrue(Exit.isFailure(again));
    assert.equal(
      (yield* taskFor("reporting worker")).worker?.report?.summary,
      "Did it. Found it. Nothing left.",
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("an agent's follow-up to a finished worker passes the same limit", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    yield* startParent;
    yield* requestTask("finished worker", { name: "done", maxConcurrentWorkers: 2 });
    yield* requestTask("busy worker", { name: "busy", maxConcurrentWorkers: 2 });
    const finished = yield* taskFor("finished worker");
    const now = yield* DateTime.now;
    yield* eventSink.write({
      commandId: CommandId.make("command:runtime-reconcile:finish-worker"),
      events: [
        {
          id: EventId.make("event:finish-worker"),
          type: "subagent.updated",
          threadId: parentThreadId,
          runId: finished.runId ?? undefined,
          occurredAt: now,
          payload: { ...finished, status: "completed", result: "Done.", completedAt: now },
        },
      ],
    });
    // The freed slot goes to a new worker.
    yield* requestTask("third worker", { name: "third", maxConcurrentWorkers: 2 });

    const followUp = (createdBy: "agent" | "user", name: string) =>
      orchestrator.dispatch({
        type: "message.dispatch",
        createdBy,
        creationSource: createdBy === "agent" ? "mcp" : "web",
        commandId: CommandId.make(`followup:${name}`),
        threadId: finished.childThreadId!,
        senderThreadId: parentThreadId,
        messageId: MessageId.make(`message:followup-${name}`),
        text: "One more thing.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
      });
    const refused = yield* Effect.exit(followUp("agent", "agent"));
    assert.isTrue(Exit.isFailure(refused));
    assert.include(String(Exit.isFailure(refused) ? refused.cause : ""), "limit of 2");
    // The refusal leaves no message behind in the worker's thread.
    const child = yield* orchestrator.getThreadProjection(finished.childThreadId!);
    assert.isUndefined(
      child.messages.find((message) => message.id === MessageId.make("message:followup-agent")),
    );
    // A person typing into the worker's thread is not held back.
    yield* followUp("user", "user");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a mailbox pointer queues behind the coordinator's active turn", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    yield* startParent;
    const pointerId = MessageId.make("message:mailbox-wake:mbx_send_1");
    // The same command shape the mailbox tools send.
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("command:mailbox-wake:mbx_send_1"),
      threadId: parentThreadId,
      messageId: pointerId,
      text: "Your Amu mailbox has a message. Call mailbox_check.",
      notification: {
        source: { kind: "system" },
        outcome: "updated",
        summary: "Mailbox: a message",
      },
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      senderThreadId: ThreadId.make("thread:some-worker"),
      createdBy: "agent",
      creationSource: "server",
    });
    const projection = yield* orchestrator.getThreadProjection(parentThreadId);
    const message = projection.messages.find((candidate) => candidate.id === pointerId);
    assert.equal(message?.notification?.summary, "Mailbox: a message");
    const run = projection.runs.find((candidate) => candidate.userMessageId === pointerId);
    assert.include(["preparing", "queued"], run?.status);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a side chat beside the coordinator leaves its worker limit and reports alone", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* startParent;
    const sideChatId = ThreadId.make("thread:worker-parent-side-chat");
    yield* orchestrator.dispatch({
      type: "thread.fork",
      commandId: CommandId.make("side-chat:worker-parent"),
      sourceThreadId: parentThreadId,
      targetThreadId: sideChatId,
      sourcePoint: { type: "latest_stable" },
      sideChat: true,
      createdBy: "user",
      creationSource: "web",
    });

    // The side chat is not a worker: both workers fit a limit of 2, and a third still does not.
    yield* requestTask("first worker", { name: "first", maxConcurrentWorkers: 2 });
    yield* requestTask("second worker", { name: "second", maxConcurrentWorkers: 2 });
    const third = yield* Effect.exit(
      requestTask("third worker", { name: "third", maxConcurrentWorkers: 2 }),
    );
    assert.include(String(Exit.isFailure(third) ? third.cause : ""), "limit of 2");

    const task = yield* taskFor("first worker");
    yield* orchestrator.dispatch({
      type: "delegated_task.worker-report",
      commandId: CommandId.make("report:beside-side-chat"),
      parentThreadId,
      taskId: task.id,
      workerThreadId: task.childThreadId!,
      report: yield* report("Done beside a side chat."),
    });
    assert.equal(
      (yield* taskFor("first worker")).worker?.report?.summary,
      "Done beside a side chat.",
    );
    // A side chat cannot pass a worker's report off as its own.
    const impersonated = yield* Effect.exit(
      orchestrator.dispatch({
        type: "delegated_task.worker-report",
        commandId: CommandId.make("report:from-side-chat"),
        parentThreadId,
        taskId: (yield* taskFor("second worker")).id,
        workerThreadId: sideChatId,
        report: yield* report("Not a worker."),
      }),
    );
    assert.isTrue(Exit.isFailure(impersonated));
    assert.isUndefined((yield* taskFor("second worker")).worker?.report);
    assert.deepEqual((yield* orchestrator.getThreadProjection(sideChatId)).subagents, []);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("start-hold records why a task waits and clears it", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sink = yield* EventSink.EventSinkV2;
    yield* startParent;
    yield* requestTask("held work");
    const childThreadId = (yield* taskFor("held work")).childThreadId!;
    const runId = (yield* orchestrator.getThreadProjection(childThreadId)).runs[0]!.id;
    const hold = (name: string, reason: "memory" | "limit" | null) =>
      orchestrator.dispatch({
        type: "delegated_task.start-hold",
        commandId: CommandId.make(`hold:${name}`),
        parentThreadId,
        childThreadId,
        runId,
        reason,
      });

    yield* hold("memory", "memory");
    const held = yield* taskFor("held work");
    assert.equal(held.startHold?.reason, "memory");
    assert.equal(held.status, "running");
    // A new reason keeps the time the wait began.
    yield* TestClock.adjust("30 seconds");
    yield* hold("limit", "limit");
    const limited = yield* taskFor("held work");
    assert.equal(limited.startHold?.reason, "limit");
    assert.deepEqual(limited.startHold?.since, held.startHold?.since);
    yield* hold("clear", null);
    assert.isUndefined((yield* taskFor("held work")).startHold);

    const now = yield* DateTime.now;
    const finished = {
      ...(yield* taskFor("held work")),
      status: "cancelled" as const,
      completedAt: now,
    };
    yield* sink.write({
      events: [
        {
          id: EventId.make("event:held-work-finished"),
          type: "subagent.updated",
          threadId: parentThreadId,
          nodeId: finished.id,
          occurredAt: now,
          payload: finished,
        },
      ],
    });
    yield* Effect.exit(hold("late", "memory"));
    assert.isUndefined((yield* taskFor("held work")).startHold);
    assert.equal((yield* taskFor("held work")).status, "cancelled");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("start-hold marks the follow-up whose run waits, not a later one", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sink = yield* EventSink.EventSinkV2;
    yield* startParent;
    yield* requestTask("original work");
    const original = yield* taskFor("original work");
    const childThreadId = original.childThreadId!;
    const now = yield* DateTime.now;
    yield* sink.write({
      events: [
        {
          id: EventId.make("event:original-work-finished"),
          type: "subagent.updated",
          threadId: parentThreadId,
          nodeId: original.id,
          occurredAt: now,
          payload: { ...original, status: "completed", result: "Done.", completedAt: now },
        },
      ],
    });
    for (const text of ["first follow-up", "second follow-up"]) {
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "agent",
        creationSource: "mcp",
        commandId: CommandId.make(`followup:${text}`),
        threadId: childThreadId,
        senderThreadId: parentThreadId,
        messageId: MessageId.make(`message:${text}`),
        text,
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
      });
    }
    const child = yield* orchestrator.getThreadProjection(childThreadId);
    const first = yield* taskFor("first follow-up");
    const hold = (name: string, reason: "limit" | null) =>
      orchestrator.dispatch({
        type: "delegated_task.start-hold",
        commandId: CommandId.make(`hold-follow-up:${name}`),
        parentThreadId,
        childThreadId,
        runId: child.runs.find((run) => run.delegatedTaskId === first.id)!.id,
        reason,
      });

    yield* hold("limit", "limit");
    assert.equal((yield* taskFor("first follow-up")).startHold?.reason, "limit");
    assert.isUndefined((yield* taskFor("second follow-up")).startHold);
    yield* hold("clear", null);
    assert.isUndefined((yield* taskFor("first follow-up")).startHold);
  }).pipe(Effect.provide(layerTest)),
);
