import type { ModelSelection, RuntimeMode, ScopedThreadRef } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { deriveThreadTitleSeed } from "@t3tools/client-runtime/operations";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useRef } from "react";

import { newMessageId, newThreadId } from "~/lib/utils";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  beginSideChatFocusIntent,
  requestSideChatFocus,
  type SideChatFocusIntent,
} from "../../lib/sideChatPane";
import { useRightPanelStore } from "../../rightPanelStore";
import { readThreadShell, waitForThreadShell } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";

/** What a new side chat starts with: a prompt it sends, or a draft left unsent in its composer. */
type SideChatStart = { readonly prompt?: string; readonly draft?: string };

/**
 * Starts side chats from `threadRef`, or offers none when it is null. `open` forks the thread's
 * latest stable point, sends `prompt` there with `readSettings()` (the parent composer's
 * permission mode and model, with its reasoning level), and shows the side chat's tab.
 * `openDraft` leaves `draft` unsent in the side chat's composer instead. Both resolve true
 * once the side chat's tab shows (its composer takes focus unless the user typed or clicked
 * meanwhile), and false when it
 * did not start or another side chat is still starting, so the caller keeps its text.
 */
export function useSideChat(input: {
  readonly threadRef: ScopedThreadRef | null;
  readonly readSettings: () => {
    readonly runtimeMode: RuntimeMode;
    readonly modelSelection: ModelSelection | undefined;
  };
  readonly onError: (message: string) => void;
}) {
  const pendingRef = useRef(false);
  const forkSideChat = useAtomCommand(threadEnvironment.forkSideChat, { reportFailure: false });
  const deleteThread = useAtomCommand(threadEnvironment.delete, { reportFailure: false });
  const setThreadRuntimeMode = useOrchestrationCommand(threadEnvironment.setRuntimeMode, {
    reportFailure: false,
  });
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const reportFailure = (
    failure: Extract<AtomCommandResult<unknown, unknown>, { readonly _tag: "Failure" }>,
    fallback: string,
  ) => {
    if (isAtomCommandInterrupted(failure)) return;
    const error = squashAtomCommandFailure(failure);
    input.onError(error instanceof Error ? error.message : fallback);
  };
  const start = async (
    threadRef: ScopedThreadRef,
    content: SideChatStart,
    focusIntent: SideChatFocusIntent,
  ) => {
    const { runtimeMode, modelSelection } = input.readSettings();
    const targetThreadId = newThreadId();
    const targetRef = scopeThreadRef(threadRef.environmentId, targetThreadId);
    // Drops the empty side chat a failed start leaves behind; one that got its message stays.
    const discard = () =>
      void deleteThread({
        environmentId: threadRef.environmentId,
        input: { threadId: targetThreadId, onlyIfUnused: true },
      });
    const fork = await forkSideChat({
      environmentId: threadRef.environmentId,
      input: { sourceThreadId: threadRef.threadId, targetThreadId, title: "Side chat" },
    });
    if (fork._tag === "Failure") {
      // A reply lost to a reconnect can hide a fork the server made; drop it once it shows up.
      void waitForThreadShell(targetRef).then((created) => {
        if (created) discard();
      });
      reportFailure(fork, "Could not start a side chat.");
      return false;
    }
    if (!(await waitForThreadShell(targetRef))) {
      input.onError("The side chat was created, but it did not reach this client.");
      discard();
      return false;
    }
    const sideChat = readThreadShell(targetRef);
    if (sideChat === null) {
      input.onError("The side chat is no longer available.");
      discard();
      return false;
    }
    if (runtimeMode !== sideChat.runtimeMode) {
      const mode = await setThreadRuntimeMode({
        environmentId: threadRef.environmentId,
        input: { threadId: targetThreadId, runtimeMode, createdAt: new Date().toISOString() },
      });
      if (mode._tag === "Failure") {
        reportFailure(mode, "Could not set the side chat's permission mode.");
        discard();
        return false;
      }
    }
    const text = content.prompt?.trim();
    // Send before showing the tab: closing a tab whose side chat has no run deletes it.
    if (text) {
      const turn = await startThreadTurn({
        environmentId: threadRef.environmentId,
        input: {
          threadId: targetThreadId,
          message: { messageId: newMessageId(), role: "user", text, attachments: [] },
          ...(modelSelection === undefined ? {} : { modelSelection }),
          titleSeed: deriveThreadTitleSeed({ text, attachments: [] }),
          runtimeMode,
          interactionMode: "default",
          createdAt: new Date().toISOString(),
        },
      });
      if (turn._tag === "Failure") {
        reportFailure(turn, "Could not send the side chat message.");
        discard();
        return false;
      }
    } else {
      const drafts = useComposerDraftStore.getState();
      if (modelSelection !== undefined) drafts.setModelSelection(targetRef, modelSelection);
      if (content.draft !== undefined) drafts.setPrompt(targetRef, content.draft);
    }
    requestSideChatFocus(targetRef, focusIntent);
    useRightPanelStore.getState().openSideChat(threadRef, targetThreadId);
    return true;
  };
  const begin = async (content: SideChatStart) => {
    const { threadRef } = input;
    if (!threadRef || pendingRef.current) return false;
    pendingRef.current = true;
    // Typing or clicking while the side chat starts keeps focus where the user went.
    const focusIntent = beginSideChatFocusIntent();
    return start(threadRef, content, focusIntent)
      .then((started) => {
        if (!started) focusIntent.drop();
        return started;
      })
      .finally(() => {
        pendingRef.current = false;
      });
  };
  return {
    available: input.threadRef !== null,
    open: useStableCallback((prompt?: string) => begin(prompt ? { prompt } : {})),
    openDraft: useStableCallback((draft: string) => begin({ draft })),
  };
}
