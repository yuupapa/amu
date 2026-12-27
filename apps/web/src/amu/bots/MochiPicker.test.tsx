// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { ProjectId, type BotAppearance } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { automaticAppearance, mochiState, sameAppearance } from "./mochiAppearance";
import { MochiPicker } from "./MochiPicker";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const bot = { id: ProjectId.make("bot-123"), name: "調査" };
it("keeps the seed across renames and gives named props priority", () => {
  const auto = automaticAppearance(bot);
  expect(auto.prop).toBe("lens");
  expect(automaticAppearance({ ...bot, name: "編集" })).toEqual({ ...auto, prop: "clap" });
  expect(automaticAppearance({ ...bot, name: "調査参謀編集" })).toEqual({ ...auto, prop: "fan" });
  const plain = { ...bot, name: "案内" };
  expect(automaticAppearance(plain)).toEqual(automaticAppearance({ ...plain, name: "担当" }));
  expect(
    new Set(
      Array.from(
        { length: 32 },
        (_, i) => automaticAppearance({ ...plain, id: ProjectId.make(String(i)) }).color,
      ),
    ).size,
  ).toBe(8);
});
it("prioritizes attention, work and recent results in that order", () => {
  const updatedAt = "2026-12-27T00:00:00.000Z";
  const now = Date.parse(updatedAt) + 9 * 60_000;
  const board = { needsYou: [1], working: [1], done: [{ latestRun: null, updatedAt }] };
  expect(mochiState(board, now)).toBe("needsYou");
  board.needsYou.pop();
  expect(mochiState(board, now)).toBe("working");
  board.working.pop();
  expect(mochiState(board, now)).toBe("done");
  expect(mochiState(board, now + 60_000)).toBe("idle");
  board.done.pop();
  expect(mochiState(board, now)).toBe("idle");
});
it("previews a custom choice, keeps other choices and resets to automatic", () => {
  function Editor() {
    const [appearance, set] = useState<BotAppearance | null>(null);
    return <MochiPicker bot={{ ...bot, appearance }} onChange={set} />;
  }
  const host = document.createElement("div");
  const root = createRoot(host);
  act(() => root.render(<Editor />));
  try {
    const selects = Array.from(host.querySelectorAll("select"));
    expect(selects.map((s) => s.length)).toEqual([8, 4, 11]);
    const preview = () => host.querySelector("svg")?.innerHTML;
    const initial = preview();
    const change = (index: number, value: string) =>
      act(() => {
        const field = selects[index]!;
        field.value = value;
        field.dispatchEvent(new Event("change", { bubbles: true }));
      });
    change(2, "none");
    expect(preview()).not.toEqual(initial);
    change(0, "mint");
    change(1, "calm");
    expect(selects.map((s) => s.value)).toEqual(["mint", "calm", "none"]);
    expect(host.querySelector("button")?.getAttribute("aria-pressed")).toBe("false");
    act(() => host.querySelector("button")?.click());
    expect(preview()).toEqual(initial);
    expect(selects[2]?.value).toBe("lens");
    expect(host.querySelector("button")?.getAttribute("aria-pressed")).toBe("true");
    expect(sameAppearance(null, automaticAppearance(bot))).toBe(false);
  } finally {
    act(() => root.unmount());
  }
});
