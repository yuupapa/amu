import { describe, expect, it } from "vite-plus/test";
import { DateTime } from "effect";

import { workerBadge } from "./workerBadge";

const workspace = null;
const report = (outcome: "succeeded" | "failed") => ({
  outcome,
  summary: "s",
  filesModified: [],
  commits: [],
  reportedAt: DateTime.makeUnsafe("2026-12-02T00:00:00Z"),
});

describe("workerBadge", () => {
  it("is absent for ordinary subagents", () => {
    expect(workerBadge(undefined, "running")).toBeNull();
  });
  it("trusts the report over the run status", () => {
    expect(
      workerBadge({ workspace, report: report("succeeded") } as never, "completed")?.label,
    ).toBe("Reported");
    expect(workerBadge({ workspace, report: report("failed") } as never, "completed")?.label).toBe(
      "Failed",
    );
  });
  it("names a worker that stopped without reporting", () => {
    expect(workerBadge({ workspace } as never, "running")?.label).toBe("Working");
    expect(workerBadge({ workspace } as never, "waiting")?.label).toBe("Waiting");
    expect(workerBadge({ workspace } as never, "completed")?.label).toBe("No report");
  });
});
