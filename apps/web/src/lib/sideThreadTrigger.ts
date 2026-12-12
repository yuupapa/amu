import {
  type SideThreadOpenIntent,
  sideThreadOpenIntentOf,
} from "@t3tools/client-runtime/side-thread";
import type { KeyboardEvent, MouseEvent } from "react";

import { isMacPlatform } from "../lib/utils";
import { readLocalApi } from "../localApi";

/**
 * The handlers every row and link that opens a subagent or a side chat shares: click and Enter
 * open it where the setting says, the modifier or a middle click in the other place, and the
 * context menu names both. `main: false` is for a thread that only opens in the panel, such as
 * a side chat in a split pane: a plain click opens it and nothing offers the main view.
 */
export function sideThreadTriggerProps(
  open: (intent: SideThreadOpenIntent) => void,
  options?: { readonly main?: boolean },
) {
  if (options?.main === false) return { onClick: () => open("panel") };
  const mac = isMacPlatform(navigator.platform);
  return {
    onClick: (event: MouseEvent) => open(sideThreadOpenIntentOf(event, mac)),
    // Middle button: keeps the browser's autoscroll from starting under the click.
    onMouseDown: (event: MouseEvent) => {
      if (event.button === 1) event.preventDefault();
    },
    onAuxClick: (event: MouseEvent) => {
      if (event.button !== 1) return;
      event.preventDefault();
      open("alternate");
    },
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key !== "Enter" || sideThreadOpenIntentOf(event, mac) !== "alternate") return;
      event.preventDefault();
      open("alternate");
    },
    onContextMenu: (event: MouseEvent) => {
      const api = readLocalApi();
      if (!api) return;
      event.preventDefault();
      event.stopPropagation();
      void api.contextMenu
        .show(
          [
            { id: "panel", label: "Open in side panel" },
            { id: "main", label: "Open in main view" },
          ] as const,
          { x: event.clientX, y: event.clientY },
        )
        .then((clicked) => {
          if (clicked === "panel" || clicked === "main") open(clicked);
        });
    },
  };
}
