import { BOT_LOOK_AROUND_ERRORS, type Bot, type ScheduledTask } from "@t3tools/contracts";

export function lookAroundChange({
  wasEnabled,
  enabled,
  driver,
  changedModel,
  folderStatus,
  canEdit,
}: {
  wasEnabled: boolean;
  enabled: boolean;
  driver: string | undefined;
  changedModel: boolean;
  folderStatus: Bot["folderStatus"];
  canEdit: boolean;
}) {
  if (wasEnabled !== enabled && !canEdit) return "forbidden";
  if (enabled && (!wasEnabled || changedModel) && driver !== "codex" && driver !== "claudeAgent")
    return "unsupported";
  if (wasEnabled === enabled) return "unchanged";
  if (!enabled) return "disable";
  return folderStatus === "ok" ? "enable" : "missing";
}

const safeErrors = new Set<string>(Object.values(BOT_LOOK_AROUND_ERRORS));

export function lookAroundStatus(
  task: Pick<ScheduledTask, "enabled" | "lastRunStatus" | "lastRunError" | "nextRunAt">,
) {
  const status = {
    never: "オン",
    running: "報告待ち",
    failed: "前回失敗",
    succeeded: "報告済み",
  };
  return {
    canRun: task.enabled && task.lastRunStatus !== "running",
    status: task.enabled ? status[task.lastRunStatus] : "一時停止中",
    nextRunAt:
      task.enabled && task.nextRunAt && Number.isFinite(Date.parse(task.nextRunAt))
        ? task.nextRunAt
        : null,
    error:
      task.lastRunStatus !== "failed"
        ? null
        : task.lastRunError && safeErrors.has(task.lastRunError)
          ? task.lastRunError
          : "見回りに失敗しました。接続とフォルダを確認して、もう一度実行してください。",
  };
}

// Keep the lock until the live list removes the suggestion or advances to the next run.
export function createSuggestionGuard() {
  let locked = false;
  return async (action: () => Promise<boolean>) => {
    if (locked) return;
    locked = true;
    let succeeded = false;
    try {
      succeeded = await action();
    } finally {
      locked = succeeded;
    }
  };
}
