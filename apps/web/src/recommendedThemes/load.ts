import { registerBundledCss } from "../themeCss";
import { EnvironmentThemeFile } from "@t3tools/contracts";
import type { RECOMMENDED_THEMES } from "@t3tools/shared/recommendedThemes";
import * as Schema from "effect/Schema";
import {
  createVividThemeColors,
  getStandardThemeColors,
  lenientThemeColorOverrides,
  validateThemeCss,
} from "../themePalette";

type Recommendation = (typeof RECOMMENDED_THEMES)[number];
const decodeTheme = Schema.decodeUnknownSync(EnvironmentThemeFile);

// Load only the chosen appearance, using the same color defaults as a published theme.
export async function loadRecommendedTheme(item: Recommendation) {
  const { readTheme, labelContrast, loadWallpaper } = await import("./assets");
  const file = decodeTheme(await readTheme(item.slug));
  validateThemeCss(file.css);
  const base =
    file.canvas && file.accent
      ? createVividThemeColors(item.appearance, file.canvas, file.accent)
      : getStandardThemeColors(item.appearance);
  const css = (file.css ?? "") + "\n" + labelContrast(item.number);
  registerBundledCss(css);
  const definition = {
    id: item.slug,
    label: item.name,
    appearance: item.appearance,
    colors: { ...base, ...lenientThemeColorOverrides(file.colors ?? {}) },
    ...(css.trim() ? { css } : {}),
  };
  const wallpaper = await loadWallpaper(item.slug);
  return wallpaper ? { definition, wallpaper } : { definition };
}
