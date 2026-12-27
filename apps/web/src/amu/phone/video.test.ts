import { it, expect } from "@effect/vitest";
import { commentText, timeLabel, okText } from "./video";
it("formats the paused playhead without rounding up and submits one message", () => {
  expect(timeLabel(42.95)).toBe("0:42");
  expect(
    commentText("part4.mp4", [
      { at: 42.95, text: "文字を大きく" },
      { at: 138, text: "字幕が少し早い" },
    ]),
  ).toBe("動画の確認コメント: part4.mp4\n- 0:42 文字を大きく\n- 2:18 字幕が少し早い");
  expect(okText("part4.mp4")).toContain("公開や書き出しの承認は含みません");
});
