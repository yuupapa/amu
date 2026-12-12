// @vitest-environment jsdom

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type AssistantCitation, type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const selectionState = vi.hoisted(() => ({
  text: "first",
  onSelection: null as ((pointer: null) => void) | null,
}));

// The browser's selection and layout are stand-ins: each update captures `selectionState.text`.
vi.mock("~/lib/selectionActions", () => ({
  observeSelectionActions: (input: { onSelection: (pointer: null) => void }) => {
    selectionState.onSelection = input.onSelection;
    return { selectionChanged: () => undefined, cancel: () => undefined, dispose: () => undefined };
  },
  resolveSelectionActionPosition: () => ({ x: 10, y: 10 }),
}));
vi.mock("~/lib/assistantTextSelection", () => ({
  captureAssistantTextSelection: () => {
    const source = document.createElement("div");
    source.dataset.assistantCitationSource = "message-1";
    const rect = { top: 10, bottom: 20, left: 0, right: 50, width: 50, height: 10 };
    return {
      source,
      selector: { text: selectionState.text, prefix: "", suffix: "" },
      range: {
        getBoundingClientRect: () => rect,
        getClientRects: () => ({ length: 1, item: () => rect }),
      },
    };
  },
}));

const { AssistantSelectionToolbar } = await import("./AssistantSelectionToolbar");

const threadRef = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread"));
let root: Root;
let viewport: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  selectionState.text = "first";
  viewport = document.createElement("div");
  viewport.getBoundingClientRect = () =>
    ({ top: 0, bottom: 500, left: 0, right: 500, width: 500, height: 500 }) as DOMRect;
  const container = document.createElement("div");
  document.body.append(viewport, container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function select(text: string) {
  selectionState.text = text;
  await act(async () => selectionState.onSelection?.(null));
}

async function askWhileUserSelects(nextText: string | null) {
  let finish!: (opened: boolean) => void;
  const onAskInSideChat = vi.fn(
    (_citation: AssistantCitation) => new Promise<boolean>((resolve) => (finish = resolve)),
  );
  const removeAllRanges = vi.fn();
  vi.spyOn(window, "getSelection").mockReturnValue({ removeAllRanges } as unknown as Selection);
  await act(async () =>
    root.render(
      <AssistantSelectionToolbar
        viewport={viewport}
        threadRef={threadRef}
        onAskInSideChat={onAskInSideChat}
      />,
    ),
  );
  await select("first");
  const button = [...document.querySelectorAll("button")].find((element) =>
    element.textContent?.includes("Ask in side chat"),
  );
  await act(async () => button!.click());
  if (nextText !== null) await select(nextText);
  await act(async () => finish(true));
  return {
    onAskInSideChat,
    removeAllRanges,
    toolbar: () => document.querySelector('[role="toolbar"]'),
  };
}

describe("Ask in side chat", () => {
  it("keeps a selection the user made while the side chat started", async () => {
    const run = await askWhileUserSelects("second");
    expect(run.onAskInSideChat.mock.calls[0]?.[0]).toMatchObject({ text: "first" });
    expect(run.removeAllRanges).not.toHaveBeenCalled();
    expect(run.toolbar()).not.toBeNull();
  });

  it("clears the asked selection once the side chat shows it", async () => {
    // The same text captured again is still the asked selection.
    const run = await askWhileUserSelects("first");
    expect(run.removeAllRanges).toHaveBeenCalledOnce();
    expect(run.toolbar()).toBeNull();
  });
});
