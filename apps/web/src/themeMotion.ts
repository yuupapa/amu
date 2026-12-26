import { useSyncExternalStore } from "react";

const storageKey = "amu:stop-motion";
export const reducedMotionQuery = "(prefers-reduced-motion: reduce)";
const listeners = new Set<() => void>();

function readPreference() {
  try {
    return window.localStorage.getItem(storageKey) === "true";
  } catch {
    return false;
  }
}

let manual = readPreference();

export function shouldReduceMotion(
  view: Window | null = typeof window === "undefined" ? null : window,
) {
  return manual || Boolean(view?.matchMedia?.(reducedMotionQuery).matches);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useStopMotion() {
  return useSyncExternalStore(
    subscribe,
    () => manual,
    () => false,
  );
}

export function useReducedMotion() {
  return useSyncExternalStore(subscribe, shouldReduceMotion, () => false);
}

function notify() {
  for (const listener of listeners) listener();
}

export function setStopMotion(value: boolean) {
  manual = value;
  try {
    window.localStorage.setItem(storageKey, String(value));
  } catch {
    // Keep motion disabled for this window even if storage is unavailable.
  }
  notify();
}

export function watchThemeMotion(refresh: () => void) {
  const os = window.matchMedia?.(reducedMotionQuery);
  const sync = () => {
    if (shouldReduceMotion()) document.documentElement.dataset.stopMotion = "true";
    else delete document.documentElement.dataset.stopMotion;
    refresh();
  };
  const storage = (event: StorageEvent) => {
    if (event.key === storageKey || event.key === null) {
      manual = readPreference();
      notify();
    }
  };
  const unsubscribe = subscribe(sync);
  os?.addEventListener("change", notify);
  window.addEventListener("storage", storage);
  sync();
  return () => {
    unsubscribe();
    os?.removeEventListener("change", notify);
    window.removeEventListener("storage", storage);
  };
}
