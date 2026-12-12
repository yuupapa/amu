import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { memo, useMemo } from "react";

import { ComposerHandleContext } from "../../composerHandleContext";
import type { SideChatParentPanel } from "../../lib/sideChatPane";
import { NestedChatPaneContext } from "../ChatPaneContext";
import ChatView from "../ChatView";
import { BackgroundThreadContext } from "./backgroundThread";

/**
 * A side chat's own chat inside its parent's right panel. It reads no context from the
 * parent: the pane passes the parent's focus as `parentFocused`, so with stable ids and a
 * stable `parentPanel` the parent's redraws never re-render the side chat's timeline.
 */
export const EmbeddedSideChat = memo(function EmbeddedSideChat(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly parentPanel: SideChatParentPanel;
  /** Whether the parent's chat pane is the focused one. */
  readonly parentFocused: boolean;
  /** Whether focus is in the side chat pane or one of its popups. */
  readonly focused: boolean;
}) {
  // Window shortcuts, paste and focus restoring act here only while focus is inside the pane.
  const pane = useMemo(
    () => ({
      paneId: null,
      isFocused: props.parentFocused && props.focused,
      isSplit: false,
      widthPx: null,
      heightPx: null,
      focusRequestId: 0,
      threadRef: scopeThreadRef(props.environmentId, props.threadId),
      parentIsFocused: props.parentFocused,
    }),
    [props.environmentId, props.focused, props.parentFocused, props.threadId],
  );
  return (
    <NestedChatPaneContext value={pane}>
      <BackgroundThreadContext value>
        <ComposerHandleContext value={null}>
          <ChatView
            environmentId={props.environmentId}
            threadId={props.threadId}
            routeKind="server"
            embedded={props.parentPanel}
          />
        </ComposerHandleContext>
      </BackgroundThreadContext>
    </NestedChatPaneContext>
  );
});
