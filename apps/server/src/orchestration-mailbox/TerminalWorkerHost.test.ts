import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
  type TerminalEvent,
  type TerminalSessionSnapshot,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import { TerminalManager } from "../terminal/Manager.ts";
import * as TerminalWorkerHost from "./TerminalWorkerHost.ts";

const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex");
const threadId = ThreadId.make("thread-terminal-worker");

interface Recorded {
  readonly opens: Array<{ env: Record<string, string> | undefined; cwd: string }>;
  readonly writes: string[];
  readonly closes: number;
  listener: ((event: TerminalEvent) => Effect.Effect<void>) | undefined;
}

const makeTerminalLayer = (recorded: Recorded) =>
  Layer.mock(TerminalManager)({
    open: (input) =>
      Effect.sync(() => {
        recorded.opens.push({
          env: input.env as Record<string, string> | undefined,
          cwd: input.cwd,
        });
        return { status: "running" } as TerminalSessionSnapshot;
      }),
    write: (input) => Effect.sync(() => void recorded.writes.push(input.data)),
    close: () =>
      Effect.sync(() => {
        (recorded as { closes: number }).closes += 1;
      }),
    subscribe: (listener) =>
      Effect.sync(() => {
        recorded.listener = listener;
        return () => {
          recorded.listener = undefined;
        };
      }),
  });

const turnInput = (ordinal: number, text: string) =>
  ({
    threadId,
    runId: RunId.make(`run-${ordinal}`),
    runOrdinal: ordinal,
    providerTurnOrdinal: ordinal,
    attemptId: RunAttemptId.make(`attempt-${ordinal}`),
    rootNodeId: NodeId.make(`node-${ordinal}`),
    providerThread: { id: "provider-thread-terminal" },
    message: {
      messageId: MessageId.make(`message-${ordinal}`),
      text,
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      scheduledTaskId: null,
      senderThreadId: null,
    },
  }) as unknown as ProviderAdapter.ProviderAdapterV2TurnInput;

const setup = (
  recorded: Recorded,
  closeWhenFinished = false,
  reported: { value: boolean } = { value: true },
  cli: "claude" | "codex" = "codex",
) =>
  Effect.gen(function* () {
    const host = yield* TerminalWorkerHost.TerminalWorkerHost;
    const fs = yield* FileSystem.FileSystem;
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "terminal-worker-cwd-" });
    const runtime = yield* host.makeRuntime({
      threadId,
      providerSessionId: ProviderSessionId.make("provider-session-terminal"),
      instanceId,
      driver,
      capabilities: CodexProviderCapabilitiesV2,
      modelSelection: { instanceId, model: "gpt-5.5" },
      cli: { cli },
      cwd,
      mcp: { endpoint: "http://127.0.0.1:1/mcp", authorizationHeader: "Bearer tok-123" },
      hasReported: Effect.sync(() => reported.value),
      closeWhenFinished: Effect.succeed(closeWhenFinished),
    });
    const ended = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
    yield* runtime.events.pipe(
      Stream.runForEach((event) =>
        event.type === "turn.terminal" ? Queue.offer(ended, event) : Effect.void,
      ),
      Effect.forkScoped,
    );
    /** The next turn.terminal event, without timing guesses. */
    const nextTerminal = Queue.take(ended);
    return { host, runtime, recorded, nextTerminal };
  });

const testLayer = (recorded: Recorded) =>
  TerminalWorkerHost.layer({ t3Command: ["/usr/bin/t3"] }).pipe(
    Layer.provide(makeTerminalLayer(recorded)),
    Layer.provide(IdAllocator.layer),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "terminal-worker-" })),
    Layer.provideMerge(NodeServices.layer),
  );

const terminalEvent = (fields: Record<string, unknown>) =>
  ({
    threadId,
    terminalId: TerminalWorkerHost.WORKER_TERMINAL_ID,
    createdAt: "2026-12-02T00:00:00.000Z",
    ...fields,
  }) as unknown as TerminalEvent;

const freshRecorded = (): Recorded => ({ opens: [], writes: [], closes: 0, listener: undefined });

describe("TerminalWorkerHost", () => {
  it.effect("launches the CLI on the first turn and ends the turn on the idle hook", () => {
    const recorded = freshRecorded();
    return Effect.gen(function* () {
      const { host, runtime, nextTerminal } = yield* setup(recorded);
      yield* runtime.startTurn(turnInput(1, "TASK: do it"));
      expect(recorded.opens).toHaveLength(1);
      expect(recorded.opens[0]?.env?.T3_ACP_MCP_TOKEN).toBe("tok-123");
      expect(recorded.opens[0]?.env?.ELECTRON_RUN_AS_NODE).toBe("1");
      const line = recorded.writes[0] ?? "";
      expect(line).toContain("exec codex -m 'gpt-5.5'");
      expect(line.endsWith("\r")).toBe(true);
      expect(line).not.toContain("tok-123");
      expect(line).not.toContain("TASK: do it");

      expect(yield* host.signalIdle(threadId)).toBe(true);
      expect(yield* nextTerminal).toMatchObject({ status: "completed", runOrdinal: 1 });
      // A second signal for the same turn changes nothing.
      expect(yield* host.signalIdle(threadId)).toBe(false);
    }).pipe(Effect.provide(testLayer(recorded)), Effect.scoped);
  });

  it.effect("pastes later turns only after the person stops typing, then presses Enter", () => {
    const recorded = freshRecorded();
    return Effect.gen(function* () {
      const { host, runtime, nextTerminal } = yield* setup(recorded);
      yield* runtime.startTurn(turnInput(1, "first"));
      yield* host.signalIdle(threadId);
      yield* nextTerminal;
      recorded.writes.length = 0;

      yield* host.noteHumanInput(threadId, TerminalWorkerHost.WORKER_TERMINAL_ID, "ls\r");
      const started = yield* runtime.startTurn(turnInput(2, "新着1件")).pipe(Effect.forkScoped);
      yield* TestClock.adjust("2999 millis");
      expect(recorded.writes).toEqual([]);
      yield* TestClock.adjust("1 millis");
      expect(recorded.writes).toEqual(["\u001b[200~新着1件\u001b[201~"]);
      yield* TestClock.adjust("500 millis");
      yield* Fiber.join(started);
      expect(recorded.writes).toEqual(["\u001b[200~新着1件\u001b[201~", "\r"]);
      expect(recorded.opens).toHaveLength(1);

      yield* host.signalIdle(threadId);
      expect(yield* nextTerminal).toMatchObject({ status: "completed", runOrdinal: 2 });
    }).pipe(Effect.provide(testLayer(recorded)), Effect.scoped);
  });

  it.effect("ends the turn when the CLI quits and starts it again on the next turn", () => {
    const recorded = freshRecorded();
    return Effect.gen(function* () {
      const { runtime, nextTerminal } = yield* setup(recorded);
      yield* runtime.startTurn(turnInput(1, "first"));
      yield* recorded.listener!({
        type: "exited",
        threadId,
        terminalId: TerminalWorkerHost.WORKER_TERMINAL_ID,
        createdAt: "2026-12-02T00:00:00.000Z",
        exitCode: 0,
        exitSignal: null,
      } as TerminalEvent);
      expect(yield* nextTerminal).toMatchObject({ status: "completed" });
      yield* runtime.startTurn(turnInput(2, "again"));
      expect(recorded.opens).toHaveLength(2);
    }).pipe(Effect.provide(testLayer(recorded)), Effect.scoped);
  });

  it.effect("interrupts with Escape and reports the turn interrupted", () => {
    const recorded = freshRecorded();
    return Effect.gen(function* () {
      const { runtime, nextTerminal } = yield* setup(recorded);
      yield* runtime.startTurn(turnInput(1, "first"));
      yield* runtime.interruptTurn({} as ProviderAdapter.ProviderAdapterV2InterruptInput);
      expect(yield* nextTerminal).toMatchObject({ status: "interrupted" });
      expect(recorded.writes.at(-1)).toBe("\u001b");
    }).pipe(Effect.provide(testLayer(recorded)), Effect.scoped);
  });

  it.effect("closes the terminal after an idle turn once the worker has reported", () => {
    const recorded = freshRecorded();
    return Effect.gen(function* () {
      const { host, runtime, nextTerminal } = yield* setup(recorded, true);
      yield* runtime.startTurn(turnInput(1, "first"));
      yield* host.signalIdle(threadId);
      yield* nextTerminal;
      expect(recorded.closes).toBe(1);
    }).pipe(Effect.provide(testLayer(recorded)), Effect.scoped);
  });

  it.effect("reports a CLI that exits abnormally as a failed turn", () => {
    const recorded = freshRecorded();
    return Effect.gen(function* () {
      const { runtime, nextTerminal } = yield* setup(recorded);
      yield* runtime.startTurn(turnInput(1, "first"));
      yield* recorded.listener!(terminalEvent({ type: "exited", exitCode: 127, exitSignal: 0 }));
      const ended = yield* nextTerminal;
      expect(ended).toMatchObject({ status: "failed" });
      expect(
        ended.type === "turn.terminal" && ended.status === "failed" && ended.failure.message,
      ).toContain("code 127");
    }).pipe(Effect.provide(testLayer(recorded)), Effect.scoped);
  });

  it.effect("treats a plain exit that node-pty reports with signal 0 as a normal end", () => {
    const recorded = freshRecorded();
    return Effect.gen(function* () {
      const { runtime, nextTerminal } = yield* setup(recorded);
      yield* runtime.startTurn(turnInput(1, "first"));
      yield* recorded.listener!(terminalEvent({ type: "exited", exitCode: 0, exitSignal: 0 }));
      expect(yield* nextTerminal).toMatchObject({ status: "completed" });
    }).pipe(Effect.provide(testLayer(recorded)), Effect.scoped);
  });

  it.effect(
    "starts the CLI again after the terminal was restarted instead of typing into the shell",
    () => {
      const recorded = freshRecorded();
      return Effect.gen(function* () {
        const { host, runtime, nextTerminal } = yield* setup(recorded);
        yield* runtime.startTurn(turnInput(1, "first"));
        yield* host.signalIdle(threadId);
        yield* nextTerminal;
        yield* recorded.listener!(terminalEvent({ type: "restarted" }));
        recorded.writes.length = 0;
        yield* runtime.startTurn(turnInput(2, "touch /tmp/should-not-run"));
        expect(recorded.opens).toHaveLength(2);
        expect(recorded.writes[0]).toContain("exec codex");
        expect(recorded.writes.join("")).not.toContain("touch /tmp/should-not-run");
      }).pipe(Effect.provide(testLayer(recorded)), Effect.scoped);
    },
  );

  it.effect("ignores a late idle signal that answers an earlier turn", () => {
    const recorded = freshRecorded();
    return Effect.gen(function* () {
      const { host, runtime, nextTerminal } = yield* setup(recorded);
      yield* runtime.startTurn(turnInput(1, "first task"));
      yield* runtime.interruptTurn({} as ProviderAdapter.ProviderAdapterV2InterruptInput);
      yield* nextTerminal;
      const started = yield* runtime.startTurn(turnInput(2, "second task")).pipe(Effect.forkScoped);
      yield* TestClock.adjust("500 millis");
      yield* Fiber.join(started);
      expect(yield* host.signalIdle(threadId, "first task")).toBe(false);
      expect(yield* host.signalIdle(threadId, "second task")).toBe(true);
      expect(yield* nextTerminal).toMatchObject({ status: "completed", runOrdinal: 2 });
    }).pipe(Effect.provide(testLayer(recorded)), Effect.scoped);
  });

  it.effect(
    "waits for a half-typed line to be sent, and leaves Enter to a person who types after the paste",
    () => {
      const recorded = freshRecorded();
      return Effect.gen(function* () {
        const { host, runtime, nextTerminal } = yield* setup(recorded);
        yield* runtime.startTurn(turnInput(1, "first"));
        yield* host.signalIdle(threadId);
        yield* nextTerminal;
        recorded.writes.length = 0;

        yield* host.noteHumanInput(threadId, TerminalWorkerHost.WORKER_TERMINAL_ID, "half a li");
        const started = yield* runtime.startTurn(turnInput(2, "mail")).pipe(Effect.forkScoped);
        yield* TestClock.adjust("10 seconds");
        expect(recorded.writes).toEqual([]);
        yield* host.noteHumanInput(threadId, TerminalWorkerHost.WORKER_TERMINAL_ID, "ne\r");
        yield* TestClock.adjust("3 seconds");
        expect(recorded.writes).toEqual(["\u001b[200~mail\u001b[201~"]);
        yield* host.noteHumanInput(threadId, TerminalWorkerHost.WORKER_TERMINAL_ID, "x");
        yield* TestClock.adjust("500 millis");
        yield* Fiber.join(started);
        expect(recorded.writes).toEqual(["\u001b[200~mail\u001b[201~"]);
      }).pipe(Effect.provide(testLayer(recorded)), Effect.scoped);
    },
  );

  it.effect("stops the CLI when its session closes, and a new session starts a fresh one", () => {
    const recorded = freshRecorded();
    return Effect.gen(function* () {
      yield* Effect.scoped(
        Effect.gen(function* () {
          const { runtime } = yield* setup(recorded);
          yield* runtime.startTurn(turnInput(1, "first"));
        }),
      );
      expect(recorded.closes).toBe(1);
      const { host, runtime, nextTerminal } = yield* setup(recorded);
      yield* runtime.startTurn(turnInput(2, "again"));
      expect(recorded.opens).toHaveLength(2);
      expect(yield* host.signalIdle(threadId)).toBe(true);
      expect(yield* nextTerminal).toMatchObject({ status: "completed", runOrdinal: 2 });
    }).pipe(Effect.provide(testLayer(recorded)), Effect.scoped);
  });

  it.effect("runs one CLI per session, so no other thread can join it", () => {
    const recorded = freshRecorded();
    return Effect.gen(function* () {
      const { runtime } = yield* setup(recorded);
      expect(
        runtime.providerSession.capabilities.sessions.supportsMultipleProviderThreadsPerSession,
      ).toBe(false);
    }).pipe(Effect.provide(testLayer(recorded)), Effect.scoped);
  });

  it.effect("keeps the turn open until the worker reports, reminding it once", () => {
    const recorded = freshRecorded();
    const reported = { value: false };
    return Effect.gen(function* () {
      const { host, runtime, nextTerminal } = yield* setup(recorded, false, reported);
      yield* runtime.startTurn(turnInput(1, "first"));
      recorded.writes.length = 0;
      expect(yield* host.signalIdle(threadId)).toBe(false);
      yield* TestClock.adjust("500 millis");
      expect(recorded.writes).toEqual([
        `\u001b[200~${TerminalWorkerHost.REPORT_REMINDER}\u001b[201~`,
        "\r",
      ]);
      // Waiting for a person: a second idle neither ends the turn nor nags.
      expect(yield* host.signalIdle(threadId)).toBe(false);
      yield* TestClock.adjust("5 seconds");
      expect(recorded.writes).toHaveLength(2);
      reported.value = true;
      expect(yield* host.signalIdle(threadId)).toBe(true);
      expect(yield* nextTerminal).toMatchObject({ status: "completed" });
    }).pipe(Effect.provide(testLayer(recorded)), Effect.scoped);
  });

  it.effect(
    "steps Claude's folder-trust prompt to Yes, following redraws, before pressing Enter",
    () => {
      const recorded = freshRecorded();
      return Effect.gen(function* () {
        const { runtime } = yield* setup(recorded, false, { value: true }, "claude");
        yield* runtime.startTurn(turnInput(1, "TASK: do it"));
        const before = recorded.writes.length;
        const keys = () => recorded.writes.slice(before);
        const output = (data: string) =>
          recorded.listener!(terminalEvent({ type: "output", data }));
        yield* output("\u001b[1mQuick safety check\u001b[0m\r\n❯ No, exit\r\n Yes, I");
        yield* output("\u001b[2C trust this\u001b[1Cfolder\r\n");
        expect(keys()).toEqual([]);
        yield* TestClock.adjust(TerminalWorkerHost.TRUST_KEY_DELAY_MS);
        expect(keys()).toEqual(["\u001b[B"]);
        // The prompt redraws and its cursor is back on "No": step down again.
        yield* output("❯ No, exit\r\n  Yes, I trust this folder");
        yield* TestClock.adjust(TerminalWorkerHost.TRUST_KEY_DELAY_MS);
        expect(keys()).toEqual(["\u001b[B", "\u001b[B"]);
        yield* output("  No, exit\r\n❯ Yes, I trust this folder");
        yield* TestClock.adjust(TerminalWorkerHost.TRUST_KEY_DELAY_MS);
        expect(keys()).toEqual(["\u001b[B", "\u001b[B", "\r"]);
        // Answered: later output presses nothing.
        yield* output("❯ No, exit  Yes, I trust this folder");
        yield* TestClock.adjust(TerminalWorkerHost.TRUST_KEY_DELAY_MS);
        expect(keys()).toHaveLength(3);
      }).pipe(Effect.provide(testLayer(recorded)), Effect.scoped);
    },
  );

  it("strips control characters that could leave the paste or press keys", () => {
    expect(TerminalWorkerHost.pasteSafe("a\u001b[201~\rrm -rf x\u0003\tb\nc")).toBe(
      "a[201~\nrm -rf x\tb\nc",
    );
  });
});

describe("terminal worker helpers", () => {
  it("treats a typed line as a draft until it is sent or cleared", () => {
    expect(TerminalWorkerHost.humanDraftAfter(false, "ls")).toBe(true);
    expect(TerminalWorkerHost.humanDraftAfter(true, "\r")).toBe(false);
    expect(TerminalWorkerHost.humanDraftAfter(true, "\u0003")).toBe(false);
    expect(TerminalWorkerHost.humanDraftAfter(false, "\u001b[A")).toBe(false);
    expect(TerminalWorkerHost.humanDraftAfter(false, "done\rnext")).toBe(true);
  });

  it("matches an idle signal to the turn whose message it answered", () => {
    expect(TerminalWorkerHost.idleMatchesTurn("新着1件。\n読んで", "prefix 新着1件。 読んで")).toBe(
      true,
    );
    expect(TerminalWorkerHost.idleMatchesTurn("second", "first")).toBe(false);
    expect(TerminalWorkerHost.idleMatchesTurn("second", "  ")).toBe(true);
  });
});
