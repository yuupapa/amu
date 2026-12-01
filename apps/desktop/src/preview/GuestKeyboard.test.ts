import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  createGuestKeyboard,
  translateKeyEvent,
  type GuestKeyEvent,
  type GuestKeyboardTarget,
} from "./GuestKeyboard.ts";

interface Sent {
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly sessionId: string | undefined;
}

/**
 * A tab whose page focus sits in `focusedFrames`: the chain of cross-site
 * iframe ids from the page down to the frame holding focus.
 */
const makeTab = (options: {
  readonly focusedFrames?: ReadonlyArray<string>;
  /** What the page's keydown probe reports: true when no listener cancelled the key. */
  readonly keyUncancelled?: boolean;
  readonly clipboard?: string;
  /** A focused iframe with no session of its own: same-site when listed here. */
  readonly sessionlessFrame?: { readonly id: string; readonly sameSite: boolean };
  /** Page scripts that never answer, as when the page is stopped on a dialog. */
  readonly hangs?: (expression: string) => boolean;
  readonly insertText?: (text: string) => Promise<void>;
}) => {
  const sent: Array<Sent> = [];
  const keys: Array<GuestKeyEvent> = [];
  const inserted: Array<string> = [];
  const frames = options.focusedFrames ?? [];
  const sessionOf = (frameId: string) => `session-${frameId}`;
  const target: GuestKeyboardTarget = {
    send: async (method, params, sessionId) => {
      sent.push({ method, params, sessionId });
      const depth = sessionId === undefined ? 0 : frames.map(sessionOf).indexOf(sessionId) + 1;
      const next =
        frames[depth] ?? (depth === frames.length ? options.sessionlessFrame?.id : undefined);
      if (method === "Page.getFrameTree") {
        const local = options.sessionlessFrame?.sameSite ? [options.sessionlessFrame.id] : [];
        return {
          frameTree: { frame: { id: "MAIN" }, childFrames: local.map((id) => ({ frame: { id } })) },
        };
      }
      if (method === "Runtime.evaluate") {
        const expression = String(params["expression"]);
        if (options.hangs?.(expression)) return new Promise(() => {});
        if (expression.endsWith(".blocked")) {
          return { result: next === undefined ? { subtype: "null" } : { objectId: `el-${next}` } };
        }
        if (params["awaitPromise"] === true) {
          return { result: { value: options.keyUncancelled ?? true } };
        }
        return { result: {} };
      }
      if (method === "DOM.describeNode") return { node: { frameId: next } };
      return {};
    },
    insertText: async (text) => {
      inserted.push(text);
      await options.insertText?.(text);
    },
    sendKey: (event) => {
      keys.push(event);
    },
    readClipboardText: async () => options.clipboard ?? "",
  };
  const keyboard = createGuestKeyboard(target);
  for (const frameId of frames) {
    keyboard.event("Target.attachedToTarget", {
      sessionId: sessionOf(frameId),
      targetInfo: { targetId: frameId, type: "iframe" },
    });
  }
  /** Input commands that reached CDP, which is where Chromium may reroute them. */
  const inputSent = () => sent.filter((entry) => entry.method.startsWith("Input."));
  const scripts = () =>
    sent
      .filter((entry) => entry.method === "Runtime.evaluate")
      .map((entry) => String(entry.params["expression"]));
  return { keyboard, sent, keys, inserted, inputSent, scripts, sessionOf };
};

const keyDown = (key: string, extra: Record<string, unknown> = {}) => ({
  type: typeof extra["text"] === "string" && extra["text"] !== "" ? "keyDown" : "rawKeyDown",
  key,
  modifiers: 0,
  ...extra,
});

afterEach(() => {
  vi.useRealTimers();
});

describe("GuestKeyboard", () => {
  it("claims the commands Chromium would send to the window's focus", () => {
    const { keyboard } = makeTab({});
    expect(keyboard.handles("Input.insertText")).toBe(true);
    expect(keyboard.handles("Input.dispatchKeyEvent")).toBe(true);
    expect(keyboard.handles("Input.imeSetComposition")).toBe(true);
    // Mouse events carry coordinates, so Chromium already keeps them in the tab.
    expect(keyboard.handles("Input.dispatchMouseEvent")).toBe(false);
  });

  it("types text through the tab's own webContents, never the page's CDP session", async () => {
    const tab = makeTab({});
    await tab.keyboard.command("Input.insertText", { text: "誰も操作できない 7分間の落下から" });
    expect(tab.inserted).toEqual(["誰も操作できない 7分間の落下から"]);
    expect(tab.inputSent()).toEqual([]);
  });

  it("presses Enter in the tab as a key and its character", async () => {
    const tab = makeTab({});
    await tab.keyboard.command("Input.dispatchKeyEvent", keyDown("Enter", { text: "\r" }));
    await tab.keyboard.command("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter" });
    expect(tab.keys).toEqual([
      { type: "keyDown", keyCode: "Enter", modifiers: [] },
      { type: "char", keyCode: "Enter", modifiers: [] },
      { type: "keyUp", keyCode: "Enter", modifiers: [] },
    ]);
    expect(tab.inputSent()).toEqual([]);
  });

  it("sends text and keys to the cross-site iframe that holds the page's focus", async () => {
    const tab = makeTab({ focusedFrames: ["OUTER-FRAME", "INNER-FRAME"] });
    const key = keyDown("a", { text: "a" });
    await tab.keyboard.command("Input.insertText", { text: "card" });
    await tab.keyboard.command("Input.dispatchKeyEvent", key);
    // Chromium reroutes only the main session's input; a child frame's stays put.
    expect(tab.inputSent()).toEqual([
      {
        method: "Input.insertText",
        params: { text: "card" },
        sessionId: tab.sessionOf("INNER-FRAME"),
      },
      { method: "Input.dispatchKeyEvent", params: key, sessionId: tab.sessionOf("INNER-FRAME") },
    ]);
    expect(tab.inserted).toEqual([]);
    expect(tab.keys).toEqual([]);
  });

  it("keeps commands in the order they arrived", async () => {
    const tab = makeTab({});
    const order: Array<string> = [];
    const text = tab.keyboard.command("Input.insertText", { text: "A22" });
    const enter = tab.keyboard.command("Input.dispatchKeyEvent", keyDown("Enter", { text: "\r" }));
    void text.then(() => order.push(`text after ${tab.keys.length} keys`));
    void enter.then(() => order.push("enter"));
    await Promise.all([text, enter]);
    // The Enter waits for the text, even though both were sent at once.
    expect(order).toEqual(["text after 0 keys", "enter"]);
  });

  it("forgets a cross-site iframe once it detaches", async () => {
    const tab = makeTab({ focusedFrames: ["FRAME"] });
    tab.keyboard.event("Target.detachedFromTarget", { sessionId: tab.sessionOf("FRAME") });
    await expect(tab.keyboard.command("Input.insertText", { text: "x" })).rejects.toThrow(
      "cannot be typed into",
    );
    // Its old session is gone; nothing may be sent there.
    expect(tab.inputSent()).toEqual([]);
  });

  it("runs a ⌘ shortcut's editing command once the page lets the key through", async () => {
    const tab = makeTab({});
    await tab.keyboard.command(
      "Input.dispatchKeyEvent",
      keyDown("a", { modifiers: 4, commands: ["selectAll"] }),
    );
    expect(tab.keys).toEqual([{ type: "keyDown", keyCode: "a", modifiers: ["meta"] }]);
    expect(tab.scripts().some((script) => script.endsWith(`.doc.execCommand("selectAll")`))).toBe(
      true,
    );
  });

  it("leaves a ⌘ shortcut alone when the page cancels the key", async () => {
    const tab = makeTab({ keyUncancelled: false });
    await tab.keyboard.command(
      "Input.dispatchKeyEvent",
      keyDown("a", { modifiers: 4, commands: ["selectAll"] }),
    );
    expect(tab.keys).toHaveLength(1);
    expect(tab.scripts().some((script) => script.includes("execCommand"))).toBe(false);
  });

  it("types the clipboard's text for a paste shortcut", async () => {
    const tab = makeTab({ clipboard: "pasted" });
    await tab.keyboard.command(
      "Input.dispatchKeyEvent",
      keyDown("v", { modifiers: 4, commands: ["paste"] }),
    );
    expect(tab.inserted).toEqual(["pasted"]);
  });

  it("does not run editing commands for keys Blink already handles", async () => {
    const tab = makeTab({});
    await tab.keyboard.command(
      "Input.dispatchKeyEvent",
      keyDown("Backspace", { commands: ["deleteBackward"] }),
    );
    expect(tab.keys).toEqual([{ type: "keyDown", keyCode: "Backspace", modifiers: [] }]);
    // Only the focus lookup ran; a second delete would remove two characters.
    expect(tab.scripts()).toHaveLength(1);
  });

  it("types into a same-site iframe through the tab, as it shares the page's process", async () => {
    const tab = makeTab({ sessionlessFrame: { id: "SAME-SITE", sameSite: true } });
    await tab.keyboard.command("Input.insertText", { text: "x" });
    expect(tab.inserted).toEqual(["x"]);
  });

  it("refuses to type when focus is in a cross-site iframe it has no session for", async () => {
    const tab = makeTab({ sessionlessFrame: { id: "UNKNOWN", sameSite: false } });
    // Keys sent through the tab never reach such a frame, and would be lost silently.
    await expect(tab.keyboard.command("Input.insertText", { text: "x" })).rejects.toThrow(
      "cannot be typed into",
    );
    await expect(
      tab.keyboard.command("Input.dispatchKeyEvent", keyDown("a", { text: "a" })),
    ).rejects.toThrow("cannot be typed into");
    expect(tab.inserted).toEqual([]);
    expect(tab.keys).toEqual([]);
    expect(tab.inputSent()).toEqual([]);
  });

  it("refuses to type when the page does not say where its focus is", async () => {
    vi.useFakeTimers();
    const tab = makeTab({ hangs: (expression) => expression.endsWith(".blocked") });
    const typed = tab.keyboard.command("Input.insertText", { text: "x" });
    const failure = expect(typed).rejects.toThrow("focus");
    await vi.advanceTimersByTimeAsync(3_000);
    await failure;
    expect(tab.inserted).toEqual([]);
  });

  it("gives up on a shortcut the page never answers, and keeps typing after it", async () => {
    vi.useFakeTimers();
    // The page stops answering once the key is down, as on a breakpoint.
    const tab = makeTab({ hangs: (expression) => expression.includes("probe.pending") });
    const shortcut = tab.keyboard.command(
      "Input.dispatchKeyEvent",
      keyDown("a", { modifiers: 4, commands: ["selectAll"] }),
    );
    const text = tab.keyboard.command("Input.insertText", { text: "after" });
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(shortcut).resolves.toEqual({});
    await text;
    expect(tab.inserted).toEqual(["after"]);
    expect(tab.scripts().some((script) => script.includes("execCommand"))).toBe(false);
  });

  it("holds later input back while text typed earlier may still land", async () => {
    vi.useFakeTimers();
    let land = () => {};
    const tab = makeTab({
      insertText: (text) =>
        text === "slow" ? new Promise<void>((resolve) => (land = resolve)) : Promise.resolve(),
    });
    const slow = tab.keyboard.command("Input.insertText", { text: "slow" });
    const slowFailure = expect(slow).rejects.toThrow("did not accept the text");
    const enter = tab.keyboard.command("Input.dispatchKeyEvent", keyDown("Enter", { text: "\r" }));
    await vi.advanceTimersByTimeAsync(5_000);
    await slowFailure;
    // The Enter must not overtake text that is still on its way in.
    expect(tab.keys).toEqual([]);
    land();
    await enter;
    expect(tab.keys.map((event) => event.type)).toEqual(["keyDown", "char"]);
  });

  it("refuses composition and keys it cannot name instead of sending them on", async () => {
    const tab = makeTab({});
    await expect(tab.keyboard.command("Input.imeSetComposition", { text: "x" })).rejects.toThrow(
      "Input.imeSetComposition",
    );
    await expect(
      tab.keyboard.command("Input.dispatchKeyEvent", keyDown("BrowserBack")),
    ).rejects.toThrow("BrowserBack");
    expect(tab.inputSent()).toEqual([]);
    expect(tab.keys).toEqual([]);
  });
});

describe("translateKeyEvent", () => {
  it("names keys and modifiers the way Electron expects", () => {
    expect(translateKeyEvent(keyDown("ArrowLeft", { modifiers: 8 | 1 })).events).toEqual([
      { type: "keyDown", keyCode: "Left", modifiers: ["alt", "shift"] },
    ]);
    expect(translateKeyEvent(keyDown(" ", { text: " " })).events).toEqual([
      { type: "keyDown", keyCode: "Space", modifiers: [] },
      { type: "char", keyCode: "Space", modifiers: [] },
    ]);
    expect(
      translateKeyEvent({ type: "keyUp", key: "F5", autoRepeat: true, location: 2 }).events,
    ).toEqual([{ type: "keyUp", keyCode: "F5", modifiers: ["isautorepeat", "right"] }]);
  });

  it("hands text a key cannot carry to text insertion", () => {
    expect(translateKeyEvent(keyDown("a", { text: "ab" }))).toEqual({
      events: [{ type: "keyDown", keyCode: "a", modifiers: [] }],
      text: "ab",
    });
    expect(translateKeyEvent({ type: "char", text: "あ" })).toEqual({ events: [], text: "あ" });
  });
});
