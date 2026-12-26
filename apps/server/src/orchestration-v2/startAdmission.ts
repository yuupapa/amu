import type { OrchestrationV2StartHoldReason } from "@t3tools/contracts";

import type { MemoryPressureLevel } from "../resourceTelemetry/MemoryPressure.ts";

export type StartHoldReason = OrchestrationV2StartHoldReason;
export type StartDecision =
  | { readonly type: "start" }
  | { readonly type: "hold"; readonly reason: StartHoldReason; readonly delayMs: number };

const MEMORY_RECHECK_MS = 15_000;
const LIMIT_RECHECK_MS = 5_000;
const RECOVERY_MS = 60_000;

/** Whether one delegated run may start its provider now. Running work is never affected. */
export function decideStart(input: {
  readonly pressure: MemoryPressureLevel;
  readonly holdOnPressure: boolean;
  /** Delegated runs already started on this machine. */
  readonly live: number;
  /** Runs that have waited longer than this one; they take free slots first. */
  readonly olderHeld: number;
  readonly limit: number;
  /** Already has a slot, or was started by a delegated run that keeps its own while it waits. */
  readonly exemptFromLimit: boolean;
  readonly msSincePressure: number | null;
  readonly msSinceStart: number | null;
}): StartDecision {
  if (input.holdOnPressure) {
    const tight = input.pressure === "warning" || input.pressure === "critical";
    // Starting everything at once as memory recovers would use it up again.
    const recovering =
      input.msSincePressure !== null &&
      input.msSincePressure < RECOVERY_MS &&
      input.msSinceStart !== null &&
      input.msSinceStart < MEMORY_RECHECK_MS;
    if (tight || recovering) return { type: "hold", reason: "memory", delayMs: MEMORY_RECHECK_MS };
  }
  if (!input.exemptFromLimit && input.live + input.olderHeld >= input.limit) {
    return { type: "hold", reason: "limit", delayMs: LIMIT_RECHECK_MS };
  }
  return { type: "start" };
}
