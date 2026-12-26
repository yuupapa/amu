import { useAtomValue } from "@effect/atom-react";
import type { Bot, EnvironmentId, ScheduledTask, ScheduledTaskSchedule } from "@t3tools/contracts";
import { Link, useBlocker } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import { ScheduledTaskEditorDialog } from "~/components/settings/ScheduledTasksSettings";
import { SettingsScopeProvider } from "~/components/settings/SettingsScopeContext";
import { taskToDraft } from "~/components/settings/scheduledTasksSettings.logic";
import { Button } from "~/components/ui/button";
import { requestConfirmDialog } from "~/confirmDialog";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { botScheduleDefaults } from "./botScheduleDefaults";

function describeSchedule(schedule: ScheduledTaskSchedule) {
  if (schedule.type === "webhook") return "Webhook を受けたとき";
  if (schedule.type === "interval") {
    return schedule.everyMs % 60_000 === 0
      ? `${schedule.everyMs / 60_000}分ごと`
      : `${schedule.everyMs / 1_000}秒ごと`;
  }
  const days = schedule.weekdays;
  const when =
    !days?.length || days.length === 7
      ? "毎日"
      : days.map((day) => "日月火水木金土"[day]).join("・");
  return `${when} ${schedule.timeOfDay}`;
}

async function discard() {
  const message = "定期実行の変更を保存せずに閉じますか？";
  return (
    (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message)
  );
}

export function BotSchedules({
  environmentId,
  bot,
  tasks,
  ready,
}: {
  environmentId: EnvironmentId;
  bot: Bot;
  tasks: readonly ScheduledTask[];
  ready: boolean;
}) {
  const [editor, setEditor] = useState<
    | { task: ScheduledTask }
    | { task: null; defaults: ReturnType<typeof botScheduleDefaults> }
    | null
  >(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const canOpen = useAtomValue(serverEnvironment.openBotHome.permissionAtom(environmentId));
  const canEdit = useAtomValue(serverEnvironment.upsertScheduledTask.permissionAtom(environmentId));
  const canToggle = useAtomValue(
    serverEnvironment.setScheduledTaskEnabled.permissionAtom(environmentId),
  );
  const openHome = useAtomCommand(serverEnvironment.openBotHome, { reportFailure: false });
  const toggle = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    reportFailure: false,
  });
  useBlocker({
    disabled: editor === null,
    shouldBlockFn: async () => !(await discard()),
  });

  async function add() {
    if (busy) return;
    setBusy(true);
    setError("");
    // Resolve again in case another client has archived the home since this page opened.
    const result = await openHome({ environmentId, input: { botId: bot.id } });
    setBusy(false);
    if (result._tag === "Failure") {
      setError("ホームチャットを確認できませんでした。フォルダと接続を確認してください。");
      return;
    }
    setEditor({ task: null, defaults: botScheduleDefaults(bot, result.value) });
  }

  async function pauseOrResume(task: ScheduledTask) {
    if (busy) return;
    setBusy(true);
    setError("");
    const result = await toggle({ environmentId, input: { id: task.id, enabled: !task.enabled } });
    setBusy(false);
    if (result._tag === "Failure") {
      setError("定期実行の状態を変更できませんでした。接続を確認してもう一度お試しください。");
    }
  }

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">定期実行</h2>
        <Button
          size="sm"
          variant="outline"
          disabled={!ready || !canOpen || !canEdit || busy || bot.folderStatus === "missing"}
          onClick={add}
        >
          <PlusIcon />
          追加
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {ready && !tasks.length && (
        <p className="text-sm text-muted-foreground">
          定期実行はありません。「追加」でホームチャットに仕事を予約できます。
        </p>
      )}
      {tasks.map((task) => (
        <div
          key={task.id}
          className="flex flex-wrap items-center justify-between gap-2 border-b pb-3"
        >
          <div className="min-w-0 space-y-1 text-sm">
            {task.threadId ? (
              <Link
                translate="no"
                className="wrap-anywhere hover:underline"
                to="/$environmentId/$threadId"
                params={{ environmentId, threadId: task.threadId }}
              >
                {task.title}
              </Link>
            ) : (
              <p translate="no" className="wrap-anywhere">
                {task.title}
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              {describeSchedule(task.schedule)}
              {!task.enabled && " · 一時停止中"}
              {task.lastRunStatus === "failed" && (
                <span className="text-destructive"> · 前回失敗</span>
              )}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={busy || !canToggle || (!task.enabled && bot.folderStatus === "missing")}
              onClick={() => pauseOrResume(task)}
            >
              {task.enabled ? "一時停止" : "再開"}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy || !canEdit}
              onClick={() => setEditor({ task })}
            >
              編集
            </Button>
          </div>
        </div>
      ))}
      {editor && (
        <SettingsScopeProvider search={{ machine: environmentId }} onChange={() => {}}>
          <ScheduledTaskEditorDialog
            initialEnvironmentId={environmentId}
            task={editor.task}
            binding={editor.task ? taskToDraft(editor.task) : editor.defaults}
            onClose={async (dirty) => {
              if (!dirty || (await discard())) setEditor(null);
            }}
          />
        </SettingsScopeProvider>
      )}
    </section>
  );
}
