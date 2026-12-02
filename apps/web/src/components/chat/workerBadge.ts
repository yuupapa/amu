import type { OrchestrationV2SubagentWorker } from "@t3tools/contracts";

export type WorkerBadge = {
  readonly label: "Working" | "Waiting" | "Reported" | "Failed" | "Stopped" | "No report";
  readonly tone: "active" | "done" | "danger" | "muted";
};

/**
 * The state of an Amu worker (a worker_start child) in one word. The report
 * is the source of truth once it exists: a worker that ended its turn without
 * worker_done is called out, because its work is still waiting to be judged.
 */
export function workerBadge(
  worker: OrchestrationV2SubagentWorker | undefined,
  status: string,
): WorkerBadge | null {
  if (worker === undefined) return null;
  if (worker.report !== undefined) {
    return worker.report.outcome === "succeeded"
      ? { label: "Reported", tone: "done" }
      : { label: "Failed", tone: "danger" };
  }
  if (status === "waiting") return { label: "Waiting", tone: "active" };
  if (["pending", "running", "in_progress", "queued", "starting"].includes(status)) {
    return { label: "Working", tone: "active" };
  }
  if (status === "failed" || status === "error") return { label: "Failed", tone: "danger" };
  if (status === "cancelled" || status === "interrupted")
    return { label: "Stopped", tone: "muted" };
  return { label: "No report", tone: "muted" };
}
