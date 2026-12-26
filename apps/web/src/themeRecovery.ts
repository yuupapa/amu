import { useThemeEditorStore } from "./components/settings/themeEditorStore";
import { recoverBasicTheme } from "./hooks/useTheme";

export function restoreBasicTheme() {
  useThemeEditorStore.getState().closeThemeEditor();
  return recoverBasicTheme();
}

// Capture on the window so no hidden control, dialog or editor needs focus.
export function installThemeRecovery() {
  const recover = (event: KeyboardEvent) => {
    if (
      event.code !== "Digit0" ||
      !event.altKey ||
      !event.shiftKey ||
      event.ctrlKey === event.metaKey ||
      event.repeat ||
      event.isComposing
    )
      return;
    event.preventDefault();
    event.stopImmediatePropagation();
    restoreBasicTheme();
  };
  window.addEventListener("keydown", recover, true);
  return () => window.removeEventListener("keydown", recover, true);
}
