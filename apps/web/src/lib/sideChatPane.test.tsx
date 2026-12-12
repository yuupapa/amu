// @vitest-environment jsdom

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { Popover, PopoverPopup, PopoverTrigger } from "../components/ui/popover";
import { PopupOwnerContext } from "./popupOwner";
import {
  beginSideChatFocusIntent,
  chatKeyOwnership,
  closedSideChatNeedsDelete,
  isSideChatOf,
  requestSideChatFocus,
  sideChatPopupOwner,
  takeSideChatFocusRequest,
} from "./sideChatPane";

const envA = "env-a" as EnvironmentId;
const envB = "env-b" as EnvironmentId;
const parent = scopeThreadRef(envA, ThreadId.make("parent"));
const sideId = ThreadId.make("side");

function thread(overrides: {
  id?: string;
  environmentId?: EnvironmentId;
  sideChat?: boolean;
  parentThreadId?: string | null;
}) {
  return {
    id: ThreadId.make(overrides.id ?? "side"),
    environmentId: overrides.environmentId ?? envA,
    lineage: {
      parentThreadId:
        overrides.parentThreadId === null
          ? null
          : ThreadId.make(overrides.parentThreadId ?? "parent"),
      relationshipToParent: null,
      rootThreadId: ThreadId.make("parent"),
      ...(overrides.sideChat === false ? {} : { sideChat: true }),
    },
  } as unknown as NonNullable<Parameters<typeof isSideChatOf>[2]>;
}

describe("isSideChatOf", () => {
  it("accepts only that parent's side chat in the same environment", () => {
    expect(isSideChatOf(parent, sideId, thread({}))).toBe(true);
    expect(isSideChatOf(parent, sideId, null)).toBe(false);
    // Same id in another environment.
    expect(isSideChatOf(parent, sideId, thread({ environmentId: envB }))).toBe(false);
    // The tab names one thread but the record is another.
    expect(isSideChatOf(parent, sideId, thread({ id: "other" }))).toBe(false);
    // An ordinary fork of the parent.
    expect(isSideChatOf(parent, sideId, thread({ sideChat: false }))).toBe(false);
    // Another thread's side chat.
    expect(isSideChatOf(parent, sideId, thread({ parentThreadId: "other-parent" }))).toBe(false);
    expect(isSideChatOf(parent, sideId, thread({ parentThreadId: null }))).toBe(false);
  });

  it("deletes a closed tab's thread only when it is that parent's side chat", () => {
    expect(closedSideChatNeedsDelete(parent, sideId, thread({}), true)).toBe(true);
    expect(closedSideChatNeedsDelete(parent, sideId, thread({ sideChat: false }), true)).toBe(
      false,
    );
    expect(
      closedSideChatNeedsDelete(parent, sideId, thread({ parentThreadId: "other" }), false),
    ).toBe(false);
    // Unknown: a live shell without it means it is gone; a stale one may just lag.
    expect(closedSideChatNeedsDelete(parent, sideId, null, true)).toBe(false);
    expect(closedSideChatNeedsDelete(parent, sideId, null, false)).toBe(true);
  });
});

describe("side chat focus requests", () => {
  const side = scopeThreadRef(envA, sideId);
  const active = { parentPaneActive: true, activeElement: null };

  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it("is taken once, for its side chat only", () => {
    requestSideChatFocus(side, beginSideChatFocusIntent());
    expect(takeSideChatFocusRequest(scopeThreadRef(envB, sideId), active)).toBe(false);
    expect(takeSideChatFocusRequest(side, active)).toBe(true);
    expect(takeSideChatFocusRequest(side, active)).toBe(false);
  });

  it("is lost when the user types or clicks while the side chat starts", () => {
    const typed = beginSideChatFocusIntent();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift" }));
    expect(typed.live()).toBe(true);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    requestSideChatFocus(side, typed);
    expect(takeSideChatFocusRequest(side, active)).toBe(false);

    const clicked = beginSideChatFocusIntent();
    window.dispatchEvent(new Event("pointerdown"));
    requestSideChatFocus(side, clicked);
    expect(takeSideChatFocusRequest(side, active)).toBe(false);
  });

  it("is refused when the parent pane is inactive or focus is in another field", () => {
    const mainComposer = document.createElement("textarea");
    const sideChatComposer = document.createElement("textarea");
    const sideChatPane = document.createElement("div");
    sideChatPane.setAttribute("data-popup-owner", sideChatPopupOwner(side));
    sideChatPane.append(sideChatComposer);
    document.body.append(mainComposer, sideChatPane);

    requestSideChatFocus(side, beginSideChatFocusIntent());
    expect(takeSideChatFocusRequest(side, { ...active, parentPaneActive: false })).toBe(false);
    requestSideChatFocus(side, beginSideChatFocusIntent());
    expect(takeSideChatFocusRequest(side, { ...active, activeElement: mainComposer })).toBe(false);
    requestSideChatFocus(side, beginSideChatFocusIntent());
    expect(takeSideChatFocusRequest(side, { ...active, activeElement: sideChatComposer })).toBe(
      true,
    );
  });

  it("is dropped when the tab does not show within a few seconds", () => {
    vi.useFakeTimers();
    requestSideChatFocus(side, beginSideChatFocusIntent());
    vi.advanceTimersByTime(5_000);
    expect(takeSideChatFocusRequest(side, active)).toBe(false);
  });

  it("lapses a few seconds after the user asked, however long the side chat takes to start", () => {
    vi.useFakeTimers();
    const intent = beginSideChatFocusIntent();
    vi.advanceTimersByTime(6_000);
    expect(intent.live()).toBe(false);
    requestSideChatFocus(side, intent);
    expect(takeSideChatFocusRequest(side, active)).toBe(false);
  });
});

describe("chatKeyOwnership", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
        unobserve() {}
      },
    );
    Object.defineProperty(Element.prototype, "getAnimations", {
      configurable: true,
      value: () => [],
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(() => root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  // Two split panes, each a main chat with a side chat whose popover is open.
  async function renderSplitPanes() {
    const owners = {
      a: sideChatPopupOwner(scopeThreadRef(envA, ThreadId.make("side-a"))),
      b: sideChatPopupOwner(scopeThreadRef(envA, ThreadId.make("side-b"))),
    };
    const pane = (id: "a" | "b") => (
      <div data-split-pane-id={id}>
        <textarea data-testid={`main-${id}`} />
        <PopupOwnerContext value={owners[id]}>
          <div data-popup-owner={owners[id]}>
            <textarea data-testid={`side-${id}`} />
            <Popover open>
              <PopoverTrigger>Open</PopoverTrigger>
              <PopoverPopup>
                <button type="button" data-testid={`popup-${id}`}>
                  Item
                </button>
              </PopoverPopup>
            </Popover>
          </div>
        </PopupOwnerContext>
      </div>
    );
    await act(async () => {
      root.render(
        <>
          {pane("a")}
          {pane("b")}
        </>,
      );
    });
    const byTestId = (id: string) => document.querySelector(`[data-testid="${id}"]`);
    return { owners, byTestId };
  }

  it("gives a side chat the keys of its portalled popups, in its own split pane only", async () => {
    const { owners, byTestId } = await renderSplitPanes();
    const popupA = byTestId("popup-a");
    expect(popupA).not.toBeNull();
    // The popover portals out of its pane.
    expect(byTestId("side-a")?.closest("[data-split-pane-id]")).not.toBeNull();
    expect(popupA?.closest("[data-split-pane-id]")).toBeNull();

    // Main views take their own keys and leave every side chat's, popups included.
    expect(chatKeyOwnership(byTestId("main-a"), null)).toBe("own");
    expect(chatKeyOwnership(byTestId("side-a"), null)).toBe("side-chat");
    expect(chatKeyOwnership(popupA, null)).toBe("side-chat");

    // Each side chat takes only its own pane and popups.
    expect(chatKeyOwnership(popupA, owners.a)).toBe("own");
    expect(chatKeyOwnership(byTestId("side-a"), owners.a)).toBe("own");
    expect(chatKeyOwnership(popupA, owners.b)).toBe("elsewhere");
    expect(chatKeyOwnership(byTestId("popup-b"), owners.a)).toBe("elsewhere");
    expect(chatKeyOwnership(byTestId("main-b"), owners.b)).toBe("elsewhere");
  });
});
