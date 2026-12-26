const files = import.meta.glob("../../../../packages/shared/src/recommendedThemes/themes/*.json", {
  import: "default",
});

// Scope corrections to the low-contrast labels measured on these palettes.
// Keep the original values for the selected row, hover and custom themes.
export function labelContrast(number: number) {
  if ([25, 29, 30].includes(number)) return "";
  const hint = `[data-slot=composer-host] [data-composer-placeholder] {color:color-mix(in srgb,var(--contrast-placeholder) ${number === 28 ? 65 : 75}%,var(--contrast-foreground)) !important}`;
  if ([10, 20, 21, 28].includes(number)) return hint;
  return (
    hint +
    `button:not([data-active=true],:hover,:focus-visible) [data-bot-name] {color:var(--contrast-sidebar-foreground) !important}`
  );
}

export function readTheme(slug: string) {
  const read = files[`../../../../packages/shared/src/recommendedThemes/themes/${slug}.json`];
  if (!read) throw new Error("Unknown bundled theme");
  return read();
}

export async function loadWallpaper(slug: string) {
  if (slug !== "frutiger-horizon") return null;
  // A missing asset still leaves the theme's own palette and gradients.
  const image = await import("./frutiger-horizon.webp?inline").catch(() => null);
  return image?.default;
}
