import type { EnvironmentTheme } from "@t3tools/contracts";
import { RECOMMENDED_THEMES } from "@t3tools/shared/recommendedThemes";

import { publishedMobileThemeColors, type MobileThemeAppearance } from "./mobileTheme";

export type RecommendedMobileTheme = (typeof RECOMMENDED_THEMES)[number];
export type RecommendedMobileThemeId = RecommendedMobileTheme["id"];

export function recommendedThemeForAppearance(id: unknown, appearance: MobileThemeAppearance) {
  return (
    RECOMMENDED_THEMES.find((theme) => theme.id === id && theme.appearance === appearance) ?? null
  );
}

// An independent override leaves the user's device and published selections
// available to older clients and restores them when the override is removed.
export function recommendedThemePatch(
  appearance: MobileThemeAppearance,
  id: RecommendedMobileThemeId | null,
) {
  return appearance === "light" ? { lightRecommendedThemeId: id } : { darkRecommendedThemeId: id };
}

export function resolveMobileCustomColors(
  appearance: MobileThemeAppearance,
  applied: RecommendedMobileTheme | null,
  preview: RecommendedMobileTheme | null,
  published: EnvironmentTheme | null,
) {
  const theme = preview?.appearance === appearance ? preview : applied;
  if (theme?.appearance !== appearance) return publishedMobileThemeColors(published, appearance);
  // Metro evaluates this data module on the first preview or saved selection.
  // Only the primary color roles are packaged. No theme CSS or wallpaper.
  const palettes: typeof import("./recommendedThemeColors.json") = require("./recommendedThemeColors.json");
  return publishedMobileThemeColors(
    { ...theme, id: theme.slug, colors: palettes[theme.slug] },
    theme.appearance,
  );
}
