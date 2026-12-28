import { it, expect } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import { commentText, timeLabel, okText, reviewKey, reviewStatus, versionLabel } from "./video";
it("formats the paused playhead without rounding up and submits one message", () => {
  expect(timeLabel(42.95)).toBe("0:42");
  expect(
    commentText("part4.mp4", [
      { at: 42.95, text: "文字を大きく" },
      { at: 138, text: "字幕が少し早い" },
    ]),
  ).toBe("動画の修正依頼　part4.mp4\n- 0:42 文字を大きく\n- 2:18 字幕が少し早い");
  expect(okText("part4.mp4")).toContain("公開や書き出しの承認は含みません");
});

const clip = {
  name: "同じ_v3.mp4",
  path: "/a/同じ_v3.mp4",
  revision: "1234567890abcdef",
  threadId: ThreadId.make("work"),
  at: "now",
  bytes: 7,
};
it("isolates drafts and disallows missing or replaced editions, including same-size writes", () => {
  const replacement = { ...clip, revision: "abcdef1234567890" };
  expect(reviewKey("env", clip)).not.toBe(reviewKey("env", replacement));
  expect(reviewKey("env", clip)).not.toBe(reviewKey("other", clip));
  expect(reviewStatus(clip, [clip])).toBe("current");
  expect(reviewStatus(clip, [replacement])).toBe("changed");
  expect(reviewStatus(clip, [])).toBe("changed");
  expect(reviewStatus(clip, [{ ...clip, threadId: ThreadId.make("other") }])).toBe("changed");
  expect(reviewStatus({ ...clip, revision: undefined }, [clip])).toBe("unverified");
  expect(versionLabel(clip)).toContain("第3版");
});
it("recognizes a newer edition only in the same thread, folder and file series", () => {
  const newer = { ...clip, path: "/a/同じ_v10.mp4", name: "同じ_v10.mp4", revision: "other" };
  expect(reviewStatus(clip, [newer, clip])).toBe("older");
  expect(reviewStatus(newer, [newer, clip])).toBe("current");
  expect(reviewStatus(clip, [{ ...newer, path: "/b/同じ_v10.mp4" }, clip])).toBe("current");
  expect(reviewStatus(clip, [{ ...newer, threadId: ThreadId.make("other") }, clip])).toBe(
    "current",
  );
  const ja = { ...clip, name: "試写第3版.mp4", path: "/試写第3版.mp4" };
  expect(reviewStatus(ja, [ja, { ...newer, name: "試写第4版.mp4", path: "/試写第4版.mp4" }])).toBe(
    "older",
  );
});
