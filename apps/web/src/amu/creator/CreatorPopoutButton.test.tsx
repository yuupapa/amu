import type * as React from "react";
import type { DesktopPreviewBridge } from "@t3tools/contracts";
import { act } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  popOutCreator: vi.fn<DesktopPreviewBridge["popOutCreator"]>(),
  returnCreator: vi.fn<DesktopPreviewBridge["returnCreator"]>(),
}));

// Base UI's tooltip and menu need a DOM; these tests only need what they wrap.
vi.mock("~/components/ui/tooltip", async () => {
  const { cloneElement } = await import("react");
  return {
    Tooltip: ({ children }: { children: React.ReactNode }) => children,
    TooltipTrigger: ({
      render,
      children,
    }: {
      render: React.ReactElement;
      children: React.ReactNode;
    }) => cloneElement(render, {}, children),
    TooltipPopup: () => null,
  };
});
vi.mock("~/components/ui/menu", async () => {
  const { cloneElement } = await import("react");
  return {
    Menu: ({ children }: { children: React.ReactNode }) => children,
    MenuTrigger: ({
      render,
      children,
    }: {
      render: React.ReactElement;
      children: React.ReactNode;
    }) => cloneElement(render, {}, children),
    MenuPopup: () => null,
    MenuItem: () => null,
    MenuSeparator: () => null,
  };
});
vi.mock("~/components/preview/previewBridge", () => ({
  previewBridge: { popOutCreator: mocks.popOutCreator, returnCreator: mocks.returnCreator },
}));

import { CreatorPoppedOutNotice, CreatorPopoutButton } from "./CreatorPopoutButton";

let renderer: ReactTestRenderer | undefined;

beforeEach(() => {
  mocks.popOutCreator.mockReset().mockResolvedValue(undefined);
  mocks.returnCreator.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(async () => {
  await act(() => renderer?.unmount());
  renderer = undefined;
  vi.unstubAllGlobals();
});

describe("CreatorPoppedOutNotice", () => {
  it("shows where Creator is and only offers to bring its window forward", async () => {
    await act(() => {
      renderer = create(<CreatorPoppedOutNotice runtimeTabId="creator-tab" />);
    });
    const root = renderer!.root;
    expect(root.findByType("p").children).toEqual(["Creatorは別ウィンドウで開いています"]);
    const button = root.findByType("button");
    expect(button.children).toEqual(["Creatorウィンドウを表示"]);

    await act(() => button.props.onClick());
    expect(mocks.popOutCreator).toHaveBeenCalledExactlyOnceWith("creator-tab");
    expect(mocks.returnCreator).not.toHaveBeenCalled();
  });
});

describe("CreatorPopoutButton", () => {
  const render = (poppedOut: boolean, disabledReason: string | null = null) =>
    act(() => {
      const element = (
        <CreatorPopoutButton
          runtimeTabId="creator-tab"
          poppedOut={poppedOut}
          disabledReason={disabledReason}
        />
      );
      if (renderer) renderer.update(element);
      else renderer = create(element);
    });
  const button = () => renderer!.root.findByType("button");

  it("opens a separate window and then offers to focus it without returning to the panel", async () => {
    await render(false);
    expect(button().children).toContain("別ウィンドウ");
    await act(() => button().props.onClick());
    expect(mocks.popOutCreator).toHaveBeenCalledExactlyOnceWith("creator-tab");

    await render(true);
    expect(button().children).toContain("ウィンドウを表示");
    await act(() => button().props.onClick());
    expect(mocks.popOutCreator.mock.calls).toEqual([["creator-tab"], ["creator-tab"]]);
    expect(mocks.returnCreator).not.toHaveBeenCalled();
  });

  it("does nothing while disabled, and stays hoverable to say why", async () => {
    await render(false, "録画中は使えません");
    expect(button().props["aria-disabled"]).toBe("true");
    await act(() => button().props.onClick());
    expect(mocks.popOutCreator).not.toHaveBeenCalled();
  });
});
