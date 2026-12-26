// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { protectDecision, applyThemeCss, refreshThemeMotion } from "./themeCss";
import { setStopMotion, watchThemeMotion } from "./themeMotion";
import { installThemeRecovery } from "./themeRecovery";
import { getThemeSnapshot, refreshTheme, setTheme } from "./hooks/useTheme";
import { CUSTOM_THEMES_STORAGE_KEY, invalidateCustomThemes } from "./themePalette";

const text = () =>
  document.adoptedStyleSheets
    .flatMap((sheet) => Array.from(sheet.cssRules, (rule) => rule.cssText))
    .join("\n");

beforeEach(() => {
  // jsdom parses constructed stylesheets but does not implement adoption yet.
  document.adoptedStyleSheets = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => callback(0));
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
  setStopMotion(false);
  applyThemeCss(undefined);
  localStorage.clear();
  invalidateCustomThemes();
  vi.unstubAllGlobals();
});

it.each([
  "@import url(https://example.com/sheet.css);",
  '@property --leak { syntax: "<url>"; inherits: false; initial-value: url(/private); }',
  String.raw`:root { --leak: u\72l(//example.com); } b { list-style-image:var(--leak) }`,
  String.raw`a { mask: v\61r(--none, u\72l(https://example.com/k)); mask-size: auto; }`,
  "@keyframes hidden { to { background: var(--none, url(x)); background-color: red; } }",
  "@media screen { a { cursor: url(file:///tmp/example), auto } }",
  'a { background:var(--none,image-set("x" 1x)); background-size: auto }',
])("rejects the entire sheet before adoption for %s", (css) => {
  applyThemeCss("b{color:blue}");
  expect(text()).toContain("blue");
  applyThemeCss("b{color:red}" + css);
  expect(text()).toBe("");
});

it("keeps safe shorthands and limits nested animation even when marked important", () => {
  const cleanup = watchThemeMotion(refreshThemeMotion);
  try {
    applyThemeCss(`@keyframes fade { from { opacity:0 } to { opacity:1 } }
      @media screen { a::after { animation-name:fade; animation-duration:10s !important; animation-iteration-count:infinite !important; transition-duration:5s !important; background:var(--theme-background-image) center / cover; } }`);
    expect(text()).toContain("--theme-background-image");
    expect(text()).toMatch(/animation-iteration-count:\s*1/);
    expect(text()).not.toContain("10s");
    setStopMotion(true);
    expect(text()).not.toMatch(/keyframes|animation|transition/);
    expect(text()).toContain("--theme-background-image");
    setStopMotion(false);
    expect(text()).toContain("keyframes");
  } finally {
    cleanup();
  }
});

it("does not redefine the app's recurring animations", () => {
  applyThemeCss(`@keyframes spin { to { opacity: 0 } }
    :root { --animate-spin: loop 1s infinite; --other: red; }`);
  expect(text()).toContain("--other");
  expect(text()).not.toMatch(/keyframes|infinite|--animate-spin/);
});

it("obeys OS motion changes without overwriting the manual preference", () => {
  const mq = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", () => mq);
  const cleanup = watchThemeMotion(refreshThemeMotion);
  try {
    applyThemeCss("@keyframes x {to{opacity:0}}");
    mq.matches = true;
    mq.dispatchEvent(new Event("change"));
    expect(text()).not.toContain("keyframes");
    setStopMotion(true);
    mq.matches = false;
    mq.dispatchEvent(new Event("change"));
    expect(text()).not.toContain("keyframes");
    setStopMotion(false);
    expect(text()).toContain("keyframes");
  } finally {
    cleanup();
  }
});

it.each([true, false])("recovers a hidden interface with storage writable = %s", (writable) => {
  const saved = JSON.stringify([
    {
      id: "hidden",
      label: "Hidden",
      appearance: "light",
      colors: { canvas: "#fff" },
      css: "html{display:none!important}",
    },
  ]);
  localStorage.setItem(CUSTOM_THEMES_STORAGE_KEY, saved);
  invalidateCustomThemes();
  setTheme("hidden");
  localStorage.setItem("t3code:theme-halves:v1", JSON.stringify({ light: "hidden" }));
  refreshTheme();
  expect(text()).toContain("display");
  const cleanup = installThemeRecovery();
  try {
    if (!writable) {
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new Error("quota");
      });
      vi.spyOn(console, "error").mockImplementation(() => {});
    }
    window.dispatchEvent(
      new KeyboardEvent("keydown", { code: "Digit0", metaKey: true, altKey: true, shiftKey: true }),
    );
    refreshTheme();
    expect(text()).toBe("");
    expect(getThemeSnapshot().themeHalves).toBeNull();
    expect(localStorage.getItem(CUSTOM_THEMES_STORAGE_KEY)).toBe(saved);
    if (writable) expect(localStorage.getItem("t3code:theme")).not.toBe("hidden");
  } finally {
    cleanup();
  }
});

it("keeps custom sheets detached across overlapping decisions and live previews", () => {
  applyThemeCss("body {display:none!important}");
  expect(text()).toContain("none");
  const closeFirst = protectDecision();
  const closeLast = protectDecision();
  try {
    expect(text()).toBe("");
    applyThemeCss("body::after {content:'cover';position:fixed;inset:0}");
    refreshThemeMotion();
    expect(text()).toBe("");
  } finally {
    closeFirst();
    try {
      expect(text()).toBe("");
    } finally {
      closeLast();
    }
  }
  expect(text()).toContain("cover");
});
