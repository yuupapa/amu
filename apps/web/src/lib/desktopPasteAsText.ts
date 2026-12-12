import type { DesktopBridge } from "@t3tools/contracts";

import { isInSideChatPane } from "./sideChatPane";

export const DESKTOP_PASTE_AS_TEXT_EVENT = "t3:paste-as-text";

/** Arm composer paste handling before Electron delivers the native clipboard event. */
export function installDesktopPasteAsText(
  bridge: Pick<DesktopBridge, "onMenuAction" | "pasteAsText"> | undefined,
  target: EventTarget,
): (() => void) | undefined {
  return bridge?.onMenuAction((action) => {
    if (action !== "paste-as-text") return;
    target.dispatchEvent(new Event(DESKTOP_PASTE_AS_TEXT_EVENT));
    void bridge.pasteAsText?.();
  });
}

const PASTE_TO_FOCUS_BLOCKERS =
  'input, textarea, select, button, a[href], summary, [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"], [role="button"], [role="menuitem"], [role="option"]';

/**
 * Whether the desktop menu's paste-as-text (sent to the window) is for this composer: focus
 * is in its form, or, for the main composer only, on something that takes no typing outside
 * every side chat, since such a paste moves to the main composer.
 */
export function desktopPasteAsTextBelongsToComposer(input: {
  readonly activeElement: Element | null;
  readonly composerForm: HTMLFormElement | null;
  /** A side chat's composer, which takes no paste-to-focus. */
  readonly backgroundThread: boolean;
}): boolean {
  const { activeElement } = input;
  if (activeElement !== null && input.composerForm?.contains(activeElement)) return true;
  if (input.backgroundThread) return false;
  return (
    activeElement?.closest(PASTE_TO_FOCUS_BLOCKERS) == null && !isInSideChatPane(activeElement)
  );
}
