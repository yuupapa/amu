import type { Bot, OrchestrationV2Run, ScheduledTask } from "@t3tools/contracts";

export function automationForBot<T extends Pick<ScheduledTask, "id" | "projectId">>(
  bot: Pick<Bot, "id" | "lookAround">,
  tasks: readonly T[],
) {
  const own = tasks.filter((task) => task.projectId === bot.id);
  // The binding and schedule subscriptions can arrive in either order. A stale
  // patrol must never acquire the controls for an ordinary schedule.
  return {
    schedules: own.filter(
      (task) => task.id !== bot.lookAround.taskId && !task.id.startsWith("amu-look-around:"),
    ),
    patrol: bot.lookAround.enabled
      ? own.find((task) => task.id === bot.lookAround.taskId)
      : undefined,
  };
}

type Launch = Pick<ScheduledTask, "threadId" | "lastRunAt" | "lastRunStatus" | "schedule">;
const validTime = (at: string | null) => at !== null && Number.isFinite(Date.parse(at));

export function launchSummary(task: Launch & Pick<ScheduledTask, "enabled" | "nextRunAt">) {
  const launch = {
    never: "未実行",
    running: "起動を確認中",
    succeeded: "起動済み",
    failed: "起動失敗",
  }[task.lastRunStatus];
  const next = !task.enabled
    ? "一時停止中"
    : task.schedule.type === "webhook"
      ? "Webhook の受信時"
      : validTime(task.nextRunAt)
        ? task.nextRunAt
        : "不明";
  const result = {
    never: "未実行",
    running: "起動を確認中",
    succeeded: "不明",
    failed: "起動できませんでした",
  }[task.lastRunStatus];
  const inspect =
    task.lastRunStatus === "succeeded" &&
    task.threadId !== null &&
    validTime(task.lastRunAt) &&
    task.schedule.type !== "webhook";
  return { launch, next, result, inspect };
}

type Run = Pick<OrchestrationV2Run, "threadId" | "userMessageId" | "status" | "queueHeld">;

// ScheduledTaskService.runTask assigns the message ID from the exact fire key.
// A later run of the same chat, even for the same schedule, proves nothing.
export function scheduledRunResult(
  task: Pick<ScheduledTask, "id" | "threadId" | "lastRunAt">,
  runs: readonly Run[],
) {
  if (!task.lastRunAt || !validTime(task.lastRunAt) || !task.threadId) return "不明";
  const key = `scheduled-task-message:${task.id}:${Date.parse(task.lastRunAt)}:`;
  const matches = runs.filter(
    (run) =>
      run.threadId === task.threadId &&
      (run.userMessageId === key + "scheduled" || run.userMessageId === key + "manual"),
  );
  const run = matches.length === 1 ? matches[0] : undefined;
  if (!run) return "不明";
  return {
    preparing: "準備中",
    queued: run.queueHeld ? "再開待ち" : "開始待ち",
    starting: "開始中",
    running: "作業中",
    waiting: "待機中",
    completed: "AIの実行は終了。成果はチャットで確認してください。",
    interrupted: "中断",
    failed: "実行に失敗",
    cancelled: "停止",
    rolled_back: "取り消し済み",
  }[run.status];
}
