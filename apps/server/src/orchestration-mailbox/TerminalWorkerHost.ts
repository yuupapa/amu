/**
 * Runs a worker's CLI inside an Amu terminal (Settings → Orchestration →
 * "In a terminal") behind the ordinary provider session interface, so the
 * orchestrator drives a terminal worker exactly like an app-run one: a run
 * starts a turn, the turn ends when the CLI goes idle, and the task settles
 * from the run as usual.
 *
 * - The first turn writes the launch files and types one shell line that
 *   `exec`s the CLI with its first prompt read from a file.
 * - Later turns (mailbox wakes, follow-ups) paste the message into the CLI and
 *   press Enter, but only after nobody has typed into that terminal for a
 *   moment, so a person working in it is never interrupted mid-line.
 * - Claude Code and Codex report idle through their hook (`t3 orch hook`),
 *   which calls the worker_idle tool. Other CLIs are idle after their output
 *   has been quiet for a while.
 * - When the CLI quits, the terminal ends (the shell was replaced by `exec`),
 *   the open turn completes, and the next turn starts the CLI again.
 */
import type {
  ModelSelection,
  OrchestrationV2ProviderCapabilities,
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  TerminalEvent,
  ThreadId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { resolveSelfInvocation, selfInvocationArgs } from "@t3tools/shared/nodeRuntime";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { TerminalManager } from "../terminal/Manager.ts";
import {
  TERMINAL_ENTER_DELAY_MS,
  TERMINAL_TYPING_GUARD_MS,
  buildTerminalWorkerLaunch,
  squashTerminalText,
  terminalWakeDelay,
  TRUST_PROMPT_KEYS,
  trustPromptStep,
  type TerminalWorkerCli,
} from "./terminalWorkerLaunch.ts";

/** The terminal id a worker's CLI runs in, inside the worker thread's terminal drawer. */
export const WORKER_TERMINAL_ID = "worker";
/** Output quiet this long ends the turn of a CLI that has no idle hook. */
export const OUTPUT_QUIET_IDLE_MS = 15_000;
const BRACKETED_PASTE_START = "\u001b[200~";
const BRACKETED_PASTE_END = "\u001b[201~";
const ESCAPE = "\u001b";
const MAX_WRITE = 60_000;
/** How much squashed output Amu keeps while it looks for a folder-trust prompt. */
const TRUST_WATCH_TAIL = 4_000;
/** Pause before each key that answers a folder-trust prompt, so its screen settles. */
export const TRUST_KEY_DELAY_MS = 500;
/** Keys Amu presses at most on one folder-trust prompt before leaving it to a person. */
const TRUST_MAX_KEYS = 8;

type TurnEnd =
  | { readonly kind: "idle" }
  | { readonly kind: "interrupted" }
  /** The CLI or its terminal ended; `failure` is set when it ended abnormally. */
  | { readonly kind: "exited"; readonly failure: string | null };

export interface TerminalWorkerRuntimeInput {
  readonly threadId: ThreadId;
  readonly providerSessionId: ProviderSessionId;
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly capabilities: OrchestrationV2ProviderCapabilities;
  readonly modelSelection: ModelSelection;
  readonly cli: { readonly cli: TerminalWorkerCli; readonly otherBinary?: string };
  readonly cwd: string;
  readonly mcp: { readonly endpoint: string; readonly authorizationHeader: string };
  /** Whether the worker's current task already has its worker_done report. */
  readonly hasReported: Effect.Effect<boolean>;
  /** Whether Settings asks to close a worker's terminal once it reported and went idle. */
  readonly closeWhenFinished: Effect.Effect<boolean>;
}

interface ActiveTurn {
  providerTurn: OrchestrationV2ProviderTurn;
  readonly runOrdinal: number;
  readonly end: Deferred.Deferred<TurnEnd>;
  /** The message this turn handed the CLI, to tell its idle signal from a late one. */
  readonly text: string;
  readonly hasReported: Effect.Effect<boolean>;
  /** Asks the CLI once to report; set after Amu typed that reminder. */
  reminded: boolean;
  /** Types the report reminder into the CLI, forked so the idle hook returns at once. */
  readonly remind: Effect.Effect<void>;
  /** Output seen since Amu last typed, for the output-quiet fallback. */
  outputSinceTyping: boolean;
}

interface WorkerTerminal {
  readonly threadId: string;
  launched: boolean;
  /** A CLI ran here before, so a relaunch can continue its conversation. */
  everLaunched: boolean;
  lastHumanInputAt: number | null;
  /** A person typed a line into the CLI and has not sent or cleared it yet. */
  humanDraft: boolean;
  lastOutputAt: number | null;
  active: ActiveTurn | undefined;
  /** Set from launch until the CLI's folder-trust prompt is answered or the CLI ends. */
  trustWatch:
    | {
        readonly cli: TerminalWorkerCli;
        /** Squashed output since Amu last pressed a key. */
        tail: string;
        /** A key is about to be pressed; output only accumulates meanwhile. */
        pending: boolean;
        keys: number;
        readonly scope: Scope.Scope;
      }
    | undefined;
}

export class TerminalWorkerHost extends Context.Service<
  TerminalWorkerHost,
  {
    /** A provider session runtime whose turns run in the thread's worker terminal. */
    readonly makeRuntime: (
      input: TerminalWorkerRuntimeInput,
    ) => Effect.Effect<ProviderAdapter.ProviderAdapterV2SessionRuntime, never, Scope.Scope>;
    /**
     * The CLI's idle hook fired: end the thread's open turn. `inputText` is
     * what the CLI says that turn answered, when its hook reports it; a signal
     * for an older turn is ignored. False when no matching turn was open.
     */
    readonly signalIdle: (threadId: string, inputText?: string) => Effect.Effect<boolean>;
    /** A person typed into a terminal; Amu holds its own typing back meanwhile. */
    readonly noteHumanInput: (
      threadId: string,
      terminalId: string,
      data: string,
    ) => Effect.Effect<void>;
  }
>()("t3/orchestration-mailbox/TerminalWorkerHost") {}

/** Typed when a worker goes idle before its worker_done report. */
export const REPORT_REMINDER =
  "Amu: worker_done の報告がまだです。作業が終わっていれば worker_done で報告してください。人の返事を待っている場合は、そのまま待ってください。";

/**
 * Message text as it may be pasted: mail comes from other agents, so control
 * characters (an early paste end, escape sequences, a carriage return that
 * submits) must not reach the PTY. Newlines and tabs stay.
 */
export function pasteSafe(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
}

const normalize = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * Whether an idle hook's reported input belongs to the turn Amu has open. A
 * late signal from an earlier (interrupted) turn names that turn's message.
 */
export function idleMatchesTurn(turnText: string, reportedInput: string): boolean {
  const reported = normalize(reportedInput);
  if (reported === "") return true;
  const probe = normalize(turnText).slice(0, 200);
  return probe === "" || reported.includes(probe);
}

/** A typed line stays a draft until it is sent (Enter) or cleared (Ctrl-C, Ctrl-U). */
export function humanDraftAfter(previous: boolean, data: string): boolean {
  const lastBreak = Math.max(
    data.lastIndexOf("\r"),
    data.lastIndexOf("\n"),
    data.lastIndexOf("\u0003"),
    data.lastIndexOf("\u0015"),
  );
  const tail = lastBreak === -1 ? data : data.slice(lastBreak + 1);
  // Escape sequences alone (arrow keys, focus reports) add no text.
  const typed = tail
    .replace(/\u001b\[[0-9;?]*[ -\/]*[@-~]/g, "")
    .replace(/[\u0000-\u001f\u007f]/g, "");
  if (lastBreak !== -1) return typed.length > 0;
  return previous || typed.length > 0;
}

const errorCause = (cause: unknown) => (Cause.isCause(cause) ? Cause.pretty(cause) : cause);

export const make = Effect.fn("TerminalWorkerHost.make")(function* (options: {
  /** The argv that runs this install's `t3` CLI (the idle hook calls it). */
  readonly t3Command: ReadonlyArray<string>;
}) {
  const terminals = yield* TerminalManager;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const states = new Map<string, WorkerTerminal>();

  const stateFor = (threadId: string): WorkerTerminal => {
    const existing = states.get(threadId);
    if (existing !== undefined) return existing;
    const created: WorkerTerminal = {
      threadId,
      launched: false,
      everLaunched: false,
      lastHumanInputAt: null,
      humanDraft: false,
      lastOutputAt: null,
      active: undefined,
      trustWatch: undefined,
    };
    states.set(threadId, created);
    return created;
  };

  /**
   * The CLI went idle. The turn (and so the task) ends only once the worker
   * has reported: a worker that stops to wait for a person keeps its turn
   * open, so its later worker_done still finds a running task. The first idle
   * without a report reminds the CLI once.
   */
  const requestIdle = (state: WorkerTerminal): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      const turn = state.active;
      if (turn === undefined) return false;
      if (yield* turn.hasReported) {
        yield* Deferred.succeed(turn.end, { kind: "idle" });
        return true;
      }
      if (!turn.reminded) {
        turn.reminded = true;
        yield* turn.remind;
      }
      return false;
    });

  const endTurn = (state: WorkerTerminal, end: TurnEnd) =>
    state.active === undefined
      ? Effect.succeed(false)
      : Deferred.succeed(state.active.end, end).pipe(Effect.as(true));

  const onTerminalEvent = (event: TerminalEvent) =>
    Effect.gen(function* () {
      if (event.terminalId !== WORKER_TERMINAL_ID) return;
      const state = states.get(event.threadId);
      if (state === undefined) return;
      if (event.type === "output") {
        state.lastOutputAt = yield* Clock.currentTimeMillis;
        if (state.active !== undefined) state.active.outputSinceTyping = true;
        const watch = state.trustWatch;
        if (watch !== undefined) {
          watch.tail = (watch.tail + squashTerminalText(event.data)).slice(-TRUST_WATCH_TAIL);
          const step = watch.pending ? null : trustPromptStep(watch.cli, watch.tail);
          if (step !== null) {
            watch.pending = true;
            yield* Effect.sleep(TRUST_KEY_DELAY_MS).pipe(
              Effect.andThen(
                Effect.suspend(() => {
                  // The CLI ended or relaunched while Amu waited.
                  if (state.trustWatch !== watch) return Effect.void;
                  watch.keys += 1;
                  watch.tail = "";
                  watch.pending = false;
                  if (step === "enter" || watch.keys >= TRUST_MAX_KEYS)
                    state.trustWatch = undefined;
                  return write(event.threadId, TRUST_PROMPT_KEYS[step]);
                }),
              ),
              Effect.ignore,
              Effect.forkIn(watch.scope),
            );
          }
        }
        return;
      }
      if (event.type === "exited") {
        state.launched = false;
        state.trustWatch = undefined;
        // node-pty reports signal 0 for a plain exit; only a real signal counts.
        const signaled = event.exitSignal !== null && event.exitSignal !== 0;
        const abnormal = signaled || (event.exitCode !== null && event.exitCode !== 0);
        yield* endTurn(state, {
          kind: "exited",
          failure: abnormal
            ? `The worker CLI exited (${signaled ? `signal ${event.exitSignal}` : `code ${event.exitCode}`}).`
            : null,
        });
        return;
      }
      if (event.type === "error") {
        state.launched = false;
        yield* endTurn(state, { kind: "exited", failure: event.message });
        return;
      }
      // A restart replaces the shell (and with it the CLI) without an exit
      // event for the old process; a close ends it. Either way the next turn
      // must start the CLI again instead of typing into a bare shell.
      if (event.type === "closed" || event.type === "restarted") {
        state.launched = false;
        state.trustWatch = undefined;
        yield* endTurn(state, { kind: "exited", failure: null });
      }
    });
  yield* Effect.acquireRelease(terminals.subscribe(onTerminalEvent), (unsubscribe) =>
    Effect.sync(unsubscribe),
  );

  /**
   * Waits until nobody has typed into the terminal for the guard period and
   * no half-typed line of theirs is waiting in the CLI.
   */
  const waitForQuietKeyboard = (state: WorkerTerminal): Effect.Effect<void> =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const delay = terminalWakeDelay({
        now,
        lastHumanInputAt: state.lastHumanInputAt,
        idle: true,
      });
      if (delay === "not-idle") return;
      if (delay === 0 && !state.humanDraft) return;
      yield* Effect.sleep(delay === 0 ? TERMINAL_TYPING_GUARD_MS : delay);
      yield* waitForQuietKeyboard(state);
    });

  const write = (threadId: string, data: string) =>
    Effect.forEach(
      Array.from({ length: Math.ceil(data.length / MAX_WRITE) }, (_, index) =>
        data.slice(index * MAX_WRITE, (index + 1) * MAX_WRITE),
      ),
      (chunk) => terminals.write({ threadId, terminalId: WORKER_TERMINAL_ID, data: chunk }),
      { discard: true },
    );

  const makeRuntime = Effect.fn("TerminalWorkerHost.makeRuntime")(function* (
    input: TerminalWorkerRuntimeInput,
  ) {
    const state = stateFor(input.threadId);
    const events = yield* Effect.acquireRelease(
      Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event, Cause.Done>(),
      (queue) => Queue.end(queue),
    );
    const emit = (event: ProviderAdapter.ProviderAdapterV2Event) =>
      Queue.offer(events, event).pipe(Effect.asVoid);
    const createdAt = yield* DateTime.now;
    // The runtime owns one CLI in one terminal, so no other thread may join it.
    const capabilities: OrchestrationV2ProviderCapabilities = {
      ...input.capabilities,
      sessions: {
        ...input.capabilities.sessions,
        supportsMultipleProviderThreadsPerSession: false,
      },
    };
    let providerSession: OrchestrationV2ProviderSession = {
      id: input.providerSessionId,
      driver: input.driver,
      providerInstanceId: input.instanceId,
      status: "ready",
      cwd: input.cwd,
      model: input.modelSelection.model,
      capabilities,
      createdAt,
      updatedAt: createdAt,
      lastError: null,
    };
    const updateSession = (status: OrchestrationV2ProviderSession["status"]) =>
      Effect.gen(function* () {
        providerSession = { ...providerSession, status, updatedAt: yield* DateTime.now };
        yield* emit({ type: "provider_session.updated", driver: input.driver, providerSession });
      });
    const nativeThreadId = `terminal:${input.threadId}`;
    const protocolError = (detail: string) =>
      new ProviderAdapter.ProviderAdapterProtocolError({ driver: input.driver, detail });

    const launchDirectory = path.join(
      config.stateDir,
      "worker-terminals",
      encodeURIComponent(input.threadId),
    );

    /** Opens the worker terminal and types the line that execs the CLI. */
    const launch = (prompt: string) =>
      Effect.gen(function* () {
        const token = input.mcp.authorizationHeader.replace(/^Bearer\s+/, "");
        const plan = buildTerminalWorkerLaunch({
          cli: input.cli.cli,
          model: input.modelSelection.model,
          worktreePath: input.cwd,
          launchDirectory,
          prompt,
          mcpEndpoint: input.mcp.endpoint,
          mcpToken: token,
          t3Command: options.t3Command,
          resume: state.everLaunched,
          ...(input.cli.otherBinary === undefined ? {} : { otherBinary: input.cli.otherBinary }),
        });
        yield* fileSystem.makeDirectory(launchDirectory, { recursive: true });
        // The folder holds the worker's prompt; only this user may read it.
        yield* fileSystem.chmod(launchDirectory, 0o700);
        for (const file of plan.files) {
          yield* fileSystem.writeFileString(file.path, file.content, { mode: 0o600 });
        }
        const env = { ...plan.env, ELECTRON_RUN_AS_NODE: "1" };
        const snapshot = yield* terminals.open({
          threadId: input.threadId,
          terminalId: WORKER_TERMINAL_ID,
          cwd: input.cwd,
          env,
          providerInstanceId: input.instanceId,
        });
        if (snapshot.status !== "running" && snapshot.status !== "starting") {
          yield* terminals.restart({
            threadId: input.threadId,
            terminalId: WORKER_TERMINAL_ID,
            cwd: input.cwd,
            cols: 120,
            rows: 32,
            env,
          });
        }
        state.trustWatch = {
          cli: input.cli.cli,
          tail: "",
          pending: false,
          keys: 0,
          scope: sessionScope,
        };
        yield* write(input.threadId, `${plan.commandLine}\r`);
        state.launched = true;
        state.everLaunched = true;
        state.humanDraft = false;
      });

    /** Pastes a message into the running CLI and presses Enter. */
    const typeMessage = (text: string) =>
      Effect.gen(function* () {
        yield* waitForQuietKeyboard(state);
        const pastedAt = yield* Clock.currentTimeMillis;
        yield* write(
          input.threadId,
          `${BRACKETED_PASTE_START}${pasteSafe(text)}${BRACKETED_PASTE_END}`,
        );
        yield* Effect.sleep(TERMINAL_ENTER_DELAY_MS);
        // Someone started typing after the paste: the line is theirs now, so
        // Amu leaves it for them to send instead of pressing Enter on it.
        if (state.lastHumanInputAt !== null && state.lastHumanInputAt >= pastedAt) {
          yield* Effect.logInfo("Left a pasted worker message unsent; a person is typing.", {
            threadId: input.threadId,
          });
          return;
        }
        yield* write(input.threadId, "\r");
      });

    /** For CLIs without an idle hook: idle once output has been quiet long enough. */
    const watchOutputQuiet = (turn: ActiveTurn): Effect.Effect<void> =>
      Effect.gen(function* () {
        while (state.active === turn) {
          const now = yield* Clock.currentTimeMillis;
          const quietSince = state.lastOutputAt ?? now;
          const wait = OUTPUT_QUIET_IDLE_MS - (now - quietSince);
          if (turn.outputSinceTyping && wait <= 0) {
            if (yield* requestIdle(state)) return;
            // Not reported yet: wait for the next quiet stretch.
            turn.outputSinceTyping = false;
          }
          yield* Effect.sleep(Math.max(wait, 1_000));
        }
      });

    const finishTurn = (turn: ActiveTurn, end: TurnEnd) =>
      Effect.gen(function* () {
        if (state.active === turn) state.active = undefined;
        // A finished worker's terminal closes before the turn ends, so the
        // task never settles while its CLI is still open.
        if (
          end.kind === "idle" &&
          state.launched &&
          (yield* input.closeWhenFinished) &&
          (yield* input.hasReported)
        ) {
          state.launched = false;
          yield* terminals.close({ threadId: input.threadId, terminalId: WORKER_TERMINAL_ID }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not close a finished worker terminal.", {
                threadId: input.threadId,
                cause: errorCause(cause),
              }),
            ),
          );
        }
        const completedAt = yield* DateTime.now;
        const failure = end.kind === "exited" ? end.failure : null;
        const status =
          end.kind === "interrupted" ? "interrupted" : failure !== null ? "failed" : "completed";
        turn.providerTurn = { ...turn.providerTurn, status, completedAt };
        yield* emit({
          type: "provider_turn.updated",
          driver: input.driver,
          threadId: input.threadId,
          providerTurn: turn.providerTurn,
        });
        yield* updateSession("ready");
        if (failure !== null) {
          // The ingestor turns this into the thread's error row.
          yield* emit({
            type: "turn.terminal",
            driver: input.driver,
            providerThreadId: turn.providerTurn.providerThreadId,
            providerTurnId: turn.providerTurn.id,
            runOrdinal: turn.runOrdinal,
            failureItemOrdinal: turn.providerTurn.ordinal * 100 + 1,
            status: "failed",
            failure: makeProviderFailure({ class: "provider_error", message: failure }),
            threadDisposition: "reusable",
          });
          return;
        }
        yield* emit({
          type: "turn.terminal",
          driver: input.driver,
          providerThreadId: turn.providerTurn.providerThreadId,
          providerTurnId: turn.providerTurn.id,
          runOrdinal: turn.runOrdinal,
          status: status === "interrupted" ? "interrupted" : "completed",
          failure: null,
          threadDisposition: "reusable",
        });
      });

    const sessionScope = yield* Effect.scope;
    // Closing the session revokes the CLI's MCP credential, so its CLI must
    // not outlive it: stop the CLI and forget the open turn, and the next
    // session starts a fresh CLI (Claude continues its conversation).
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        state.active = undefined;
        if (!state.launched) return;
        state.launched = false;
        yield* terminals
          .close({ threadId: input.threadId, terminalId: WORKER_TERMINAL_ID })
          .pipe(Effect.ignore);
      }),
    );

    const startTurn = (turnInput: ProviderAdapter.ProviderAdapterV2TurnInput) =>
      Effect.gen(function* () {
        if (state.active !== undefined) {
          return yield* protocolError("The worker terminal is still running a turn.");
        }
        const startedAt = yield* DateTime.now;
        const turn: ActiveTurn = {
          providerTurn: {
            id: idAllocator.derive.providerTurn({
              driver: input.driver,
              nativeTurnId: `${nativeThreadId}:${turnInput.runId}:${turnInput.attemptId}`,
            }),
            providerThreadId: turnInput.providerThread.id,
            nodeId: turnInput.rootNodeId,
            runAttemptId: turnInput.attemptId,
            nativeTurnRef: null,
            ordinal: turnInput.providerTurnOrdinal,
            status: "running",
            startedAt,
            completedAt: null,
          },
          runOrdinal: turnInput.runOrdinal,
          end: yield* Deferred.make<TurnEnd>(),
          text: turnInput.message.text,
          reminded: false,
          remind: typeMessage(REPORT_REMINDER).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not remind a terminal worker to report.", {
                threadId: input.threadId,
                cause: Cause.pretty(cause),
              }),
            ),
            Effect.forkIn(sessionScope),
            Effect.asVoid,
          ),
          hasReported: input.hasReported,
          outputSinceTyping: false,
        };
        state.active = turn;
        yield* emit({
          type: "provider_turn.updated",
          driver: input.driver,
          threadId: turnInput.threadId,
          providerTurn: turn.providerTurn,
        });
        yield* updateSession("running");
        // The turn starts once the CLI has its message; the turn then stays
        // open until the CLI goes idle, quits, or is interrupted.
        const delivered = yield* Effect.exit(
          state.launched ? typeMessage(turnInput.message.text) : launch(turnInput.message.text),
        );
        if (delivered._tag === "Failure") {
          if (state.active === turn) state.active = undefined;
          yield* updateSession("ready");
          return yield* new ProviderAdapter.ProviderAdapterTurnStartError({
            driver: input.driver,
            threadId: turnInput.threadId,
            providerThreadId: turnInput.providerThread.id,
            runId: turnInput.runId,
            cause: Cause.pretty(delivered.cause),
          });
        }
        if (input.cli.cli === "other") {
          yield* watchOutputQuiet(turn).pipe(Effect.forkIn(sessionScope));
        }
        yield* Deferred.await(turn.end).pipe(
          Effect.flatMap((end) => finishTurn(turn, end)),
          Effect.forkIn(sessionScope),
        );
      });

    const runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime = {
      instanceId: input.instanceId,
      driver: input.driver,
      providerSessionId: input.providerSessionId,
      providerSession,
      events: Stream.fromQueue(events),
      ensureThread: (threadInput) =>
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          const nativeThreadRef = {
            driver: input.driver,
            nativeId: nativeThreadId,
            strength: "strong" as const,
          };
          const existing = threadInput.existingProviderThread;
          const providerThread: OrchestrationV2ProviderThread =
            existing === undefined
              ? {
                  id: idAllocator.derive.providerThread({
                    driver: input.driver,
                    providerInstanceId: input.instanceId,
                    nativeThreadId,
                  }),
                  driver: input.driver,
                  providerInstanceId: input.instanceId,
                  providerSessionId: input.providerSessionId,
                  appThreadId: threadInput.threadId,
                  ownerNodeId: null,
                  nativeThreadRef,
                  nativeConversationHeadRef: null,
                  status: "idle",
                  firstRunOrdinal: null,
                  lastRunOrdinal: null,
                  handoffIds: [],
                  forkedFrom: null,
                  createdAt: now,
                  updatedAt: now,
                }
              : {
                  ...existing,
                  providerSessionId: input.providerSessionId,
                  nativeThreadRef,
                  status: "idle",
                  updatedAt: now,
                };
          yield* emit({ type: "provider_thread.updated", driver: input.driver, providerThread });
          return providerThread;
        }),
      resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
      startTurn,
      steerTurn: (steer) =>
        typeMessage(steer.message.text).pipe(
          Effect.mapError((cause) =>
            protocolError(`Could not type into the worker terminal: ${cause.message}`),
          ),
        ),
      interruptTurn: () =>
        Effect.gen(function* () {
          yield* write(input.threadId, ESCAPE).pipe(Effect.ignore);
          yield* endTurn(state, { kind: "interrupted" });
        }),
      respondToRuntimeRequest: () => Effect.void,
      readThreadSnapshot: ({ providerThread }) =>
        Effect.succeed({ providerThread, providerTurns: [], messages: [], runtimeRequests: [] }),
      rollbackThread: () =>
        Effect.fail(protocolError("A terminal worker cannot roll back its CLI.")),
      forkThread: () => Effect.fail(protocolError("A terminal worker cannot fork its CLI.")),
    };
    return runtime;
  });

  return TerminalWorkerHost.of({
    makeRuntime,
    signalIdle: (threadId, inputText) => {
      const state = states.get(threadId);
      if (state?.active === undefined) return Effect.succeed(false);
      if (inputText !== undefined && !idleMatchesTurn(state.active.text, inputText)) {
        return Effect.succeed(false);
      }
      return requestIdle(state);
    },
    noteHumanInput: (threadId, terminalId, data) =>
      terminalId !== WORKER_TERMINAL_ID
        ? Effect.void
        : Clock.currentTimeMillis.pipe(
            Effect.map((now) => {
              const state = states.get(threadId);
              if (state === undefined) return;
              state.lastHumanInputAt = now;
              state.humanDraft = humanDraftAfter(state.humanDraft, data);
            }),
          ),
  });
});

export const layer = (options: { readonly t3Command: ReadonlyArray<string> }) =>
  Layer.effect(TerminalWorkerHost, make(options));

/** The server's host: the idle hook runs this install's own CLI. */
export const layerProduction = Layer.effect(
  TerminalWorkerHost,
  Effect.gen(function* () {
    const self = yield* resolveSelfInvocation();
    return yield* make({ t3Command: [self.command, ...selfInvocationArgs(self, [])] });
  }),
).pipe(Layer.provide(IdAllocator.layer));
