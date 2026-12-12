import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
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
 * Runs an embedded side thread's shell commands in its parent's terminal, since the embedded
 * view hides its own drawer. Other panel actions reach the parent through `hostRightPanel`.
 */
export interface SideChatParentPanel {
  /** The thread whose panel shows the embedded one. */
  readonly hostRef: ScopedThreadRef;
  readonly runShellCommand: (command: string) => void;
}

type SideChatCandidate = Pick<OrchestrationV2ThreadShell, "id" | "lineage"> & {
  readonly environmentId?: EnvironmentId;
};

/**
 * Whether `thread` is the side chat `threadId` of `parentRef`: same environment and id, a
 * side chat, and forked from that parent. A stored side chat tab is deleted with its tab only
 * when this holds.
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

/**
 * Whether a `thread:<threadId>` tab of `parentRef` may show `thread`: that parent's side chat,
 * or a subagent. A restored tab naming any other thread shows nothing.
 */
export function isSideThreadOf(
  parentRef: ScopedThreadRef,
  threadId: ThreadId,
  thread: SideChatCandidate | null | undefined,
): thread is SideChatCandidate {
  if (thread == null || thread.id === parentRef.threadId) return false;
  const subagent =
    thread.id === threadId &&
    (thread.environmentId === undefined || thread.environmentId === parentRef.environmentId) &&
    thread.lineage.sideChat !== true &&
    thread.lineage.relationshipToParent === "subagent";
  return subagent || isSideChatOf(parentRef, threadId, thread);
}

/**
 * Where opening `threadRef` should route. A side chat shows as a tab of its parent, so this opens
 * that tab and returns the parent; any other thread returns `threadRef`.
 */
export function resolveThreadOpenRoute(
  threadRef: ScopedThreadRef,
  thread: Pick<OrchestrationV2ThreadShell, "lineage"> | null,
): ScopedThreadRef {
  const parentThreadId = thread?.lineage.sideChat === true ? thread.lineage.parentThreadId : null;
  if (parentThreadId === null) return threadRef;
  const parentRef = scopeThreadRef(threadRef.environmentId, parentThreadId);
  useRightPanelStore.getState().openThread(parentRef, threadRef.threadId);
  return parentRef;
}

/**
 * Focus for a side chat the user is opening. Begun when the user asks for the side chat and
 * lost as soon as they type or click anywhere while it starts, so a side chat that takes a
 * while never pulls focus from wherever the user went meanwhile.
 */
export interface SideChatFocusIntent {
  /** False once the user typed or clicked after asking, or the intent was dropped. */
  readonly live: () => boolean;
  readonly drop: () => void;
}

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn"]);
const liveIntents = new Set<{ live: boolean }>();

function onUserInput(event: Event) {
  if (event instanceof KeyboardEvent && (event.repeat || MODIFIER_KEYS.has(event.key))) return;
  for (const intent of liveIntents) intent.live = false;
  liveIntents.clear();
  stopWatchingInput();
}

function stopWatchingInput() {
  if (liveIntents.size > 0 || typeof window === "undefined") return;
  window.removeEventListener("keydown", onUserInput, true);
  window.removeEventListener("pointerdown", onUserInput, true);
}

// How long after the user asked a side chat may still take its focus.
const FOCUS_REQUEST_TTL_MS = 5_000;

/** Starts a focus intent for a side chat the user just asked for. */
export function beginSideChatFocusIntent(): SideChatFocusIntent {
  // The intent lapses a few seconds after the user asked, however long the side chat takes
  // to start: a late tab must not take focus from whatever the user turned to meanwhile.
  const deadline = Date.now() + FOCUS_REQUEST_TTL_MS;
  const state = { live: true };
  if (typeof window !== "undefined") {
    if (liveIntents.size === 0) {
      window.addEventListener("keydown", onUserInput, true);
      window.addEventListener("pointerdown", onUserInput, true);
    }
    liveIntents.add(state);
  }
  const drop = () => {
    state.live = false;
    liveIntents.delete(state);
    stopWatchingInput();
  };
  setTimeout(drop, FOCUS_REQUEST_TTL_MS);
  return {
    live: () => state.live && Date.now() <= deadline,
    drop,
  };
}

const pendingFocus = new Map<string, SideChatFocusIntent>();

/**
 * Asks the side chat `sideChatRef` to focus its composer the first time its tab shows. The
 * request goes when it is taken, when `intent` is lost, or after a few seconds unshown.
 */
export function requestSideChatFocus(
  sideChatRef: ScopedThreadRef,
  intent: SideChatFocusIntent,
): void {
  const key = scopedThreadKey(sideChatRef);
  pendingFocus.get(key)?.drop();
  if (!intent.live()) return;
  pendingFocus.set(key, intent);
  setTimeout(() => {
    if (pendingFocus.get(key) !== intent) return;
    pendingFocus.delete(key);
    intent.drop();
  }, FOCUS_REQUEST_TTL_MS);
}

const EDITABLE_SELECTOR =
  'input, textarea, select, [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"]';

/**
 * Takes the focus request for `sideChatRef`, once. True only when the user has not typed or
 * clicked since asking, the parent's pane is still the active one, and focus is not in some
 * other field: then the side chat may focus its composer.
 */
export function takeSideChatFocusRequest(
  sideChatRef: ScopedThreadRef,
  input: { readonly parentPaneActive: boolean; readonly activeElement: Element | null },
): boolean {
  const key = scopedThreadKey(sideChatRef);
  const intent = pendingFocus.get(key);
  if (!intent) return false;
  pendingFocus.delete(key);
  const live = intent.live();
  intent.drop();
  const owner = sideChatPopupOwner(sideChatRef);
  const inOtherField =
    input.activeElement?.closest(EDITABLE_SELECTOR) != null &&
    sideChatOwnerOf(input.activeElement) !== owner;
  return live && input.parentPaneActive && !inOtherField;
}

/**
 * Whether closing the `thread:<threadId>` tab of `parentRef` should send the delete for an
 * unused side chat. A known thread must be that parent's side chat, so a subagent tab never
 * deletes; an unknown one is deleted only while the shell is not live, since a live shell
 * without it means it is already gone. The delete is `onlyIfUnused`, so the server keeps any
 * thread with a run or message, which every subagent has.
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
