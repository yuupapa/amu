import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  OrchestrationV2ThreadShell,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";

import { useRightPanelStore } from "../rightPanelStore";
import { popupOwnerOf } from "./popupOwner";

const SIDE_CHAT_OWNER_PREFIX = "side-chat:";

/** The popup owner a side chat pane and its portalled popups carry. */
export function sideChatPopupOwner(sideChatRef: ScopedThreadRef): string {
  return `${SIDE_CHAT_OWNER_PREFIX}${scopedThreadKey(sideChatRef)}`;
}

/** The side chat owning `target`, counting its portalled popups, or null outside every one. */
export function sideChatOwnerOf(target: EventTarget | null | undefined): string | null {
  const owner = popupOwnerOf(target);
  return owner?.startsWith(SIDE_CHAT_OWNER_PREFIX) ? owner : null;
}

/** Whether an event started in a side chat pane or one of its popups; the main chat ignores it. */
export function isInSideChatPane(target: EventTarget | null | undefined): boolean {
  return sideChatOwnerOf(target) !== null;
}

/**
 * Runs an embedded side chat's shell commands in its parent's terminal, since the embedded
 * view hides its own drawer. Other panel actions reach the parent through `hostRightPanel`.
 */
export interface SideChatParentPanel {
  readonly runShellCommand: (command: string) => void;
}

type SideChatCandidate = Pick<OrchestrationV2ThreadShell, "id" | "lineage"> & {
  readonly environmentId?: EnvironmentId;
};

/**
 * Whether `thread` is the side chat `threadId` of `parentRef`: same environment and id, a
 * side chat, and forked from that parent. A stored `side-chat:<id>` tab is shown, restored,
 * deleted or brought back only when this holds.
 */
export function isSideChatOf(
  parentRef: ScopedThreadRef,
  threadId: ThreadId,
  thread: SideChatCandidate | null | undefined,
): thread is SideChatCandidate {
  return (
    thread != null &&
    thread.id === threadId &&
    (thread.environmentId === undefined || thread.environmentId === parentRef.environmentId) &&
    thread.lineage.sideChat === true &&
    thread.lineage.parentThreadId === parentRef.threadId
  );
}

/** Opens `thread` in its tab when it is a side chat of `parentRef`; false for any other thread. */
export function openSideChatTab(
  parentRef: ScopedThreadRef,
  thread: SideChatCandidate | null,
): boolean {
  if (!thread || !isSideChatOf(parentRef, thread.id, thread)) return false;
  useRightPanelStore.getState().openSideChat(parentRef, thread.id);
  return true;
}

// Side chats the user just opened take focus once their composer mounts.
const pendingFocus = new Set<string>();

/** Asks the side chat `sideChatRef` to focus its composer when it next shows. */
export function requestSideChatFocus(sideChatRef: ScopedThreadRef): void {
  pendingFocus.add(scopedThreadKey(sideChatRef));
}

/** Takes the focus request for `sideChatRef`; true once per request. */
export function takeSideChatFocusRequest(sideChatRef: ScopedThreadRef): boolean {
  return pendingFocus.delete(scopedThreadKey(sideChatRef));
}

/**
 * Whether closing the `side-chat:<threadId>` tab of `parentRef` should send the delete for an
 * unused side chat. A known thread must be that parent's side chat; an unknown one is deleted
 * only while the shell is not live, since a live shell without it means it is already gone.
 */
export function closedSideChatNeedsDelete(
  parentRef: ScopedThreadRef,
  threadId: ThreadId,
  shell: SideChatCandidate | null,
  shellLive: boolean,
): boolean {
  return shell === null ? !shellLive : isSideChatOf(parentRef, threadId, shell);
}

/**
 * Whose key `target` is, seen from a chat view. `viewSideChatOwner` is the view's own side
 * chat owner when it is an embedded side chat, else null. A main view owns every key outside
 * side chats and sees the rest as `side-chat` (it takes only the panel chords around them);
 * a side chat owns only keys in its own pane and popups. Popups portal out of their pane, so
 * this reads the owner they carry, never DOM ancestry alone.
 */
export function chatKeyOwnership(
  target: EventTarget | null,
  viewSideChatOwner: string | null,
): "own" | "side-chat" | "elsewhere" {
  const owner = sideChatOwnerOf(target);
  if (viewSideChatOwner !== null) return owner === viewSideChatOwner ? "own" : "elsewhere";
  return owner === null ? "own" : "side-chat";
}
