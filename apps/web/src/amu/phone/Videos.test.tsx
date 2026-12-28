// @vitest-environment jsdom
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { it, expect, vi } from "vite-plus/test";
import { Videos } from "./Videos";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../state/server", () => ({ serverEnvironment: { phoneVideos: {} } }));
vi.mock("../../state/use-atom-query-runner", () => ({ useAtomQueryRunner: () => query }));
vi.mock("../../assets/assetUrls", () => ({
  useAssetUrlState: () => ({ _tag: "Success", url: "/preview", expiresAt: Infinity }),
  useAssetUrlRefresh: () => async () => "/new",
}));
vi.mock("./PhoneView", () => ({ stamp: (at: string) => at }));

it("preserves the playhead and draft during a sidebar update and an older in-flight list refresh", async () => {
  const threadId = ThreadId.make("film");
  const clip = {
    name: "film_v3.mp4",
    path: "/film_v3.mp4",
    revision: "rev3",
    threadId,
    at: "now",
    bytes: 123,
  };
  const reply = (revision: string) => ({ _tag: "Success", value: [{ ...clip, revision }] });
  query.mockResolvedValue(reply("rev3"));
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const send = vi.fn(async () => true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const button = (title: string) =>
    Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.startsWith(title))!;
  const render = (ids: ThreadId[]) =>
    root.render(
      <Videos
        environmentId={EnvironmentId.make("local")}
        ids={ids}
        connected
        canSend
        send={send}
        chats={new Map(ids.map((id) => [id, { id, project: "試写", title: id, tasks: [] }]))}
      />,
    );
  try {
    await act(async () => render([threadId]));
    let finish!: (result: ReturnType<typeof reply>) => void;
    query.mockImplementationOnce(
      () =>
        new Promise((done) => {
          finish = done;
        }),
    );
    await act(async () => button("動画を更新").click());
    await act(async () => button(clip.name).click());
    const video = host.querySelector("video")!;
    await act(async () => {
      video.dispatchEvent(new Event("loadedmetadata"));
    });
    video.currentTime = 12;
    await act(async () => button("この時刻にコメント").click());
    const input = host.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        input,
        "字幕を少し大きく",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => render([ThreadId.make("script"), threadId]));
    await act(async () => finish(reply("rev4")));
    expect(host.querySelector("video")).toBe(video);
    expect(video.currentTime).toBe(12);
    expect(host.querySelector("textarea")?.value).toBe("字幕を少し大きく");
    expect(host.textContent).toContain("送信先　試写　film");
    query.mockResolvedValue(reply("rev4"));
    await act(async () => button("直しを依頼").click());
    expect(send).not.toHaveBeenCalled();
    await act(async () => button("動画一覧に戻る").click());
    await act(async () => button(clip.name).click());
    expect(host.textContent).toContain("rev4");
    expect(host.querySelector("textarea")).toBeNull();
  } finally {
    act(() => root.unmount());
    pause.mockRestore();
  }
});

it("pauses in a hidden tab, restores only the same edition on reselection and remount, and respects a rewind to zero", async () => {
  const id = ThreadId.make("resume");
  const name = "試写.mp4";
  const reply = (revision: string) => ({
    _tag: "Success",
    value: [{ name, path: "/" + name, revision, threadId: id, at: "now", bytes: 200 }],
  });
  query.mockReset().mockResolvedValue(reply("first"));
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  const host = document.createElement("div");
  const root = createRoot(host);
  const button = (title: string) =>
    Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.startsWith(title))!;
  const render = (active: boolean, connected = true) =>
    act(async () =>
      root.render(
        <Videos
          active={active}
          environmentId={EnvironmentId.make("here")}
          ids={[id]}
          connected={connected}
          canSend
          send={async () => true}
          chats={new Map([[id, { id, project: "確認用", title: "試写", tasks: [] }]])}
        />,
      ),
    );
  async function loaded() {
    const v = host.querySelector("video")!;
    await act(async () => {
      v.dispatchEvent(new Event("loadedmetadata"));
    });
    return v;
  }
  async function open() {
    await act(async () => button(name).click());
    return loaded();
  }
  try {
    await render(false);
    expect(query).not.toHaveBeenCalled();
    await render(true);
    const first = await open();
    first.currentTime = 12.25;
    await act(async () => {
      first.dispatchEvent(new Event("play"));
    });
    await render(false);
    expect(pause).toHaveBeenCalled();
    await render(true);
    expect(host.querySelector("video")).toBe(first);
    expect(first.currentTime).toBe(12.25);
    expect(play).not.toHaveBeenCalled();

    await act(async () => button("動画一覧に戻る").click());
    const second = await open();
    expect(second.currentTime).toBe(12.25);
    second.currentTime = 42.25;
    await act(async () => root.render(null));
    await render(true);
    const third = await open();
    expect(third.currentTime).toBe(42.25);

    await act(async () => {
      third.dispatchEvent(new Event("play"));
    });
    await render(true, false);
    await render(false, false);
    await render(false, true);
    await render(true);
    const recovered = await loaded();
    expect(recovered.currentTime).toBe(42.25);
    expect(play).not.toHaveBeenCalled();
    recovered.currentTime = 0;
    await act(async () => button("動画一覧に戻る").click());
    const rewound = await open();
    expect(rewound.currentTime).toBe(0);
    rewound.currentTime = 15;
    query.mockResolvedValue(reply("replacement"));
    await act(async () => button("動画一覧に戻る").click());
    expect((await open()).currentTime).toBe(0);
    expect(play).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    pause.mockRestore();
    play.mockRestore();
  }
});
