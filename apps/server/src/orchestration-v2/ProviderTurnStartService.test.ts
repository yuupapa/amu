import { expect, it, vi } from "vite-plus/test";
import { it as effectIt } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as SqlClient from "effect/sql/SqlClient";
import {
  CheckpointScopeId,
  ContextHandoffId,
  ContextTransferId,
  MessageId,
  NodeId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSetupError,
  RunAttemptId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
  ProjectId,
  type OrchestrationV2ThreadProjection,
  OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderAuthService from "../provider/ProviderAuthService.ts";
import { BotContext } from "../amu/bots/BotContext.ts";
import * as Bots from "../amu/bots/BotContext.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ContextHandoffService from "./ContextHandoffService.ts";
import { withInlineContext } from "./ContextHandoffDelivery.ts";
import * as EventSink from "./EventSink.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderTurnStart from "./ProviderTurnStartService.ts";
import * as RunExecutionService from "./RunExecutionService.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";

const isDomainEvent = Schema.is(OrchestrationV2DomainEvent);

it("does not commit running state when inherited background routing cannot be read", async () => {
  const threadId = ThreadId.make("thread_provider_turn_start_projection_failure");
  const runId = RunId.make("run_provider_turn_start_projection_failure");
  const attemptId = RunAttemptId.make("attempt_provider_turn_start_projection_failure");
  const rootNodeId = NodeId.make("node_provider_turn_start_projection_failure");
  const providerThreadId = ProviderThreadId.make(
    "provider_thread_provider_turn_start_projection_failure",
  );
  const providerSessionId = ProviderSessionId.make(
    "provider_session_provider_turn_start_projection_failure",
  );
  const messageId = MessageId.make("message_provider_turn_start_projection_failure");
  const checkpointScopeId = CheckpointScopeId.make(
    "checkpoint_scope_provider_turn_start_projection_failure",
  );
  const projection = {
    thread: {
      id: threadId,
      projectId: ProjectId.make("project_provider_turn_start_projection_failure"),
      branch: "feature/restore",
      worktreePath: "/tmp/missing-provider-turn-start-worktree",
    },
    runs: [
      {
        id: runId,
        status: "starting",
        rootNodeId,
        activeAttemptId: attemptId,
        providerThreadId,
        userMessageId: messageId,
        ordinal: 2,
      },
    ],
    nodes: [{ id: rootNodeId, checkpointScopeId }],
    attempts: [{ id: attemptId }],
    providerThreads: [{ id: providerThreadId, providerSessionId }],
    messages: [{ id: messageId, text: "Continue", attachments: [] }],
    checkpointScopes: [{ id: checkpointScopeId }],
    contextHandoffs: [],
    contextTransfers: [],
    turnItems: [],
  } as unknown as OrchestrationV2ThreadProjection;
  let projectionReadCount = 0;
  const writeIfRunCurrent = vi.fn(() =>
    Effect.succeed({ committed: true, storedEvents: [] } as never),
  );
  const startRootRun = vi.fn(() => Effect.void);
  const pruneWorktrees = vi.fn(() => Effect.void);
  const createWorktree = vi.fn(() => Effect.succeed({} as never));
  const layer = ProviderTurnStart.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ContextHandoffService.ContextHandoffServiceV2)({}),
        Layer.mock(EventSink.EventSinkV2)({ writeIfRunCurrent }),
        IdAllocator.layer,
        Layer.succeed(FileSystem.FileSystem, { exists: () => Effect.succeed(false) } as never),
        Layer.mock(GitWorkflow.GitWorkflowService)({ pruneWorktrees, createWorktree }),
        Layer.mock(ProjectService.ProjectService)({
          getById: () =>
            Effect.succeed(
              Option.some({ workspaceRoot: "/tmp/provider-turn-start-project" } as never),
            ),
        }),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getTurnStartContext: () => {
            projectionReadCount += 1;
            return Effect.succeed({
              ...projection,
              hasConversation: projection.messages.some(
                (m) =>
                  m.role === "user" &&
                  (m.text.trim().toLowerCase() !== "/compact" || m.attachments.length > 0),
              ),
            });
          },
          getRuntimeRecoveryProjection: () => {
            projectionReadCount += 1;
            return Effect.fail(
              new ProjectionStore.ProjectionStoreReadError({
                threadId,
                cause: "simulated inherited-background projection failure",
              }),
            );
          },
        }),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({}),
        Layer.mock(ProviderAuthService.ProviderAuthService)({
          tryHandlePromptCommand: () => Effect.succeed(false),
        }),
        Layer.mock(RunExecutionService.RunExecutionServiceV2)({ startRootRun }),
        Layer.mock(RuntimePolicy.RuntimePolicyV2)({}),
      ),
    ),
  );

  await Effect.gen(function* () {
    const error = yield* (yield* ProviderTurnStart.ProviderTurnStartServiceV2)
      .start({ threadId, runId })
      .pipe(Effect.flip);

    expect(error._tag).toBe("ProviderTurnStartError");
    expect(projectionReadCount).toBe(2);
    expect(pruneWorktrees).toHaveBeenCalledWith({ cwd: "/tmp/provider-turn-start-project" });
    expect(createWorktree).toHaveBeenCalledWith({
      cwd: "/tmp/provider-turn-start-project",
      refName: "feature/restore",
      path: "/tmp/missing-provider-turn-start-worktree",
    });
    expect(writeIfRunCurrent).not.toHaveBeenCalled();
    expect(startRootRun).not.toHaveBeenCalled();
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

function makeLocalCommandHarness(input: {
  readonly text: string;
  readonly conversation?: boolean;
  readonly scheduledTaskId?: string;
  readonly fromBotAsk?: boolean;
  readonly nativeId?: string;
  readonly threadId?: string;
  readonly runtimeMode?: OrchestrationV2ThreadProjection["thread"]["runtimeMode"];
  readonly previousNativeSession?: boolean;
  readonly previousMessages?: ReadonlyArray<string>;
  readonly logoutFailure?: string;
  readonly openFailure?: unknown;
  /** Opens the session, then fails loading its provider thread. */
  readonly ensureThreadFailure?: unknown;
  /**
   * Resumes a thread that has a native ref: resume fails, the fresh-thread
   * fallback succeeds, then reading history for its handoff fails.
   */
  readonly historyReadFailureAfterFallback?: unknown;
  readonly interruptOpen?: boolean;
  readonly interruptRunBeforeOpenFailure?: boolean;
  readonly writeFailure?: unknown;
  /** Loads the thread and starts the run, then fails every later state read. */
  readonly failReadsAfterRunning?: boolean;
  /**
   * A side chat whose context targets this run, an earlier run that failed or was cancelled before
   * the provider, or an earlier run that delivered it. `nativeForkFrom` plans a native fork of the
   * parent: `starts-during-fork` starts a parent turn while the fork runs and fails it, and
   * `fork-fails` fails it with the parent idle. `switchedProvider` puts the earlier run and its
   * context on another provider thread. `parentActivity` gives the parent a finished run and a
   * running one after the fork point; a delivered context already sent its first user message.
   * `failAcceptedRecord` fails the write that records an accepted side chat context.
   */
  readonly sideChat?: {
    readonly contextRun: "current" | "failed" | "cancelled" | "delivered";
    readonly nativeForkFrom?: "idle" | "busy" | "starts-during-fork" | "fork-fails";
    readonly switchedProvider?: boolean;
    readonly parentActivity?: boolean;
    readonly failAcceptedRecord?: boolean;
  };
}) {
  const now = DateTime.makeUnsafe("2026-09-04T12:00:00Z");
  const threadId = ThreadId.make(input.threadId ?? "thread-native-account-command");
  const runId = RunId.make("run-native-account-command");
  const rootNodeId = NodeId.make("root-native-account-command");
  const attemptId = RunAttemptId.make("attempt-native-account-command");
  const providerThreadId = ProviderThreadId.make("new-provider-thread");
  const providerSessionId = ProviderSessionId.make("new-provider-session");
  const oldProviderThreadId = ProviderThreadId.make("existing-native-provider-thread");
  const oldInstanceId = ProviderInstanceId.make("antigravity-personal");
  const newInstanceId = ProviderInstanceId.make("codex-personal");
  const checkpointScopeId = CheckpointScopeId.make("scope-native-account-command");
  const messageId = MessageId.make("message-native-account-command");
  const run: OrchestrationV2ThreadProjection["runs"][number] = {
    id: runId,
    threadId,
    ordinal: 2,
    providerInstanceId: newInstanceId,
    modelSelection: { instanceId: newInstanceId, model: "gpt-5.4" },
    providerThreadId,
    userMessageId: messageId,
    rootNodeId,
    activeAttemptId: attemptId,
    status: "starting",
    requestedAt: now,
    startedAt: null,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  };
  const providerThread: OrchestrationV2ThreadProjection["providerThreads"][number] = {
    id: providerThreadId,
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: newInstanceId,
    providerSessionId,
    appThreadId: threadId,
    ownerNodeId: null,
    nativeThreadRef: null,
    nativeConversationHeadRef: null,
    status: "not_loaded",
    firstRunOrdinal: 2,
    lastRunOrdinal: 2,
    handoffIds: [],
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
  };
  const message: OrchestrationV2ThreadProjection["messages"][number] = {
    id: messageId,
    threadId,
    runId,
    nodeId: rootNodeId,
    role: "user",
    text: input.text,
    attachments: [],
    streaming: false,
    ...(input.fromBotAsk
      ? {
          createdBy: "agent" as const,
          creationSource: "mcp" as const,
          senderThreadId: ThreadId.make("caller"),
        }
      : { createdBy: "user" as const, creationSource: "web" as const }),
    ...(input.scheduledTaskId
      ? { scheduledTaskId: ScheduledTaskId.make(input.scheduledTaskId) }
      : {}),
    createdAt: now,
    updatedAt: now,
  };
  let projection: OrchestrationV2ThreadProjection = {
    thread: {
      id: threadId,
      projectId: ProjectId.make("test-project"),
      activeProviderThreadId: providerThreadId,
      branch: null,
      worktreePath: null,
      runtimeMode: "full-access",
      lineage: input.fromBotAsk
        ? {
            parentThreadId: ThreadId.make("caller"),
            relationshipToParent: "subagent",
            rootThreadId: ThreadId.make("caller"),
          }
        : { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      ...(input.runtimeMode === undefined ? {} : { runtimeMode: input.runtimeMode }),
    } as OrchestrationV2ThreadProjection["thread"],
    runs: [
      ...(input.previousNativeSession
        ? [
            {
              ...run,
              id: RunId.make("previous-native-run"),
              ordinal: 1,
              status: "completed" as const,
              providerInstanceId: oldInstanceId,
              providerThreadId: oldProviderThreadId,
            },
          ]
        : []),
      run,
    ],
    attempts: [
      {
        id: attemptId,
        runId,
        rootNodeId,
        attemptOrdinal: 1,
        providerInstanceId: newInstanceId,
        providerThreadId,
        providerTurnId: null,
        reason: "initial",
        status: "pending",
        startedAt: null,
        completedAt: null,
      },
    ],
    nodes: [
      {
        id: rootNodeId,
        threadId,
        runId,
        parentNodeId: null,
        rootNodeId,
        kind: "root_turn",
        status: "pending",
        countsForRun: true,
        providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId,
        startedAt: null,
        completedAt: null,
      },
    ],
    providerThreads: [
      ...(input.previousNativeSession
        ? [
            {
              ...providerThread,
              id: oldProviderThreadId,
              providerInstanceId: oldInstanceId,
              driver: ProviderDriverKind.make("antigravity"),
              lastRunOrdinal: 1,
              nativeThreadRef: {
                driver: ProviderDriverKind.make("antigravity"),
                nativeId: "existing-session",
                strength: "strong" as const,
              },
            },
          ]
        : []),
      providerThread,
    ],
    messages: [
      ...(input.previousMessages ?? []).map((text, index) => ({
        ...message,
        id: MessageId.make(`previous-message-${index}`),
        text,
      })),
      message,
    ],
    checkpointScopes: [
      {
        id: checkpointScopeId,
        threadId,
        runId,
        nodeId: rootNodeId,
        parentScopeId: null,
        providerThreadId,
        kind: "root_run",
        ordinalWithinParent: 0,
        advancesAppRunCount: true,
        cwd: "/tmp/native-account-command",
        createdAt: now,
      },
    ],
    providerSessions: [],
    providerTurns: [],
    contextHandoffs: [],
    contextTransfers: [],
    turnItems: [],
    visibleTurnItems: [],
    runtimeRequests: [],
    subagents: [],
    plans: [],
    checkpoints: [],
    updatedAt: now,
  };
  const parentThreadId = ThreadId.make("side-chat-parent");
  const parentRunId = RunId.make("side-chat-parent-run");
  const parentProviderThread = {
    ...providerThread,
    id: ProviderThreadId.make("side-chat-parent-provider-thread"),
    appThreadId: parentThreadId,
    nativeThreadRef: {
      driver: providerThread.driver,
      nativeId: "side-chat-parent-native",
      strength: "strong" as const,
    },
  };
  const later = DateTime.makeUnsafe("2026-09-04T12:00:01Z");
  const parentRun = (ordinal: number, status: "completed" | "running") => ({
    ...run,
    id: RunId.make(`side-chat-parent-run-${ordinal}`),
    threadId: parentThreadId,
    ordinal,
    providerThreadId: parentProviderThread.id,
    status,
    completedAt: status === "completed" ? later : null,
  });
  const parentItem = (
    id: string,
    ordinal: number,
    fields: Record<string, unknown>,
  ): OrchestrationV2ThreadProjection["turnItems"][number] =>
    ({
      id: TurnItemId.make(id),
      threadId: parentThreadId,
      runId: RunId.make(`side-chat-parent-run-${ordinal}`),
      nodeId: null,
      providerThreadId: parentProviderThread.id,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: now,
      completedAt: null,
      updatedAt: later,
      ...fields,
    }) as never;
  const parentActivityItems = [
    parentItem("parent-user-2", 2, {
      type: "user_message",
      messageId: MessageId.make("parent-user-2"),
      text: "Refactor the parser",
      attachments: [],
      inputIntent: "message",
      createdBy: "user",
      creationSource: "web",
    }),
    parentItem("parent-assistant-2", 2, {
      type: "assistant_message",
      messageId: MessageId.make("parent-assistant-2"),
      text: "Parser refactored",
      streaming: false,
    }),
    parentItem("parent-command-3", 3, {
      type: "command_execution",
      status: "running",
      input: "vp test run parser",
    }),
    parentItem("parent-assistant-3", 3, {
      type: "assistant_message",
      status: "running",
      messageId: MessageId.make("parent-assistant-3"),
      text: "Fixing the last parser test",
      streaming: true,
    }),
  ];
  let parentRecords = {
    ...projection,
    thread: { ...projection.thread, id: parentThreadId },
    runs: [
      {
        ...run,
        id: parentRunId,
        threadId: parentThreadId,
        ordinal: 1,
        providerThreadId: parentProviderThread.id,
        activeAttemptId: null,
        status: "completed" as const,
        completedAt: now,
      },
      ...(input.sideChat?.nativeForkFrom === "busy"
        ? [
            {
              ...run,
              id: RunId.make("side-chat-parent-busy-run"),
              threadId: parentThreadId,
              ordinal: 2,
              providerThreadId: parentProviderThread.id,
              status: "running" as const,
            },
          ]
        : []),
      ...(input.sideChat?.parentActivity
        ? [parentRun(2, "completed"), parentRun(3, "running")]
        : []),
    ],
    providerThreads: [parentProviderThread],
    attempts: [],
    providerTurns: [],
    turnItems: input.sideChat?.parentActivity ? parentActivityItems : [],
  };
  if (input.sideChat !== undefined) {
    const earlierRunId = RunId.make("side-chat-earlier-run");
    projection = {
      ...projection,
      thread: {
        ...projection.thread,
        lineage: {
          parentThreadId,
          relationshipToParent: "fork",
          rootThreadId: parentThreadId,
          sideChat: true,
        },
      },
      runs:
        input.sideChat.contextRun === "current"
          ? projection.runs
          : [
              {
                ...run,
                id: earlierRunId,
                ordinal: 1,
                userMessageId: MessageId.make("side-chat-earlier-message"),
                activeAttemptId: RunAttemptId.make("side-chat-earlier-attempt"),
                ...(input.sideChat.switchedProvider
                  ? { providerThreadId: oldProviderThreadId }
                  : {}),
                status:
                  input.sideChat.contextRun === "delivered"
                    ? "completed"
                    : input.sideChat.contextRun,
                completedAt: now,
              },
              run,
            ],
      contextTransfers: [
        {
          id: ContextTransferId.make("side-chat-fork"),
          type: "fork",
          sourceThreadId: parentThreadId,
          targetThreadId: threadId,
          sourcePoint: { threadId: parentThreadId, runId: parentRunId },
          basePoint: null,
          sourceProviderInstanceId: newInstanceId,
          targetProviderInstanceId: newInstanceId,
          targetRunId: runId,
          createdBy: "user",
          error: null,
          createdAt: now,
          updatedAt: now,
          consumedAt: null,
          ...(input.sideChat.nativeForkFrom === undefined
            ? {
                status: "resolved_portable" as const,
                resolution: {
                  strategy: "portable_context" as const,
                  contextHandoffId: ContextHandoffId.make("side-chat-context"),
                },
              }
            : { status: "pending" as const, resolution: null }),
        },
      ],
      contextHandoffs: [
        {
          id: ContextHandoffId.make("side-chat-context"),
          transferId: ContextTransferId.make("side-chat-fork"),
          threadId,
          targetRunId: input.sideChat.contextRun === "current" ? runId : earlierRunId,
          fromProviderThreadIds: [],
          toProviderThreadId: input.sideChat.switchedProvider
            ? oldProviderThreadId
            : providerThreadId,
          coveredRunOrdinals: { from: 1, to: 1 },
          strategy: "manual_context",
          status: "ready",
          summaryMessageId: null,
          summaryText: "SIDE_CHAT_CONTEXT",
          createdByProviderInstanceId: null,
          createdAt: now,
          updatedAt: now,
          ...(input.sideChat.contextRun === "delivered"
            ? {
                delivery: {
                  nativeThreadId: "side-chat-native",
                  status: "inline" as const,
                  itemIds: input.sideChat.parentActivity ? [TurnItemId.make("parent-user-2")] : [],
                  itemDigests: input.sideChat.parentActivity
                    ? ContextHandoffService.sideChatItemDigests(
                        parentActivityItems.filter((item) => item.id === "parent-user-2"),
                      )
                    : [],
                },
              }
            : {}),
        },
      ],
    };
  }
  if ("historyReadFailureAfterFallback" in input) {
    const nativeThreadRef = {
      driver: providerThread.driver,
      nativeId: "native-resume-thread",
      strength: "strong" as const,
    };
    projection = {
      ...projection,
      providerThreads: projection.providerThreads.map((candidate) =>
        candidate.id === providerThreadId ? { ...candidate, nativeThreadRef } : candidate,
      ),
    };
  }
  const events: Array<OrchestrationV2DomainEvent> = [];
  const interruptRun = () => {
    projection = {
      ...projection,
      runs: projection.runs.map((candidate) =>
        candidate.id === runId
          ? { ...candidate, status: "interrupted", completedAt: now }
          : candidate,
      ),
    };
  };
  const ensureThread = vi.fn(() =>
    Effect.sync(() => {
      if (input.interruptRunBeforeOpenFailure === true) interruptRun();
    }).pipe(
      Effect.andThen(
        Effect.fail(
          new ProviderAdapter.ProviderAdapterEventStreamError({
            driver: providerThread.driver,
            providerSessionId,
            cause: input.ensureThreadFailure,
          }),
        ),
      ),
    ),
  );
  const resumeFallbackSession = {
    driver: providerThread.driver,
    resumeThread: () =>
      Effect.fail(
        new ProviderAdapter.ProviderAdapterEventStreamError({
          driver: providerThread.driver,
          providerSessionId,
          cause: "native thread is gone",
        }),
      ),
    ensureThread: () => Effect.succeed(providerThread),
  };
  const providerSession = {
    id: providerSessionId,
    driver: providerThread.driver,
    providerInstanceId: newInstanceId,
    status: "ready",
    cwd: "/tmp/native-account-command",
    model: null,
    capabilities: CodexProviderCapabilitiesV2,
    createdAt: now,
    updatedAt: now,
    lastError: null,
  };
  const startTurn = vi.fn((_turn: ProviderAdapter.ProviderAdapterV2TurnInput) => Effect.void);
  const testProviderThread = {
    ...providerThread,
    nativeThreadRef: {
      driver: providerThread.driver,
      nativeId: input.nativeId ?? "side-chat-native",
      strength: "strong" as const,
    },
  };
  const forkFailure = new ProviderAdapter.ProviderAdapterEventStreamError({
    driver: providerThread.driver,
    providerSessionId,
    cause: "thread is busy",
  });
  const forkThread = vi.fn(() =>
    Effect.suspend(() => {
      const nativeForkFrom = input.sideChat?.nativeForkFrom;
      if (nativeForkFrom === "starts-during-fork") {
        parentRecords = {
          ...parentRecords,
          runs: [...parentRecords.runs, parentRun(2, "running")],
        };
      }
      return nativeForkFrom === "starts-during-fork" || nativeForkFrom === "fork-fails"
        ? Effect.fail(forkFailure)
        : Effect.succeed(testProviderThread);
    }),
  );
  const testSession = {
    driver: providerThread.driver,
    providerSession,
    ensureThread: () => Effect.succeed(testProviderThread),
    resumeThread: () => Effect.succeed(testProviderThread),
    forkThread,
    startTurn,
  };
  const open = vi.fn(() =>
    (input.conversation || input.sideChat !== undefined) && !("openFailure" in input)
      ? Effect.succeed(testSession as never)
      : input.interruptOpen === true
        ? Effect.interrupt
        : "historyReadFailureAfterFallback" in input
          ? Effect.succeed(resumeFallbackSession as never)
          : "ensureThreadFailure" in input
            ? Effect.succeed({ driver: providerThread.driver, ensureThread } as never)
            : "openFailure" in input
              ? Effect.sync(() => {
                  if (input.interruptRunBeforeOpenFailure === true) interruptRun();
                }).pipe(
                  Effect.andThen(
                    Effect.fail(
                      new ProviderSessionManager.ProviderSessionOpenError({
                        instanceId: newInstanceId,
                        providerSessionId,
                        cause: input.openFailure,
                      }),
                    ),
                  ),
                )
              : input.failReadsAfterRunning === true
                ? Effect.succeed({
                    driver: providerThread.driver,
                    providerSession: {
                      id: providerSessionId,
                      driver: providerThread.driver,
                      providerInstanceId: newInstanceId,
                      status: "ready",
                      cwd: "/tmp/native-account-command",
                      model: null,
                      capabilities: CodexProviderCapabilitiesV2,
                      createdAt: now,
                      updatedAt: now,
                      lastError: null,
                    },
                    ensureThread: () => Effect.succeed(providerThread),
                  } as never)
                : Effect.die("A local command must not open a native session."),
  );
  const startRootRun = vi.fn<
    (input: RunExecutionService.RunExecutionServiceV2StartRootRunInput) => Effect.Effect<void>
  >((runInput) =>
    input.conversation || input.sideChat !== undefined
      ? runInput.session.startTurn(runInput as never).pipe(Effect.orDie)
      : input.failReadsAfterRunning === true
        ? Effect.void
        : Effect.die("A local command must not start a native turn."),
  );
  const failReadIfRunning = Effect.suspend(() =>
    input.failReadsAfterRunning === true &&
    projection.runs.find((candidate) => candidate.id === runId)?.status === "running"
      ? Effect.fail(
          new ProjectionStore.ProjectionStoreReadError({ threadId, cause: "database unavailable" }),
        )
      : Effect.void,
  );
  const tryHandlePromptCommand = vi.fn(() =>
    input.logoutFailure === undefined
      ? Effect.succeed(!input.conversation)
      : Effect.fail(
          new ProviderSetupError({
            instanceId: oldInstanceId,
            operation: "logout",
            detail: input.logoutFailure,
          }),
        ),
  );
  const writeIfRunCurrent = vi.fn(({ events: incoming, activeAttemptId, expectedStatus }) =>
    "writeFailure" in input
      ? Effect.fail(
          new EventSink.EventSinkWriteError({
            eventCount: incoming.length,
            cause: input.writeFailure,
          }),
        )
      : Effect.sync(() => {
          const current = projection.runs.find((candidate) => candidate.id === runId);
          const committed =
            current !== undefined &&
            current.activeAttemptId === activeAttemptId &&
            current.status === expectedStatus;
          if (committed) {
            for (const event of incoming) {
              expect(isDomainEvent(event)).toBe(true);
              events.push(event);
              projection = ProjectionStore.applyToProjection(projection, event);
            }
          }
          return { committed, storedEvents: [] };
        }),
  );
  const layer = ProviderTurnStart.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ContextHandoffService.ContextHandoffServiceV2)({
          prepareProviderHandoff: (handoff) =>
            input.sideChat?.nativeForkFrom === undefined
              ? Effect.die("history read must fail first")
              : Effect.succeed({
                  ...handoff,
                  id: ContextHandoffId.make("side-chat-fork-context"),
                  createdByProviderInstanceId: handoff.toProviderInstanceId,
                  status: "ready",
                  summaryMessageId: null,
                  summaryText: "PARENT_HISTORY",
                  updatedAt: handoff.createdAt,
                }),
        }),
        Layer.mock(EventSink.EventSinkV2)({
          writeIfRunCurrent,
          write: ({ events: incoming }) =>
            input.sideChat?.failAcceptedRecord === true &&
            incoming.some(
              (event) =>
                event.type === "context-handoff.updated" &&
                event.payload.strategy === "manual_context" &&
                event.payload.delivery?.status === "inline",
            )
              ? Effect.fail(
                  new EventSink.EventSinkWriteError({
                    eventCount: incoming.length,
                    cause: "database unavailable",
                  }),
                )
              : Effect.sync(() => {
                  for (const event of incoming) {
                    events.push(event);
                    projection = ProjectionStore.applyToProjection(projection, event);
                  }
                  return [];
                }),
        }),
        IdAllocator.layer,
        FileSystem.layerNoop({}),
        Layer.mock(GitWorkflow.GitWorkflowService)({}),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getTurnStartContext: () =>
            Effect.succeed({
              ...projection,
              hasConversation: projection.messages.some(
                (m) =>
                  m.role === "user" &&
                  (m.text.trim().toLowerCase() !== "/compact" || m.attachments.length > 0),
              ),
            }),
          getRuntimeRecoveryProjection: () =>
            Effect.as(failReadIfRunning, {
              ...projection,
              hasConversation: projection.messages.some(
                (m) =>
                  m.role === "user" &&
                  (m.text.trim().toLowerCase() !== "/compact" || m.attachments.length > 0),
              ),
            }),
          getThreadRecords: ((
            id: ThreadId,
            _fields: unknown,
            filter?: { readonly turnItemRunIds?: ReadonlyArray<RunId | null> },
          ) =>
            Effect.sync(() =>
              id === parentThreadId
                ? {
                    ...parentRecords,
                    turnItems: parentRecords.turnItems.filter(
                      (item) =>
                        filter?.turnItemRunIds === undefined ||
                        filter.turnItemRunIds.includes(item.runId),
                    ),
                  }
                : projection,
            )) as unknown as ProjectionStore.ProjectionStoreV2Shape["getThreadRecords"],
          getHandoffItems: (id, runIds) =>
            Effect.sync(() =>
              (id === parentThreadId ? parentRecords : projection).turnItems.filter(
                (item) => runIds === undefined || runIds.includes(item.runId),
              ),
            ),
          getTurnStartHistory: () =>
            input.sideChat !== undefined
              ? Effect.succeed([])
              : Effect.fail(
                  new ProjectionStore.ProjectionStoreReadError({
                    threadId,
                    cause: input.historyReadFailureAfterFallback,
                  }),
                ),
        }),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({ open }),
        Layer.mock(ProviderAuthService.ProviderAuthService)({ tryHandlePromptCommand }),
        Layer.mock(RunExecutionService.RunExecutionServiceV2)({ startRootRun }),
        Layer.mock(RuntimePolicy.RuntimePolicyV2)({
          resolve: ({ thread }) => Effect.succeed({ runtimeMode: thread.runtimeMode } as never),
        }),
      ),
    ),
  );
  return {
    open,
    writeIfRunCurrent,
    startRootRun,
    startTurn,
    forkThread,
    tryHandlePromptCommand,
    events,
    runId,
    parentRuns: () => parentRecords.runs,
    oldInstanceId,
    newInstanceId,
    attemptId,
    projection: () => projection,
    start: Effect.gen(function* () {
      yield* (yield* ProviderTurnStart.ProviderTurnStartServiceV2).start({ threadId, runId });
    }).pipe(Effect.provide(layer)),
    startWithRetry: Effect.gen(function* () {
      yield* (yield* ProviderTurnStart.ProviderTurnStartServiceV2).start({
        threadId,
        runId,
        willRetry: true,
      });
    }).pipe(Effect.provide(layer)),
  };
}

effectIt.effect("terminalizes a starting run when its provider session cannot open", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({
      text: "Continue",
      openFailure: new Error("DESCRIPTION is not valid ACP JSON"),
    });

    yield* harness.start;

    expect(harness.open).toHaveBeenCalledOnce();
    expect(harness.startRootRun).not.toHaveBeenCalled();
    expect(harness.writeIfRunCurrent).toHaveBeenCalledWith(
      expect.objectContaining({
        activeAttemptId: harness.attemptId,
        expectedStatus: "starting",
      }),
    );
    const projection = harness.projection();
    expect(projection.runs.at(-1)).toMatchObject({ status: "failed", startedAt: null });
    expect(projection.attempts[0]).toMatchObject({ status: "failed", startedAt: null });
    expect(projection.nodes[0]).toMatchObject({ status: "failed", startedAt: null });
    expect(projection.turnItems).toMatchObject([
      {
        type: "error",
        status: "failed",
        failure: {
          class: "provider_error",
          message: "DESCRIPTION is not valid ACP JSON",
        },
      },
    ]);
  }),
);

effectIt.effect("leaves the run starting when a session-open failure will be retried", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({
      text: "Continue",
      openFailure: new Error("provider session rejected"),
    });

    const error = yield* harness.startWithRetry.pipe(Effect.flip);

    expect(error._tag).toBe("ProviderTurnStartError");
    expect(harness.writeIfRunCurrent).not.toHaveBeenCalled();
    expect(harness.projection().runs.at(-1)?.status).toBe("starting");
  }),
);

effectIt.effect("keeps a session-open failure retryable when terminal persistence fails", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({
      text: "Continue",
      openFailure: new Error("provider session rejected"),
      writeFailure: new Error("database unavailable"),
    });

    const error = yield* harness.start.pipe(Effect.flip);

    expect(error._tag).toBe("ProviderTurnStartError");
    expect(harness.writeIfRunCurrent).toHaveBeenCalledOnce();
    expect(harness.startRootRun).not.toHaveBeenCalled();
    expect(harness.projection().runs.at(-1)?.status).toBe("starting");
    expect(harness.events).toEqual([]);
  }),
);

effectIt.effect("does not terminalize a provider-session open interruption", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({ text: "Continue", interruptOpen: true });

    const exit = yield* Effect.exit(harness.start);

    expect(exit._tag).toBe("Failure");
    if (exit._tag === "Failure") {
      expect(Cause.hasInterruptsOnly(exit.cause)).toBe(true);
    }
    expect(harness.writeIfRunCurrent).not.toHaveBeenCalled();
    expect(harness.startRootRun).not.toHaveBeenCalled();
    expect(harness.projection().runs.at(-1)?.status).toBe("starting");
    expect(harness.events).toEqual([]);
  }),
);

effectIt.effect("does not overwrite a run interrupted while its provider session opens", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({
      text: "Continue",
      openFailure: new Error("provider session rejected"),
      interruptRunBeforeOpenFailure: true,
    });

    yield* harness.start;

    expect(harness.writeIfRunCurrent).toHaveBeenCalledOnce();
    expect(harness.startRootRun).not.toHaveBeenCalled();
    const projection = harness.projection();
    expect(projection.runs.at(-1)?.status).toBe("interrupted");
    expect(projection.attempts[0]?.status).toBe("pending");
    expect(projection.nodes[0]?.status).toBe("pending");
    expect(projection.turnItems).toEqual([]);
    expect(harness.events).toEqual([]);
  }),
);

effectIt.effect("fails a starting run when its last start attempt cannot load the thread", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({
      text: "Continue",
      ensureThreadFailure: new Error("Pi RPC read failed: pi process exited with code 1."),
    });

    yield* harness.start;

    expect(harness.startRootRun).not.toHaveBeenCalled();
    const projection = harness.projection();
    expect(projection.runs.at(-1)).toMatchObject({ status: "failed", startedAt: null });
    expect(projection.attempts[0]).toMatchObject({ status: "failed", startedAt: null });
    expect(projection.nodes[0]).toMatchObject({ status: "failed", startedAt: null });
    expect(projection.turnItems).toMatchObject([
      {
        type: "error",
        title: "Provider turn failed to start",
        failure: {
          class: "provider_error",
          message: "Pi RPC read failed: pi process exited with code 1.",
        },
      },
    ]);
  }),
);

effectIt.effect("leaves the run starting when a thread-load failure will be retried", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({
      text: "Continue",
      ensureThreadFailure: new Error("pi process exited with code 1"),
    });

    const error = yield* harness.startWithRetry.pipe(Effect.flip);

    expect(error._tag).toBe("ProviderTurnStartError");
    expect(harness.writeIfRunCurrent).not.toHaveBeenCalled();
    expect(harness.projection().runs.at(-1)?.status).toBe("starting");
  }),
);

effectIt.effect("keeps a thread-load failure retryable when terminal persistence fails", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({
      text: "Continue",
      ensureThreadFailure: new Error("pi process exited with code 1"),
      writeFailure: new Error("database unavailable"),
    });

    const error = yield* harness.start.pipe(Effect.flip);

    expect(error._tag).toBe("ProviderTurnStartError");
    expect(harness.projection().runs.at(-1)?.status).toBe("starting");
    expect(harness.events).toEqual([]);
  }),
);

effectIt.effect(
  "keeps a store failure after the provider loaded the thread typed and retryable",
  () =>
    Effect.gen(function* () {
      const harness = makeLocalCommandHarness({
        text: "Continue",
        historyReadFailureAfterFallback: new Error("database unavailable"),
      });

      const error = yield* harness.start.pipe(Effect.flip);

      // The provider succeeded; the failing stage is the projection read, so
      // the run is not failed as a provider error on the last attempt.
      expect(error._tag).toBe("ProviderTurnStartError");
      expect((error.cause as { _tag?: string } | undefined)?._tag).toBe("ProjectionStoreReadError");
      expect(harness.writeIfRunCurrent).not.toHaveBeenCalled();
      expect(harness.projection().runs.at(-1)?.status).toBe("starting");
      expect(harness.events).toEqual([]);
    }),
);

effectIt.effect("does not mistake a failed state read for a superseded run", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({ text: "Continue", failReadsAfterRunning: true });

    yield* harness.start;

    expect(harness.projection().runs.at(-1)?.status).toBe("running");
    const controls = harness.startRootRun.mock.calls[0]?.[0];
    expect(controls).toBeDefined();
    if (controls === undefined) return;
    // "false" would skip the provider turn or the terminal write and leave the
    // run active. A read failure must reach the caller instead.
    const startCheck = yield* Effect.flip(controls.shouldStartProviderTurn!());
    const finalizeCheck = yield* Effect.flip(controls.shouldFinalizeRun!());
    expect(startCheck._tag).toBe("ProjectionStoreReadError");
    expect(finalizeCheck._tag).toBe("ProjectionStoreReadError");
  }),
);

effectIt.effect("does not overwrite a run interrupted while its thread loads", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({
      text: "Continue",
      ensureThreadFailure: new Error("pi process exited with code 1"),
      interruptRunBeforeOpenFailure: true,
    });

    yield* harness.start;

    expect(harness.projection().runs.at(-1)?.status).toBe("interrupted");
    expect(harness.projection().turnItems).toEqual([]);
    expect(harness.events).toEqual([]);
  }),
);

effectIt.effect(
  "signs out the existing native provider before opening the newly selected provider",
  () =>
    Effect.gen(function* () {
      const harness = makeLocalCommandHarness({ text: "/logout", previousNativeSession: true });

      yield* harness.start;
      yield* harness.start;

      expect(harness.tryHandlePromptCommand).toHaveBeenCalledExactlyOnceWith({
        instanceId: harness.oldInstanceId,
        text: "/logout",
        hasAttachments: false,
      });
      expect(harness.open).not.toHaveBeenCalled();
      expect(harness.startRootRun).not.toHaveBeenCalled();
      const projection = harness.projection();
      expect(projection.runs.at(-1)?.status).toBe("completed");
      expect(projection.attempts[0]?.status).toBe("completed");
      expect(projection.nodes[0]?.status).toBe("completed");
      expect(projection.turnItems).toMatchObject([
        {
          type: "command_execution",
          title: "Provider signed out",
          output: "Provider signed out",
          status: "completed",
        },
      ]);
      expect(projection.providerTurns).toEqual([]);
      expect(projection.checkpoints).toEqual([]);
    }),
);

effectIt.effect("persists a failed sign-out without starting a provider turn", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({
      text: "/logout",
      logoutFailure: "Could not stop all sessions for this provider. Try again.",
    });

    yield* harness.start;

    expect(harness.open).not.toHaveBeenCalled();
    expect(harness.startRootRun).not.toHaveBeenCalled();
    expect(harness.projection().runs.at(-1)?.status).toBe("failed");
    expect(harness.projection().turnItems).toMatchObject([
      {
        type: "error",
        title: "Provider sign-out failed",
        failure: {
          class: "permission_error",
          message: "Could not stop all sessions for this provider. Try again.",
        },
      },
    ]);
  }),
);

for (const previousMessages of [[], ["/compact", " /COMPACT "]]) {
  effectIt.effect(
    `rejects compaction without conversation context after ${previousMessages.length} prior compactions`,
    () =>
      Effect.gen(function* () {
        const harness = makeLocalCommandHarness({ text: "/compact", previousMessages });

        yield* harness.start;

        expect(harness.open).not.toHaveBeenCalled();
        expect(harness.tryHandlePromptCommand).not.toHaveBeenCalled();
        expect(harness.startRootRun).not.toHaveBeenCalled();
        expect(harness.projection().runs.at(-1)?.status).toBe("failed");
        expect(harness.projection().turnItems).toMatchObject([
          {
            type: "error",
            failure: {
              class: "validation_error",
              message: "Start a conversation before compacting this thread.",
            },
          },
        ]);
      }),
  );
}

const firstSideChatContext = ContextHandoffService.makeSideChatContext({
  parentThreadId: ThreadId.make("side-chat-parent"),
  digest: [],
});

effectIt.effect.each([
  { contextRun: "current", context: firstSideChatContext },
  { contextRun: "failed", context: firstSideChatContext },
  { contextRun: "cancelled", context: firstSideChatContext },
  { contextRun: "failed", switchedProvider: true, context: firstSideChatContext },
  // Amu: a later question gets only new parent activity, here none.
  { contextRun: "delivered", context: "" },
] as const)(
  "sends side chat context inline once, for the first turn that reaches the provider: %j",
  ({ context, ...sideChat }) =>
    Effect.gen(function* () {
      const harness = makeLocalCommandHarness({
        text: "What is the main thread doing?",
        sideChat,
      });

      yield* harness.start;

      // Side chats keep the parent's permission mode (upstream 725cfc9c3d).
      expect(harness.open).toHaveBeenCalledWith(
        expect.objectContaining({
          runtimePolicy: expect.objectContaining({ runtimeMode: "full-access" }),
        }),
      );
      expect(harness.startTurn.mock.calls.map(([turn]) => turn.message.text)).toEqual([
        withInlineContext(context, "What is the main thread doing?"),
      ]);
      expect(harness.projection().contextHandoffs).toMatchObject([
        {
          id: "side-chat-context",
          toProviderThreadId: "new-provider-thread",
          delivery: { nativeThreadId: "side-chat-native", status: "inline" },
        },
      ]);
    }),
);

effectIt.effect.each([
  { nativeForkFrom: "idle", forks: 1, transferStatus: "consumed", handoffIds: [] },
  {
    nativeForkFrom: "busy",
    forks: 0,
    transferStatus: "resolved_portable",
    handoffIds: ["side-chat-fork-context"],
  },
  // The parent starts a turn between the busy check and the fork, so the provider refuses it.
  {
    nativeForkFrom: "starts-during-fork",
    forks: 1,
    transferStatus: "resolved_portable",
    handoffIds: ["side-chat-fork-context"],
  },
] as const)(
  "runs a planned native side chat fork when the parent is $nativeForkFrom",
  ({ nativeForkFrom, forks, transferStatus, handoffIds }) =>
    Effect.gen(function* () {
      const harness = makeLocalCommandHarness({
        text: "What is the main thread doing?",
        sideChat: { contextRun: "current", nativeForkFrom },
      });

      yield* harness.start;

      expect(harness.forkThread).toHaveBeenCalledTimes(forks);
      expect(harness.projection().contextTransfers).toMatchObject([
        { id: "side-chat-fork", status: transferStatus },
      ]);
      expect(harness.startTurn.mock.calls[0]?.[0].message.text.includes("PARENT_HISTORY")).toBe(
        transferStatus === "resolved_portable",
      );
      expect(harness.projection().providerThreads[0]?.handoffIds).toEqual(handoffIds);
      // The parent's own run is never touched.
      expect(harness.parentRuns().map((parentRun) => parentRun.status)).toEqual(
        nativeForkFrom === "idle" ? ["completed"] : ["completed", "running"],
      );
    }),
);

effectIt.effect.each(["approval-required", "auto-accept-edits", "full-access"] as const)(
  "opens a side chat with its own restricted runtime mode: %s",
  (runtimeMode) =>
    Effect.gen(function* () {
      const harness = makeLocalCommandHarness({
        text: "What is the main thread doing?",
        runtimeMode,
        sideChat: { contextRun: "current" },
      });

      yield* harness.start;

      // Side chats copy the parent's mode at creation; the provider gets that mode, not a wider one.
      expect(harness.open).toHaveBeenCalledWith(
        expect.objectContaining({ runtimePolicy: expect.objectContaining({ runtimeMode }) }),
      );
      expect(harness.startRootRun).toHaveBeenCalledWith(
        expect.objectContaining({ runtimePolicy: expect.objectContaining({ runtimeMode }) }),
      );
    }),
);

effectIt.effect("does not retry a side chat whose provider sign-in expired", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({
      text: "What is the main thread doing?",
      sideChat: { contextRun: "current" },
      openFailure: new Error("Sign in to Codex in Settings before you continue."),
    });

    // The effect worker would retry a failure; a lost sign-in fails the run now instead.
    yield* harness.startWithRetry;

    expect(harness.open).toHaveBeenCalledOnce();
    expect(harness.startTurn).not.toHaveBeenCalled();
    expect(harness.projection().runs.at(-1)?.status).toBe("failed");
    expect(harness.projection().turnItems).toMatchObject([
      { type: "error", failure: { message: "Sign in to Codex in Settings before you continue." } },
    ]);
  }),
);

effectIt.effect("fails the side chat turn when a native fork fails with the parent idle", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({
      text: "What is the main thread doing?",
      sideChat: { contextRun: "current", nativeForkFrom: "fork-fails" },
    });

    yield* harness.start;

    expect(harness.forkThread).toHaveBeenCalledOnce();
    expect(harness.startTurn).not.toHaveBeenCalled();
    expect(harness.projection().runs.at(-1)?.status).toBe("failed");
    expect(harness.projection().contextTransfers).toMatchObject([
      { id: "side-chat-fork", status: "pending" },
    ]);
  }),
);

effectIt.effect(
  "sends a later side chat question only the parent activity since the previous one",
  () =>
    Effect.gen(function* () {
      const harness = makeLocalCommandHarness({
        text: "How is it going?",
        sideChat: { contextRun: "delivered", parentActivity: true },
      });
      const statusesAtSend: Array<string | undefined> = [];
      harness.startTurn.mockImplementation(() =>
        Effect.sync(() => {
          statusesAtSend.push(
            harness
              .projection()
              .contextHandoffs.find((handoff) => handoff.targetRunId === harness.runId)?.delivery
              ?.status,
          );
        }),
      );

      yield* harness.start;

      const text = harness.startTurn.mock.calls[0]![0].message.text;
      expect(text).toContain(
        "Main thread activity not yet shown in this side chat (the main thread is still running):",
      );
      expect(text).not.toContain("You are in a side chat");
      expect(text).not.toContain("Refactor the parser");
      expect(text).toContain("- Assistant: Parser refactored");
      expect(text).toContain("- Command (in progress): vp test run parser");
      expect(text).toContain("- Assistant (in progress): Fixing the last parser test");
      expect(text.endsWith("User message:\nHow is it going?")).toBe(true);
      // Recorded as pending before the send and confirmed after it.
      expect(statusesAtSend).toEqual(["pending"]);
      const record = harness
        .projection()
        .contextHandoffs.find((handoff) => handoff.targetRunId === harness.runId);
      expect(record).toMatchObject({
        strategy: "manual_context",
        transferId: "side-chat-fork",
        toProviderThreadId: "new-provider-thread",
        coveredRunOrdinals: { from: 2, to: 3 },
        delivery: {
          nativeThreadId: "side-chat-native",
          status: "inline",
          // Unfinished items are listed with what was shown of them, so only a change resends.
          itemIds: ["parent-assistant-2", "parent-command-3", "parent-assistant-3"],
        },
      });
      expect(record?.delivery?.itemDigests?.map((entry) => entry.itemId)).toEqual(
        record?.delivery?.itemIds,
      );
    }),
);

effectIt.effect("keeps a side chat context pending when recording its acceptance fails", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({
      text: "How is it going?",
      sideChat: { contextRun: "delivered", parentActivity: true, failAcceptedRecord: true },
    });

    yield* harness.start;

    expect(harness.startTurn).toHaveBeenCalledOnce();
    // A pending record counts as sent, so the next question does not repeat its activity.
    expect(
      harness.projection().contextHandoffs.find((handoff) => handoff.targetRunId === harness.runId)
        ?.delivery,
    ).toMatchObject({
      status: "pending",
      itemIds: ["parent-assistant-2", "parent-command-3", "parent-assistant-3"],
    });
  }),
);

effectIt.effect("delivers the Bot profile on an ordinary turn without any handoff", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({ text: "名前を教えて", conversation: true });
    yield* harness.start.pipe(
      Effect.provideService(
        BotContext,
        BotContext.of({
          forTurn: () =>
            Effect.succeed({ text: "役割 タロウ\n記憶 青りんご", accepted: Effect.void }),
        }),
      ),
    );
    expect(harness.startTurn).toHaveBeenCalledOnce();
    const text = harness.startTurn.mock.calls[0]![0].message.text;
    expect(text).toContain("役割 タロウ");
    expect(text).toContain("記憶 青りんご");
    expect(text).toContain("名前を教えて");
    expect(harness.projection().messages.map((message) => message.text)).toEqual(["名前を教えて"]);
  }),
);

effectIt.effect(
  "delivers the latest Bot profile with a side chat without saving it to the transcript",
  () =>
    Effect.gen(function* () {
      const harness = makeLocalCommandHarness({
        text: "依頼本文",
        sideChat: { contextRun: "current" },
      });
      yield* harness.start.pipe(
        Effect.provideService(
          BotContext,
          BotContext.of({
            forTurn: () => Effect.succeed({ text: "今回の役割と記憶", accepted: Effect.void }),
          }),
        ),
      );
      const text = harness.startTurn.mock.calls[0]?.[0].message.text;
      expect(text).toContain("今回の役割と記憶");
      expect(text).toContain("依頼本文");
      expect(
        harness.projection().messages.some((message) => message.text.includes("今回の役割と記憶")),
      ).toBe(false);
    }),
);

const botTurnLayer = Bots.layer.pipe(
  Layer.provideMerge(Sqlite.layerMemory),
  Layer.provideMerge(NodeServices.layer),
);

effectIt.effect(
  "refreshes Bot instructions after edits, replacement and compaction without stacking them on ordinary turns",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      yield* fs.writeFileString(root + "/AGENTS.md", "既存の設定");
      yield* fs.writeFileString(root + "/SOUL.md", "名前はタロウ");
      yield* fs.writeFileString(root + "/MEMORY.md", "記憶は青りんご");
      yield* sql`INSERT INTO projection_projects (project_id,title,workspace_root,scripts_json,created_at,updated_at)
      VALUES ('test-project','既存',${root},'[]','2026-12-26','2026-12-26')`;
      const ask = (text: string, nativeId = "home", threadId = "home-chat") =>
        Effect.gen(function* () {
          const harness = makeLocalCommandHarness({ conversation: true, text, nativeId, threadId });
          yield* harness.start;
          return harness.startTurn.mock.calls[0]![0].message.text;
        });
      expect(yield* ask("普通の会話")).toBe("普通の会話");
      yield* sql`INSERT INTO amu_bots (project_id,create_request_id,runtime_mode,created_at)
      VALUES ('test-project','request','approval-required','2026-12-26')`;
      expect(yield* ask("/goal status")).toBe("/goal status");
      const command = makeLocalCommandHarness({
        text: "/goal pause",
        conversation: true,
        sideChat: { contextRun: "current" },
      });
      yield* command.start;
      expect(command.startTurn.mock.calls[0]![0].message.text).toBe("/goal pause");
      const first = yield* ask("名前は？");
      expect(first).toContain("名前はタロウ");
      expect(first).toContain("記憶は青りんご");
      expect(yield* ask("もう一度")).toBe("もう一度");
      yield* fs.writeFileString(root + "/MEMORY.md", "記憶は赤りんご");
      expect(yield* ask("思い出して")).toContain("記憶は赤りんご");
      expect(yield* ask("続き")).toBe("続き");
      expect(yield* ask("別の接続", "fresh")).toContain("名前はタロウ");
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items
     (turn_item_id,thread_id,provider_thread_id,ordinal,type,status,updated_at,payload_json)
     VALUES ('compact','home-chat','new-provider-thread',10,'compaction','completed','2026-12-26','{}')`;
      expect(yield* ask("圧縮後", "fresh")).toContain("記憶は赤りんご");
      expect(yield* ask("その続き", "fresh")).toBe("その続き");
      yield* fs.writeFileString(root + "/SOUL.md", "役割を変更しました");
      yield* fs.writeFileString(root + "/MEMORY.md", "古い記憶".repeat(100_000) + "新しい記憶");
      const updated = yield* ask("提案から頼んだ仕事", "fresh");
      expect(updated).toContain("役割を変更しました");
      expect(updated).toContain("前の記憶を省略");
      expect(updated).toContain("新しい記憶");
      expect(updated.length).toBeLessThan(10_000);
      yield* fs.rename(root + "/MEMORY.md", root + "/backup");
      const partial = yield* ask("そのまま会話", "fresh");
      expect(partial).toContain("役割を変更しました");
      expect(partial).toContain("MEMORY.md が見つかりません");
      expect(partial).not.toContain("権限");
      expect(yield* fs.readFileString(root + "/AGENTS.md")).toBe("既存の設定");
    }).pipe(Effect.provide(botTurnLayer)),
);

effectIt.effect(
  "delivers the profile to home, bot_ask children and scheduled runs, adding proposal titles only on patrols",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      yield* fs.writeFileString(root + "/SOUL.md", "見回り係");
      yield* fs.writeFileString(root + "/MEMORY.md", "要確認");
      yield* sql`INSERT INTO projection_projects (project_id,title,workspace_root,scripts_json,created_at,updated_at)
      VALUES ('test-project','見回り',${root},'[]','2026-12-26','2026-12-26')`;
      yield* sql`INSERT INTO amu_bots (project_id,create_request_id,runtime_mode,created_at)
      VALUES ('test-project','request','approval-required','2026-12-26')`;
      yield* sql`CREATE TABLE amu_bot_suggestions(project_id TEXT, title TEXT, status TEXT, created_at TEXT, dismissed_at TEXT)`;
      yield* sql`INSERT INTO amu_bot_suggestions VALUES ('test-project','古い提案','open','2026-12-26',NULL),
      ('test-project','見送った提案','dismissed','2026-12-26','2099-12-26')`;
      for (const source of [
        { threadId: "home" },
        { threadId: "child", fromBotAsk: true },
        { threadId: "scheduled", scheduledTaskId: "daily" },
        { threadId: "amu-look-around:run:1:manual", scheduledTaskId: "amu-look-around:run" },
      ]) {
        const harness = makeLocalCommandHarness({
          conversation: true,
          text: "資料確認",
          ...source,
          nativeId: source.threadId,
        });
        yield* harness.start;
        const body = harness.startTurn.mock.calls[0]![0].message.text;
        expect(body).toContain("見回り係");
        expect(body).toContain("要確認");
        expect(body.includes("古い提案")).toBe(source.threadId === "amu-look-around:run:1:manual");
        expect(body.includes("見送った提案")).toBe(
          source.threadId === "amu-look-around:run:1:manual",
        );
      }
    }).pipe(Effect.provide(botTurnLayer)),
);
