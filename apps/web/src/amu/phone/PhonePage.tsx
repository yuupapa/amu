import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import {
  AuthOrchestrationOperateScope,
  type Bot,
  type EnvironmentId,
  type PhoneCard,
  type ThreadId,
  type MessageId,
  type PhoneThreads,
  isListedThreadLineage,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { useEffect, useState } from "react";
import { newMessageId } from "../../lib/utils";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { environmentSnapshotAtom } from "../../state/shell";
import { threadEnvironment } from "../../state/threads";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { useAtomCommand } from "../../state/use-atom-command";
import { useNowMinute } from "../../hooks/useNowMinute";
import { threadActivity, unseenFailure } from "./inbox";
import { Videos } from "./Videos";
import { PhoneView, type Chat, type Tab } from "./PhoneView";

export function PhonePage() {
  const id = usePrimaryEnvironmentId();
  return id ? <Connected key={id} environmentId={id} /> : <p>接続を確認しています…</p>;
}
const quiet = { reportFailure: false };
function Connected({ environmentId }: { environmentId: EnvironmentId }) {
  const connected = useConnectedEnvironmentIds().includes(environmentId);
  const canSend = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope) && connected;
  const snapshot = useAtomValue(environmentSnapshotAtom(environmentId));
  const liveBots = useEnvironmentQuery(
    connected ? serverEnvironment.botsLive({ environmentId, input: {} }) : null,
  );
  const [lastBots, saveBots] = useState<{ updated: number; data: readonly Bot[] } | null>(null);
  if (liveBots.data && lastBots?.updated !== liveBots.dataUpdatedAt)
    saveBots({ updated: liveBots.dataUpdatedAt, data: liveBots.data });
  const bots = liveBots.data ?? lastBots?.data ?? [];
  const navigate = useNavigate();
  const open = (threadId: ThreadId) =>
    void navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });
  const home = useAtomCommand(serverEnvironment.openBotHome, quiet);
  const start = useOrchestrationCommand(threadEnvironment.startTurn, quiet);
  const approval = useOrchestrationCommand(threadEnvironment.respondToApproval, quiet);
  const answer = useOrchestrationCommand(threadEnvironment.respondToUserInput, quiet);
  const query = useAtomQueryRunner(serverEnvironment.phoneInbox, { ...quiet, refresh: true });
  const [tab, setTab] = useState<Tab>("返事待ち");
  const [revision, bump] = useState(0);
  const [error, fail] = useState("");
  const [loading, busy] = useState(true);
  const [cards, setCards] = useState<readonly PhoneCard[]>([]);
  const now = Date.parse(useNowMinute() + ":00Z");
  const threads = snapshot?.threads ?? [];
  const names = new Map(snapshot?.projects.map((p) => [p.id, p.title]));
  const index = new Map(threads.map((t) => [t.id, t]));
  const chats = new Map<ThreadId, Chat>();
  const requests: PhoneThreads["threads"][number][] = [];
  const failures: PhoneCard[] = [];
  const changes: string[] = [];
  for (const t of threads) {
    const excluded =
      t.archivedAt ||
      t.settledOverride === "settled" ||
      (t.snoozedUntil && DateTime.toEpochMillis(t.snoozedUntil) > now);
    const child = !isListedThreadLineage(t.lineage);
    const parent =
      child && t.lineage.parentThreadId ? index.get(t.lineage.parentThreadId)?.title : undefined;
    const tasks = (t.pendingBackgroundTasks ?? []).map(
      (task) => task.description ?? "バックグラウンド作業",
    );
    const { working, checkReply } = threadActivity(
      t.activeRunId,
      tasks.length,
      now - DateTime.toEpochMillis(t.updatedAt),
    );
    const start = working
      ? DateTime.formatIso(
          t.activityRunStartedAt ?? t.latestRunStartedAt ?? t.latestRunRequestedAt ?? t.updatedAt,
        )
      : undefined;
    chats.set(t.id, {
      id: t.id,
      project: names.get(t.projectId) ?? "案件",
      title: t.title,
      parent,
      start: excluded ? undefined : start,
      tasks,
    });
    if (excluded) continue;
    const pending = t.pendingRuntimeRequest;
    if (pending || checkReply) {
      requests.push({ threadId: t.id, ...(pending ? { requestId: pending.id } : {}) });
      changes.push(
        DateTime.formatIso(t.updatedAt),
        String(t.visibleItemCount),
        t.latestRunId ?? "",
      );
    }
    if (
      !pending &&
      t.status === "failed" &&
      t.latestRunCompletedAt &&
      unseenFailure(
        now,
        DateTime.toEpochMillis(t.latestRunCompletedAt),
        t.lastVisitedAt ? DateTime.toEpochMillis(t.lastVisitedAt) : null,
        child,
      )
    ) {
      failures.push({
        threadId: t.id,
        kind: "chat",
        text: "作業に失敗しました",
        at: DateTime.formatIso(t.latestRunCompletedAt),
      });
    }
  }
  const key = JSON.stringify({ requests, changes, revision });
  const ready = !!snapshot && connected;
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        busy(true);
        fail("");
        const batch: PhoneThreads["threads"] = JSON.parse(key).requests;
        const rows: PhoneCard[] = [];
        for (let i = 0; i < batch.length; i += 64) {
          const result = await query({ environmentId, input: { threads: batch.slice(i, i + 64) } });
          if (cancelled) return;
          if (result._tag === "Failure") {
            fail("返事待ちを取得できません。更新してください。");
            busy(false);
            return;
          }
          rows.push(...result.value);
        }
        setCards(rows);
        busy(false);
      })();
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [ready, key, environmentId, query]);
  async function send(threadId: ThreadId, text: string, expectedReplyId?: MessageId) {
    const t = index.get(threadId);
    if (!canSend || !t) return false;
    const result = await start({
      environmentId,
      input: {
        threadId,
        message: { messageId: newMessageId(), role: "user", text, attachments: [] },
        runtimeMode: t.runtimeMode,
        interactionMode: t.interactionMode,
        dispatchMode: "queue",
        ...(expectedReplyId ? { expectedReplyId } : {}),
      },
    });
    return result._tag === "Success";
  }
  async function respond(card: PhoneCard, value: string) {
    if (!canSend) return false;
    const { threadId, requestId, questionId, messageId } = card;
    if (messageId) return send(threadId, value, messageId);
    if (!requestId) return false;
    if (card.kind === "approval" && (value === "accept" || value === "decline"))
      return (
        (await approval({ environmentId, input: { threadId, requestId, decision: value } }))
          ._tag === "Success"
      );
    return (
      !!questionId &&
      (
        await answer({
          environmentId,
          input: { threadId, requestId, answers: { [questionId]: value } },
        })
      )._tag === "Success"
    );
  }
  async function consult(bot: Bot) {
    if (!canSend) {
      if (bot.homeThreadId) open(bot.homeThreadId);
      return;
    }
    const result = await home({ environmentId, input: { botId: bot.id } });
    if (result._tag === "Success") open(result.value);
    else fail("ホームを開けませんでした。");
  }
  return (
    <PhoneView
      tab={tab}
      select={(next) => {
        const list = bots.filter((b) => b.name === "参謀");
        if (next === "相談" && list.length === 1 && connected) {
          void consult(list[0]!);
          return;
        }
        setTab(next);
      }}
      bots={bots}
      consult={consult}
      connected={connected}
      canSend={canSend}
      loading={loading}
      error={error}
      refresh={() => (connected ? bump((n) => n + 1) : window.location.reload())}
      chats={chats}
      cards={[...cards, ...failures].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))}
      open={open}
      answer={respond}
      video={
        <Videos
          connected={connected}
          environmentId={environmentId}
          ids={threads
            .filter((t) => DateTime.toEpochMillis(t.updatedAt) >= now - 14 * 86400000)
            .map((t) => t.id)}
          chats={chats}
          canSend={canSend}
          send={send}
        />
      }
    />
  );
}
