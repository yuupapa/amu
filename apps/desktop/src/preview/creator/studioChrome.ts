// @effect-diagnostics globalTimers:off - Runs in the guest preload, outside any Effect runtime.
/**
 * Always-on Amu Creator chrome for a HyperFrames Studio page in a preview guest.
 *
 * Until Amu 0.0.71 these two lived as files written into the npx cache of the
 * pinned HyperFrames (0.8.143), so a new HyperFrames version silently lost
 * them. They now ship with Amu and run from the preview preload:
 * - Identity: "Amu Creator" in place of the HyperFrames logo and page title,
 *   and the hand-off buttons to HeyGen's desktop app and cloud sharing are
 *   hidden and blocked. Unlike the overlay's branding this does not depend on
 *   a Creator session, so losing a session never brings the other editor back.
 * - Font hover: hovering a font in Studio's font list previews it on the
 *   selected element (preview only; Studio saves only on click).
 *
 * Both start only on a Studio shell served from localhost, in the top frame.
 * A Studio whose cache still carries the old injected scripts keeps them and
 * this module stays out of the way.
 */
import { composedPath, listen, NativeMutationObserver, swallow } from "./nativeDom.ts";

const BRAND = "Amu Creator";
const STUDIO_TITLES: ReadonlySet<string> = new Set(["HyperFrames Studio", BRAND]);
const LOGO = 'svg[aria-label="Hyperframes"]';
const MARK = "data-amu-creator-permanent";
const HIDDEN = "data-amu-creator-hidden";
/** Desktop-app hand-off (0.8.143 header link, 0.9.x "Install the desktop app"). */
const HANDOFF = '[data-testid="header-open-in-desktop"], .hf-framey-trigger';
/** Studio's cloud sharing (0.9.x header "Share" popover trigger). */
const SHARE_LABELS: ReadonlySet<string> = new Set(["Share"]);
const FONT_OPTION = "[data-font-option-index]";

export interface StudioShellProbe {
  readonly isTopFrame: boolean;
  readonly protocol: string;
  readonly hostname: string;
  readonly title: string;
  readonly hasStudioRoot: boolean;
}

/** True when the page is a HyperFrames Studio shell served by a local preview. */
export const isStudioShell = (probe: StudioShellProbe): boolean =>
  probe.isTopFrame &&
  probe.protocol === "http:" &&
  (probe.hostname === "localhost" || probe.hostname === "127.0.0.1") &&
  STUDIO_TITLES.has(probe.title.trim()) &&
  probe.hasStudioRoot;

export interface FontOption {
  readonly family: string;
  readonly source: string;
}

/** The family and source shown by one font-list button, or null when unreadable. */
export const fontOptionOf = (button: Element): FontOption | null => {
  const name = button.querySelector("span span");
  const family = name?.textContent?.trim() ?? "";
  if (family === "") return null;
  const spans = button.querySelectorAll(":scope > span");
  const source = spans[spans.length - 1]?.textContent?.trim() ?? "";
  return { family, source };
};

const COMPOSITION_HOST = "[data-composition-file], [data-composition-src]";

const sourceFileOf = (element: Element): string | null => {
  const host = element.closest(COMPOSITION_HOST);
  return (
    host?.getAttribute("data-composition-file") ??
    host?.getAttribute("data-composition-src") ??
    null
  );
};

/**
 * The preview element Studio has selected, read from Studio's URL hash
 * (`selFile`, `selId`, `selSelector`, `selIndex`) the way Studio 0.9.35 resolves
 * it: candidates from the selection's source file only, `selId` first, then
 * the `selIndex`-th match of `selSelector`. An element outside any composition
 * host counts as the root file (`index.html`), or as any file when the preview
 * has no hosts at all (a sub-composition opened on its own).
 */
export const resolveSelection = (doc: Document, hash: string): Element | null => {
  const query = new URLSearchParams(hash.split("?")[1] ?? "");
  const file = query.get("selFile");
  const id = query.get("selId");
  const selector = query.get("selSelector");
  const index = Math.max(0, Math.floor(Number(query.get("selIndex") ?? 0)) || 0);
  const hosted = doc.querySelector(COMPOSITION_HOST) !== null;
  const inFile = (element: Element): boolean => {
    if (!file) return true;
    const source = sourceFileOf(element);
    if (source !== null) return source === file;
    return !hosted || file === "index.html";
  };
  const all = (css: string): Element[] => {
    try {
      return [...doc.querySelectorAll(css)].filter(inFile);
    } catch {
      return [];
    }
  };
  if (id) {
    const byId = all(`[id="${id.replace(/["\\]/g, "\\$&")}"]`)[0];
    if (byId) return byId;
  }
  return selector ? (all(selector)[index] ?? null) : null;
};

const isShareButton = (element: Element): boolean =>
  element instanceof HTMLButtonElement &&
  SHARE_LABELS.has((element.textContent ?? "").trim()) &&
  element.closest("header, .h-10") !== null;

const startIdentity = (): void => {
  const style = document.createElement("style");
  style.setAttribute("data-amu-creator-identity-style", "");
  style.textContent = `
    ${LOGO}, ${HANDOFF}, [${HIDDEN}] { display: none !important; }
    [${MARK}] { font:800 15px/28px system-ui,-apple-system,sans-serif; color:#39d0b8; white-space:nowrap; letter-spacing:.02em; }
    :has(> [${MARK}]) > [data-amu-creator-brand]:not([${MARK}]) { display:none !important; }
  `;
  const applyTitle = () => {
    if (document.title !== BRAND) document.title = BRAND;
  };
  const applyLogo = (logo: Element) => {
    if (!(logo instanceof SVGElement) || !logo.isConnected) return;
    // The overlay owns its own temporary label; this one is separate so a lost
    // or recovered Creator session cannot restore the HyperFrames logo.
    if (logo.parentElement?.querySelector(`[${MARK}]`)) return;
    const label = document.createElement("span");
    label.setAttribute(MARK, "");
    label.setAttribute("data-amu-creator-brand", "");
    label.textContent = BRAND;
    logo.before(label);
  };
  const scan = (root: Node) => {
    if (!(root instanceof Element || root instanceof Document)) return;
    if (root instanceof Element && root.matches(LOGO)) applyLogo(root);
    root.querySelectorAll(LOGO).forEach(applyLogo);
    const buttons = root instanceof Element && root.matches("button") ? [root] : [];
    for (const button of [...buttons, ...root.querySelectorAll("button")]) {
      if (isShareButton(button)) button.setAttribute(HIDDEN, "");
    }
  };

  document.head.append(style);
  applyTitle();
  scan(document);
  new NativeMutationObserver(applyTitle).observe(document.head, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  // Only inserted subtrees are inspected; no polling and no full rescans.
  new NativeMutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) scan(node);
      // "Share" can arrive as a text change inside an existing button.
      if (record.type === "characterData") {
        const button = record.target.parentElement?.closest("button");
        if (button && isShareButton(button)) button.setAttribute(HIDDEN, "");
      }
    }
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });

  listen<MouseEvent>(
    document,
    "click",
    (event) => {
      const blocked = composedPath(event).some(
        (node) => node instanceof Element && (node.matches(HANDOFF) || node.hasAttribute(HIDDEN)),
      );
      if (blocked) swallow(event);
    },
    { capture: true },
  );
};

const startFontHover = (): void => {
  let state: { el: HTMLElement; prev: string; prevPriority: string } | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let current: Element | null = null;

  const previewDoc = (): Document | null => {
    const player = document.querySelector("hyperframes-player");
    const frame = player?.shadowRoot?.querySelector("iframe");
    try {
      return frame?.contentDocument ?? null;
    } catch {
      return null;
    }
  };
  const selectedEl = (doc: Document): HTMLElement | null => {
    const el = resolveSelection(doc, location.hash);
    // The element lives in the preview iframe's realm, so `instanceof HTMLElement` is false.
    return el !== null && "style" in el ? (el as HTMLElement) : null;
  };
  const ensureFont = (doc: Document, option: FontOption) => {
    const key = "amu-hover-font-" + option.family.toLowerCase().replace(/[^a-z0-9぀-鿿]+/g, "-");
    if (doc.getElementById(key)) return;
    if (option.source.toLowerCase() === "google") {
      const link = doc.createElement("link");
      link.id = key;
      link.rel = "stylesheet";
      link.href =
        "https://fonts.googleapis.com/css2?family=" +
        encodeURIComponent(option.family).replace(/%20/g, "+") +
        "&display=swap";
      doc.head.appendChild(link);
      return;
    }
    // Project fonts: copy the @font-face Studio added to its own page for the list samples.
    const want = "font-family: " + JSON.stringify(option.family);
    const sources = [
      ...document.querySelectorAll<HTMLStyleElement>('style[id^="studio-imported-font-"]'),
    ].filter((style) => (style.textContent ?? "").includes(want));
    if (sources.length === 0) return;
    const style = doc.createElement("style");
    style.id = key;
    style.textContent = sources.map((source) => source.textContent).join("\n");
    doc.head.appendChild(style);
  };
  const stopTimer = () => {
    if (timer !== null) clearInterval(timer);
    timer = null;
  };
  const restore = () => {
    if (state) {
      if (state.prev) state.el.style.setProperty("font-family", state.prev, state.prevPriority);
      else state.el.style.removeProperty("font-family");
    }
    state = null;
    stopTimer();
  };
  const hover = (option: FontOption) => {
    const doc = previewDoc();
    if (!doc) return;
    const el = selectedEl(doc);
    if (!el) return;
    if (!state || state.el !== el) {
      restore();
      state = {
        el,
        prev: el.style.getPropertyValue("font-family"),
        prevPriority: el.style.getPropertyPriority("font-family"),
      };
    }
    ensureFont(doc, option);
    el.style.setProperty(
      "font-family",
      JSON.stringify(option.family) + ", sans-serif",
      "important",
    );
    // The list can close (Esc, outside click) while the pointer is still on an item.
    if (timer === null) {
      timer = setInterval(() => {
        if (!document.querySelector(FONT_OPTION)) restore();
      }, 250);
    }
  };

  const optionTarget = (target: EventTarget | null): Element | null =>
    target instanceof Element ? target.closest(FONT_OPTION) : null;
  listen<MouseEvent>(
    document,
    "mouseover",
    (event) => {
      const button = optionTarget(event.target);
      if (!button || button === current) return;
      current = button;
      const option = fontOptionOf(button);
      if (option) hover(option);
    },
    { capture: true },
  );
  listen<MouseEvent>(
    document,
    "mouseout",
    (event) => {
      if (!current) return;
      const to = event.relatedTarget;
      if (to instanceof Node && current.contains(to)) return;
      // Moving to the next item: its mouseover replaces the preview.
      if (optionTarget(to)) return;
      current = null;
      restore();
    },
    { capture: true },
  );
  // Enter in the font search confirms through Studio's keyboard handler. Undo the
  // preview first (this capture listener runs before Studio's), so Studio's new
  // value is what stays and closing the list cannot restore the old font over it.
  listen<KeyboardEvent>(
    document,
    "keydown",
    (event) => {
      if (event.key !== "Enter" || state === null) return;
      if (!document.querySelector(FONT_OPTION)) return;
      current = null;
      restore();
    },
    { capture: true },
  );
  // A click confirms the font; Studio writes the new value, so nothing is restored.
  listen<MouseEvent>(
    document,
    "click",
    (event) => {
      if (!optionTarget(event.target)) return;
      current = null;
      state = null;
      stopTimer();
    },
    { capture: true },
  );
};

let started = false;

/** Starts the chrome when the page is a Studio shell; true once started. Exported for tests. */
export const startStudioChrome = (): boolean => {
  if (started) return true;
  const probe: StudioShellProbe = {
    isTopFrame: window.top === window.self,
    protocol: location.protocol,
    hostname: location.hostname,
    title: document.title,
    hasStudioRoot: document.getElementById("root") !== null,
  };
  if (!isStudioShell(probe)) return false;
  started = true;
  // A Studio cache patched by the old installers already runs its own copy.
  if (!document.querySelector('script[src*="amu-creator-identity"]')) startIdentity();
  if (!document.querySelector('script[src*="amu-font-hover"]')) startFontHover();
  return true;
};

const start = (): void => {
  startStudioChrome();
};

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    listen(document, "DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
}
