import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

const query = vi.hoisted(() => vi.fn());
vi.mock(
  import("@t3tools/client-runtime/state/runtime"),
  () =>
    ({
      executeAtomQuery: query,
    }) as never,
);
vi.mock(import("./state/session"), async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentSession: {
      preparedConnectionValueAtom: Atom.family(() =>
        Atom.make({ _tag: "Some", value: { httpBaseUrl: "https://example.com/" } }),
      ),
    },
  } as never;
});
vi.mock(
  import("./state/assets"),
  () =>
    ({
      assetEnvironment: { createUrl: vi.fn() },
    }) as never,
);

import { applyThemeBackground, startThemeBackground, syncThemeBackground } from "./themeBackground";
import {
  applyThemeColorPreview,
  applyThemePalette,
  CUSTOM_THEMES_STORAGE_KEY,
  getStandardThemeColors,
  invalidateCustomThemes,
  setEnvironmentThemes,
} from "./themePalette";

const BACKGROUND = "--theme-background-image";
const image = new Blob(["image"], { type: "image/png" });
const offline = () => Promise.reject(new TypeError("Failed to fetch"));
const loaded = async () => ({ ok: true, blob: async () => image });

const nightfall = {
  id: "nightfall",
  label: "Nightfall",
  appearance: "dark",
  colors: getStandardThemeColors("dark"),
} as const;
const host = EnvironmentId.make("host");
const published = { ...nightfall, name: "Nightfall", background: "revision-1" };

function setup(storage: Record<string, string> = {}) {
  vi.useFakeTimers();
  const properties = new Map<string, string>();
  const browser = Object.assign(new EventTarget(), {
    localStorage: { getItem: (key: string) => storage[key] ?? null },
  });
  vi.stubGlobal("window", browser);
  invalidateCustomThemes();
  vi.stubGlobal("document", {
    documentElement: {
      dataset: { themeId: "nightfall" },
      classList: { toggle: () => false },
      style: {
        setProperty: (name: string, value: string) => properties.set(name, value),
        removeProperty: (name: string) => properties.delete(name),
      },
    },
  });
  query.mockResolvedValue({
    _tag: "Success",
    value: { relativeUrl: "/api/assets/token/background.png" },
  });
  const fetchBackground = vi.fn<() => Promise<unknown>>(offline);
  vi.stubGlobal("fetch", fetchBackground);
  const stop = startThemeBackground();
  setEnvironmentThemes([nightfall]);
  syncThemeBackground(host, [published]);
  return {
    properties,
    browser,
    fetchBackground,
    stop,
    [Symbol.dispose]() {
      applyThemePalette("system");
      setEnvironmentThemes([]);
      stop();
      applyThemeBackground(undefined);
      vi.unstubAllGlobals();
      invalidateCustomThemes();
      vi.useRealTimers();
    },
  };
}

describe("theme backgrounds", () => {
  it("keeps a bundled wallpaper offline when switching hosts or losing the environment", () => {
    using t = setup();
    const wallpaper = "data:image/webp;base64,UklGRg==";
    applyThemeBackground(undefined, wallpaper);
    syncThemeBackground(EnvironmentId.make("remote"), [published]);
    syncThemeBackground(null, []);
    t.browser.dispatchEvent(new Event("online"));
    expect(t.properties.get(BACKGROUND)).toBe(`url("${wallpaper}")`);
    expect(t.fetchBackground).not.toHaveBeenCalled();
    applyThemeBackground(undefined);
    expect(t.properties.has(BACKGROUND)).toBe(false);
  });

  it("retries a failed download after 1, 2, 4 and 8 seconds", async () => {
    using t = setup();
    t.fetchBackground
      .mockImplementationOnce(async () => new Response(null, { status: 503 }))
      .mockImplementationOnce(offline)
      .mockImplementationOnce(offline)
      .mockImplementationOnce(offline)
      .mockImplementation(loaded);

    applyThemeBackground("nightfall");
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(0);
    for (const [delay, attempts] of [
      [1_000, 1],
      [2_000, 2],
      [4_000, 3],
      [8_000, 4],
    ] as const) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(t.fetchBackground).toHaveBeenCalledTimes(attempts);
      expect(t.properties.has(BACKGROUND)).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(t.fetchBackground).toHaveBeenCalledTimes(5);
    expect(t.properties.get(BACKGROUND)).toMatch(/^url\("blob:/);
  });

  it("keeps a local copy from inheriting a published image while a matching id exists", async () => {
    using t = setup({
      [CUSTOM_THEMES_STORAGE_KEY]: JSON.stringify([
        { ...nightfall, label: "Saved", css: "body {color:red}" },
      ]),
    });
    applyThemePalette("nightfall");
    t.browser.dispatchEvent(new Event("online"));
    await vi.dynamicImportSettled();
    expect(t.fetchBackground).not.toHaveBeenCalled();
  });

  it("clears the old image on a draft and never revives it after an update or reconnect", async () => {
    using t = setup();
    t.fetchBackground.mockImplementation(loaded);
    applyThemePalette("nightfall");
    await vi.dynamicImportSettled();
    expect(t.properties.get(BACKGROUND)).toMatch(/^url\("blob:/);
    applyThemeColorPreview(nightfall.colors, "dark");
    expect(t.properties.has(BACKGROUND)).toBe(false);
    syncThemeBackground(host, [{ ...published, background: "revision-2" }]);
    t.browser.dispatchEvent(new Event("online"));
    await vi.dynamicImportSettled();
    expect(t.fetchBackground).toHaveBeenCalledTimes(1);
    expect(t.properties.has(BACKGROUND)).toBe(false);
    applyThemePalette("nightfall");
    await vi.dynamicImportSettled();
    expect(t.fetchBackground).toHaveBeenCalledTimes(2);
    expect(t.properties.get(BACKGROUND)).toMatch(/^url\("blob:/);
  });

  it("does not request a signed URL outside the serving environment", async () => {
    using t = setup();
    query.mockResolvedValue({
      _tag: "Success",
      value: { relativeUrl: "https://elsewhere.example/api/assets/a/image.png" },
    });
    applyThemePalette("nightfall");
    await vi.dynamicImportSettled();
    expect(t.fetchBackground).not.toHaveBeenCalled();
  });
});
