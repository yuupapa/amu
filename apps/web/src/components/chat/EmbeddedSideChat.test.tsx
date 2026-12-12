// @vitest-environment jsdom

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { ChatPaneContext, SINGLE_CHAT_PANE, useChatPane } from "../ChatPaneContext";

const renders = vi.hoisted(() => ({ count: 0, focused: [] as boolean[] }));

// The side chat's full chat stands in as a probe that counts its renders.
vi.mock("../ChatView", () => ({
  default: function ChatViewProbe() {
    renders.count += 1;
    renders.focused.push(useChatPane().isFocused);
    return null;
  },
}));

const { EmbeddedSideChat } = await import("./EmbeddedSideChat");

const environmentId = "env-1" as EnvironmentId;
const threadId = ThreadId.make("side");
const parentPanel = {
  hostRef: scopeThreadRef(environmentId, ThreadId.make("parent")),
  runShellCommand: () => undefined,
};

let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  renders.count = 0;
  renders.focused = [];
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

// Every render redraws the parent and gives its pane context a new object, as resizing or
// focusing a split pane does.
async function renderParent(input: { tick: number; parentFocused: boolean; focused: boolean }) {
  await act(async () => {
    root.render(
      <ChatPaneContext.Provider value={{ ...SINGLE_CHAT_PANE, focusRequestId: input.tick }}>
        <EmbeddedSideChat
          environmentId={environmentId}
          threadId={threadId}
          parentPanel={parentPanel}
          parentFocused={input.parentFocused}
          focused={input.focused}
        />
      </ChatPaneContext.Provider>,
    );
  });
}

describe("EmbeddedSideChat", () => {
  it("does not re-render the side chat while its parent redraws", async () => {
    await renderParent({ tick: 0, parentFocused: true, focused: false });
    for (let tick = 1; tick <= 5; tick += 1) {
      await renderParent({ tick, parentFocused: true, focused: false });
    }
    expect(renders.count).toBe(1);
  });

  it("is focused only while both the parent pane and the side chat pane are", async () => {
    await renderParent({ tick: 0, parentFocused: true, focused: false });
    await renderParent({ tick: 1, parentFocused: true, focused: true });
    await renderParent({ tick: 2, parentFocused: false, focused: true });
    expect(renders.focused).toEqual([false, true, false]);
  });
});
