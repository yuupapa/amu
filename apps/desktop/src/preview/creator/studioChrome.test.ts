// @vitest-environment jsdom
// @effect-diagnostics globalTimers:off - DOM test helpers, outside any Effect runtime.
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

// nativeDom captures ResizeObserver at import; jsdom has none.
vi.hoisted(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

import {
  fontOptionOf,
  isStudioShell,
  resolveSelection,
  startStudioChrome,
  type StudioShellProbe,
} from "./studioChrome.ts";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const studio: StudioShellProbe = {
  isTopFrame: true,
  protocol: "http:",
  hostname: "localhost",
  title: "HyperFrames Studio",
  hasStudioRoot: true,
};

describe("isStudioShell", () => {
  it("accepts a local Studio shell (fresh, or with the old injected title)", () => {
    expect(isStudioShell(studio)).toBe(true);
    expect(isStudioShell({ ...studio, hostname: "127.0.0.1", title: "Amu Creator" })).toBe(true);
  });

  it("refuses other pages, remote hosts, https and sub-frames", () => {
    expect(isStudioShell({ ...studio, title: "My app" })).toBe(false);
    expect(isStudioShell({ ...studio, hostname: "example.com" })).toBe(false);
    expect(isStudioShell({ ...studio, protocol: "https:" })).toBe(false);
    expect(isStudioShell({ ...studio, isTopFrame: false })).toBe(false);
    expect(isStudioShell({ ...studio, hasStudioRoot: false })).toBe(false);
  });
});

/** One button of Studio 0.9.35's font list. */
const fontButton = (family: string, source: string, alias?: string) => {
  const button = document.createElement("button");
  button.setAttribute("data-font-option-index", "0");
  button.innerHTML =
    `<span class="flex"><span class="truncate">${family}</span>` +
    (alias ? `<span class="shrink-0">→ ${alias}</span>` : "") +
    `</span><span class="shrink-0">${source}</span>`;
  return button;
};

describe("fontOptionOf", () => {
  it("reads the family and source of Studio's font list buttons", () => {
    expect(fontOptionOf(fontButton("Noto Sans JP", "Google"))).toEqual({
      family: "Noto Sans JP",
      source: "Google",
    });
    expect(fontOptionOf(fontButton("Inter", "Local", "Inter Variable"))).toEqual({
      family: "Inter",
      source: "Local",
    });
  });

  it("returns null for a button without a family name", () => {
    const button = document.createElement("button");
    button.innerHTML = "<span></span>";
    expect(fontOptionOf(button)).toBeNull();
  });
});

describe("resolveSelection", () => {
  const preview = () => {
    const doc = document.implementation.createHTMLDocument("preview");
    doc.body.innerHTML = `
      <div data-composition-file="compositions/a.html"><p class="t">a1</p><p class="t">a2</p></div>
      <div data-composition-file="compositions/b.html"><p class="t" id="dup">b1</p></div>
      <p class="t" id="dup">root</p>`;
    return doc;
  };

  it("takes the selIndex-th match of selSelector inside selFile", () => {
    const doc = preview();
    const hash = "#project/p?selFile=compositions%2Fa.html&selSelector=.t&selIndex=1";
    expect(resolveSelection(doc, hash)?.textContent).toBe("a2");
    expect(
      resolveSelection(doc, "#project/p?selFile=compositions%2Fb.html&selSelector=.t")?.textContent,
    ).toBe("b1");
  });

  it("prefers selId within the source file, and treats unhosted elements as index.html", () => {
    const doc = preview();
    expect(resolveSelection(doc, "#project/p?selFile=index.html&selId=dup")?.textContent).toBe(
      "root",
    );
    expect(
      resolveSelection(doc, "#project/p?selFile=compositions%2Fb.html&selId=dup")?.textContent,
    ).toBe("b1");
  });

  it("returns null for an invalid selector or an index past the matches", () => {
    const doc = preview();
    expect(resolveSelection(doc, "#project/p?selSelector=%3A%3A%3Abad")).toBeNull();
    expect(
      resolveSelection(doc, "#project/p?selFile=compositions%2Fa.html&selSelector=.t&selIndex=5"),
    ).toBeNull();
  });
});

describe("startStudioChrome on a Studio page", () => {
  beforeEach(() => {
    document.head.innerHTML = "<title>HyperFrames Studio</title>";
    document.body.innerHTML = `
      <div id="root">
        <div class="flex items-center justify-between h-10 px-3">
          <div><svg aria-label="Hyperframes"></svg><span>proj</span></div>
          <div>
            <button class="hf-framey-trigger">Install the desktop app</button>
            <button id="export">Export</button>
          </div>
        </div>
        <div class="panel"><button id="other-share">Share</button></div>
      </div>`;
  });

  // The chrome starts once per page, so the refusal is checked first.
  it("does nothing on a page that is not Studio", async () => {
    document.head.innerHTML = "<title>My app</title>";
    expect(startStudioChrome()).toBe(false);
    expect(document.title).toBe("My app");
    expect(document.querySelector("[data-amu-creator-permanent]")).toBeNull();
  });

  it("brands the page and hides the desktop and sharing hand-offs", async () => {
    expect(startStudioChrome()).toBe(true);
    expect(document.title).toBe("Amu Creator");
    expect(document.querySelector("[data-amu-creator-permanent]")?.textContent).toBe("Amu Creator");

    // Studio adds "Share" to the header after it loads a sharing token.
    const share = document.createElement("button");
    share.textContent = "Share";
    document.querySelector(".h-10 > div:last-child")?.prepend(share);
    await flush();
    expect(share.hasAttribute("data-amu-creator-hidden")).toBe(true);
    // A "Share" outside the header is not Studio's hand-off and stays.
    expect(document.getElementById("other-share")?.hasAttribute("data-amu-creator-hidden")).toBe(
      false,
    );

    const handoff = document.querySelector<HTMLButtonElement>(".hf-framey-trigger")!;
    const reached = vi.fn();
    handoff.addEventListener("click", reached);
    share.addEventListener("click", reached);
    handoff.click();
    share.click();
    expect(reached).not.toHaveBeenCalled();

    const exportButton = document.getElementById("export")!;
    const exported = vi.fn();
    exportButton.addEventListener("click", exported);
    exportButton.click();
    expect(exported).toHaveBeenCalledOnce();

    // Studio resetting the title is undone.
    document.title = "HyperFrames Studio";
    await flush();
    expect(document.title).toBe("Amu Creator");
  });

  it("previews a hovered font on the selected element and restores it on leave", async () => {
    startStudioChrome();

    const player = document.createElement("hyperframes-player");
    const shadow = player.attachShadow({ mode: "open" });
    const frame = document.createElement("iframe");
    shadow.append(frame);
    document.body.append(player);
    const doc = frame.contentDocument!;
    doc.body.innerHTML = '<h1 id="title" style="font-family: serif">Hi</h1>';
    location.hash = "#project/proj?selId=title";

    const list = document.createElement("div");
    const option = fontButton("Noto Sans JP", "Google");
    list.append(option);
    document.body.append(list);

    option
      .querySelector("span span")!
      .dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    const title = doc.getElementById("title")!;
    expect(title.style.getPropertyValue("font-family")).toContain("Noto Sans JP");
    expect(title.style.getPropertyPriority("font-family")).toBe("important");
    expect(doc.head.querySelector("link[rel=stylesheet]")?.getAttribute("href")).toContain(
      "family=Noto+Sans+JP",
    );

    option.dispatchEvent(
      new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }),
    );
    expect(title.style.getPropertyValue("font-family")).toBe("serif");
  });

  it("undoes the hover preview when Enter confirms a font from the keyboard", () => {
    startStudioChrome();
    const player = document.createElement("hyperframes-player");
    const frame = document.createElement("iframe");
    player.attachShadow({ mode: "open" }).append(frame);
    document.body.append(player);
    const doc = frame.contentDocument!;
    doc.body.innerHTML = '<h1 id="title">Hi</h1>';
    location.hash = "#project/proj?selId=title";
    document.body.append(fontButton("Noto Sans JP", "Google"));
    const title = doc.getElementById("title")!;
    title.style.setProperty("font-family", "serif");
    const option = document.querySelector<HTMLElement>("[data-font-option-index]")!;
    option.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(title.style.getPropertyValue("font-family")).toContain("Noto Sans JP");
    const studioSaw = vi.fn(() => title.style.getPropertyValue("font-family"));
    const input = document.createElement("input");
    document.body.append(input);
    input.addEventListener("keydown", studioSaw);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    // Studio's handler runs after the preview was undone, so its value is what stays.
    expect(studioSaw).toHaveReturnedWith("serif");
  });
});
