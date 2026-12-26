import { Link } from "@tanstack/react-router";
import { deriveBotBoard } from "@t3tools/client-runtime/state/botBoard";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { Bot, EnvironmentId } from "@t3tools/contracts";
import { ChevronRightIcon } from "lucide-react";
import { useMemo } from "react";
import { Button } from "../../components/ui/button";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useProjects, useThreadShells } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentShellHasSnapshot } from "../../state/shell";
import { BotSchedules } from "./BotSchedules";

function attention(thread: EnvironmentThreadShell) {
  if (thread.hasPendingApprovals) return "承認待ち";
  if (thread.hasPendingUserInput) return "回答待ち";
  switch (thread.latestRun?.status) {
    case "failed":
      return "失敗";
    case "cancelled":
      return "停止";
    case "interrupted":
      return "中断";
    default:
      return "確認待ち";
  }
}

const timestamp = new Intl.DateTimeFormat("ja-JP", {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

export function BotBoard({
  environmentId,
  bot,
  connected,
}: {
  environmentId: EnvironmentId;
  bot: Bot;
  connected: boolean;
}) {
  const threads = useThreadShells();
  const projects = useProjects();
  const ready = useEnvironmentShellHasSnapshot(environmentId);
  const minute = useNowMinute();
  const routing = useEnvironmentQuery(
    connected ? serverEnvironment.routingLive({ environmentId, input: {} }) : null,
  );
  const schedules = useEnvironmentQuery(
    connected ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} }) : null,
  );
  const names = useMemo(
    () =>
      new Map(
        projects
          .filter((item) => item.environmentId === environmentId)
          .map((item) => [item.id, item.title]),
      ),
    [projects, environmentId],
  );
  const board = useMemo(
    () =>
      deriveBotBoard({
        bot,
        threads: threads.filter((thread) => thread.environmentId === environmentId),
        routingDecisions: routing.data?.decisions ?? [],
        scheduledTasks: schedules.data?.tasks ?? [],
        now: Date.parse(minute + ":00Z"),
      }),
    [bot, threads, environmentId, routing.data, schedules.data, minute],
  );
  return (
    <>
      {!connected && <p role="alert">接続が切れました。再接続後に最新の状態を確認してください。</p>}
      {routing.error && (
        <p role="alert">
          承認待ちの一部を取得できませんでした。{" "}
          <Button variant="outline" size="sm" onClick={routing.refresh}>
            再読み込み
          </Button>
        </p>
      )}
      {!ready && <p role="status">チャットを読み込んでいます。少しお待ちください。</p>}
      {ready &&
        (
          [
            ["needsYou", "承認待ち", "今は確認が必要な仕事はありません。"],
            ["working", "作業中", "ホームチャットを開いて仕事を頼めます。"],
            ["done", "完了", "直近7日間に完了した仕事がここに表示されます。"],
          ] as const
        ).map(([key, title, empty]) => (
          <section key={key} className="space-y-2">
            <h2 className="flex items-baseline gap-2 font-semibold">
              {title}
              <span className="text-xs font-normal text-muted-foreground">
                {key === "done" ? "7日以内・最新20件" : board[key].length + "件"}
              </span>
            </h2>
            {key === "needsYou" && !routing.data && !board.needsYou.length ? (
              routing.error || !connected ? null : (
                <p role="status">承認待ちを確認しています。少しお待ちください。</p>
              )
            ) : board[key].length === 0 ? (
              <p className="text-sm text-muted-foreground">{empty}</p>
            ) : (
              <ul className="divide-y rounded-lg border">
                {board[key].map((thread) => {
                  const time =
                    key === "done"
                      ? (thread.latestRun?.completedAt ?? thread.updatedAt)
                      : thread.updatedAt;
                  return (
                    <li key={thread.id}>
                      <Link
                        to="/$environmentId/$threadId"
                        params={{ environmentId, threadId: thread.id }}
                        className="flex min-w-0 items-center gap-3 rounded-lg px-3 py-2 text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      >
                        <span className="min-w-0 flex-1">
                          <span translate="no" className="block truncate">
                            {thread.title}
                          </span>
                          <span className="flex gap-2 text-xs text-muted-foreground">
                            {thread.projectId !== bot.id && (
                              <span translate="no" className="truncate">
                                {names.get(thread.projectId) ?? "依頼先"}
                              </span>
                            )}
                            <time className="shrink-0" dateTime={time}>
                              {timestamp.format(Date.parse(time))}
                            </time>
                          </span>
                        </span>
                        {key === "needsYou" && (
                          <span className="shrink-0 text-xs text-destructive">
                            {attention(thread)}
                          </span>
                        )}
                        <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        ))}
      {schedules.error ? (
        <p role="alert">
          定期実行を取得できませんでした。{" "}
          <Button variant="outline" size="sm" onClick={schedules.refresh}>
            再読み込み
          </Button>
        </p>
      ) : connected && !schedules.data ? (
        <p role="status">定期実行を読み込んでいます。少しお待ちください。</p>
      ) : null}
      <BotSchedules
        environmentId={environmentId}
        bot={bot}
        tasks={board.schedules}
        ready={connected && schedules.isSuccess}
      />
    </>
  );
}
