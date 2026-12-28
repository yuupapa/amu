import { expect, it } from "@effect/vitest";
import { ThreadId, RuntimeRequestId, MessageId, type PhoneCard } from "@t3tools/contracts";
import { safeInline, summarize, type Chat, applyMarks, pendingVersions, botOwners } from "./work";
const at = "2026-12-28T00:00:00Z";
function chat(n: number): Chat {
  return {
    id: ThreadId.make("chat-" + n),
    project: n === 0 ? "参謀" : "案件",
    title: "仕事" + n,
    source: n === 0 ? "参謀" : n < 6 ? "直接の依頼" : "AIからの依頼",
    tasks: [],
  };
}
function ask(thread: Chat, n: number): PhoneCard {
  return {
    threadId: thread.id,
    kind: "question",
    requestId: RuntimeRequestId.make("ask-" + n),
    questionId: "item",
    text: "選択してください",
    at,
  };
}
it("replays 27 questions across 10 source chats without counting mirrors or optional offers", () => {
  const chats = Array.from({ length: 10 }, (_, n) => chat(n));
  const map = new Map(chats.map((c) => [c.id, c]));
  const cards = [5, 3, 2, 2, 2, 2, 3, 3, 3, 2].flatMap((n, i) =>
    Array.from({ length: n }, (_, j) => ask(chats[i]!, j)),
  );
  const offers = [{ ...ask(chats[0]!, 99), optional: true }];
  expect(summarize(map, [...cards, ...cards, ...offers])).toMatchObject({
    waiting: 10,
    questions: 27,
    optional: offers,
  });
  expect(summarize(map, cards.slice(1))).toMatchObject({ waiting: 10, questions: 26 });
  expect(summarize(map, cards.slice(5))).toMatchObject({ waiting: 9, questions: 22 });
  expect(summarize(map, offers)).toMatchObject({ waiting: 0, questions: 0 });
});
it("keeps incomplete work distinct from verified results and never hides a new request", () => {
  const c = chat(0);
  const state = (fields: Partial<Chat>, cards: PhoneCard[] = []) =>
    summarize(new Map([[c.id, { ...c, ...fields }]]), cards).jobs[0]?.state;
  expect(state({ confirmed: at })).toBeUndefined();
  expect(state({ result: at })).toBe("結果を確認中");
  expect(state({ confirmed: at, result: at })).toBe("完了");
  expect(state({ confirmed: at, result: at }, [ask(c, 2)])).toBe("返事待ち");
  expect(state({ stop: "停止" })).toBe("停止中");
  expect(state({ queued: true, start: at })).toBe("開始・再開待ち");
  expect(state({ snoozed: at }, [ask(c, 2)])).toBe("あとで");
  expect(state({}, [ask(c, 2)])).toBe("返事待ち");
});
it("routes complex, secret and unidentified requests back to the source", () => {
  const c = chat(0);
  const card = ask(c, 1);
  expect(safeInline(card)).toBe(true);
  expect(safeInline({ ...card, kind: "approval" })).toBe(false);
  expect(safeInline({ ...card, kind: "secret" })).toBe(false);
  expect(safeInline({ ...card, questionCount: 2 })).toBe(false);
  const extras: PhoneCard = {
    threadId: c.id,
    at,
    kind: "reply",
    messageId: MessageId.make("optional"),
    text: "次の提案（返信は任意）\nA. はい\nB. いいえ\nC. その他（自由入力）",
  };
  expect(
    summarize(new Map([[c.id, c]]), [{ ...card, kind: "chat", questionCount: 3 }, extras]),
  ).toMatchObject({ waiting: 1, questions: 3, optional: [extras] });
});
it("defers one set of questions only, and ties proof to the exact completed run", () => {
  const c = chat(0);
  const versions = pendingVersions([ask(c, 1), ask(c, 2)]);
  const version = versions.get(c.id)!;
  expect(version).not.toContain("選択してください");
  const mark = {
    threadId: c.id,
    action: "later" as const,
    at,
    until: "2026-12-28T01:00:00Z",
    version,
  };
  const runs = new Map([[c.id, { latestRunId: "run-3" }]]);
  const chats = new Map([[c.id, c]]);
  const now = Date.parse(at);
  applyMarks(chats, [mark], pendingVersions([ask(c, 2), ask(c, 1)]), runs, now);
  expect(c.snoozed).toBe(mark.until);
  for (const next of [[ask(c, 1)], [ask(c, 1), ask(c, 2), ask(c, 3)]]) {
    const visible = chat(0);
    applyMarks(new Map([[visible.id, visible]]), [mark], pendingVersions(next), runs, now);
    expect(visible.snoozed).toBeUndefined();
  }
  const expired = chat(0);
  const proof = new Map([[expired.id, expired]]);
  applyMarks(proof, [mark], versions, runs, now + 3600000);
  expect(expired.snoozed).toBeUndefined();
  expired.result = at;
  const confirm = { threadId: c.id, action: "confirm" as const, at, version: "run-3" };
  applyMarks(proof, [{ ...confirm, version: "run-2" }], new Map(), runs, now);
  expect(expired.confirmed).toBeUndefined();
  applyMarks(proof, [confirm], versions, runs, now);
  expect(expired.confirmed).toBeUndefined();
  applyMarks(proof, [confirm], new Map(), runs, now);
  expect(expired.confirmed).toBe(at);
});

it("tracks cross-project bot descendants once, including grandchildren and cyclic legacy records", () => {
  const a = chat(0).id,
    b = chat(1).id,
    c = chat(2).id;
  const node = (id: ThreadId, parentThreadId: ThreadId, projectId: string) => ({
    id,
    projectId,
    lineage: { parentThreadId },
    archivedAt: null,
    deletedAt: null,
  });
  const child = node(c, b, "movie");
  const index = new Map([
    [a, node(a, c, "chief")],
    [b, node(b, a, "helper")],
    [c, child],
  ]);
  expect(botOwners(child, index, new Set(["chief", "helper"]))).toEqual(["helper", "chief"]);
});
it("counts only required input, keeps optional and unavailable separate and never defers those two", () => {
  const c = chat(1);
  const map = new Map([[c.id, c]]);
  const live = ask(c, 1);
  const message = { ...ask(c, 2), optional: true };
  const expired = { ...ask(c, 3), unavailable: true };
  const secret: PhoneCard = { ...ask(c, 4), kind: "secret" };
  const all = [live, message, expired, secret];
  expect(summarize(map, all)).toMatchObject({
    waiting: 1,
    questions: 2,
    optional: [message],
    unavailable: [expired],
  });
  expect(summarize(map, [message, expired])).toMatchObject({ waiting: 0, questions: 0 });
  expect(safeInline(expired)).toBe(false);
  expect(safeInline(secret)).toBe(false);
  expect(safeInline(message)).toBe(true);
  expect(pendingVersions(all)).toEqual(pendingVersions([live, secret]));
  expect(pendingVersions([message, expired]).size).toBe(0);
});
