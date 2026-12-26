import type {
  Bot,
  OrchestrationV2RunStatus,
  ProjectId,
  ScheduledTask,
  ThreadId,
} from "@t3tools/contracts";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import type { EnvironmentThreadShell } from "./models.ts";

type BoardThread = Pick<
  EnvironmentThreadShell,
  | "id"
  | "projectId"
  | "updatedAt"
  | "archivedAt"
  | "deletedAt"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
> & {
  readonly lineage: { readonly parentThreadId: ThreadId | null };
  readonly latestRun: {
    readonly status: OrchestrationV2RunStatus;
    readonly completedAt: string | null;
  } | null;
  readonly runtime: { readonly status: OrchestrationV2RunStatus | "idle" } | null;
  readonly pendingBackgroundTasks?: EnvironmentThreadShell["pendingBackgroundTasks"];
};
const finishedAt = (thread: BoardThread) =>
  Date.parse(thread.latestRun?.completedAt ?? thread.updatedAt);
const newestFirst = (a: BoardThread, b: BoardThread) =>
  Date.parse(b.updatedAt) - Date.parse(a.updatedAt);

export function deriveBotBoard<
  T extends BoardThread,
  S extends Pick<ScheduledTask, "id" | "projectId">,
>({
  bot,
  threads,
  routingDecisions,
  scheduledTasks,
  now,
}: {
  bot: { readonly id: ProjectId; readonly lookAround: Pick<Bot["lookAround"], "taskId"> };
  threads: readonly T[];
  routingDecisions: readonly { readonly threadId: ThreadId; readonly status: string }[];
  scheduledTasks: readonly S[];
  now: number;
}) {
  const pending = new Set(
    routingDecisions.filter((item) => item.status === "pending").map((item) => item.threadId),
  );
  const children = new Map<ThreadId, T[]>();
  const queue: T[] = [];
  for (const thread of threads) {
    if (thread.deletedAt || thread.archivedAt) continue;
    if (thread.projectId === bot.id) queue.push(thread);
    else if (thread.lineage.parentThreadId) {
      const id = thread.lineage.parentThreadId;
      const siblings = children.get(id);
      if (siblings) siblings.push(thread);
      else children.set(id, [thread]);
    }
  }
  const needsYou: T[] = [];
  const working: T[] = [];
  const done: T[] = [];
  const seen = new Set<ThreadId>();
  for (const thread of queue) {
    if (seen.has(thread.id)) continue;
    seen.add(thread.id);
    for (const child of children.get(thread.id) ?? []) queue.push(child);
    const status =
      thread.runtime?.status === "idle" || !thread.runtime
        ? thread.latestRun?.status
        : thread.runtime.status;
    if (
      thread.hasPendingApprovals ||
      thread.hasPendingUserInput ||
      pending.has(thread.id) ||
      status === "failed" ||
      status === "cancelled" ||
      status === "interrupted"
    )
      needsYou.push(thread);
    else if (
      backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks ?? []) ||
      (status && status !== "completed" && status !== "rolled_back")
    )
      working.push(thread);
    else if (status === "completed" && finishedAt(thread) >= now - 7 * 86400000) done.push(thread);
  }
  return {
    needsYou: needsYou.sort(newestFirst),
    working: working.sort(newestFirst),
    done: done.sort((a, b) => finishedAt(b) - finishedAt(a)).slice(0, 20),
    schedules: scheduledTasks.filter(
      (task) => task.projectId === bot.id && task.id !== bot.lookAround.taskId,
    ),
  };
}
