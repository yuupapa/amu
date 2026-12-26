// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import {
  useTheme,
  setTheme,
  setAppearanceMode,
  refreshTheme,
  getThemeSnapshot,
  recoverBasicTheme,
} from "../../hooks/useTheme";
import {
  CUSTOM_THEMES_STORAGE_KEY,
  THEME_HALVES_STORAGE_KEY,
  invalidateCustomThemes,
} from "../../themePalette";
import { RecommendedThemes } from "./RecommendedThemes";
import { assignedRecommendation } from "./ThemePreviewCircles";

function Library() {
  const { theme, themeHalves, resolvedTheme } = useTheme();
  return (
    <RecommendedThemes
      assigned={assignedRecommendation(theme, themeHalves)}
      appearance={resolvedTheme}
      onApply={setTheme}
      onSaveError={() => {
        throw new Error("unexpected save failure");
      }}
    />
  );
}

let root: Root;
let container: HTMLDivElement;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  document.adoptedStyleSheets = [];
  container = document.createElement("div");
  document.body.append(container);
  const custom = [
    { id: "kept", label: "Kept", appearance: "light", colors: { canvas: "#eeeeee" } },
  ];
  localStorage.setItem(CUSTOM_THEMES_STORAGE_KEY, JSON.stringify(custom));
  invalidateCustomThemes();
  setTheme("kept");
  root = createRoot(container);
  await act(async () => root.render(<Library />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  invalidateCustomThemes();
  vi.unstubAllGlobals();
});

async function choose(slug: string, action: string) {
  const button = container.querySelector<HTMLButtonElement>(
    `div[data-recommended-theme="amu-recommended:${slug}"] [data-theme-action="${action}"]`,
  );
  if (!button) throw new Error(`Missing ${action} on ${slug}`);
  await act(async () => {
    button.click();
    await vi.dynamicImportSettled();
  });
}

it("restores the original theme on cancel and when leaving Appearance, even after switching previews", async () => {
  await choose("verdigris", "preview");
  await choose("afterglow", "preview");
  expect(document.documentElement.dataset.themeId).toBe("afterglow");
  expect(localStorage.getItem("t3code:theme")).toBe("kept");
  await choose("afterglow", "cancel");
  expect(document.documentElement.dataset.themeId).toBe("kept");
  await choose("verdigris", "preview");
  await act(async () => root.render(null));
  expect(document.documentElement.dataset.themeId).toBe("kept");
});

it("restores the previous custom theme on removal without changing the saved library", async () => {
  const before = localStorage.getItem(CUSTOM_THEMES_STORAGE_KEY);
  await choose("afterglow", "preview");
  await choose("afterglow", "apply");
  expect(localStorage.getItem("t3code:theme")).toBe("amu-recommended:afterglow");
  expect(document.documentElement.classList.contains("dark")).toBe(true);
  await choose("afterglow", "remove");
  expect(document.documentElement.dataset.themeId).toBe("kept");
  expect(document.documentElement.classList.contains("dark")).toBe(false);
  expect(localStorage.getItem(CUSTOM_THEMES_STORAGE_KEY)).toBe(before);
});

it("returns to the original system mix across successive recommendations", async () => {
  const halves = { light: "amu-simple", dark: "amu-cyber" };
  await act(() => {
    setTheme("system");
    setAppearanceMode("system");
    localStorage.setItem(THEME_HALVES_STORAGE_KEY, JSON.stringify(halves));
    refreshTheme();
  });
  await choose("verdigris", "apply");
  await choose("afterglow", "apply");
  await choose("afterglow", "remove");
  expect(getThemeSnapshot()).toMatchObject({
    theme: "system",
    appearanceMode: "system",
    themeHalves: halves,
  });
  expect(document.documentElement.dataset.themeId).toBe("amu-simple");
});

it.each(["deleted", "corrupt", "missing", "mode", "basic"])(
  "never revives an invalid or abandoned selection (%s)",
  async (reason) => {
    await choose("afterglow", "apply");
    await act(async () => {
      if (reason === "deleted") {
        localStorage.removeItem(CUSTOM_THEMES_STORAGE_KEY);
        invalidateCustomThemes();
      } else if (reason === "mode") setAppearanceMode("light");
      else if (reason === "basic") recoverBasicTheme();
      else {
        const key = "t3code:theme-before-recommendation:v1";
        if (reason === "corrupt") localStorage.setItem(key, "{");
        else localStorage.removeItem(key);
      }
      await vi.dynamicImportSettled();
    });
    if (reason !== "basic") await choose("afterglow", "remove");
    expect(document.documentElement.dataset.themeId).toBeUndefined();
    expect(getThemeSnapshot().themeHalves).toBeNull();
    expect(getThemeSnapshot().theme).toBe(reason === "mode" ? "light" : "dark");
  },
);

it("starts a new restore point after an explicit ordinary selection", async () => {
  await choose("afterglow", "apply");
  await act(() => {
    setTheme("ocean");
  });
  await choose("verdigris", "apply");
  await choose("verdigris", "remove");
  expect(document.documentElement.dataset.themeId).toBe("ocean");
  expect(getThemeSnapshot().theme).toBe("ocean");
});

it("discards the entire saved mix if a custom half has been deleted", async () => {
  await act(() => {
    setTheme("ocean");
    localStorage.setItem(THEME_HALVES_STORAGE_KEY, JSON.stringify({ light: "kept" }));
    refreshTheme();
  });
  await choose("afterglow", "apply");
  localStorage.removeItem(CUSTOM_THEMES_STORAGE_KEY);
  invalidateCustomThemes();
  await choose("afterglow", "remove");
  expect(getThemeSnapshot()).toMatchObject({ theme: "dark", themeHalves: null });
  expect(document.documentElement.dataset.themeId).toBeUndefined();
});

it("retries once on reconnect and stops retrying after success", async () => {
  const assets = await import("../../recommendedThemes/assets");
  using read = vi.spyOn(assets, "readTheme").mockRejectedValueOnce(new Error("offline"));
  await choose("afterglow", "apply");
  expect(read).toHaveBeenCalledOnce();
  expect(document.documentElement.dataset.themeId).toBeUndefined();
  for (let i = 0; i < 2; i++) {
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      await vi.dynamicImportSettled();
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(document.documentElement.dataset.themeId).toBe("afterglow");
  }
  await choose("afterglow", "remove");
  expect(document.documentElement.dataset.themeId).toBe("kept");
});

it("shows the local license and background provenance without applying the theme", async ({
  onTestFinished,
}) => {
  // jsdom has no layout or running animations for the dialog scroll area.
  if (!Element.prototype.getAnimations) {
    Object.defineProperty(Element.prototype, "getAnimations", {
      configurable: true,
      value: () => [],
    });
    onTestFinished(() => {
      Reflect.deleteProperty(Element.prototype, "getAnimations");
    });
  }
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  await choose("frutiger-horizon", "credits");
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain("Permission is hereby granted");
  expect(dialog?.textContent).toContain("frutiger-horizon.webp");
  expect(document.documentElement.dataset.themeId).toBe("kept");
  expect(localStorage.getItem("t3code:theme")).toBe("kept");
});
