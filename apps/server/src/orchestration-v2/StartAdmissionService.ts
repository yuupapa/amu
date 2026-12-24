import type { RunId, ThreadId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import { MemoryPressure } from "../resourceTelemetry/MemoryPressure.ts";
import * as ServerSettings from "../serverSettings.ts";
import { ProjectionStoreV2 } from "./ProjectionStore.ts";
import { decideStart, type StartDecision } from "./startAdmission.ts";

/**
 * Decides when a delegated run may start its provider, across every thread on
 * this machine. Runs a person started, and threads that are not subagents,
 * always start. A failed read also starts the work: this is a brake, not a gate.
 */
export class StartAdmissionService extends Context.Service<
  StartAdmissionService,
  {
    readonly admit: (input: {
      readonly threadId: ThreadId;
      readonly runId: RunId;
      /**
       * The start replaces this run's live provider turn. It adds no provider, and
       * holding it would leave the old turn working on outdated instructions.
       */
      readonly replacesRunning?: boolean;
    }) => Effect.Effect<StartDecision>;
  }
>()("t3/orchestration-v2/StartAdmissionService") {}

const START: StartDecision = { type: "start" };
// "waiting" only awaits its checkpoint: the turn is over, and a failed capture
// would otherwise keep the slot for good.
const LIVE_STATUSES: ReadonlySet<string> = new Set(["starting", "running"]);

const make = Effect.gen(function* () {
  const projections = yield* ProjectionStoreV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const pressure = yield* MemoryPressure;
  const sql = yield* SqlClient.SqlClient;
  const semaphore = yield* Semaphore.make(1);

  // A restart ends every provider process, so an empty start is correct then.
  const started = new Set<RunId>();
  // In waiting order: the first entry has waited longest.
  const held = new Set<RunId>();
  let lastPressureAt: number | null = null;
  let lastStartAt: number | null = null;

  const forgetFinished = Effect.fn("StartAdmissionService.forgetFinished")(function* () {
    const ids = [...started, ...held];
    if (ids.length === 0) return;
    const rows = yield* sql<{ run_id: RunId; status: string }>`
      SELECT run_id, status FROM orchestration_v2_projection_runs
      WHERE run_id IN ${sql.in(ids)}`;
    const statuses = new Map(rows.map((row) => [row.run_id, row.status]));
    for (const id of started) if (!LIVE_STATUSES.has(statuses.get(id) ?? "")) started.delete(id);
    for (const id of held) if (statuses.get(id) !== "starting") held.delete(id);
  });

  const isDelegated = Effect.fn("StartAdmissionService.isDelegated")(function* (
    threadId: ThreadId,
    runId: RunId,
  ) {
    const { thread, runs } = yield* projections.getThreadRecords(threadId, ["runs"], {
      runIds: [runId],
    });
    const run = runs.find((candidate) => candidate.id === runId);
    if (thread.lineage.relationshipToParent !== "subagent" || run === undefined) return null;
    const { messages } = yield* projections.getThreadRecords(threadId, ["messages"], {
      messageIds: [run.userMessageId],
    });
    return messages.some((message) => message.createdBy === "user") ? null : thread.lineage;
  });

  /** A person's message queues behind the thread's active run, so holding that run holds the person. */
  const isPersonWaiting = Effect.fn("StartAdmissionService.isPersonWaiting")(function* (
    threadId: ThreadId,
  ) {
    const { runs } = yield* projections.getThreadRecords(threadId, ["runs"]);
    const messageIds = runs
      .filter((run) => run.status === "queued" && run.queueHeld !== true)
      .map((run) => run.userMessageId);
    if (messageIds.length === 0) return false;
    const { messages } = yield* projections.getThreadRecords(threadId, ["messages"], {
      messageIds,
    });
    return messages.some((message) => message.createdBy === "user");
  });

  const decide = Effect.fn("StartAdmissionService.decide")(function* (input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly replacesRunning?: boolean;
  }) {
    const lineage = yield* isDelegated(input.threadId, input.runId);
    if (lineage === null) return START;
    if (input.replacesRunning === true) {
      started.add(input.runId);
      return START;
    }
    // A retried start keeps its slot, but its provider is not running yet.
    const hasSlot = started.has(input.runId);
    const nested =
      lineage.parentThreadId !== null &&
      (yield* projections.getThreadRecords(lineage.parentThreadId, [])).thread.lineage
        .relationshipToParent === "subagent";
    const { orchestration } = yield* settings.getSettings;
    const level = yield* pressure.read;
    yield* forgetFinished();

    const now = yield* Clock.currentTimeMillis;
    if (level === "warning" || level === "critical") lastPressureAt = now;
    const waiting = [...held];
    const place = waiting.indexOf(input.runId);
    const planned = decideStart({
      pressure: level,
      holdOnPressure: orchestration.holdStartsOnMemoryPressure,
      live: started.size,
      olderHeld: place === -1 ? waiting.length : place,
      limit: orchestration.maxConcurrentDelegatedRuns,
      exemptFromLimit: nested || hasSlot,
      msSincePressure: lastPressureAt === null ? null : now - lastPressureAt,
      // Its own first attempt must not count as the previous start.
      msSinceStart: hasSlot || lastStartAt === null ? null : now - lastStartAt,
    });
    const decision =
      planned.type === "hold" && (yield* isPersonWaiting(input.threadId)) ? START : planned;
    if (decision.type === "hold") {
      if (!hasSlot) held.add(input.runId);
    } else {
      held.delete(input.runId);
      started.add(input.runId);
      lastStartAt = now;
    }
    return decision;
  });

  return StartAdmissionService.of({
    admit: (input) =>
      semaphore
        .withPermits(1)(decide(input))
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not check whether delegated work should wait; starting it.", {
              threadId: input.threadId,
              runId: input.runId,
              cause,
            }).pipe(Effect.as(START)),
          ),
        ),
  });
});

export const layer = Layer.effect(StartAdmissionService, make);
