// @effect-diagnostics globalTimers:off -- Deadlines bound the tab's debugger replies at a plain promise boundary outside any Effect fiber.
/**
 * Delivers an agent's typed text and key presses to one preview tab, and only
 * to that tab.
 *
 * Chromium routes `Input.insertText` and `Input.dispatchKeyEvent` sent to a
 * guest page's main session to whichever frame holds keyboard focus in the
 * whole window. While the person has the caret in the app's own UI, such as a
 * chat composer, the agent's text and Enter land there instead of in the tab
 * (measured on Electron 44.4.5). So those commands never reach the main
 * session. They go through the guest's own `webContents`, which takes them
 * wherever focus sits in the app, or to the session of the cross-site iframe
 * that holds the page's focus, which Chromium does not reroute.
 */

export interface GuestKeyEvent {
  readonly type: "keyDown" | "char" | "keyUp";
  /** An Electron key name: one character, or a name such as Enter or Left. */
  readonly keyCode: string;
  readonly modifiers: ReadonlyArray<GuestKeyModifier>;
}

export type GuestKeyModifier =
  | "alt"
  | "control"
  | "meta"
  | "shift"
  | "isautorepeat"
  | "iskeypad"
  | "left"
  | "right";

export interface GuestKeyboardTarget {
  /** A CDP command for the tab's page, or for one of its child sessions. */
  readonly send: (
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ) => Promise<unknown>;
  /** `webContents.insertText`: commits text at the page's own focus. */
  readonly insertText: (text: string) => Promise<void>;
  /** `webContents.sendInputEvent`: a key for this tab's page and no other. */
  readonly sendKey: (event: GuestKeyEvent) => void;
  /** The clipboard's plain text, for a paste shortcut. */
  readonly readClipboardText: () => Promise<string>;
}

export interface GuestKeyboard {
  /** Whether a main-session command must go through this keyboard. */
  readonly handles: (method: string) => boolean;
  readonly command: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  /** Every debugger event from the tab, to follow its cross-site iframes. */
  readonly event: (method: string, params: unknown) => void;
}

const HANDLED = new Set(["Input.insertText", "Input.dispatchKeyEvent", "Input.imeSetComposition"]);

const NAMED_KEYS: Readonly<Record<string, string>> = {
  Enter: "Enter",
  Tab: "Tab",
  Backspace: "Backspace",
  Delete: "Delete",
  Insert: "Insert",
  Escape: "Escape",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  ArrowUp: "Up",
  ArrowDown: "Down",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  " ": "Space",
  Shift: "Shift",
  Control: "Control",
  Alt: "Alt",
  Meta: "Meta",
  CapsLock: "Capslock",
  NumLock: "Numlock",
  ScrollLock: "Scrolllock",
  PrintScreen: "PrintScreen",
};

/** CDP's modifier bits, in Electron's names. */
const MODIFIER_BITS: ReadonlyArray<readonly [number, GuestKeyModifier]> = [
  [1, "alt"],
  [2, "control"],
  [4, "meta"],
  [8, "shift"],
];
const META = 4;

/** One character Electron can name as a key: printable ASCII. */
const isKeyCharacter = (text: string) => /^[\x20-\x7e]$/.test(text);
/** Text a single `char` event carries; anything else is committed as text. */
const isCharText = (text: string) => isKeyCharacter(text) || text === "\r" || text === "\n";

const keyCodeOf = (key: string): string => {
  const named = NAMED_KEYS[key];
  if (named !== undefined) return named;
  if (/^F([1-9]|1\d|2[0-4])$/.test(key)) return key;
  if (isKeyCharacter(key)) return key;
  throw new Error(`The key "${key}" cannot be sent to this preview tab.`);
};

/** The key name whose `char` event types this text. */
const charKeyOf = (text: string) =>
  text === "\r" || text === "\n" ? "Enter" : text === " " ? "Space" : text;

interface TranslatedKey {
  readonly events: ReadonlyArray<GuestKeyEvent>;
  /** Text a single `char` event cannot carry, committed after the key goes down. */
  readonly text: string | null;
}

/** One CDP key event as the Electron key events that have the same effect. */
export const translateKeyEvent = (params: Record<string, unknown>): TranslatedKey => {
  const type = params["type"];
  const mask = typeof params["modifiers"] === "number" ? params["modifiers"] : 0;
  const modifiers: Array<GuestKeyModifier> = [];
  for (const [bit, name] of MODIFIER_BITS) if (mask & bit) modifiers.push(name);
  if (params["autoRepeat"] === true) modifiers.push("isautorepeat");
  if (params["isKeypad"] === true || params["location"] === 3) modifiers.push("iskeypad");
  if (params["location"] === 1) modifiers.push("left");
  if (params["location"] === 2) modifiers.push("right");
  const text = typeof params["text"] === "string" ? params["text"] : "";
  if (type === "char") {
    if (!isCharText(text)) return { events: [], text: text === "" ? null : text };
    return { events: [{ type: "char", keyCode: charKeyOf(text), modifiers }], text: null };
  }
  const key = typeof params["key"] === "string" ? params["key"] : "";
  if (key === "") throw new Error("A key event for a preview tab needs a key.");
  const keyCode = keyCodeOf(key);
  if (type === "keyUp") return { events: [{ type: "keyUp", keyCode, modifiers }], text: null };
  if (type !== "keyDown" && type !== "rawKeyDown") {
    throw new Error(`Unknown key event type for a preview tab: ${String(type)}`);
  }
  const down: GuestKeyEvent = { type: "keyDown", keyCode, modifiers };
  // CDP's keyDown carries its text; Electron's is the raw key, so the text follows as a char.
  if (type === "rawKeyDown" || text === "") return { events: [down], text: null };
  if (!isCharText(text)) return { events: [down], text };
  return { events: [down, { type: "char", keyCode: charKeyOf(text), modifiers }], text: null };
};

/**
 * Selection moves a ⌘ shortcut asks for, as `Selection.modify` arguments. A
 * synthetic key carries no macOS editing command, and Blink's own key table
 * has none for ⌘ either, so these are applied by hand.
 */
const SELECTION_COMMANDS: Readonly<
  Record<string, readonly [alter: string, direction: string, granularity: string, erase: boolean]>
> = {
  moveToBeginningOfDocument: ["move", "backward", "documentboundary", false],
  moveToBeginningOfDocumentAndModifySelection: ["extend", "backward", "documentboundary", false],
  moveToEndOfDocument: ["move", "forward", "documentboundary", false],
  moveToEndOfDocumentAndModifySelection: ["extend", "forward", "documentboundary", false],
  moveToLeftEndOfLine: ["move", "backward", "lineboundary", false],
  moveToLeftEndOfLineAndModifySelection: ["extend", "backward", "lineboundary", false],
  moveToRightEndOfLine: ["move", "forward", "lineboundary", false],
  moveToRightEndOfLineAndModifySelection: ["extend", "forward", "lineboundary", false],
  deleteToBeginningOfLine: ["extend", "backward", "lineboundary", true],
};

/**
 * Editing commands `document.execCommand` runs under the same name. The
 * `webContents` methods of these names act on the window's focus, not the tab's.
 */
const EXEC_COMMANDS: ReadonlySet<string> = new Set(["selectAll", "copy", "cut", "undo", "redo"]);
/** A page may not read the clipboard by script, so a paste commits its plain text. */
const PASTE_COMMANDS: ReadonlySet<string> = new Set(["paste", "pasteAndMatchStyle"]);

const isShortcutCommand = (command: string) =>
  EXEC_COMMANDS.has(command) || PASTE_COMMANDS.has(command) || command in SELECTION_COMMANDS;

/**
 * Page script: the document that holds focus, following same-origin iframes
 * and open shadow roots. `blocked` is the focused iframe it could not enter.
 */
const FOCUS_WALK = `(() => {
  let doc = document;
  for (;;) {
    let el = doc.activeElement;
    while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
    if (!el || (el.tagName !== "IFRAME" && el.tagName !== "FRAME")) return { doc, blocked: null };
    let inner = null;
    try { inner = el.contentDocument; } catch {}
    if (!inner) return { doc, blocked: el };
    doc = inner;
  }
})()`;

const BLOCKED_FRAME = `${FOCUS_WALK}.blocked`;

/** How long the page has to see a key before its shortcut is given up on. */
const PROBE_TIMEOUT_MS = 400;

const probeSlot = (id: string) => `Symbol.for(${JSON.stringify(`amu.preview.keyProbe.${id}`)})`;

/**
 * Page script: resolves true once the ⌘ key about to be sent has run its
 * listeners without being cancelled, so a page that handles ⌘A itself keeps
 * the last word. Any other keydown, such as one the person types, is ignored.
 */
const installProbe = (id: string, key: string) => `(() => {
  const view = ${FOCUS_WALK}.doc.defaultView;
  let settle;
  const pending = new Promise((resolve) => { settle = resolve; });
  const stop = (value) => {
    clearTimeout(timer);
    view.removeEventListener("keydown", seen, true);
    settle(value);
  };
  const seen = (event) => {
    if (!event.isTrusted || !event.metaKey) return;
    if (String(event.key).toLowerCase() !== ${JSON.stringify(key.toLowerCase())}) return;
    view.removeEventListener("keydown", seen, true);
    setTimeout(() => stop(!event.defaultPrevented), 0);
  };
  const timer = setTimeout(() => stop(false), ${PROBE_TIMEOUT_MS});
  view.addEventListener("keydown", seen, true);
  Object.defineProperty(window, ${probeSlot(id)}, { value: { pending, stop }, configurable: true });
})()`;

const readProbe = (id: string) => `(() => {
  const probe = window[${probeSlot(id)}];
  delete window[${probeSlot(id)}];
  return probe ? probe.pending : false;
})()`;

const dropProbe = (id: string) => `(() => {
  const probe = window[${probeSlot(id)}];
  delete window[${probeSlot(id)}];
  if (probe) probe.stop(false);
})()`;

const applySelection = (step: ReadonlyArray<unknown>) => `(() => {
  const doc = ${FOCUS_WALK}.doc;
  const [alter, direction, granularity, erase] = ${JSON.stringify(step)};
  doc.defaultView.getSelection().modify(alter, direction, granularity);
  if (erase) doc.execCommand("delete");
})()`;

const execCommand = (command: string) =>
  `${FOCUS_WALK}.doc.execCommand(${JSON.stringify(command)})`;

const FOCUS_LOOKUP_TIMEOUT_MS = 3_000;
const INSERT_TEXT_TIMEOUT_MS = 5_000;
/** A page stopped on a dialog or a breakpoint never answers; a shortcut gives up instead. */
const SHORTCUT_STEP_TIMEOUT_MS = 2_000;
/** Cross-site iframes nest; this bounds a page that keeps reporting another one. */
const MAX_FRAME_DEPTH = 8;

const TIMED_OUT = Symbol("timedOut");

/** The promise's value, or `TIMED_OUT` once `ms` pass. The promise itself runs on. */
const within = <A>(promise: Promise<A>, ms: number): Promise<A | typeof TIMED_OUT> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(TIMED_OUT), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (cause: unknown) => {
        clearTimeout(timer);
        reject(cause);
      },
    );
  });

interface FrameTree {
  readonly frame?: { readonly id?: string };
  readonly childFrames?: ReadonlyArray<FrameTree>;
}

const hasFrame = (tree: FrameTree | undefined, frameId: string): boolean =>
  tree !== undefined &&
  (tree.frame?.id === frameId ||
    (tree.childFrames ?? []).some((child) => hasFrame(child, frameId)));

/**
 * One keyboard per tab, for as long as the tab is attached. It outlives the
 * server connections that use it, so the cross-site iframes it has seen and
 * the order of the input it was given survive a reconnect.
 */
export function createGuestKeyboard(target: GuestKeyboardTarget): GuestKeyboard {
  /** Cross-site iframes by frame id, which is also their CDP target id. */
  const frameSessions = new Map<string, string>();
  let probeSequence = 0;
  /** A text insertion that outran its deadline and may still land. */
  let stalledInsert: Promise<unknown> | null = null;

  /**
   * The session whose frame holds the page's focus: undefined for the page's
   * own process, else a cross-site iframe's. Throws when it cannot tell, since
   * a key sent down the wrong route is lost without a trace.
   */
  const lookUpFocus = async (): Promise<string | undefined> => {
    let session: string | undefined;
    for (let depth = 0; depth < MAX_FRAME_DEPTH; depth++) {
      const evaluated = (await target.send(
        "Runtime.evaluate",
        { expression: BLOCKED_FRAME, returnByValue: false },
        session,
      )) as { result?: { objectId?: string } } | undefined;
      const objectId = evaluated?.result?.objectId;
      if (objectId === undefined) return session;
      const described = (await target.send("DOM.describeNode", { objectId }, session)) as
        | { node?: { frameId?: string } }
        | undefined;
      void target.send("Runtime.releaseObject", { objectId }, session).catch(() => {});
      const frameId = described?.node?.frameId;
      if (frameId === undefined) break;
      const child = frameSessions.get(frameId);
      if (child !== undefined) {
        session = child;
        continue;
      }
      // A same-site iframe shares this process and its key handling; a cross-site one does not.
      const tree = (await target.send("Page.getFrameTree", {}, session)) as
        | { frameTree?: FrameTree }
        | undefined;
      if (hasFrame(tree?.frameTree, frameId)) return session;
      break;
    }
    throw new Error("Focus is in a frame of this preview tab that cannot be typed into yet.");
  };

  const focusedSession = async () => {
    const session = await within(lookUpFocus(), FOCUS_LOOKUP_TIMEOUT_MS);
    if (session === TIMED_OUT) {
      throw new Error("The preview tab did not report where its focus is in time.");
    }
    return session;
  };

  const insertText = async (text: string) => {
    const inserting = target.insertText(text);
    if ((await within(inserting, INSERT_TEXT_TIMEOUT_MS)) !== TIMED_OUT) return;
    // It may still land, and nothing typed after it may land first.
    const stalled = inserting.catch(() => {});
    stalledInsert = stalled;
    void stalled.then(() => {
      if (stalledInsert === stalled) stalledInsert = null;
    });
    throw new Error("The preview tab did not accept the text in time.");
  };

  /** A page script for a shortcut; undefined when the page does not answer in time. */
  const evaluate = async (expression: string, options: Record<string, unknown> = {}) => {
    const result = await within(
      target.send("Runtime.evaluate", { expression, ...options }, undefined),
      SHORTCUT_STEP_TIMEOUT_MS,
    );
    return result === TIMED_OUT ? undefined : (result as { result?: { value?: unknown } });
  };

  /** Runs the editing commands of a ⌘ shortcut, unless the page handled the key itself. */
  const applyCommands = async (probe: string, commands: ReadonlyArray<string>) => {
    const probed = await evaluate(readProbe(probe), { awaitPromise: true, returnByValue: true });
    if (probed === undefined) {
      void target
        .send("Runtime.evaluate", { expression: dropProbe(probe) }, undefined)
        .catch(() => {});
      return;
    }
    if (probed.result?.value !== true) return;
    for (const command of commands) {
      if (PASTE_COMMANDS.has(command)) {
        const text = await target.readClipboardText();
        if (text !== "") await insertText(text);
        continue;
      }
      const step = SELECTION_COMMANDS[command];
      const expression = step ? applySelection(step) : execCommand(command);
      // Copy and cut need the user gesture a real key press would carry. A page
      // that stops answering here loses the rest of the shortcut, not the queue.
      if ((await evaluate(expression, { userGesture: true })) === undefined) return;
    }
  };

  const dispatchKey = async (params: Record<string, unknown>) => {
    const session = await focusedSession();
    if (session !== undefined) return target.send("Input.dispatchKeyEvent", params, session);
    const translated = translateKeyEvent(params);
    const mask = typeof params["modifiers"] === "number" ? params["modifiers"] : 0;
    const commands =
      translated.events[0]?.type === "keyDown" && mask & META && Array.isArray(params["commands"])
        ? (params["commands"] as ReadonlyArray<unknown>).filter(
            (command): command is string =>
              typeof command === "string" && isShortcutCommand(command),
          )
        : [];
    const probe = `${++probeSequence}`;
    // Without the probe nothing says whether the page took the key, so the shortcut is left to it.
    const probing =
      commands.length > 0 &&
      (await evaluate(installProbe(probe, String(params["key"])))) !== undefined;
    for (const event of translated.events) target.sendKey(event);
    if (translated.text !== null) await insertText(translated.text);
    if (probing) await applyCommands(probe, commands);
    return {};
  };

  const run = async (method: string, params: Record<string, unknown>) => {
    if (stalledInsert !== null) {
      if ((await within(stalledInsert, INSERT_TEXT_TIMEOUT_MS)) === TIMED_OUT) {
        throw new Error("The preview tab is still busy with text typed earlier.");
      }
    }
    if (method === "Input.insertText") {
      const text = typeof params["text"] === "string" ? params["text"] : "";
      const session = await focusedSession();
      if (session !== undefined) return target.send(method, params, session);
      if (text !== "") await insertText(text);
      return {};
    }
    if (method === "Input.dispatchKeyEvent") return dispatchKey(params);
    // Composition has no route that stays inside the tab; refusing beats typing elsewhere.
    throw new Error(`Not supported for a desktop preview tab: ${method}`);
  };

  /**
   * Each command looks up the page's focus before it acts, so two in flight
   * could land out of order: an Enter ahead of the text it should submit.
   */
  let last: Promise<unknown> = Promise.resolve();

  return {
    handles: (method) => HANDLED.has(method),
    command: (method, params) => {
      const next = last.then(() => run(method, params));
      last = next.catch(() => {});
      return next;
    },
    event: (method, params) => {
      const detail = params as
        | { sessionId?: unknown; targetInfo?: { targetId?: unknown; type?: unknown } }
        | undefined;
      const sessionId = detail?.sessionId;
      if (typeof sessionId !== "string") return;
      if (method === "Target.attachedToTarget") {
        const targetId = detail?.targetInfo?.targetId;
        if (detail?.targetInfo?.type === "iframe" && typeof targetId === "string") {
          frameSessions.set(targetId, sessionId);
        }
        return;
      }
      if (method === "Target.detachedFromTarget") {
        for (const [frameId, session] of frameSessions) {
          if (session === sessionId) frameSessions.delete(frameId);
        }
      }
    },
  };
}
