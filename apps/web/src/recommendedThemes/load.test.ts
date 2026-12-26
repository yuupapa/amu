// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { RECOMMENDED_THEMES } from "@t3tools/shared/recommendedThemes";
import { themeCssLoadsRemoteFiles } from "@t3tools/shared/themeCss";
import { applyThemeCss } from "../themeCss";
import { installThemeRecovery } from "../themeRecovery";
import { setStopMotion } from "../themeMotion";
import {
  applyThemePalette,
  CUSTOM_THEMES_STORAGE_KEY,
  THEME_HALVES_STORAGE_KEY,
  invalidateCustomThemes,
} from "../themePalette";
import {
  cancelRecommendedThemePreview,
  getThemeSnapshot,
  previewRecommendedTheme,
  readThemePreference,
  recoverBasicTheme,
  refreshTheme,
  setTheme,
} from "../hooks/useTheme";
import { loadRecommendedTheme } from "./load";

const storageKey = "t3code:theme";
const root = document.documentElement;
const wallpaper = () => root.style.getPropertyValue("--theme-background-image");
const css = () =>
  document.adoptedStyleSheets
    .flatMap((sheet) => Array.from(sheet.cssRules, (rule) => rule.cssText))
    .join("\n");

beforeEach(() => {
  document.adoptedStyleSheets = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => callback(0));
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  setTheme("system");
});

afterEach(() => {
  cancelRecommendedThemePreview();
  recoverBasicTheme();
  setStopMotion(false);
  applyThemeCss(undefined);
  localStorage.clear();
  invalidateCustomThemes();
  vi.unstubAllGlobals();
});

it.each(RECOMMENDED_THEMES)(
  "previews, cancels, applies and restores $slug without installing a copy",
  async (item) => {
    const original = JSON.stringify([
      {
        id: item.slug,
        label: "Personal",
        appearance: "dark",
        colors: { canvas: "#111111" },
        css: "body {color: red}",
      },
    ]);
    localStorage.setItem(CUSTOM_THEMES_STORAGE_KEY, original);
    invalidateCustomThemes();
    setTheme(item.slug);
    const priorMode = getThemeSnapshot().resolvedTheme;
    const bundle = await loadRecommendedTheme(item);
    expect(themeCssLoadsRemoteFiles(bundle.definition.css ?? "")).toBe(false);
    expect(bundle.definition.label).toBe(item.name);
    expect(await previewRecommendedTheme(item.id)).toBe(true);
    expect(root.dataset.appliedRecommendation).toBe(item.id);
    expect(root.classList.contains("dark")).toBe(item.appearance === "dark");
    expect(wallpaper().length > 0).toBe(item.number === 8);
    expect(localStorage.getItem(storageKey)).toBe(item.slug);
    cancelRecommendedThemePreview();
    expect(root.dataset.appliedRecommendation).toBeUndefined();
    expect(root.dataset.themeId).toBe(item.slug);
    expect(root.classList.contains("dark")).toBe(priorMode === "dark");
    expect(wallpaper()).toBe("");
    expect(css()).toContain("red");
    expect(setTheme(item.id)).toBe(true);
    expect(localStorage.getItem(storageKey)).toBe(item.id);
    expect(readThemePreference()).toBe(item.id);
    expect(getThemeSnapshot().resolvedTheme).toBe(item.appearance);
    refreshTheme();
    await vi.waitFor(() => expect(root.dataset.appliedRecommendation).toBe(item.id));
    expect(root.dataset.themeId).toBe(item.slug);
    expect(wallpaper().length > 0).toBe(item.number === 8);
    expect(recoverBasicTheme()).toBe(true);
    expect(root.dataset.themeId).toBeUndefined();
    expect(wallpaper()).toBe("");
    expect(localStorage.getItem(CUSTOM_THEMES_STORAGE_KEY)).toBe(original);
  },
);

it("restores a mix, discards a pending preview, and lets the recovery key win a late import", async () => {
  localStorage.setItem(
    THEME_HALVES_STORAGE_KEY,
    JSON.stringify({ light: "amu-simple", dark: "amu-cyber" }),
  );
  refreshTheme();
  const before = root.dataset.themeId;
  const pending = previewRecommendedTheme("amu-recommended:frutiger-horizon");
  cancelRecommendedThemePreview();
  await pending;
  expect(root.dataset.themeId).toBe(before);
  expect(getThemeSnapshot().themeHalves).toEqual({ light: "amu-simple", dark: "amu-cyber" });
  const remove = installThemeRecovery();
  try {
    const applying = previewRecommendedTheme("amu-recommended:fogbank");
    window.dispatchEvent(
      new KeyboardEvent("keydown", { code: "Digit0", ctrlKey: true, altKey: true, shiftKey: true }),
    );
    await applying;
    expect(root.dataset.themeId).toBeUndefined();
    expect(getThemeSnapshot().themeHalves).toBeNull();
    expect(css()).toBe("");
  } finally {
    remove();
  }
});

it("rejects an invalid bundled stylesheet before using it in a preview", async () => {
  const assets = await import("./assets");
  const item = RECOMMENDED_THEMES[0];
  using read = vi.spyOn(assets, "readTheme").mockResolvedValue({
    name: item.name,
    appearance: item.appearance,
    canvas: item.canvas,
    accent: item.accent,
    css: "body { --photo: url(https://example.org/a.png); background: var(--photo); }",
  });
  expect(await previewRecommendedTheme(item.id)).toBe(false);
  expect(read).toHaveBeenCalledWith(item.slug);
  expect(root.dataset.appliedRecommendation).toBeUndefined();
  expect(css()).toBe("");
});

it("keeps the original colors and CSS if the wallpaper is unavailable", async () => {
  const assets = await import("./assets");
  using image = vi.spyOn(assets, "loadWallpaper").mockResolvedValue(null);
  expect(await previewRecommendedTheme("amu-recommended:frutiger-horizon")).toBe(true);
  expect(image).toHaveBeenCalledWith("frutiger-horizon");
  expect(root.dataset.themeId).toBe("frutiger-horizon");
  expect(wallpaper()).toBe("");
  expect(css()).toContain("gradient");
});

it.each(RECOMMENDED_THEMES)("restores $slug on fresh startup", async (item) => {
  expect(setTheme(item.id)).toBe(true);
  await vi.dynamicImportSettled();
  expect(root.dataset.appliedRecommendation).toBe(item.id);
  applyThemePalette("system");
  vi.resetModules();
  const fresh = await import("../hooks/useTheme");
  expect(fresh.getThemeSnapshot().theme).toBe(item.id);
  await vi.waitFor(() => expect(root.dataset.appliedRecommendation).toBe(item.id));
  expect(wallpaper().length > 0).toBe(item.number === 8);
  fresh.recoverBasicTheme();
});

it("respects reduced motion when restoring an animated selection", async () => {
  const id = "amu-recommended:rtech-neon-noir";
  localStorage.setItem(storageKey, id);
  localStorage.setItem("t3code:theme-appearance-mode", "dark");
  vi.resetModules();
  const fresh = await import("../hooks/useTheme");
  expect(fresh.getThemeSnapshot().theme).toBe(id);
  await vi.waitFor(() => expect(root.dataset.appliedRecommendation).toBe(id));
  const motion = await import("../themeMotion");
  const sheet = await import("../themeCss");
  const stop = motion.watchThemeMotion(sheet.refreshThemeMotion);
  try {
    expect(css()).toMatch(/keyframes/i);
    motion.setStopMotion(true);
    expect(css()).not.toMatch(/@keyframes|animation-name|animation-duration/i);
    fresh.recoverBasicTheme();
  } finally {
    stop();
  }
});

it("does not load unknown bundle identifiers", () => {
  localStorage.setItem(storageKey, "amu-recommended:unknown");
  expect(readThemePreference()).toBe("system");
});
