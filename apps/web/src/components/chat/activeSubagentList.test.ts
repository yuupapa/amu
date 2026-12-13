import { expect, it } from "vite-plus/test";
import { activeSubagents } from "./activeSubagentList";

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
