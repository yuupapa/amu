import type { DesktopBridge } from "@t3tools/contracts";
import { safeErrorLogAttributes } from "@t3tools/client-runtime/errors";
import * as Schema from "effect/Schema";
import { useSyncExternalStore } from "react";
import { loadRecommendedTheme } from "../recommendedThemes/load";
import {
  applyThemePalette,
  CUSTOM_THEMES_STORAGE_KEY,
  invalidateCustomThemes,
  canonicalThemePreference,
  isKnownThemePreference,
  getThemePreferenceMode,
  parseThemeHalves,
  recommendedTheme,
  resolveDesktopTheme,
  resolveThemeAppearance,
  resolveThemeHalf,
  THEME_PREVIEW_ID,
  THEME_APPEARANCE_MODE_STORAGE_KEY,
  THEME_FOLLOW_SYSTEM_STORAGE_KEY,
  THEME_HALVES_STORAGE_KEY,
  ThemePreference,
  type ThemeAppearance,
  type ThemeHalves,
  type ThemePreferenceMode,
} from "../themePalette";

type Theme = ThemePreference;
type ThemeSnapshot = {
  theme: Theme;
  resolvedTheme: ThemeAppearance;
  systemDark: boolean;
  followSystem: boolean;
  appearanceMode: ThemePreferenceMode;
  themeHalves: ThemeHalves | null;
};

type DesktopThemeBridge = Pick<DesktopBridge, "setTheme">;

const STORAGE_KEY = "t3code:theme";
const BEFORE_RECOMMENDATION_KEY = "t3code:theme-before-recommendation:v1";
const MEDIA_QUERY = "(prefers-color-scheme: dark)";
const DEFAULT_THEME_SNAPSHOT: ThemeSnapshot = {
  theme: "system",
  resolvedTheme: "light",
  systemDark: false,
  followSystem: true,
  appearanceMode: "system",
  themeHalves: null,
};

export function readThemeHalves(): ThemeHalves | null {
  return readStoredThemeHalves();
}

/** Capture before setTheme clears the mix; unresolved published ids may still be valid. */
export function readThemeHalvesRaw(): { light?: string; dark?: string } {
  if (typeof window === "undefined") return {};
  return readStoredThemeHalvesRaw();
}

// If storage is full or read-only, a recovery must survive preview cleanup,
// reconnects and OS mode changes in this window.
let temporaryBasic = false;

function readStoredThemeHalves(onReadFailure?: () => void): ThemeHalves | null {
  if (temporaryBasic) return null;
  if (typeof window === "undefined") return null;
  try {
    return parseThemeHalves(window.localStorage.getItem(THEME_HALVES_STORAGE_KEY));
  } catch {
    onReadFailure?.();
    return null;
  }
}

// Pruning unresolved published palettes would erase their halves when merging.
function readStoredThemeHalvesRaw(): { light?: string; dark?: string } {
  try {
    const value: unknown = JSON.parse(
      window.localStorage.getItem(THEME_HALVES_STORAGE_KEY) ?? "null",
    );
    if (value === null || typeof value !== "object") return {};
    const halves: { light?: string; dark?: string } = {};
    for (const appearance of ["light", "dark"] as const) {
      const themeId = (value as Record<string, unknown>)[appearance];
      if (typeof themeId === "string") halves[appearance] = themeId;
    }
    return halves;
  } catch {
    return {};
  }
}

function themeHalvesSignature(halves: ThemeHalves | null): string {
  return `${halves?.light ?? ""}|${halves?.dark ?? ""}`;
}

const THEME_COLOR_META_NAME = "theme-color";
const DYNAMIC_THEME_COLOR_SELECTOR = `meta[name="${THEME_COLOR_META_NAME}"][data-dynamic-theme-color="true"]`;

export class ThemeStorageError extends Schema.TaggedError<ThemeStorageError>()(
  "ThemeStorageError",
  {
    operation: Schema.Literals(["read", "write"]),
    storageKey: Schema.String,
    theme: Schema.optional(ThemePreference),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} theme preference for ${this.storageKey}.`;
  }
}

export const isThemeStorageError = Schema.is(ThemeStorageError);

export class DesktopThemeSyncError extends Schema.TaggedError<DesktopThemeSyncError>()(
  "DesktopThemeSyncError",
  {
    theme: ThemePreference,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to sync the ${this.theme} theme to the desktop shell.`;
  }
}

export const isDesktopThemeSyncError = Schema.is(DesktopThemeSyncError);

let listeners: Array<() => void> = [];
let lastSnapshot: ThemeSnapshot | null = null;
let lastDesktopTheme: "light" | "dark" | "system" | null = null;
let lastAppliedTheme: ThemeSnapshot | null = null;
let loggedThemeReadFailure = false;

function emitChange() {
  for (const listener of listeners) listener();
}

function getSystemDark() {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(MEDIA_QUERY).matches
  );
}

function readStoredFollowSystem(theme: Theme, onReadFailure?: () => void): boolean {
  if (typeof window === "undefined") return theme === "system";

  try {
    const raw = window.localStorage.getItem(THEME_FOLLOW_SYSTEM_STORAGE_KEY);
    if (raw === "true") return true;
    if (raw === "false") return false;
  } catch {
    onReadFailure?.();
  }

  return theme === "system";
}

function isThemePreferenceMode(value: string | null): value is ThemePreferenceMode {
  return value === "light" || value === "dark" || value === "system";
}

export function readAppearanceModePreference(
  theme: Theme,
  onReadFailure?: () => void,
): ThemePreferenceMode {
  if (typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(THEME_APPEARANCE_MODE_STORAGE_KEY);
      if (isThemePreferenceMode(raw)) return raw;
    } catch {
      onReadFailure?.();
    }
  }

  if (readStoredFollowSystem(theme, onReadFailure)) return "system";
  return getThemePreferenceMode(theme) ?? "light";
}

function writeAppearanceModePreference(appearanceMode: ThemePreferenceMode): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(THEME_APPEARANCE_MODE_STORAGE_KEY, appearanceMode);
  } catch (cause) {
    throw new ThemeStorageError({
      operation: "write",
      storageKey: THEME_APPEARANCE_MODE_STORAGE_KEY,
      cause,
    });
  }
}

export function readThemePreference(): Theme {
  if (typeof window === "undefined") return DEFAULT_THEME_SNAPSHOT.theme;
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(STORAGE_KEY);
  } catch (cause) {
    throw new ThemeStorageError({
      operation: "read",
      storageKey: STORAGE_KEY,
      cause,
    });
  }
  if (raw !== null && isKnownThemePreference(raw)) {
    return canonicalThemePreference(raw);
  }
  return DEFAULT_THEME_SNAPSHOT.theme;
}

export function writeThemePreference(theme: Theme): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, theme);
  } catch (cause) {
    throw new ThemeStorageError({
      operation: "write",
      storageKey: STORAGE_KEY,
      theme,
      cause,
    });
  }
}

function getStored(onReadFailure?: () => void): Theme {
  if (temporaryBasic) return "system";
  try {
    const theme = readThemePreference();
    loggedThemeReadFailure = false;
    return theme;
  } catch (cause) {
    onReadFailure?.();
    if (loggedThemeReadFailure) return DEFAULT_THEME_SNAPSHOT.theme;
    loggedThemeReadFailure = true;
    const error = isThemeStorageError(cause)
      ? cause
      : new ThemeStorageError({
          operation: "read",
          storageKey: STORAGE_KEY,
          cause,
        });
    console.error(error.message, {
      operation: error.operation,
      storageKey: error.storageKey,
      ...safeErrorLogAttributes(error),
    });
    return DEFAULT_THEME_SNAPSHOT.theme;
  }
}

function ensureThemeColorMetaTag(): HTMLMetaElement {
  let element = document.querySelector<HTMLMetaElement>(DYNAMIC_THEME_COLOR_SELECTOR);
  if (element) {
    return element;
  }

  element = document.createElement("meta");
  element.name = THEME_COLOR_META_NAME;
  element.setAttribute("data-dynamic-theme-color", "true");
  document.head.append(element);
  return element;
}

function normalizeThemeColor(value: string | null | undefined): string | null {
  const normalizedValue = value?.trim().toLowerCase();
  if (
    !normalizedValue ||
    normalizedValue === "transparent" ||
    normalizedValue === "rgba(0, 0, 0, 0)" ||
    normalizedValue === "rgba(0 0 0 / 0)"
  ) {
    return null;
  }

  return value?.trim() ?? null;
}

function resolveBrowserChromeSurface(): HTMLElement {
  return (
    document.querySelector<HTMLElement>("main[data-slot='sidebar-inset']") ??
    document.querySelector<HTMLElement>("[data-slot='sidebar-inner']") ??
    document.body
  );
}

export function syncBrowserChromeTheme() {
  if (typeof document === "undefined" || typeof getComputedStyle === "undefined") return;
  const rootStyles = getComputedStyle(document.documentElement);
  const themeChromeColor = document.documentElement.dataset.themeId
    ? normalizeThemeColor(rootStyles.getPropertyValue("--app-chrome-background"))
    : null;
  const surfaceColor = normalizeThemeColor(
    getComputedStyle(resolveBrowserChromeSurface()).backgroundColor,
  );
  const fallbackColor = normalizeThemeColor(getComputedStyle(document.body).backgroundColor);
  const backgroundColor = themeChromeColor ?? surfaceColor ?? fallbackColor;
  if (!backgroundColor) return;

  document.documentElement.style.backgroundColor = backgroundColor;
  document.body.style.backgroundColor = backgroundColor;
  const themeColorMetas = document.querySelectorAll<HTMLMetaElement>(
    `meta[name="${THEME_COLOR_META_NAME}"]`,
  );
  if (themeColorMetas.length === 0) {
    ensureThemeColorMetaTag().setAttribute("content", backgroundColor);
    return;
  }
  for (const element of themeColorMetas) {
    element.setAttribute("content", backgroundColor);
  }
}

let previewId: string | null = null;
let paintRequest = 0;

function resetPreview() {
  if (previewId === null) return;
  previewId = null;
  lastAppliedTheme = null;
  paintRequest++;
}

export function useRecommendedThemePreviewId() {
  return useSyncExternalStore(
    subscribe,
    () => previewId,
    () => null,
  );
}

// The preview is transient. OS and server updates still refresh the saved
// snapshot, so cancelling restores the most recent choice, including mixes.
export async function previewRecommendedTheme(id: string): Promise<boolean> {
  const item = recommendedTheme(id);
  if (!item || typeof document === "undefined") return false;
  previewId = id;
  lastAppliedTheme = null;
  emitChange();
  const ok = await paintRecommendedTheme(item);
  if (!ok) cancelRecommendedThemePreview();
  return ok;
}

export function cancelRecommendedThemePreview(): void {
  if (previewId === null) return;
  resetPreview();
  refreshTheme();
}

async function paintRecommendedTheme(item: NonNullable<ReturnType<typeof recommendedTheme>>) {
  const request = ++paintRequest;
  const superseded = () =>
    request !== paintRequest || document.documentElement.dataset.themeId === THEME_PREVIEW_ID;
  try {
    const bundle = await loadRecommendedTheme(item);
    if (superseded()) return true;
    applyThemePalette(item.id, item.appearance, bundle);
    document.documentElement.classList.toggle("dark", item.appearance === "dark");
    syncBrowserChromeTheme();
    return true;
  } catch {
    if (superseded()) return true;
    // A missing chunk only affects this paint. A later selection or reconnect
    // can try again without replacing the saved theme or its other half.
    lastAppliedTheme = null;
    applyThemePalette("system");
    syncBrowserChromeTheme();
    return false;
  }
}

function applyTheme(
  snapshot: ThemeSnapshot,
  { suppressTransitions = false, preservePreview = true } = {},
) {
  if (typeof document === "undefined" || typeof window === "undefined") return;
  if (
    preservePreview &&
    (previewId !== null || document.documentElement.dataset?.themeId === THEME_PREVIEW_ID)
  ) {
    return;
  }
  const { theme, resolvedTheme, themeHalves } = snapshot;
  if (lastAppliedTheme === snapshot) {
    syncDesktopTheme(
      snapshot.theme,
      snapshot.followSystem,
      snapshot.appearanceMode,
      snapshot.themeHalves,
    );
    return;
  }

  if (suppressTransitions) {
    document.documentElement.classList.add("no-transitions");
  }
  const active = resolveThemeHalf(theme, themeHalves, resolvedTheme);
  const item = recommendedTheme(active);
  paintRequest++;
  // The editor is closing. Release only its old marker before starting the
  // import, so an editor opened during the wait still wins.
  if (!preservePreview && document.documentElement.dataset?.themeId === THEME_PREVIEW_ID) {
    delete document.documentElement.dataset.themeId;
  }
  const paint = item?.appearance === resolvedTheme ? paintRecommendedTheme(item) : undefined;
  if (!paint) applyThemePalette(active, resolvedTheme);
  document.documentElement.classList.toggle("dark", resolvedTheme === "dark");
  lastAppliedTheme = snapshot;
  syncBrowserChromeTheme();
  syncDesktopTheme(
    snapshot.theme,
    snapshot.followSystem,
    snapshot.appearanceMode,
    snapshot.themeHalves,
  );
  if (suppressTransitions) {
    // Force a reflow so the no-transitions class takes effect before removal
    void document.documentElement.offsetHeight;
    requestAnimationFrame(() => {
      document.documentElement.classList.remove("no-transitions");
    });
  }
  return paint;
}

export async function syncDesktopThemePreference(
  bridge: DesktopThemeBridge,
  theme: Theme,
  followSystem?: boolean,
  appearanceMode?: ThemePreferenceMode,
  halves: ThemeHalves | null = readStoredThemeHalves(),
): Promise<void> {
  try {
    await bridge.setTheme(resolveDesktopTheme(theme, followSystem, appearanceMode, halves));
  } catch (cause) {
    throw new DesktopThemeSyncError({ theme, cause });
  }
}

export function syncDesktopTheme(
  theme: Theme,
  followSystem?: boolean,
  appearanceMode?: ThemePreferenceMode,
  halves: ThemeHalves | null = readStoredThemeHalves(),
) {
  if (typeof window === "undefined") return;
  const bridge = window.desktopBridge;
  const desktopTheme = resolveDesktopTheme(theme, followSystem, appearanceMode, halves);
  if (!bridge || typeof bridge.setTheme !== "function" || lastDesktopTheme === desktopTheme) {
    return;
  }

  lastDesktopTheme = desktopTheme;
  void syncDesktopThemePreference(bridge, theme, followSystem, appearanceMode, halves).catch(
    (cause: unknown) => {
      const error = isDesktopThemeSyncError(cause)
        ? cause
        : new DesktopThemeSyncError({ theme, cause });
      console.error(error.message, {
        theme: error.theme,
        ...safeErrorLogAttributes(error),
      });
      if (lastDesktopTheme === desktopTheme) {
        lastDesktopTheme = null;
      }
    },
  );
}

export const initialThemePaint = initializeTheme();

function initializeTheme() {
  if (typeof document === "undefined" || typeof window === "undefined") return;
  let failed = false;
  const initial = readSnapshot({
    onReadFailure: () => {
      failed = true;
    },
  });
  const paint = applyTheme(initial);
  // Missing preferences are valid. Only retry a failed startup read, once.
  if (failed && typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => {
      if (lastSnapshot !== initial) return;
      const recovered = readSnapshot();
      if (recovered === initial) return;
      applyTheme(recovered);
      emitChange();
    });
  }
  return paint;
}

function getSnapshot(): ThemeSnapshot {
  if (typeof window === "undefined") return DEFAULT_THEME_SNAPSHOT;
  return lastSnapshot ?? readSnapshot();
}

// Paint and notify subscribers from the same storage read.
function readSnapshot({
  onReadFailure,
  theme = getStored(onReadFailure),
}: { onReadFailure?: () => void; theme?: Theme } = {}): ThemeSnapshot {
  const appearanceMode = readAppearanceModePreference(theme, onReadFailure);
  const followSystem = appearanceMode === "system";
  const systemDark = followSystem ? getSystemDark() : false;
  const themeHalves = readStoredThemeHalves(onReadFailure);

  const resolvedTheme = resolveThemeAppearance(
    theme,
    systemDark,
    followSystem,
    appearanceMode,
    themeHalves,
  );
  if (
    lastSnapshot &&
    lastSnapshot.theme === theme &&
    lastSnapshot.resolvedTheme === resolvedTheme &&
    lastSnapshot.systemDark === systemDark &&
    lastSnapshot.followSystem === followSystem &&
    lastSnapshot.appearanceMode === appearanceMode &&
    themeHalvesSignature(lastSnapshot.themeHalves) === themeHalvesSignature(themeHalves)
  ) {
    return lastSnapshot;
  }

  lastSnapshot = { theme, resolvedTheme, systemDark, followSystem, appearanceMode, themeHalves };
  return lastSnapshot;
}

function getServerSnapshot() {
  return DEFAULT_THEME_SNAPSHOT;
}

function handleSystemAppearanceChange() {
  applyTheme(readSnapshot(), { suppressTransitions: true });
  emitChange();
}

function retryFailedRecommendation() {
  if (lastAppliedTheme || previewId !== null || !recommendedTheme(getSnapshot().theme))
    return false;
  applyTheme(getSnapshot());
  return true;
}

function handleStorageChange(e: StorageEvent) {
  if (e.key === STORAGE_KEY || e.key === null) resetPreview();
  if (
    e.key === STORAGE_KEY ||
    e.key === THEME_FOLLOW_SYSTEM_STORAGE_KEY ||
    e.key === THEME_APPEARANCE_MODE_STORAGE_KEY ||
    e.key === THEME_HALVES_STORAGE_KEY
  ) {
    applyTheme(readSnapshot(), { suppressTransitions: true });
    emitChange();
  } else if (e.key === CUSTOM_THEMES_STORAGE_KEY || e.key === null) {
    invalidateCustomThemes();
    lastAppliedTheme = null;
    applyTheme(readSnapshot(), { suppressTransitions: true });
    emitChange();
  }
}

let removeWindowListeners: (() => void) | null = null;

function subscribe(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  listeners.push(listener);

  if (!removeWindowListeners) {
    const mq = typeof window.matchMedia === "function" ? window.matchMedia(MEDIA_QUERY) : null;
    mq?.addEventListener("change", handleSystemAppearanceChange);
    window.addEventListener("storage", handleStorageChange);
    window.addEventListener("online", retryFailedRecommendation);
    removeWindowListeners = () => {
      mq?.removeEventListener("change", handleSystemAppearanceChange);
      window.removeEventListener("storage", handleStorageChange);
      window.removeEventListener("online", retryFailedRecommendation);
    };
    // Changes made while nothing listened (e.g. since first paint) fired no event.
    const previous = lastSnapshot;
    const next = readSnapshot();
    applyTheme(next, { suppressTransitions: true });
    if (next !== previous) emitChange();
  }

  return () => {
    listeners = listeners.filter((l) => l !== listener);
    if (listeners.length === 0) {
      removeWindowListeners?.();
      removeWindowListeners = null;
    }
  };
}

/** For shortcuts and other handlers outside React that read the theme at event time. */
export function getThemeSnapshot(): ThemeSnapshot {
  return getSnapshot();
}

const PreviousSelection = Schema.Struct({
  theme: ThemePreference,
  appearanceMode: Schema.Literals(["light", "dark", "system"]),
  halves: Schema.Struct({
    light: Schema.optionalKey(Schema.String),
    dark: Schema.optionalKey(Schema.String),
  }),
});
const isPreviousSelection = Schema.is(PreviousSelection);

function readPreviousSelection() {
  try {
    const value: unknown = JSON.parse(
      window.localStorage.getItem(BEFORE_RECOMMENDATION_KEY) ?? "null",
    );
    if (
      !isPreviousSelection(value) ||
      recommendedTheme(value.theme) ||
      !isKnownThemePreference(value.theme)
    )
      return null;
    // A deleted half must not silently turn a saved pair into another mix.
    const halves = parseThemeHalves(JSON.stringify(value.halves));
    if (halves?.light !== value.halves.light || halves?.dark !== value.halves.dark) return null;
    return { ...value, halves };
  } catch {
    return null;
  }
}

export function removeRecommendedTheme(): boolean {
  if (typeof window === "undefined" || !recommendedTheme(getStored())) return false;
  const previous = readPreviousSelection();
  return previous ? saveTheme(previous.theme, previous) : recoverBasicTheme();
}

function setStoredValue(key: string, value: string | null) {
  if (value === null) window.localStorage.removeItem(key);
  else window.localStorage.setItem(key, value);
}

export function setTheme(next: Theme): boolean {
  // Retrying the failed selection must not replace its mode or the other half.
  if (next === lastSnapshot?.theme && retryFailedRecommendation()) return true;
  return saveTheme(next);
}

function saveTheme(
  next: Theme,
  restore?: { appearanceMode: ThemePreferenceMode; halves: ThemeHalves | null },
): boolean {
  if (typeof window === "undefined") return false;
  try {
    const selected = recommendedTheme(next);
    const prior = getStored();
    const priorMode = readAppearanceModePreference(prior);
    const previousHalvesRaw = window.localStorage.getItem(THEME_HALVES_STORAGE_KEY);
    const previousBackup = window.localStorage.getItem(BEFORE_RECOMMENDATION_KEY);
    const previousMode = window.localStorage.getItem(THEME_APPEARANCE_MODE_STORAGE_KEY);
    try {
      // Keep the first restore point through a run of recommendations.
      if (!selected) window.localStorage.removeItem(BEFORE_RECOMMENDATION_KEY);
      else if (!recommendedTheme(prior)) {
        const backup: typeof PreviousSelection.Type = {
          theme: prior,
          appearanceMode: priorMode,
          halves: readStoredThemeHalvesRaw(),
        };
        window.localStorage.setItem(BEFORE_RECOMMENDATION_KEY, JSON.stringify(backup));
      }
      writeAppearanceModePreference(restore?.appearanceMode ?? selected?.appearance ?? priorMode);
      setStoredValue(
        THEME_HALVES_STORAGE_KEY,
        restore?.halves ? JSON.stringify(restore.halves) : null,
      );
      writeThemePreference(next);
    } catch (cause) {
      for (const [key, value] of [
        [BEFORE_RECOMMENDATION_KEY, previousBackup],
        [THEME_APPEARANCE_MODE_STORAGE_KEY, previousMode],
        [THEME_HALVES_STORAGE_KEY, previousHalvesRaw],
      ] as const) {
        try {
          setStoredValue(key, value);
        } catch {}
      }
      throw cause;
    }
  } catch (cause) {
    const error = isThemeStorageError(cause)
      ? cause
      : new ThemeStorageError({
          operation: "write",
          storageKey: STORAGE_KEY,
          theme: next,
          cause,
        });
    console.error(error.message, {
      operation: error.operation,
      storageKey: error.storageKey,
      theme: next,
      ...safeErrorLogAttributes(error),
    });
    return false;
  }
  temporaryBasic = false;
  resetPreview();
  applyTheme(readSnapshot({ theme: canonicalThemePreference(next) }), {
    suppressTransitions: true,
  });
  emitChange();
  return true;
}

export function setAppearanceMode(nextAppearanceMode: ThemePreferenceMode): boolean {
  if (typeof window === "undefined") return false;
  try {
    writeAppearanceModePreference(nextAppearanceMode);
    window.localStorage.removeItem(BEFORE_RECOMMENDATION_KEY);
  } catch (cause) {
    const error = isThemeStorageError(cause)
      ? cause
      : new ThemeStorageError({
          operation: "write",
          storageKey: THEME_APPEARANCE_MODE_STORAGE_KEY,
          cause,
        });
    console.error(error.message, {
      operation: error.operation,
      storageKey: error.storageKey,
      ...safeErrorLogAttributes(error),
    });
    return false;
  }
  resetPreview();
  applyTheme(readSnapshot(), { suppressTransitions: true });
  emitChange();
  return true;
}

function setThemeHalf(appearance: ThemeAppearance, themeId: string | null): boolean {
  if (typeof window === "undefined") return false;
  try {
    const current = readStoredThemeHalvesRaw();
    const next: { light?: string; dark?: string } = { ...current };
    if (themeId === null) delete next[appearance];
    else next[appearance] = themeId;
    if (next.light === undefined && next.dark === undefined) {
      window.localStorage.removeItem(THEME_HALVES_STORAGE_KEY);
    } else {
      window.localStorage.setItem(THEME_HALVES_STORAGE_KEY, JSON.stringify(next));
    }
    window.localStorage.removeItem(BEFORE_RECOMMENDATION_KEY);
  } catch (cause) {
    const error = new ThemeStorageError({
      operation: "write",
      storageKey: THEME_HALVES_STORAGE_KEY,
      cause,
    });
    console.error(error.message, {
      operation: error.operation,
      storageKey: error.storageKey,
      ...safeErrorLogAttributes(error),
    });
    return false;
  }
  resetPreview();
  applyTheme(readSnapshot(), { suppressTransitions: true });
  emitChange();
  return true;
}

function clearThemeHalves(): boolean {
  if (typeof window === "undefined") return false;
  try {
    window.localStorage.removeItem(THEME_HALVES_STORAGE_KEY);
    window.localStorage.removeItem(BEFORE_RECOMMENDATION_KEY);
  } catch (cause) {
    const error = new ThemeStorageError({
      operation: "write",
      storageKey: THEME_HALVES_STORAGE_KEY,
      cause,
    });
    console.error(error.message, {
      operation: error.operation,
      storageKey: error.storageKey,
      ...safeErrorLogAttributes(error),
    });
    return false;
  }
  resetPreview();
  applyTheme(readSnapshot(), { suppressTransitions: true });
  emitChange();
  return true;
}

export function refreshTheme({ preservePreview = false } = {}): void {
  if (typeof window === "undefined") return;
  if (!preservePreview) resetPreview();
  lastAppliedTheme = null;
  applyTheme(readSnapshot(), { suppressTransitions: true, preservePreview });
  emitChange();
}

export function recoverBasicTheme(): boolean {
  const saved = setTheme(getThemeSnapshot().appearanceMode);
  temporaryBasic = !saved;
  refreshTheme();
  return saved;
}

export function useTheme() {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const { theme, resolvedTheme } = snapshot;

  const setFollowSystem = (nextFollowSystem: boolean): boolean => {
    const currentMode = readAppearanceModePreference(theme);
    const nextMode = nextFollowSystem
      ? "system"
      : currentMode === "system"
        ? (getThemePreferenceMode(theme) ?? "light")
        : currentMode;
    return setAppearanceMode(nextMode);
  };

  return {
    theme,
    setTheme,
    setAppearanceMode,
    setFollowSystem,
    setThemeHalf,
    clearThemeHalves,
    refreshTheme,
    followSystem: snapshot.followSystem,
    appearanceMode: snapshot.appearanceMode,
    resolvedTheme,
    themeHalves: snapshot.themeHalves,
  } as const;
}
