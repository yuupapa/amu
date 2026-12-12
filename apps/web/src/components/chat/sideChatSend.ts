import { parseSideChatCommand } from "../../composer-logic";

/**
 * What a send did with `/side` or `/btw`. Only `not-side-chat` lets the send go on to the
 * thread itself; every other outcome ends the send without a turn in the thread.
 */
export type SideChatSendOutcome = "not-side-chat" | "blocked" | "failed" | "started";

/**
 * Handles a send whose prompt is `/side <question>` or `/btw <question>`: opens a side chat
 * that asks the question, and clears the composer only when the side chat started and the
 * composer still holds the text that was sent. Anything else is left in the composer.
 */
export async function sendSideChatCommand(input: {
  readonly prompt: string;
  /** False while the send answers a question, edits a queued run, or carries an annotation. */
  readonly eligible: boolean;
  readonly available: boolean;
  readonly disabledReason: string | null;
  /** Attachments, context or other non-text content in the composer. */
  readonly hasNonPromptContent: boolean;
  readonly open: (prompt: string) => Promise<boolean>;
  readonly warn: (title: string, description: string) => void;
  /** Whether the composer still shows `prompt` for the thread the send started in. */
  readonly draftUnchanged: () => boolean;
  readonly clearDraft: () => void;
}): Promise<SideChatSendOutcome> {
  const command = input.eligible ? parseSideChatCommand(input.prompt) : null;
  if (!command) return "not-side-chat";
  if (input.disabledReason !== null || !input.available) {
    input.warn(
      "Side chat not started",
      input.disabledReason ?? "Side chats are not available here.",
    );
    return "blocked";
  }
  if (input.hasNonPromptContent) {
    input.warn(
      "Side chats take text only",
      "Remove the attachments and context, then send it again.",
    );
    return "blocked";
  }
  if (!(await input.open(command.prompt))) return "failed";
  // Clear only what was sent; the user may have edited the draft or left meanwhile.
  if (input.draftUnchanged()) input.clearDraft();
  return "started";
}
