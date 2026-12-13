import { expect, it } from "vite-plus/test";
import { parseReplyChoices } from "./replyChoices";
it("recognizes the final recommended choices and preserves the preceding message", () => {
  expect(
    parseReplyChoices(
      "次はどうしますか？\n\n- **A. 試す（おすすめ）**\n- B. 変更\n- C. 保留\n- D. その他（自由入力）",
    ),
  ).toEqual({
    body: "次はどうしますか？",
    options: ["A. 試す（おすすめ）", "B. 変更", "C. 保留", "D. その他（自由入力）"],
  });
});
it("leaves examples, non-consecutive lists and ordinary prose alone", () => {
  for (const text of [
    "A. a\nB. b\nC. c",
    "A. a\nC. c\nD. その他（自由入力）",
    "A. a\nB. b\nC. その他（自由入力）\n補足",
    "```\nA. a\nB. b\nC. その他（自由入力）",
  ])
    expect(parseReplyChoices(text)).toBeNull();
});
