import {
  resolveSideThreadOpenTarget,
  sideThreadKindOf,
  type SideThreadOpenIntent,
} from "@t3tools/client-runtime/side-thread";
import type { ScopedThreadRef, SideThreadOpenTarget } from "@t3tools/contracts";

import { getClientSettings } from "../hooks/useSettings";
import { rightPanelHostRef, useRightPanelStore } from "../rightPanelStore";
import { readThreadShell } from "../state/entities";
import { isSideThreadOf } from "./sideChatPane";

/**
 * Opens a side chat or subagent where the click asked: as a tab beside `panelRef`, the thread the
 * click happened in, or on the main screen through `navigate`. Returns where it went.
 *
 * Amu: in a split pane (`split`), a side chat always opens in that pane's own panel, as it did
 * before upstream's open-target setting, so no click moves it out of the pane it belongs to.
 */
export function openSideThread(input: {
  readonly threadRef: ScopedThreadRef;
  readonly panelRef: ScopedThreadRef | null;
  readonly intent: SideThreadOpenIntent;
  readonly navigate: (threadRef: ScopedThreadRef) => void;
  readonly split?: boolean;
}): SideThreadOpenTarget {
  const { threadRef, panelRef } = input;
  const host = panelRef === null ? null : rightPanelHostRef(panelRef);
  const panelAvailable =
    host !== null &&
    host.environmentId === threadRef.environmentId &&
    isSideThreadOf(host, threadRef.threadId, readThreadShell(threadRef));
  const keepInPane =
    input.split === true && sideThreadKindOf(readThreadShell(threadRef)) === "side-chat";
  const target = resolveSideThreadOpenTarget({
    preference: getClientSettings().sideThreadOpenTarget,
    intent: keepInPane ? "panel" : input.intent,
    panelAvailable,
  });
  if (target === "panel" && panelRef !== null) {
    useRightPanelStore.getState().openThread(panelRef, threadRef.threadId);
  } else {
    input.navigate(threadRef);
  }
  return target;
}
