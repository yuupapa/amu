// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vite-plus/test";

import { desktopPasteAsTextBelongsToComposer } from "./desktopPasteAsText";

const SIDE_CHAT_OWNER = "side-chat:env-1:side-1";

function layout() {
  const mainForm = document.createElement("form");
  const mainInput = document.createElement("textarea");
  mainForm.append(mainInput);
  const sideChatPane = document.createElement("div");
  sideChatPane.setAttribute("data-popup-owner", SIDE_CHAT_OWNER);
  const sideChatForm = document.createElement("form");
  const sideChatInput = document.createElement("textarea");
  const sideChatTimeline = document.createElement("div");
  sideChatForm.append(sideChatInput);
  sideChatPane.append(sideChatTimeline, sideChatForm);
  // A popup the side chat opened, portalled to the body.
  const sideChatPopup = document.createElement("div");
  sideChatPopup.setAttribute("data-popup-owner", SIDE_CHAT_OWNER);
  const sideChatPopupItem = document.createElement("div");
  sideChatPopup.append(sideChatPopupItem);
  const plain = document.createElement("div");
  document.body.append(mainForm, sideChatPane, sideChatPopup, plain);
  return {
    mainForm,
    mainInput,
    sideChatForm,
    sideChatInput,
    sideChatTimeline,
    sideChatPopupItem,
    plain,
  };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("desktopPasteAsTextBelongsToComposer", () => {
  it("arms the main composer for its own focus and for paste-to-focus outside side chats", () => {
    const dom = layout();
    const main = (activeElement: Element) =>
      desktopPasteAsTextBelongsToComposer({
        activeElement,
        composerForm: dom.mainForm,
        backgroundThread: false,
      });
    expect(main(dom.mainInput)).toBe(true);
    expect(main(dom.plain)).toBe(true);
    expect(main(document.body)).toBe(true);
    // A side chat's pane and its portalled popups belong to the side chat.
    expect(main(dom.sideChatTimeline)).toBe(false);
    expect(main(dom.sideChatPopupItem)).toBe(false);
    expect(main(dom.sideChatInput)).toBe(false);
  });

  it("arms a side chat's composer only when it holds focus", () => {
    const dom = layout();
    const sideChat = (activeElement: Element) =>
      desktopPasteAsTextBelongsToComposer({
        activeElement,
        composerForm: dom.sideChatForm,
        backgroundThread: true,
      });
    expect(sideChat(dom.sideChatInput)).toBe(true);
    expect(sideChat(dom.sideChatTimeline)).toBe(false);
    expect(sideChat(dom.mainInput)).toBe(false);
    expect(sideChat(dom.plain)).toBe(false);
  });
});
