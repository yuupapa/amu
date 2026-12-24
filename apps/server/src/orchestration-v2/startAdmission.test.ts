import { assert, it } from "@effect/vitest";

import { decideStart, type StartDecision } from "./startAdmission.ts";

type Input = Parameters<typeof decideStart>[0];

const idle: Input = {
  pressure: "normal",
  holdOnPressure: true,
  live: 0,
  olderHeld: 0,
  limit: 4,
  exemptFromLimit: false,
  msSincePressure: null,
  msSinceStart: null,
};
const start: StartDecision = { type: "start" };
const memory: StartDecision = { type: "hold", reason: "memory", delayMs: 15_000 };
const limit: StartDecision = { type: "hold", reason: "limit", delayMs: 5_000 };

const cases: ReadonlyArray<readonly [string, Partial<Input>, StartDecision]> = [
  ["an idle machine", {}, start],
  ["a memory warning", { pressure: "warning" }, memory],
  ["critical memory", { pressure: "critical" }, memory],
  ["a memory warning with the hold off", { pressure: "warning", holdOnPressure: false }, start],
  ["an unreadable pressure level", { pressure: "unknown" }, start],
  ["a second start just after a warning", { msSincePressure: 30_000, msSinceStart: 5_000 }, memory],
  ["a spaced start just after a warning", { msSincePressure: 30_000, msSinceStart: 15_000 }, start],
  ["a start long after a warning", { msSincePressure: 60_000, msSinceStart: 5_000 }, start],
  ["a full machine", { live: 4 }, limit],
  ["the last slot with older work waiting", { live: 3, olderHeld: 1 }, limit],
  // Its parent holds a slot while it waits, so counting it could deadlock both.
  ["work started by delegated work", { live: 4, exemptFromLimit: true }, start],
  ["nested work under a warning", { live: 4, exemptFromLimit: true, pressure: "warning" }, memory],
];

it.each(cases)("decides %s", (_name, change, expected) => {
  assert.deepEqual(decideStart({ ...idle, ...change }), expected);
});
