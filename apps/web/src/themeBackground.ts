import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, EnvironmentTheme } from "@t3tools/contracts";

let sourceId: EnvironmentId | null = null;
let published: ReadonlyArray<EnvironmentTheme> = [];

const THEME_BACKGROUND_VARIABLE = "--theme-background-image";
const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000];

// The editor's draft preview replaces the root's theme id, so retries track this instead.
let appliedThemeId: string | undefined;
let bundledWallpaper: string | undefined;
let shownKey: string | null = null;
let loading: AbortController | null = null;
let objectUrl: string | null = null;

function show(nextUrl: string | null): void {
  const root = document.documentElement;
  if (nextUrl === null) root.style.removeProperty(THEME_BACKGROUND_VARIABLE);
  else root.style.setProperty(THEME_BACKGROUND_VARIABLE, `url("${nextUrl}")`);
  if (objectUrl !== null) URL.revokeObjectURL(objectUrl);
  objectUrl = nextUrl;
}

async function loadBackground(
  environmentId: EnvironmentId,
  themeId: string,
  signal: AbortSignal,
): Promise<string | null> {
  // Palette code runs during bootstrap, before the connection runtime has initialized.
  const [{ appAtomRegistry }, { assetEnvironment }, { environmentSession }] = await Promise.all([
    import("./rpc/atomRegistry"),
    import("./state/assets"),
    import("./state/session"),
  ]);
  if (signal.aborted) return null;
  const minted = await executeAtomQuery(
    appAtomRegistry,
    assetEnvironment.createUrl({
      environmentId,
      input: { resource: { _tag: "environment-theme-background", themeId } },
    }),
    { label: "theme background", reportFailure: false, refresh: true, signal },
  );
  const connection = appAtomRegistry.get(
    environmentSession.preparedConnectionValueAtom(environmentId),
  );
  if (minted._tag !== "Success" || connection._tag === "None") return null;
  const url = resolveAssetUrl(connection.value.httpBaseUrl, minted.value.relativeUrl);
  if (url === null) return null;
  const asset = new URL(url);
  if (
    asset.origin !== new URL(connection.value.httpBaseUrl).origin ||
    !asset.pathname.startsWith("/api/assets/")
  )
    return null;
  const response = await fetch(url, { signal, redirect: "error" });
  if (!response.ok) return null;
  const image = await response.blob();
  return /^(?:image\/(?:png|jpeg|webp))$/.test(image.type) && image.size <= 16 * 1024 * 1024
    ? URL.createObjectURL(image)
    : null;
}

/**
 * Sets `--theme-background-image` to the image published beside `themeId`, or clears it.
 * The image is copied into a blob URL once per revision, so the signed URL may expire.
 */
export function applyThemeBackground(themeId: string | undefined, wallpaper?: string): void {
  if (typeof document === "undefined") return;
  appliedThemeId = themeId;
  // Bundled images are local client assets, independent of the environment.
  if (wallpaper !== bundledWallpaper) {
    bundledWallpaper = wallpaper;
    shownKey = null;
    loading?.abort();
    loading = null;
    show(null);
    if (wallpaper)
      document.documentElement.style.setProperty(THEME_BACKGROUND_VARIABLE, `url("${wallpaper}")`);
  }
  if (wallpaper) return;
  const environmentId = sourceId;
  const revision =
    themeId === undefined ? undefined : published.find((theme) => theme.id === themeId)?.background;
  const key =
    environmentId === null || themeId === undefined || revision === undefined
      ? null
      : JSON.stringify([environmentId, themeId, revision]);
  if (key === shownKey) return;
  shownKey = key;
  loading?.abort();
  loading = null;
  // The previous image must not show under the next theme while it loads.
  show(null);
  if (environmentId === null || themeId === undefined || key === null) return;
  const controller = new AbortController();
  loading = controller;
  let retries = 0;
  const failed = () => {
    if (controller.signal.aborted) return;
    const delay = RETRY_DELAYS_MS[retries++];
    if (delay !== undefined) {
      // Transient HTTP failures may never produce a browser online event.
      const timer = setTimeout(load, delay);
      controller.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
      return;
    }
    loading = null;
    // Lets the next repaint or `online` event try again.
    shownKey = null;
  };
  const load = () => {
    loadBackground(environmentId, themeId, controller.signal).then((url) => {
      if (controller.signal.aborted) {
        if (url !== null) URL.revokeObjectURL(url);
        return;
      }
      if (url === null) failed();
      else {
        loading = null;
        show(url);
      }
    }, failed);
  };
  load();
}

/**
 * A new image revision does not change the palette, so it does not repaint the theme.
 * Coming back online retries a download that failed; a shown image is left alone.
 */
export function syncThemeBackground(
  environmentId: EnvironmentId | null,
  themes: ReadonlyArray<EnvironmentTheme>,
): void {
  sourceId = environmentId;
  published = themes;
  applyThemeBackground(appliedThemeId, bundledWallpaper);
}

export function startThemeBackground(): () => void {
  const reapply = () => applyThemeBackground(appliedThemeId, bundledWallpaper);
  window.addEventListener("online", reapply);
  return () => {
    sourceId = null;
    published = [];
    window.removeEventListener("online", reapply);
    loading?.abort();
    loading = null;
    shownKey = null;
    if (!bundledWallpaper) show(null);
  };
}
