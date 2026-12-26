import * as NodeFSP from "node:fs/promises";
import { RECOMMENDED_THEMES } from "@t3tools/shared/recommendedThemes";
import { describe, expect, it } from "vite-plus/test";

import { publishedMobileThemeKey, resolveMobileThemeIds } from "./mobileTheme";
import { getMobileThemeRuntimeVariables } from "./mobileThemeVariables";
import {
  recommendedThemeForAppearance,
  recommendedThemePatch,
  resolveMobileCustomColors,
} from "./recommendedMobileThemes";
import colors from "./recommendedThemeColors.json";

describe("recommended mobile themes", () => {
  it("ships only the selected primary color roles with matching offline credits", async () => {
    const credits = (await import("@t3tools/shared/recommendedThemes/credits.json")).default;
    expect(Object.keys(colors).sort()).toEqual(
      RECOMMENDED_THEMES.map((theme) => theme.slug).sort(),
    );
    for (const theme of RECOMMENDED_THEMES) {
      const source = new URL(
        `../../../../packages/shared/src/recommendedThemes/themes/${theme.slug}.json`,
        import.meta.url,
      );
      const original = JSON.parse(await NodeFSP.readFile(source, "utf8"));
      expect(colors[theme.slug]).toEqual(original.colors);
      expect(
        Object.values(colors[theme.slug]).every((color) =>
          /^(?:#[\da-f]{6}(?:[\da-f]{2})?|transparent)$/i.test(color),
        ),
      ).toBe(true);
      expect(credits[theme.slug].originalName).toBe(original.name);
      expect(credits[theme.slug].licenseText).toContain(credits[theme.slug].copyright);
      expect(theme.name).not.toContain("(Animated)");
      const palette = resolveMobileCustomColors(theme.appearance, theme, null, null);
      for (const platform of ["ios", "android"]) {
        const variables = getMobileThemeRuntimeVariables(
          "material-you",
          theme.appearance,
          platform,
          palette,
        );
        expect(variables["--color-screen"].toLowerCase()).toBe(theme.canvas.toLowerCase());
        expect(variables["--color-primary"]).toMatch(/^#[\da-f]{6}$/i);
      }
    }
  });

  it("previews temporarily over a saved recommendation and only in the matching appearance", () => {
    const [applied, preview] = RECOMMENDED_THEMES;
    expect(resolveMobileCustomColors("light", applied, preview, null)?.canvas).toBe(preview.canvas);
    expect(resolveMobileCustomColors("light", applied, null, null)?.canvas).toBe(applied.canvas);
    expect(resolveMobileCustomColors("dark", null, preview, null)).toBeNull();
    expect(recommendedThemeForAppearance(preview.id, "dark")).toBeNull();
    expect(recommendedThemeForAppearance(preview.slug, "light")).toBeNull();
    expect(recommendedThemeForAppearance("amu-recommended:unknown", "light")).toBeNull();
  });

  it("saves only an id and restores the earlier published or device palette on removal", () => {
    const [theme] = RECOMMENDED_THEMES;
    const published = {
      id: theme.slug,
      name: "Local",
      appearance: "light",
      canvas: "#abc",
      accent: "#345",
    } as const;
    const previous = {
      themeId: "material-you",
      darkThemeId: "iris",
      themeMode: "system",
      lightPublishedThemeKey: publishedMobileThemeKey("office", published.id),
    };
    const selected = { ...previous, ...recommendedThemePatch("light", theme.id) };
    expect(JSON.parse(JSON.stringify(selected))).toEqual({
      ...previous,
      lightRecommendedThemeId: theme.id,
    });
    expect(resolveMobileThemeIds(selected)).toEqual({ light: "material-you", dark: "iris" });
    const active = recommendedThemeForAppearance(selected.lightRecommendedThemeId, "light");
    expect(resolveMobileCustomColors("light", active, null, published)?.canvas).toBe(theme.canvas);
    const removed = { ...selected, ...recommendedThemePatch("light", null) };
    const fallback = recommendedThemeForAppearance(removed.lightRecommendedThemeId, "light");
    expect(resolveMobileCustomColors("light", fallback, null, published)?.canvas).toBe("#aabbcc");
    expect(resolveMobileCustomColors("light", fallback, null, null)).toBeNull();
    expect(resolveMobileThemeIds(removed)).toEqual(resolveMobileThemeIds(previous));
  });
});
