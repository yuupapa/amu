// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { resolveThreadSidebarMaximumWidth, THREAD_SIDEBAR_MIN_WIDTH } from "../threadSidebarWidth";
import { Sidebar, SidebarProvider, SidebarRail } from "./sidebar";

it("keeps the resize target clear of adjacent controls and cancels a drag at fixed width", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const compactOrTouch = Object.assign(new EventTarget(), { matches: true });
  const mobile = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", (query: string) =>
    query.includes("coarse") ? compactOrTouch : mobile,
  );
  const container = document.createElement("div");
  const root = createRoot(container);
  const onResize = vi.fn();
  const render = (width: number) =>
    act(async () => {
      root.render(
        <SidebarProvider>
          <Sidebar
            resizable={{
              minWidth: THREAD_SIDEBAR_MIN_WIDTH,
              maxWidth: resolveThreadSidebarMaximumWidth(width),
              onResize,
            }}
          >
            <SidebarRail />
          </Sidebar>
        </SidebarProvider>,
      );
    });
  const handle = () => container.querySelector<HTMLButtonElement>("[data-slot=sidebar-rail]");
  try {
    await render(768);
    expect(handle()).toBeNull();

    await render(960);
    const rail = handle()!;
    const inner = container.querySelector<HTMLElement>("[data-slot=sidebar-inner]")!;
    expect(rail.style.width).toBe("24px");
    expect(inner.style.paddingRight).toBe("8px");

    await render(1280);
    // A touch-capable laptop retains the wider target even at desktop widths.
    expect(handle()?.style.width).toBe("24px");
    await act(async () => {
      compactOrTouch.matches = false;
      compactOrTouch.dispatchEvent(new Event("change"));
    });
    expect(inner.style.paddingRight).toBe("");
    expect(handle()?.style.width).toBe("");

    rail.setPointerCapture = vi.fn();
    rail.hasPointerCapture = () => false;
    const drag = (type: string, x: number) => {
      rail.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x }));
    };
    drag("pointerdown", 208);
    drag("pointerup", 240);
    expect(onResize).toHaveBeenCalledWith(THREAD_SIDEBAR_MIN_WIDTH + 32);
    drag("pointerdown", 240);
    expect(document.body.style.cursor).toBe("col-resize");
    await render(768);
    expect(handle()).toBeNull();
    expect(document.body.style.cursor).toBe("");
    expect(onResize).toHaveBeenCalledTimes(1);
  } finally {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
