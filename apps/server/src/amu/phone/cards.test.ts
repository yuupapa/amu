import { expect, it } from "@effect/vitest";
import { presentRequest, safeText } from "./cards.ts";
it("shows a single choice, sends complex questions to chat, never exposes secret inputs", () => {
  const q = {
    id: "q",
    question: "どれ？",
    options: [{ label: "赤", description: "暖色", value: "red" }],
    initialAnswer: "private",
  };
  expect(presentRequest({ type: "user_input_request", questions: [q] })).toEqual({
    kind: "question",
    text: q.question,
    questionId: "q",
    options: q.options,
    custom: true,
  });
  expect(presentRequest({ type: "user_input_request", questions: [q, q] })).toEqual({
    kind: "chat",
    questionCount: 2,
    text: "どれ？\nどれ？",
  });
  expect(
    presentRequest({ type: "user_input_request", questions: [{ ...q, multiSelect: true }] }).kind,
  ).toBe("chat");
  expect(
    presentRequest({
      type: "user_input_request",
      questions: [{ ...q, allowCustomAnswer: false, options: [] }],
    }).kind,
  ).toBe("chat");
  expect(presentRequest({ type: "secret_request", value: "private" })).toEqual({
    kind: "secret",
    text: "秘密情報の入力が必要です",
  });
  expect(
    presentRequest({
      type: "approval_request",
      prompt: "ファイルを作成",
      nativeRequestRef: "private",
    }),
  ).toEqual({ kind: "chat", text: "チャットで確認してください" });
  expect(safeText("token=private")).toBeNull();
});
