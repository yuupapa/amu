// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { ThreadId } from "@t3tools/contracts";
import { it, expect, vi } from "vite-plus/test";
import { VideoReview } from "./VideoReview";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const clip = {
  threadId: ThreadId.make("work"),
  name: "test.mp4",
  path: "/test.mp4",
  bytes: 1,
  revision: "1234567890abcdef",
  at: "now",
};
it.each([true, false])(
  "recovers once from an unavailable video (initial failure: %s)",
  async (initial) => {
    const host = document.createElement("div");
    const root = createRoot(host);
    const refresh = vi.fn(async (): Promise<string | null> => "/new");
    const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    try {
      await act(async () =>
        root.render(
          <VideoReview
            connected
            clip={clip}
            destination="案件　試写"
            verify={async () => "current"}
            storageKey={"recover-" + initial}
            canSend
            queued={false}
            send={async () => true}
            url={initial ? null : "/old"}
            expiresAt={Infinity}
            sourceFailed={initial}
            refresh={refresh}
          />,
        ),
      );
      if (!initial) {
        const v = host.querySelector("video")!;
        v.currentTime = 12;
        Object.defineProperty(v, "paused", { value: false });
        refresh.mockResolvedValueOnce(null);
        await act(async () => {
          v.dispatchEvent(new Event("error"));
        });
      }
      expect(host.textContent).toContain("もう一度読み込む");
      expect(host.textContent).not.toContain("軽い版");
      await act(async () => {
        window.dispatchEvent(new Event("online"));
      });
      const next = host.querySelector("video")!;
      await act(async () => {
        next.dispatchEvent(new Event("loadedmetadata"));
        window.dispatchEvent(new Event("online"));
      });
      expect(next.currentTime).toBe(initial ? 0 : 12);
      expect(play).toHaveBeenCalledTimes(initial ? 0 : 1);
      expect(refresh).toHaveBeenCalledTimes(initial ? 1 : 2);
    } finally {
      act(() => root.unmount());
      pause.mockRestore();
      play.mockRestore();
    }
  },
);

it.each([403, 206])(
  "distinguishes HTTP %i from unsupported media after one refresh",
  async (status) => {
    const host = document.createElement("div");
    const root = createRoot(host);
    const refresh = vi.fn(async () => "/renewed");
    const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const probe = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status }));
    try {
      await act(async () =>
        root.render(
          <VideoReview
            connected
            clip={clip}
            destination="案件　試写"
            verify={async () => "current"}
            storageKey={"probe-" + status}
            canSend
            queued={false}
            send={async () => true}
            url="/old"
            expiresAt={Infinity}
            sourceFailed={false}
            refresh={refresh}
          />,
        ),
      );
      for (let i = 0; i < 2; i++) {
        const v = host.querySelector("video")!;
        Object.defineProperty(v, "error", { value: { code: 4 } });
        await act(async () => {
          v.dispatchEvent(new Event("error"));
        });
      }
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(probe).toHaveBeenCalledTimes(1);
      expect(host.textContent).toContain(status === 206 ? "軽い版を頼む" : "もう一度読み込む");
      if (status === 403) {
        const retry = Array.from(host.querySelectorAll("button")).find(
          (b) => b.textContent === "もう一度読み込む",
        )!;
        await act(async () => retry.click());
        expect(host.querySelector("video")).not.toBeNull();
        expect(refresh).toHaveBeenCalledTimes(2);
      }
    } finally {
      act(() => root.unmount());
      pause.mockRestore();
      probe.mockRestore();
    }
  },
);

async function review(key: string) {
  const host = document.createElement("div");
  const root = createRoot(host);
  const send = vi.fn(async (_threadId: ThreadId, _text: string) => true);
  const verify = vi.fn(async (): Promise<"current" | "changed" | "unverified"> => "current");
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  const button = (title: string) =>
    Array.from(host.querySelectorAll("button")).find((b) => b.textContent === title);
  const show = (active: boolean) =>
    act(async () =>
      root.render(
        <VideoReview
          active={active}
          connected
          clip={clip}
          storageKey={key}
          canSend
          queued={false}
          send={send}
          verify={verify}
          destination="案件　試写"
          url="/file"
          expiresAt={Infinity}
          sourceFailed={false}
          refresh={async () => "/new"}
        />,
      ),
    );
  await show(true);
  const video = host.querySelector("video")!;
  await act(async () => {
    video.dispatchEvent(new Event("loadedmetadata"));
  });
  async function add(at: number, text: string) {
    video.currentTime = at;
    await act(async () => button("この時刻にコメント")!.click());
    const textarea = Array.from(host.querySelectorAll("textarea")).at(-1)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        textarea,
        text,
      );
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  function close() {
    act(() => root.unmount());
    pause.mockRestore();
    confirm.mockRestore();
  }
  return { host, button, send, confirm, verify, add, close, video, show };
}

it("keeps drafts separate from adoption and submits all timecodes to the displayed chat", async () => {
  const r = await review("comments");
  try {
    expect(r.host.textContent).toContain("案件　試写");
    await r.add(12.9, "字幕を大きく");
    await r.show(false);
    await r.show(true);
    expect(r.host.querySelector("textarea")?.value).toBe("字幕を大きく");
    expect(r.video.currentTime).toBeCloseTo(12.9);
    expect(r.button("この版を採用")?.disabled ?? true).toBe(true);
    await r.add(78, "ここで止める");
    await act(async () => r.button("0:12")!.click());
    expect(r.video.currentTime).toBeCloseTo(12.9);
    await act(async () => r.button("直しを依頼")!.click());
    expect(r.send).toHaveBeenCalledTimes(1);
    const [thread, text] = r.send.mock.calls[0]!;
    expect(thread).toBe(clip.threadId);
    expect(text).toContain("test.mp4");
    expect(text).toContain(clip.revision);
    expect(text).toContain("0:12 字幕を大きく");
    expect(text).toContain("1:18 ここで止める");
    expect(r.host.querySelectorAll("textarea")).toHaveLength(0);
    expect(r.confirm).not.toHaveBeenCalled();
  } finally {
    r.close();
  }
});

it("retains a partial draft and stops adoption and revision requests when the source changes", async () => {
  const r = await review("stale");
  try {
    await r.add(12, "字幕");
    await r.add(90, " ");
    expect(r.button("直しを依頼")!.disabled).toBe(true);
    expect(r.button("この版を採用")?.disabled ?? true).toBe(true);
    const remove = Array.from(r.host.querySelectorAll("button")).findLast(
      (b) => b.textContent === "消す",
    )!;
    await act(async () => remove.click());
    r.verify.mockResolvedValueOnce("changed");
    await act(async () => r.button("直しを依頼")!.click());
    expect(r.send).not.toHaveBeenCalled();
    expect(r.host.textContent).toContain("差し替え");
    expect(r.host.querySelector("textarea")!.value).toBe("字幕");
    expect(r.button("直しを依頼")!.disabled).toBe(true);
  } finally {
    r.close();
  }
});

it("names the edition and target before adoption, checks again and never adopts an unchecked clip", async () => {
  const r = await review("adopt");
  try {
    r.confirm.mockReturnValueOnce(false);
    await act(async () => r.button("この版を採用")!.click());
    expect(r.send).not.toHaveBeenCalled();
    expect(r.confirm.mock.calls[0]![0]).toContain("案件　試写");
    expect(r.confirm.mock.calls[0]![0]).toContain("12345678");
    r.verify.mockResolvedValueOnce("unverified");
    await act(async () => r.button("この版を採用")!.click());
    expect(r.send).not.toHaveBeenCalled();
    expect(r.host.textContent).toContain("確認できません");
  } finally {
    r.close();
  }
});

it("limits adoption to the specified release and ignores double clicks", async () => {
  const r = await review("success");
  try {
    await act(async () => {
      r.button("この版を採用")!.click();
      r.button("この版を採用")!.click();
    });
    expect(r.send).toHaveBeenCalledTimes(1);
    expect(r.send.mock.calls[0]![1]).toContain(clip.revision);
    expect(r.send.mock.calls[0]![1]).toContain("公開や書き出しの承認は含みません");
  } finally {
    r.close();
  }
});

it.each(["offline", "unmount", "draft", "tab switch"])(
  "does not send if %s intervenes during verification",
  async (interruption) => {
    const key = "interrupt-" + interruption;
    const r = await review(key);
    let resolve!: (status: "current") => void;
    r.verify.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    try {
      await act(async () => r.button("この版を採用")!.click());
      if (interruption === "unmount") r.close();
      if (interruption === "tab switch") {
        await r.show(false);
        await r.show(true);
      }
      if (interruption === "offline")
        await act(async () => {
          window.dispatchEvent(new Event("offline"));
        });
      if (interruption === "draft") {
        localStorage.setItem(
          key,
          JSON.stringify({ notes: [{ id: "note", at: 12, text: "別のタブから" }], sent: [] }),
        );
      }
      await act(async () => resolve("current"));
      expect(r.send).not.toHaveBeenCalled();
      if (interruption === "draft")
        expect(r.host.querySelector("textarea")?.value).toBe("別のタブから");
    } finally {
      if (interruption !== "unmount") r.close();
    }
  },
);

it("keeps the draft and does not retry automatically on delivery failure", async () => {
  const r = await review("network-failure");
  try {
    await r.add(12, "修正");
    r.send.mockRejectedValueOnce(new Error("connection lost"));
    await act(async () => r.button("直しを依頼")!.click());
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(r.send).toHaveBeenCalledTimes(1);
    expect(r.host.querySelector("textarea")?.value).toBe("修正");
    expect(r.host.textContent).toContain("送信結果を確認できません");
  } finally {
    r.close();
  }
});
