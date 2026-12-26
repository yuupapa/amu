// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { setStopMotion, watchThemeMotion } from "../../themeMotion";
import { SidebarProviderUpdatePill } from "./SidebarProviderUpdatePill";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("../../state/server", () => ({ primaryServerProvidersAtom: {} }));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => providers }));

const checkedAt = "2026-12-26T12:00:00.000Z";
function provider(status: "failed" | "succeeded") {
  return {
    driver: "codex",
    checkedAt,
    updateState: { status, finishedAt: checkedAt },
  };
}

let providers: ReturnType<typeof provider>[];
let container: HTMLDivElement;
let root: Root;
let os: EventTarget & { matches: boolean };
let stopWatching: () => void;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  os = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", () => os);
  stopWatching = watchThemeMotion(() => {});
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => root.unmount());
  os.matches = false;
  setStopMotion(false);
  stopWatching();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function show(status: "failed" | "succeeded") {
  providers = [provider(status)];
  await act(() => root.render(<SidebarProviderUpdatePill />));
}

async function dismiss() {
  const button = container.querySelector<HTMLButtonElement>(
    '[aria-label="Dismiss provider update notice"]',
  );
  if (!button) throw new Error("Missing dismiss button");
  await act(() => button.click());
}

it.each(["app", "OS"])("dismisses immediately with motion disabled by the %s", async (source) => {
  if (source === "app") setStopMotion(true);
  else os.matches = true;
  await show("failed");
  await dismiss();
  expect(container.childElementCount).toBe(0);
  await show("succeeded");
  expect(container.textContent).toContain("updated");
});

it.each(["app", "OS"])(
  "shows the pending notice if the %s stops motion during exit",
  async (source) => {
    await show("failed");
    await show("succeeded");
    expect(container.textContent).toContain("failed");
    await act(() => {
      if (source === "app") setStopMotion(true);
      else {
        os.matches = true;
        os.dispatchEvent(new Event("change"));
      }
    });
    expect(container.textContent).toContain("updated");
  },
);

it("removes a timed notice without a transition when motion is stopped", async () => {
  vi.useFakeTimers();
  setStopMotion(true);
  await show("succeeded");
  expect(container.textContent).toContain("updated");
  await act(() => {
    vi.advanceTimersByTime(3_000);
  });
  expect(container.childElementCount).toBe(0);
});

it("still waits for the pill's own transition with motion enabled", async () => {
  await show("failed");
  await dismiss();
  await act(() => {
    container.querySelector("button")?.dispatchEvent(new Event("transitionend", { bubbles: true }));
  });
  expect(container.textContent).toContain("failed");
  await act(() => {
    container.firstElementChild?.dispatchEvent(new Event("transitionend", { bubbles: true }));
  });
  expect(container.childElementCount).toBe(0);
});
