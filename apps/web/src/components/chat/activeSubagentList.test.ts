import { expect, it } from "vite-plus/test";
import * as DateTime from "effect/DateTime";
import { activeSubagents, subagentPhase, subagentStatusLabel } from "./activeSubagentList";

it("keeps unfinished work visible after siblings settle", () => {
  const agents = (
    [
      "completed",
      "pending",
      "failed",
      "running",
      "idle",
      "waiting",
      "cancelled",
      "interrupted",
    ] as const
  ).map((status) => ({ status }));
  expect(activeSubagents(agents).map((a) => a.status)).toEqual(["pending", "running", "waiting"]);
});

it("says why accepted work has not started, and does not count it as running", () => {
  const since = DateTime.makeUnsafe("2026-12-23T00:00:00Z");
  const memory = { status: "running", startHold: { reason: "memory", since } } as const;
  const limit = { status: "running", startHold: { reason: "limit", since } } as const;
  expect(subagentStatusLabel(memory)).toBe("メモリの空き待ち");
  expect(subagentStatusLabel(limit)).toBe("順番待ち");
  expect(subagentStatusLabel({ status: "running" })).toBe("実行中");
  expect(subagentStatusLabel({ status: "pending" })).toBe("開始待ち");
  expect(subagentStatusLabel({ status: "waiting" })).toBe("応答待ち");
  expect([memory, limit, { status: "running" } as const].map(subagentPhase)).toEqual([
    "pending",
    "pending",
    "running",
  ]);
});
