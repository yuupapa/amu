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
            storageKey="test"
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
            storageKey="test"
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
