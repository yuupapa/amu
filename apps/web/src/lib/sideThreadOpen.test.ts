import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, type SideThreadOpenTarget, ThreadId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const settings = vi.hoisted(() => ({ sideThreadOpenTarget: "panel" as SideThreadOpenTarget }));
const shells = vi.hoisted(() => new Map<string, unknown>());

vi.mock("../hooks/useSettings", () => ({ getClientSettings: () => settings }));
vi.mock("../state/entities", () => ({
  readThreadShell: (ref: { threadId: string }) => shells.get(ref.threadId) ?? null,
}));

const { selectThreadRightPanelState, useRightPanelStore } = await import("../rightPanelStore");
const { isSideThreadOf } = await import("./sideChatPane");
const { openSideThread } = await import("./sideThreadOpen");

const environmentId = "env-a" as EnvironmentId;
const mainRef = scopeThreadRef(environmentId, ThreadId.make("main"));
const sideChatRef = scopeThreadRef(environmentId, ThreadId.make("side"));
const subagentRef = scopeThreadRef(environmentId, ThreadId.make("sub"));
const forkRef = scopeThreadRef(environmentId, ThreadId.make("fork"));

function shell(id: string, lineage: Record<string, unknown>) {
  return {
    id: ThreadId.make(id),
    environmentId,
    lineage: { parentThreadId: mainRef.threadId, relationshipToParent: null, ...lineage },
  };
}

beforeEach(() => {
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  settings.sideThreadOpenTarget = "panel";
  shells.clear();
  shells.set("side", shell("side", { relationshipToParent: "fork", sideChat: true }));
  shells.set("sub", shell("sub", { relationshipToParent: "subagent" }));
  shells.set("fork", shell("fork", { relationshipToParent: "fork" }));
});

const surfaces = () =>
  selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, mainRef).surfaces.map(
    (surface) => surface.id,
  );

function open(input: {
  threadRef: typeof mainRef;
  intent: Parameters<typeof openSideThread>[0]["intent"];
  split?: boolean;
}) {
  const navigated: unknown[] = [];
  const target = openSideThread({
    panelRef: mainRef,
    ...input,
    navigate: (ref) => void navigated.push(ref),
  });
  return { target, navigated };
}

describe("isSideThreadOf", () => {
  it("lets a tab show that thread's side chat or a subagent, and nothing else", () => {
    const of = (ref: typeof mainRef) =>
      isSideThreadOf(mainRef, ref.threadId, shells.get(ref.threadId) as never);
    expect(of(sideChatRef)).toBe(true);
    expect(of(subagentRef)).toBe(true);
    expect(of(forkRef)).toBe(false);
    expect(isSideThreadOf(mainRef, ThreadId.make("gone"), null)).toBe(false);
    // Another thread's side chat stays out of this thread's panel.
    shells.set("side", shell("side", { sideChat: true, parentThreadId: ThreadId.make("other") }));
    expect(of(sideChatRef)).toBe(false);
  });
});

describe("openSideThread", () => {
  it("opens a side thread beside the thread the click was in, or in its place", () => {
    expect(open({ threadRef: subagentRef, intent: "primary" })).toEqual({
      target: "panel",
      navigated: [],
    });
    expect(open({ threadRef: subagentRef, intent: "alternate" })).toEqual({
      target: "main",
      navigated: [subagentRef],
    });
    settings.sideThreadOpenTarget = "main";
    expect(open({ threadRef: sideChatRef, intent: "primary" }).target).toBe("main");
    expect(open({ threadRef: sideChatRef, intent: "alternate" }).target).toBe("panel");
    expect(surfaces()).toEqual(["thread:sub", "thread:side"]);
  });

  it("opens other threads in the main view, even when asked for the panel", () => {
    expect(open({ threadRef: forkRef, intent: "panel" }).navigated).toEqual([forkRef]);
    expect(open({ threadRef: mainRef, intent: "panel" }).navigated).toEqual([mainRef]);
    expect(surfaces()).toEqual([]);
  });

  it("keeps a side chat in a split pane's own panel, whatever the setting or click", () => {
    settings.sideThreadOpenTarget = "main";
    for (const intent of ["primary", "alternate", "main"] as const) {
      expect(open({ threadRef: sideChatRef, intent, split: true })).toEqual({
        target: "panel",
        navigated: [],
      });
    }
    // A subagent in a split pane still follows the setting: both places stay in the pane.
    expect(open({ threadRef: subagentRef, intent: "primary", split: true }).target).toBe("main");
    expect(surfaces()).toEqual(["thread:side"]);
  });
});
