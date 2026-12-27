import { it, expect } from "@effect/vitest";
import { threadActivity, replyChoices, unseenFailure, singleFlight } from "./inbox";
it("keeps optional replies out of the required count", () => {
  const choices = "\nA. はい\nB. いいえ\nC. その他（自由入力）";
  expect(replyChoices("指示待ち" + choices)?.optional).toBe(false);
  expect(replyChoices("次の提案（返信は任意）" + choices)?.optional).toBe(true);
  expect(replyChoices("返信は任意の提案とは別に、指示待ち" + choices)?.optional).toBe(false);
  expect(replyChoices("確認" + choices)).toBeNull();
});
it("only lists recent, unopened root failures", () => {
  const day = 86400000;
  expect(unseenFailure(10 * day, 4 * day, null, false)).toBe(true);
  expect(unseenFailure(10 * day, 2 * day, null, false)).toBe(false);
  expect(unseenFailure(10 * day, 4 * day, 5 * day, false)).toBe(false);
  expect(unseenFailure(10 * day, 4 * day, null, true)).toBe(false);
});
it("ignores a second tap while submitting", async () => {
  const run = singleFlight();
  let calls = 0;
  await Promise.all(
    [1, 2].map(() =>
      run(async () => {
        calls++;
      }),
    ),
  );
  expect(calls).toBe(1);
});

it("checks recent background-only chats while keeping both kinds of work visible", () => {
  expect(threadActivity(null, 1, 0)).toEqual({ working: true, checkReply: true });
  expect(threadActivity("run", 0, 0)).toEqual({ working: true, checkReply: false });
  expect(threadActivity(null, 1, 15 * 86400000).checkReply).toBe(false);
});
