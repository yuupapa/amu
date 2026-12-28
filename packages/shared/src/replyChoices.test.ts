import { expect, it } from "@effect/vitest";
import { replyChoices } from "./replyChoices.ts";

const choices = "\nA. 例1\nB. 例2\nC. その他（自由入力）";

it("uses the marker nearest to the closing choices, even when the body mentions both", () => {
  expect(
    replyChoices("「指示待ち」はありません。\n次の提案（返信は任意）" + choices)?.optional,
  ).toBe(true);
  expect(replyChoices("返信は任意の提案とは別に、指示待ち" + choices)?.optional).toBe(false);
  expect(
    replyChoices("次の提案（返信は任意）\n**指示待ち**\nどちらですか？" + choices)?.optional,
  ).toBe(false);
});

it("only classifies an explicit marker in the body of a valid choice list", () => {
  expect(replyChoices("指示待ち" + choices)?.optional).toBe(false);
  expect(replyChoices("次の提案（返信は任意）" + choices)?.optional).toBe(true);
  expect(replyChoices("確認" + choices)).toBeNull();
  expect(replyChoices("確認" + choices.replace("例1", "指示待ち"))).toBeNull();
  expect(replyChoices("指示待ち\nA. 例1\nB. 例2")).toBeNull();
});
