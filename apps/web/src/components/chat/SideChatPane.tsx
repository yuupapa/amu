import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { Trash2Icon, XIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useClientSettings } from "../../hooks/useSettings";
import { releaseComposerDraftUploads } from "../../lib/composerDraftUploads";
import { threadContextRecord } from "../../lib/composerContextRecords";
import { PopupOwnerContext } from "../../lib/popupOwner";
import {
  isSideChatOf,
  isSideThreadOf,
  type SideChatParentPanel,
  sideChatOwnerOf,
  sideChatPopupOwner,
} from "../../lib/sideChatPane";
import { readLocalApi } from "../../localApi";
import { hostRightPanel, useRightPanelStore } from "../../rightPanelStore";
import { useThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { useEnvironmentShellHasSnapshot } from "../../state/shell";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useChatPane } from "../ChatPaneContext";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { EmbeddedSideChat } from "./EmbeddedSideChat";

/**
 * A side chat or a subagent as a tab: the thread's own chat, which decides its bottom, the
 * composer or the read-only bar, as it does on the main screen. The tab names it and closes it,
 * so only a side chat, which has actions of its own (Add to chat, Delete, Close), gets a header.
 */
export default function SideChatPane(props: {
  readonly parentRef: ScopedThreadRef;
  readonly threadId: ThreadId;
  readonly parentPanel: SideChatParentPanel;
  readonly onClose: () => void;
}) {
  const { parentRef, threadId } = props;
  const threadRef = useMemo(
    () => scopeThreadRef(parentRef.environmentId, threadId),
    [parentRef.environmentId, threadId],
  );
  const popupOwner = sideChatPopupOwner(threadRef);
  const [focused, setFocused] = useState(false);
  const parentFocused = useChatPane().isFocused;
  const shell = useThreadShell(threadRef);
  // A restored tab may name a thread that is neither this thread's side chat nor a subagent; it
  // shows nothing.
  const isSideThread = isSideThreadOf(parentRef, threadId, shell);
  const isSideChat = isSideChatOf(parentRef, threadId, shell);
  useEffect(
    () => (isSideThread ? hostRightPanel(threadRef, parentRef) : undefined),
    [isSideThread, parentRef, threadRef],
  );
  const snapshotLoaded = useEnvironmentShellHasSnapshot(parentRef.environmentId);
  const canOperate = useEnvironmentScope(parentRef.environmentId, AuthOrchestrationOperateScope);
  const deleteThread = useAtomCommand(threadEnvironment.delete, { reportFailure: false });
  const confirmThreadDelete = useClientSettings((settings) => settings.confirmThreadDelete);
  const [deleting, setDeleting] = useState(false);
  // Closing an unused side chat deletes it, which would leave the link unreadable.
  const canAddToChat = isSideChat && shell.latestUserMessageAt !== null;
  const addToChat = () => {
    if (!canAddToChat) return;
    useComposerDraftStore
      .getState()
      .addThreadContexts(parentRef, [threadContextRecord(threadRef, shell.title)], {
        insertAtCaret: false,
      });
  };

  const deleteSideChat = async () => {
    if (!canOperate || !isSideChat || deleting) return;
    if (confirmThreadDelete) {
      const api = readLocalApi();
      if (!api) return;
      const confirmed = await settlePromise(() =>
        api.dialogs.confirm(
          [
            `Delete side chat "${shell.title}"?`,
            "This permanently clears its conversation history.",
          ].join("\n"),
          { variant: "destructive" },
        ),
      );
      if (confirmed._tag === "Failure" || !confirmed.value) return;
    }
    setDeleting(true);
    const result = await deleteThread({
      environmentId: parentRef.environmentId,
      input: { threadId },
    });
    setDeleting(false);
    if (result._tag === "Success") {
      releaseComposerDraftUploads(threadRef);
      useComposerDraftStore.getState().clearDraftThread(threadRef);
      useRightPanelStore.getState().closeSurface(parentRef, `thread:${threadId}`);
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: "Could not delete the side chat",
        ...(error instanceof Error ? { description: error.message } : {}),
      });
    }
  };

  return (
    <PopupOwnerContext value={popupOwner}>
      <div
        data-side-chat-pane
        data-popup-owner={popupOwner}
        className="flex h-full min-h-0 flex-col"
        // React focus events also bubble out of this pane's portalled popups, and leaving for one
        // of them keeps the pane focused: both carry this side chat's owner.
        onFocus={() => setFocused(true)}
        onBlur={(event) => {
          if (sideChatOwnerOf(event.relatedTarget) !== popupOwner) setFocused(false);
        }}
      >
        {isSideThread && !isSideChat ? null : (
          <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border pr-1 pl-3">
            <span className="min-w-0 flex-1 truncate text-xs font-medium">
              {isSideChat ? shell.title : "Side chat"}
            </span>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="xs"
                    aria-disabled={!canAddToChat || undefined}
                    onClick={addToChat}
                  >
                    Add to chat
                  </Button>
                }
              />
              <TooltipPopup side="bottom">
                {!isSideChat
                  ? "This tab is not a side chat or subagent of this thread."
                  : canAddToChat
                    ? "Adds this side chat to the main thread's next message."
                    : "Available after the first message."}
              </TooltipPopup>
            </Tooltip>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Delete side chat"
              disabled={!canOperate || !isSideChat || deleting}
              onClick={() => void deleteSideChat()}
            >
              <Trash2Icon />
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Close side chat"
              onClick={props.onClose}
            >
              <XIcon />
            </Button>
          </div>
        )}
        {shell === null ? (
          snapshotLoaded ? (
            <p className="p-3 text-xs text-muted-foreground">This thread is no longer available.</p>
          ) : null
        ) : !isSideThread ? (
          <p className="p-3 text-xs text-muted-foreground">
            This tab is not a side chat or subagent of this thread.
          </p>
        ) : (
          <EmbeddedSideChat
            environmentId={parentRef.environmentId}
            threadId={threadId}
            parentPanel={props.parentPanel}
            parentFocused={parentFocused}
            focused={focused}
          />
        )}
      </div>
    </PopupOwnerContext>
  );
}
