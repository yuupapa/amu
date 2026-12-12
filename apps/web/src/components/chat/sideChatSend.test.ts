import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { describe, expect, it, vi } from "vite-plus/test";

import { composerSubmissionIntentForKey } from "../../composer-logic";
import { sendSideChatCommand } from "./sideChatSend";

/**
 * Runs a send the way the chat view does: `/side` and `/btw` go to a side chat, and only a
 * `not-side-chat` outcome reaches the parent thread's turn.
 */
function harness(overrides: Partial<Parameters<typeof sendSideChatCommand>[0]> = {}) {
  let draft = overrides.prompt ?? "";
  const startParentTurn = vi.fn();
  const open = vi.fn(async () => true);
  const warn = vi.fn();
  const send = async (
    prompt: string,
    extra: Partial<Parameters<typeof sendSideChatCommand>[0]> = {},
  ) => {
    draft = prompt;
    const outcome = await sendSideChatCommand({
      prompt,
      eligible: true,
      available: true,
      disabledReason: null,
      hasNonPromptContent: false,
      open,
      warn,
      draftUnchanged: () => draft === prompt,
      clearDraft: () => {
        draft = "";
      },
      ...overrides,
      ...extra,
    });
    if (outcome === "not-side-chat") startParentTurn(prompt);
    return outcome;
  };
  return {
    send,
    open,
    warn,
    startParentTurn,
    draft: () => draft,
    setDraft: (next: string) => (draft = next),
  };
}

describe("sendSideChatCommand", () => {
  it.each(["/side what is this?", "/btw what is this?", "  /BTW what is this?  "])(
    "asks %j in a side chat without a turn in the parent",
    async (prompt) => {
      const run = harness();
      expect(await run.send(prompt)).toBe("started");
      expect(run.open).toHaveBeenCalledWith("what is this?");
      expect(run.startParentTurn).not.toHaveBeenCalled();
      expect(run.draft()).toBe("");
    },
  );

  it("sends other text to the parent and never opens a side chat", async () => {
    const run = harness();
    for (const prompt of ["what is /side?", "/sidebar", "/goal ship it"]) {
      expect(await run.send(prompt)).toBe("not-side-chat");
    }
    expect(run.open).not.toHaveBeenCalled();
    expect(run.startParentTurn).toHaveBeenCalledTimes(3);
  });

  it("keeps the draft when it changed while the side chat started", async () => {
    const run = harness();
    run.open.mockImplementationOnce(async () => {
      run.setDraft("/side what is this? and more");
      return true;
    });
    expect(await run.send("/side what is this?")).toBe("started");
    expect(run.draft()).toBe("/side what is this? and more");
  });

  it("keeps the draft and starts nothing in the parent when the side chat fails", async () => {
    const run = harness();
    run.open.mockResolvedValueOnce(false);
    expect(await run.send("/side what is this?")).toBe("failed");
    expect(run.draft()).toBe("/side what is this?");
    expect(run.startParentTurn).not.toHaveBeenCalled();
  });

  it("refuses attachments and unavailable side chats without opening one", async () => {
    const run = harness();
    expect(await run.send("/side look", { hasNonPromptContent: true })).toBe("blocked");
    expect(run.warn).toHaveBeenLastCalledWith(
      "Side chats take text only",
      "Remove the attachments and context, then send it again.",
    );
    expect(
      await run.send("/btw look", { disabledReason: "Side chats start after the first message." }),
    ).toBe("blocked");
    expect(run.warn).toHaveBeenLastCalledWith(
      "Side chat not started",
      "Side chats start after the first message.",
    );
    expect(await run.send("/side look", { available: false })).toBe("blocked");
    expect(run.open).not.toHaveBeenCalled();
    expect(run.startParentTurn).not.toHaveBeenCalled();
    expect(run.draft()).toBe("/side look");
  });

  it("leaves /side text to the parent while it answers a question", async () => {
    const run = harness();
    expect(await run.send("/side yes", { eligible: false })).toBe("not-side-chat");
    expect(run.open).not.toHaveBeenCalled();
    expect(run.startParentTurn).toHaveBeenCalledWith("/side yes");
  });
});

describe("Enter on a /side draft", () => {
  const input = {
    keybindings: DEFAULT_RESOLVED_KEYBINDINGS,
    platform: "MacIntel",
    isMobileViewport: false,
    isDraftThread: false,
    prompt: "/side 質問",
  };
  const enter = { key: "Enter", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };

  it("sends on Enter but not on the Enter that confirms IME input", () => {
    expect(composerSubmissionIntentForKey({ ...input, event: enter })).toBe("foreground");
    expect(
      composerSubmissionIntentForKey({ ...input, event: { ...enter, keyCode: 229 } }),
    ).toBeNull();
    expect(
      composerSubmissionIntentForKey({ ...input, event: { ...enter, isComposing: true } }),
    ).toBeNull();
  });
});
