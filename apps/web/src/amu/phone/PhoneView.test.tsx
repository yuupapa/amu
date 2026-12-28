// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  RuntimeRequestId,
  type Bot,
  type PhoneCard,
} from "@t3tools/contracts";
import { it, expect, vi } from "vite-plus/test";
import { PhoneView } from "./PhoneView";
import { useDesk, chooseDeskFilter } from "./deskStore";

vi.mock("./BotDetails", () => ({ BotDetails: () => null }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const id = ThreadId.make("direct");
const question = (n: number): PhoneCard => ({
  threadId: id,
  at: "2026-12-28T00:00:00Z",
  kind: "question",
  requestId: RuntimeRequestId.make("r" + n),
  questionId: "q",
  text: "質問" + n,
  options: [{ label: "回答" + n, value: String(n), description: "" }],
});
function fixture() {
  const host = document.createElement("div");
  const root = createRoot(host);
  const answer = vi.fn(async () => true);
  const change = vi.fn(async () => {});
  const consult = vi.fn();
  const props: ComponentProps<typeof PhoneView> = {
    tab: "動画",
    select: vi.fn(),
    mode: "home",
    environmentId: EnvironmentId.make("demo"),
    bots: ["参謀", "整理Bot"].map(
      (name, i) => ({ id: ProjectId.make("p" + i), name, folderStatus: "ok" }) as Bot,
    ),
    botsError: false,
    loading: false,
    connected: true,
    canOpenHome: true,
    canSend: true,
    error: "",
    refresh: vi.fn(),
    answer,
    change,
    consult,
    open: vi.fn(),
    chats: new Map([[id, { id, project: "物語", title: "台本", tasks: [] }]]),
    cards: [question(1), question(2)],
    video: (
      <div>
        <video />
        <textarea />
      </div>
    ),
  };
  const render = async (fields: Partial<typeof props> = {}) =>
    act(async () => root.render(<PhoneView {...props} {...fields} />));
  const click = async (label: string) =>
    act(async () =>
      Array.from(host.querySelectorAll("button"))
        .find((b) => b.textContent?.includes(label))!
        .click(),
    );
  return { host, answer, change, consult, render, click, close: () => act(() => root.unmount()) };
}
it("answers both original requests from the rail without remounting the video, then waits for the next run", async () => {
  const f = fixture();
  try {
    await f.render();
    expect(useDesk.getState().counts?.waiting).toBe(1);
    const video = f.host.querySelector("video")!;
    video.currentTime = 12;
    f.host.querySelector("textarea")!.value = "字幕を大きく";
    await f.click("台本");
    await f.click("回答1");
    expect(f.answer).toHaveBeenCalledWith(question(1), "1");
    await f.render({ cards: [question(2)] });
    expect(f.host.textContent).toContain("返事待ち 1件 · 質問 1件");
    await f.click("回答2");
    expect(f.answer).toHaveBeenLastCalledWith(question(2), "2");
    await f.render({
      cards: [],
      chats: new Map([[id, { id, project: "物語", title: "台本", tasks: [], queued: true }]]),
    });
    expect(f.host.querySelector('[data-state="開始・再開待ち"]')).toBeTruthy();
    expect(f.host.querySelector("video")).toBe(video);
    expect(video.currentTime).toBe(12);
    expect(f.host.querySelector("textarea")?.value).toBe("字幕を大きく");
    expect(useDesk.getState().counts?.waiting).toBe(0);
  } finally {
    f.close();
  }
});
it("keeps a failed or disconnected inbox out of the zero state and the composer disabled", async () => {
  const f = fixture();
  try {
    await f.render({ mode: "phone", tab: "返事待ち", cards: [], error: "取得できません" });
    expect(f.host.textContent).not.toMatch(/0件|返事待ちはありません/);
    await f.render({ mode: "phone", tab: "返事待ち", connected: false, canSend: false });
    await f.click("回答1");
    expect(f.answer).not.toHaveBeenCalled();
    expect(f.host.textContent).toContain("前回の内容");
  } finally {
    f.close();
  }
});
it("keeps the selected mobile bot and snooze target independent", async () => {
  const f = fixture();
  try {
    await f.render({ mode: "phone", tab: "Bot" });
    await f.click("整理Bot");
    await f.click("整理Botに相談");
    expect(f.consult.mock.calls[0]?.[0].id).toBe("p1");
    await f.render({ mode: "phone", tab: "返事待ち" });
    await f.click("この仕事はあとで");
    expect(f.change).toHaveBeenCalledWith(id, "later");
    await f.render({
      mode: "phone",
      tab: "仕事",
      chats: new Map([
        [id, { id, project: "物語", title: "台本", tasks: [], snoozed: "2026-12-28T01:00:00Z" }],
      ]),
    });
    await f.click("台本");
    await f.click("今すぐ戻す");
    expect(f.change).toHaveBeenLastCalledWith(id, "restore");
    expect(f.answer).not.toHaveBeenCalled();
  } finally {
    f.close();
  }
});

it("invalidates a confirmation when a newer result replaces the reviewed run", async () => {
  const f = fixture();
  const result = (runId: string) =>
    f.render({
      mode: "phone",
      tab: "仕事",
      cards: [],
      chats: new Map([
        [
          id,
          { id, project: "物語", title: "台本", tasks: [], result: "2026-12-28T01:00:00Z", runId },
        ],
      ]),
    });
  try {
    await result("run1");
    await f.click("台本");
    await f.click("完了にする");
    expect(f.host.textContent).toContain("確認して完了");
    await result("run2");
    expect(f.host.textContent).not.toContain("確認して完了");
    expect(f.change).not.toHaveBeenCalled();
  } finally {
    f.close();
  }
});
it.each(["home", "phone"] as const)(
  "separates optional and unavailable from the %s badge and shows no unavailable actions",
  async (mode) => {
    const f = fixture();
    try {
      const cards = [
        question(1),
        { ...question(2), optional: true },
        { ...question(3), unavailable: true },
      ];
      await f.render({ mode, cards, tab: "返事待ち" });
      const main = f.host.querySelector("main")!;
      expect(main.textContent).toContain("1件 · 質問 1件");
      expect(main.textContent).toContain("任意の返信　1件");
      expect(main.textContent).toContain("回答できません　1件");
      expect(main.textContent).not.toContain("回答3");
      if (mode === "home") {
        expect(useDesk.getState().counts?.waiting).toBe(1);
        expect(f.host.querySelector("aside")?.textContent).toContain("任意の返信　1件");
      }
      expect(main.textContent).not.toContain("回答2");
      const details = main.querySelector("details")!;
      await act(async () => {
        details.open = true;
        details.dispatchEvent(new Event("toggle"));
      });
      expect(main.textContent).toContain("回答2");
      await f.click("回答2");
      expect(f.answer).toHaveBeenCalledWith(cards[1], "2");
    } finally {
      f.close();
    }
  },
);
it("opens the selected sidebar filter on a narrow screen without losing a paused review", async () => {
  const f = fixture();
  const select = vi.fn();
  try {
    vi.stubGlobal("innerWidth", 768);
    await f.render({ select });
    const video = f.host.querySelector("video")!;
    video.currentTime = 12;
    await act(async () => {
      chooseDeskFilter(EnvironmentId.make("demo"), "停止中");
    });
    expect(select).toHaveBeenCalledWith("仕事");
    await f.render({ select, tab: "仕事" });
    expect(video.closest("[hidden]")).not.toBeNull();
    expect(f.host.querySelector("button[aria-pressed=true]")?.textContent).toBe("停止中");
    await f.render({ select, tab: "動画" });
    expect(f.host.querySelector("video")).toBe(video);
    expect(video.currentTime).toBe(12);
    expect(video.closest("[hidden]")).toBeNull();
  } finally {
    f.close();
    useDesk.setState({ filter: "全案件" });
    vi.unstubAllGlobals();
  }
});

it("shares the optional thread heading and keeps individual drafts through a fold", async () => {
  const f = fixture();
  try {
    const cards = [question(1), question(2)].map((c) => ({ ...c, custom: true, optional: true }));
    await f.render({ mode: "phone", tab: "返事待ち", cards });
    const group = f.host.querySelector("details")!;
    const fold = (open: boolean) =>
      act(async () => {
        group.open = open;
        group.dispatchEvent(new Event("toggle"));
      });
    await fold(true);
    expect(group.querySelectorAll("h2")).toHaveLength(1);
    expect(group.querySelectorAll("article")).toHaveLength(2);
    const input = group.querySelector<HTMLInputElement>("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "メモ",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await fold(false);
    await fold(true);
    expect(group.querySelector("input")?.value).toBe("メモ");
    expect(group.querySelectorAll("input")[1]?.value).toBe("");
    await f.click("回答2");
    expect(f.answer).toHaveBeenCalledWith(cards[1], "2");
  } finally {
    await f.close();
  }
});

it("clears a stale search on repeated sidebar selections but keeps it for local filters", async () => {
  const f = fixture();
  const env = EnvironmentId.make("demo");
  try {
    await f.render({
      mode: "home",
      tab: "仕事",
      cards: [],
      chats: new Map([[id, { id, project: "物語", title: "星座", tasks: [], stop: "失敗" }]]),
    });
    const input = f.host.querySelector<HTMLInputElement>('input[type="search"]')!;
    const main = f.host.querySelector("main")!;
    for (let n = 0; n < 2; n++) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          "表紙",
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await f.click("停止中");
      expect(input.value).toBe("表紙");
      expect(main.textContent).toContain("該当する仕事はありません");
      main.scrollTop = 543;
      await act(async () => {
        chooseDeskFilter(env, "停止中");
      });
      expect(input.value).toBe("");
      expect(main.scrollTop).toBe(0);
      expect(main.textContent).toContain("星座");
    }
  } finally {
    await f.close();
    useDesk.setState({ filter: "全案件" });
  }
});
