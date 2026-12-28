import type { PhoneCard, ThreadId, PhoneMark } from "@t3tools/contracts";
import { replyChoices } from "./inbox";

export type Chat = {
  id: ThreadId;
  project: string;
  title: string;
  parent?: string | undefined;
  start?: string | undefined;
  tasks: string[];
  source?: string | undefined;
  botIds?: readonly string[] | undefined;
  runId?: string | undefined;
  updated?: string | undefined;
  stop?: string | undefined;
  queued?: boolean | undefined;
  snoozed?: string | undefined;
  confirmed?: string | undefined;
  result?: string | undefined;
};
export const states = [
  "返事待ち",
  "停止中",
  "開始・再開待ち",
  "作業中",
  "結果を確認中",
  "あとで",
  "完了",
] as const;
export type WorkState = (typeof states)[number];
export type Filter = "全案件" | WorkState;
export type Action = "later" | "restore" | "confirm" | "undo";
export function cardKey(card: PhoneCard) {
  return JSON.stringify([
    card.threadId,
    card.requestId ?? null,
    card.messageId ?? null,
    card.requestId || card.messageId ? null : [card.kind, card.at, card.text],
  ]);
}

// Match the thread sidebar, including message-capable optional questions.
// A stale request may still be visible without being possible to answer.
function responseGroup(card: PhoneCard) {
  if (card.unavailable) return "unavailable";
  if (card.kind === "reply") {
    const choices = replyChoices(card.text);
    if (!choices) return "ignore";
    return choices.optional ? "optional" : "required";
  }
  return card.optional ? "optional" : "required";
}

export type Job = { chat: Chat; state: WorkState; required: PhoneCard[]; questions: number };
export function summarize(chats: ReadonlyMap<ThreadId, Chat>, cards: readonly PhoneCard[]) {
  // The caller scopes the projection to one authorized environment. Keep the originating
  // thread even if its parent is visible too. A fork or a delegated task can be independent.
  const seen = new Set<string>();
  const grouped = new Map<ThreadId, PhoneCard[]>();
  const optional: PhoneCard[] = [];
  const unavailable: PhoneCard[] = [];
  let waiting = 0,
    questions = 0,
    later = 0;
  for (const card of cards) {
    const key = cardKey(card);
    const chat = chats.get(card.threadId);
    if (!chat || seen.has(key)) continue;
    seen.add(key);
    const group = responseGroup(card);
    if (group === "ignore") continue;
    if (group === "unavailable") {
      unavailable.push(card);
      continue;
    }
    if (group === "optional") {
      if (!chat.snoozed && !chat.confirmed) optional.push(card);
      continue;
    }
    const bucket = grouped.get(chat.id) ?? [];
    bucket.push(card);
    grouped.set(chat.id, bucket);
  }
  const jobs: Job[] = [];
  for (const chat of chats.values()) {
    const required = grouped.get(chat.id) ?? [];
    const count = required.reduce((n, c) => n + (c.questionCount ?? 1), 0);
    let state: WorkState;
    if (chat.snoozed) {
      state = "あとで";
      later++;
    } else if (required.length) {
      state = "返事待ち";
      waiting++;
      questions += count;
    } else if (chat.queued) state = "開始・再開待ち";
    else if (chat.start) state = "作業中";
    else if (chat.stop) state = "停止中";
    else if (chat.confirmed && chat.result) state = "完了";
    else if (chat.result) state = "結果を確認中";
    else continue;
    jobs.push({ chat, state, required, questions: count });
  }
  jobs.sort(
    (a, b) =>
      states.indexOf(a.state) - states.indexOf(b.state) ||
      (b.required[0]?.at ?? b.chat.updated ?? "").localeCompare(
        a.required[0]?.at ?? a.chat.updated ?? "",
      ),
  );
  return { jobs, waiting, questions, later, optional, unavailable };
}

export function safeInline(card: PhoneCard) {
  if (card.unavailable || (card.questionCount ?? 1) > 1) return false;
  switch (card.kind) {
    case "approval":
      return Boolean(card.requestId && card.operation?.value.trim());
    case "question":
      return Boolean(card.requestId && card.questionId);
    case "reply":
      return Boolean(card.messageId && replyChoices(card.text));
    default:
      return false;
  }
}

// A deferral belongs only to the questions that were on screen. The stamp never
// contains the prompt, user input, file names or the operation being approved.
export function pendingVersions(cards: readonly PhoneCard[]) {
  const ids = new Map<ThreadId, Set<string>>();
  for (const card of cards) {
    if (responseGroup(card) !== "required") continue;
    const set = ids.get(card.threadId) ?? new Set<string>();
    set.add(JSON.stringify([card.requestId ?? null, card.messageId ?? null, card.kind, card.at]));
    ids.set(card.threadId, set);
  }
  return new Map([...ids].map(([id, set]) => [id, JSON.stringify([...set].sort())]));
}

export function applyMarks(
  chats: Map<ThreadId, Chat>,
  marks: readonly PhoneMark[],
  versions: Map<ThreadId, string>,
  runs: ReadonlyMap<ThreadId, { latestRunId: string | null }>,
  now: number,
) {
  for (const mark of marks) {
    const chat = chats.get(mark.threadId);
    if (!chat) continue;
    if (
      mark.action === "later" &&
      mark.until &&
      Date.parse(mark.until) > now &&
      versions.get(chat.id) === mark.version
    ) {
      chat.snoozed = mark.until;
    }
    if (
      mark.action === "confirm" &&
      chat.result &&
      runs.get(chat.id)?.latestRunId === mark.version &&
      !versions.has(chat.id)
    ) {
      chat.confirmed = mark.at;
    }
  }
}

type Ancestor = {
  id: ThreadId;
  projectId: string;
  lineage: { parentThreadId: ThreadId | null };
  archivedAt: unknown;
  deletedAt: unknown;
};
export function botOwners(
  thread: Ancestor,
  threads: ReadonlyMap<ThreadId, Ancestor>,
  bots: ReadonlySet<string>,
) {
  const result = new Set<string>();
  const seen = new Set<ThreadId>();
  let current: Ancestor | undefined = thread;
  while (current && !seen.has(current.id) && !current.archivedAt && !current.deletedAt) {
    seen.add(current.id);
    if (bots.has(current.projectId)) result.add(current.projectId);
    current = current.lineage.parentThreadId
      ? threads.get(current.lineage.parentThreadId)
      : undefined;
  }
  return [...result];
}
