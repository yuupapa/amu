// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { useTheme, setTheme } from "../../hooks/useTheme";
import { CUSTOM_THEMES_STORAGE_KEY, invalidateCustomThemes } from "../../themePalette";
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

it("applies the selected mode and returns to Basic without changing the saved library", async () => {
  const before = localStorage.getItem(CUSTOM_THEMES_STORAGE_KEY);
  await choose("afterglow", "preview");
  await choose("afterglow", "apply");
  expect(localStorage.getItem("t3code:theme")).toBe("amu-recommended:afterglow");
  expect(document.documentElement.classList.contains("dark")).toBe(true);
  await choose("afterglow", "remove");
  expect(document.documentElement.dataset.themeId).toBeUndefined();
  expect(localStorage.getItem(CUSTOM_THEMES_STORAGE_KEY)).toBe(before);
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
