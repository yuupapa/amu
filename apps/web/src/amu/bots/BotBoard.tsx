import { Link } from "@tanstack/react-router";
import { deriveBotBoard } from "@t3tools/client-runtime/state/botBoard";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  presentThreadShell,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { Bot, EnvironmentId } from "@t3tools/contracts";
import { ChevronRightIcon, MessagesSquareIcon } from "lucide-react";
import { mochiState, type MochiState } from "./mochiAppearance";
import { type ReactNode, useMemo, useState } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { useArchivedThreadSnapshots } from "../../lib/archivedThreadsState";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useProjects, useThreadShells, useThreadShellsForProjectRefs } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentShellHasSnapshot } from "../../state/shell";
import { BotLookAround, BotSchedules } from "./BotSchedules";
import { projectBotChats } from "./botPresentation";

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

export function BotChats({ bot, environmentId }: { bot: Bot; environmentId: EnvironmentId }) {
  return (
    <Dialog>
      <DialogTrigger render={<Button variant="outline" />}>
        <MessagesSquareIcon />
        すべてのチャット
      </DialogTrigger>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>すべてのチャット</DialogTitle>
          <DialogDescription>
            「
            <span translate="no" className="wrap-anywhere">
              {bot.name}
            </span>
            」を Bot にする前の会話もここから開けます。
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <BotChatList bot={bot} environmentId={environmentId} />
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function BotChatList({ bot, environmentId }: { bot: Bot; environmentId: EnvironmentId }) {
  const ready = useEnvironmentShellHasSnapshot(environmentId);
  const refs = useMemo(() => [scopeProjectRef(environmentId, bot.id)], [environmentId, bot.id]);
  const threads = useThreadShellsForProjectRefs(refs);
  const archive = useArchivedThreadSnapshots([environmentId]);
  const archived = useMemo(
    () =>
      archive.snapshots.flatMap((entry) =>
        entry.snapshot.threads
          .filter((thread) => thread.projectId === bot.id)
          .map((thread) => presentThreadShell(entry.environmentId, thread)),
      ),
    [archive.snapshots, bot.id],
  );
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(50);
  const chats = useMemo(
    () => projectBotChats(threads, environmentId, bot.id, query, archived),
    [threads, environmentId, bot.id, query, archived],
  );
  if (!ready)
    return (
      <p role="status">チャットを読み込んでいます。表示されない場合は接続を確認してください。</p>
    );
  return (
    <div className="space-y-3 text-sm">
      <Input
        type="search"
        aria-label="チャットを検索"
        placeholder="タイトルで検索"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setLimit(50);
        }}
      />
      {archive.error ? (
        <p role="alert">
          アーカイブ済みの会話を取得できませんでした。{" "}
          <Button variant="outline" size="sm" onClick={archive.refresh}>
            再読み込み
          </Button>
        </p>
      ) : archive.isLoading ? (
        <p role="status">アーカイブ済みの会話を読み込んでいます。少しお待ちください。</p>
      ) : null}
      {chats.length === 0 && (archive.isLoading || archive.error) ? null : chats.length === 0 ? (
        <p role="status">
          {query.trim()
            ? "該当するチャットがありません。別の言葉で検索してください。"
            : "会話はまだありません。ホームチャットから始めてください。"}
        </p>
      ) : (
        <>
          <p role="status">{chats.length}件</p>
          <ul className="divide-y">
            {chats.slice(0, limit).map((thread) => (
              <li key={thread.id}>
                <Link
                  to="/$environmentId/$threadId"
                  params={{ environmentId, threadId: thread.id }}
                  className="flex items-center gap-2 rounded-lg px-2 py-2 hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <span translate="no" className="min-w-0 flex-1 wrap-anywhere">
                    {thread.title}
                  </span>
                  {thread.archivedAt && <span className="text-xs">アーカイブ済み</span>}
                  <time className="shrink-0 text-xs" dateTime={thread.updatedAt}>
                    {timestamp.format(Date.parse(thread.updatedAt))}
                  </time>
                </Link>
              </li>
            ))}
          </ul>
          {chats.length > limit && (
            <Button variant="outline" onClick={() => setLimit((value) => value + 50)}>
              さらに表示
            </Button>
          )}
        </>
      )}
    </div>
  );
}

export function BotBoard({
  renderOverview,
  environmentId,
  bot,
  connected,
}: {
  environmentId: EnvironmentId;
  bot: Bot;
  connected: boolean;
  renderOverview: (state: MochiState) => ReactNode;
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
      {renderOverview(ready && connected ? mochiState(board, Date.parse(minute + ":00Z")) : "idle")}
      {!connected && <p role="alert">接続が切れました。再接続後に最新の状態を確認してください。</p>}
      {routing.error && (
        <p role="alert">
          確認が必要な仕事の一部を取得できませんでした。{" "}
          <Button variant="outline" size="sm" onClick={routing.refresh}>
            再読み込み
          </Button>
        </p>
      )}
      {!ready && <p role="status">チャットを読み込んでいます。少しお待ちください。</p>}
      {ready &&
        (
          [
            [
              "needsYou",
              "確認が必要",
              "確認が必要な仕事はありません。ホームチャットで仕事を頼めます。",
            ],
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
                <p role="status">確認が必要な仕事を探しています。少しお待ちください。</p>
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
                          <span className="shrink-0 text-sm font-medium text-foreground">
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
      {connected && schedules.isSuccess && (
        <BotLookAround
          environmentId={environmentId}
          bot={bot}
          task={schedules.data?.tasks.find(
            (item) => item.id === bot.lookAround.taskId && item.projectId === bot.id,
          )}
          refresh={schedules.refresh}
        />
      )}
    </>
  );
}
