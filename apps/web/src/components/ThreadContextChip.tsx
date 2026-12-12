import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ThreadContextRecord } from "@t3tools/contracts";
import type { MouseEvent } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { MessagesSquareIcon } from "lucide-react";

import { resolveThreadOpenRoute } from "~/lib/sideChatPane";
import { openSideThread } from "~/lib/sideThreadOpen";
import { useThreadShell } from "~/state/entities";
import { buildThreadRouteParams } from "~/threadRoutes";
import { useChatPane } from "./ChatPaneContext";
import { ContextChip, ContextChipLabel } from "./ContextChip";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

/**
 * Inline chip for an attached thread, in the composer and in sent messages. Prefers the
 * live title so a renamed thread never shows a stale label, and opens the thread on click. A
 * side chat opens as a tab beside its parent, not as its own page.
 */
export function ThreadContextChip(props: {
  record: Pick<ThreadContextRecord, "environmentId" | "threadId" | "title">;
  copyMarkdown?: string;
}) {
  const { environmentId, threadId } = props.record;
  const shell = useThreadShell({ environmentId, threadId });
  const title = shell?.title?.trim() || props.record.title;
  const navigate = useNavigate();
  const { isSplit, threadRef: paneThreadRef } = useChatPane();
  // Amu: in a split pane a side chat always opens in that pane's own panel, whatever the click,
  // so no modifier or middle click takes it out of the pane it belongs to.
  const keepsSideChatInPane = isSplit && shell?.lineage.sideChat === true;
  // Only this pane's own side chat can open in its panel. Another thread's side chat stays shut
  // rather than send this pane, or the window, somewhere else.
  const opensInThisPane =
    keepsSideChatInPane &&
    paneThreadRef !== null &&
    paneThreadRef.environmentId === environmentId &&
    shell?.lineage.parentThreadId === paneThreadRef.threadId;
  const openInPane = (event: MouseEvent) => {
    event.preventDefault();
    if (!opensInThisPane) return;
    openSideThread({
      threadRef: scopeThreadRef(environmentId, threadId),
      panelRef: paneThreadRef,
      intent: "panel",
      navigate: (threadRef) =>
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(resolveThreadOpenRoute(threadRef, shell)),
        }),
      split: true,
    });
  };
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ContextChip
            kind="thread"
            render={
              <Link
                to="/$environmentId/$threadId"
                params={{ environmentId, threadId }}
                onAuxClick={(event) => {
                  if (keepsSideChatInPane && event.button === 1) openInPane(event);
                }}
                onClick={(event) => {
                  if (keepsSideChatInPane) {
                    openInPane(event);
                    return;
                  }
                  if (shell?.lineage.sideChat !== true || event.button !== 0) return;
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  void navigate({
                    to: "/$environmentId/$threadId",
                    params: buildThreadRouteParams(
                      resolveThreadOpenRoute({ environmentId, threadId }, shell),
                    ),
                  });
                }}
              />
            }
            aria-label={`Thread, ${title}`}
            data-markdown-copy={props.copyMarkdown}
            className="no-underline"
          >
            <MessagesSquareIcon />
            <ContextChipLabel>{title}</ContextChipLabel>
          </ContextChip>
        }
      />
      <TooltipPopup side="top">
        {!shell
          ? "Thread no longer available"
          : keepsSideChatInPane && !opensInThisPane
            ? "This side chat belongs to another thread"
            : "Open thread"}
      </TooltipPopup>
    </Tooltip>
  );
}
