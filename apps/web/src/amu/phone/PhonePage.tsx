import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type Bot,
  type EnvironmentId,
  type PhoneCard,
  type ThreadId,
  type MessageId,
  type PhoneThreads,
  isListedThreadLineage,
} from "@t3tools/contracts";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import { useEffect, useState, useRef } from "react";
import { newMessageId } from "../../lib/utils";
import {
  useConnectedEnvironmentIds,
  usePrimaryEnvironmentId,
  useEnvironmentIdentities,
} from "../../state/environments";
import { useEnvironmentScope, useEnvironmentsWithScope } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { environmentSnapshotAtom } from "../../state/shell";
import { threadEnvironment } from "../../state/threads";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { useAtomCommand } from "../../state/use-atom-command";
import { useNowMinute } from "../../hooks/useNowMinute";
import { threadActivity } from "./inbox";
import { cardKey, safeInline, type Action, applyMarks, pendingVersions, botOwners } from "./work";
import { hideDesk, showDesk } from "./deskStore";
import { Videos } from "./Videos";
import { PhoneView, type Chat, type Tab } from "./PhoneView";

export function PhonePage() {
  const primary = usePrimaryEnvironmentId();
  const identities = useEnvironmentIdentities();
  const readable = useEnvironmentsWithScope(identities, AuthOrchestrationReadScope);
  const choices = identities.filter((e) => readable.has(e.environmentId));
  const [selected, choose] = useState<EnvironmentId>();
  const id = selected ?? primary;
  if (!id) return <p>接続を確認しています…</p>;
  const picker =
    choices.length > 1 || selected ? (
      <label>
        接続先　
        <select
          value={id}
          onChange={(event) =>
            choose(choices.find((e) => e.environmentId === event.target.value)?.environmentId)
          }
        >
          {!readable.has(id) && <option value={id}>接続を確認中</option>}
          {choices.map((e) => (
            <option key={e.environmentId} value={e.environmentId}>
              {e.label}
            </option>
          ))}
        </select>
      </label>
    ) : null;
  return <WorkDesk mode="phone" key={id} environmentId={id} picker={picker} />;
}
const quiet = { reportFailure: false };
export function WorkDesk({
  environmentId,
  mode,
  picker,
}: {
  environmentId: EnvironmentId;
  mode: "home" | "phone" | "panel";
  picker?: React.ReactNode;
}) {
  const identities = useEnvironmentIdentities();
  const label = identities.find((e) => e.environmentId === environmentId)?.label;
  const readable = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const connected = useConnectedEnvironmentIds().includes(environmentId);
  const canSend = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope) && connected;
  const snapshot = useAtomValue(environmentSnapshotAtom(environmentId));
  const liveBots = useEnvironmentQuery(
    connected && readable ? serverEnvironment.botsLive({ environmentId, input: {} }) : null,
  );
  const canOpenHome = useAtomValue(serverEnvironment.openBotHome.permissionAtom(environmentId));
  const [lastBots, saveBots] = useState<{ updated: number; data: readonly Bot[] } | null>(null);
  if (liveBots.data && lastBots?.updated !== liveBots.dataUpdatedAt)
    saveBots({ updated: liveBots.dataUpdatedAt, data: liveBots.data });
  const bots = liveBots.data ?? lastBots?.data ?? [];
  const routing = useEnvironmentQuery(
    connected && readable ? serverEnvironment.routingLive({ environmentId, input: {} }) : null,
  );
  const marks = useEnvironmentQuery(
    connected && readable ? serverEnvironment.phoneMarks({ environmentId, input: {} }) : null,
  );
  const editMark = useAtomCommand(serverEnvironment.setPhoneMark, quiet);
  const canMark = useAtomValue(serverEnvironment.setPhoneMark.permissionAtom(environmentId));
  const restore = useOrchestrationCommand(threadEnvironment.unsnooze, quiet);
  const refreshMarks = marks.refresh;
  useEffect(() => {
    if (!connected || !readable) return;
    const update = () => {
      if (!document.hidden) refreshMarks();
    };
    const timer = setInterval(update, 30000);
    document.addEventListener("visibilitychange", update);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [connected, readable, refreshMarks]);
  const navigate = useNavigate();
  const open = (threadId: ThreadId) => {
    if (mode !== "phone") {
      if (window.innerWidth <= 1050) hideDesk();
      else showDesk(environmentId);
    }
    void navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });
  };
  const home = useAtomCommand(serverEnvironment.openBotHome, quiet);
  const start = useOrchestrationCommand(threadEnvironment.startTurn, quiet);
  const approval = useOrchestrationCommand(threadEnvironment.respondToApproval, quiet);
  const answer = useOrchestrationCommand(threadEnvironment.respondToUserInput, quiet);
  const query = useAtomQueryRunner(serverEnvironment.phoneInbox, { ...quiet, refresh: true });
  const [tab, setTab] = useState<Tab>("返事待ち");
  const [receipts, setReceipts] = useState(new Map<ThreadId, string>());
  const [revision, bump] = useState(0);
  const [error, fail] = useState("");
  const [checked, setChecked] = useState<string | null>(null);
  const [cards, setCards] = useState<readonly PhoneCard[]>([]);
  const now = Date.parse(useNowMinute() + ":00Z");
  const threads = snapshot?.threads ?? [];
  const names = new Map(snapshot?.projects.map((p) => [p.id, p.title]));
  const index = new Map(threads.map((t) => [t.id, t]));
  const chats = new Map<ThreadId, Chat>();
  const requests: { input: PhoneThreads["threads"][number]; version: string }[] = [];
  const decisions: PhoneCard[] = [];
  const owners = new Map<string, Bot>(bots.map((b) => [b.id, b]));
  const botIds = new Set(owners.keys());
  const elapsed = (d: (typeof threads)[number]["updatedAt"]) => now - DateTime.toEpochMillis(d);
  const day = 86400000;
  for (const t of threads) {
    if (t.deletedAt || t.archivedAt) continue;
    const child = !isListedThreadLineage(t.lineage);
    const parent =
      child && t.lineage.parentThreadId ? index.get(t.lineage.parentThreadId) : undefined;
    const related = botOwners(t, index, botIds);
    const bot = owners.get(t.projectId);
    const delegated = related[0] ? owners.get(related[0]) : undefined;
    const source =
      bot?.name ??
      (delegated ? delegated.name + "からの依頼" : undefined) ??
      (t.createdBy === "user" ? "直接の依頼" : t.createdBy === "agent" ? "AIからの依頼" : "案件");
    const tasks = (t.pendingBackgroundTasks ?? []).map(
      (task) => task.description ?? "バックグラウンド作業",
    );
    const { working: active, checkReply } = threadActivity(
      t.activeRunId,
      backgroundWorkHoldsCompletion(t.pendingBackgroundTasks ?? []) ? 1 : 0,
      elapsed(t.updatedAt),
    );
    const activity = t.activityRunStatus ?? t.status;
    const working = active || activity === "waiting" || activity === "running";
    const accepted =
      receipts.get(t.id) === JSON.stringify([t.latestRunId, t.latestRunCompletedAt, t.status]) &&
      !working &&
      t.status !== "failed" &&
      t.status !== "interrupted" &&
      t.status !== "cancelled";
    const recent = elapsed(t.updatedAt) <= 14 * day;
    const pending = t.pendingRuntimeRequest;
    const snoozed =
      t.snoozedUntil && elapsed(t.snoozedUntil) < 0
        ? DateTime.formatIso(t.snoozedUntil)
        : undefined;
    const result =
      t.status === "completed" && t.latestRunCompletedAt && recent
        ? DateTime.formatIso(t.latestRunCompletedAt)
        : undefined;
    const stop =
      t.status === "failed"
        ? "失敗しました。元のチャットで原因と再試行の可否を確認してください。"
        : t.status === "interrupted"
          ? "中断しました。続きは元のチャットで確認できます。"
          : t.status === "cancelled"
            ? "停止しました。自動では再開しません。"
            : undefined;
    chats.set(t.id, {
      id: t.id,
      project: names.get(t.projectId) ?? "案件",
      title: t.title,
      source,
      botIds: related,
      runId: t.latestRunId ?? undefined,
      parent: parent?.title,
      updated: DateTime.formatIso(t.updatedAt),
      start: working
        ? DateTime.formatIso(
            t.activityRunStartedAt ?? t.latestRunStartedAt ?? t.latestRunRequestedAt ?? t.updatedAt,
          )
        : undefined,
      queued:
        accepted || activity === "queued" || activity === "preparing" || activity === "starting",
      tasks,
      snoozed,
      result,
      stop: recent ? stop : undefined,
    });
    if (pending || (checkReply && t.settledOverride !== "settled") || snoozed) {
      requests.push({
        input: { threadId: t.id, ...(pending ? { requestId: pending.id } : {}) },
        version: JSON.stringify([
          DateTime.formatIso(t.updatedAt),
          t.visibleItemCount,
          t.latestRunId,
          pending?.id,
        ]),
      });
    }
  }
  for (const decision of routing.data?.decisions ?? []) {
    if (decision.status === "pending" && chats.has(decision.threadId)) {
      decisions.push({
        threadId: decision.threadId,
        kind: "chat",
        text: "担当を選んでください　" + decision.categoryLabel,
        at: decision.createdAt,
      });
    }
  }
  const incoming = [...cards, ...decisions].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const versions = pendingVersions(incoming);
  applyMarks(chats, marks.data ?? [], versions, index, now);
  // Fetch only changed shells; never expose a partial batch as an empty inbox.
  const cache = useRef(new Map<ThreadId, { version: string; rows: PhoneCard[] }>());
  const key = JSON.stringify({ requests, revision });
  const loading = checked !== key;
  const ready = !!snapshot && connected && readable;
  useEffect(() => {
    if (!ready) {
      cache.current.clear();
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        const all: typeof requests = JSON.parse(key).requests;
        const changed = all.filter(
          (r) => cache.current.get(r.input.threadId)?.version !== r.version,
        );
        for (let i = 0; i < changed.length; i += 64) {
          const batch = changed.slice(i, i + 64);
          const result = await query({
            environmentId,
            input: { threads: batch.map((r) => r.input) },
          });
          if (cancelled) return;
          if (result._tag === "Failure") {
            fail("返事待ちを取得できません。前回の内容です。更新してください。");
            setChecked(key);
            return;
          }
          for (const r of batch)
            cache.current.set(r.input.threadId, {
              version: r.version,
              rows: result.value.filter((c) => c.threadId === r.input.threadId),
            });
        }
        const ids = new Set(all.map((r) => r.input.threadId));
        for (const id of cache.current.keys()) if (!ids.has(id)) cache.current.delete(id);
        const rows = all.flatMap((r) => cache.current.get(r.input.threadId)?.rows ?? []);
        setCards(rows);
        setChecked(key);
      })();
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [ready, key, environmentId, query]);
  const locks = useRef(new Set<string>());
  const refresh = (id?: ThreadId) => {
    if (id) cache.current.delete(id);
    else cache.current.clear();
    fail("");
    bump((n) => n + 1);
  };
  async function change(id: ThreadId, action: Action) {
    if (!canSend || !ready || loading || error || locks.current.has(id)) return;
    locks.current.add(id);
    try {
      const t = index.get(id);
      if (!t || !canMark) return;
      const stored = marks.data?.find((row) => row.threadId === id);
      const version =
        action === "later"
          ? versions.get(id)
          : action === "confirm"
            ? t.latestRunId
            : stored?.version;
      const native = action === "restore" && t.snoozedUntil && elapsed(t.snoozedUntil) < 0;
      if (!version && !native) return;
      const result = native
        ? await restore({ environmentId, input: { threadId: id, reason: "user" } })
        : await editMark({
            environmentId,
            input: {
              threadId: id,
              action,
              version: version!,
              ...(action === "confirm" && t.latestRunId ? { runId: t.latestRunId } : {}),
            },
          });
      if (result._tag === "Success") refreshMarks();
      else fail("仕事の状態を変更できませんでした。更新して元のチャットを確認してください。");
    } finally {
      locks.current.delete(id);
    }
  }
  async function send(threadId: ThreadId, text: string, expectedReplyId?: MessageId) {
    const t = index.get(threadId);
    if (!canSend || !ready || !t || t.archivedAt || t.deletedAt) return false;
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
    const id = cardKey(card);
    if (!canSend || !ready || loading || error || !safeInline(card) || locks.current.has(id))
      return false;
    locks.current.add(id);
    try {
      const ok = await dispatch(card, value);
      if (ok && (card.kind === "question" || card.kind === "reply" || value === "accept")) {
        const t = index.get(card.threadId);
        const previous = JSON.stringify([t?.latestRunId, t?.latestRunCompletedAt, t?.status]);
        setReceipts((existing) => new Map(existing).set(card.threadId, previous));
      }
      refresh(card.threadId);
      if (!ok) fail("受付を確認できません。別の端末での回答や送信先を確認し、更新してください。");
      return ok;
    } finally {
      locks.current.delete(id);
    }
  }
  async function dispatch(card: PhoneCard, value: string) {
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
    if (!canOpenHome || !connected) {
      if (bot.homeThreadId) open(bot.homeThreadId);
      return;
    }
    const result = await home({ environmentId, input: { botId: bot.id } });
    if (result._tag === "Success") open(result.value);
    else fail("ホームを開けませんでした。");
  }
  if (connected && !readable)
    return (
      <div>
        {picker}
        <p role="status">この接続先の閲覧権限を確認してください。</p>
        {mode === "panel" && <button onClick={hideDesk}>閉じる</button>}
      </div>
    );
  return (
    <PhoneView
      label={identities.length > 1 ? (label ?? environmentId) : undefined}
      picker={picker}
      environmentId={environmentId}
      mode={mode}
      change={change}
      tab={tab}
      select={setTab}
      botsError={!!liveBots.error}
      canOpenHome={canOpenHome}
      bots={bots}
      consult={consult}
      connected={connected}
      canSend={
        canSend &&
        ready &&
        !loading &&
        !error &&
        !routing.error &&
        !!routing.data &&
        !!marks.data &&
        !marks.error
      }
      loading={
        loading || !ready || (!routing.data && !routing.error) || (!marks.data && !marks.error)
      }
      error={
        error ||
        (marks.error ? "保留・完了の記録を取得できません。更新してください。" : "") ||
        (routing.error ? "担当選択の状況を読み取れません。更新してください。" : "")
      }
      refresh={() => {
        if (!connected) {
          window.location.reload();
          return;
        }
        refresh();
        routing.refresh();
        refreshMarks();
        liveBots.refresh();
      }}
      chats={chats}
      cards={incoming}
      open={open}
      answer={respond}
      video={
        <Videos
          active={tab === "動画"}
          connected={connected}
          environmentId={environmentId}
          ids={threads
            .filter(
              (t) => chats.has(t.id) && DateTime.toEpochMillis(t.updatedAt) >= now - 14 * 86400000,
            )
            .map((t) => t.id)}
          chats={chats}
          canSend={canSend}
          send={send}
        />
      }
    />
  );
}
