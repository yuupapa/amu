import { describe, expect, it } from "vite-plus/test";

import { createSuggestionGuard, lookAroundChange } from "./botLookAround";

describe("Bot look-around", () => {
  const initial = {
    wasEnabled: false,
    enabled: false,
    driver: "codex",
    changedModel: false,
    folderStatus: "ok",
    canEdit: true,
  } as const;

  it("leaves the default off and starts only for Codex and Claude", () => {
    expect(lookAroundChange(initial)).toBe("unchanged");
    for (const driver of ["codex", "claudeAgent"]) {
      expect(lookAroundChange({ ...initial, driver, enabled: true })).toBe("enable");
    }
    for (const driver of ["cursor", "codex_work", undefined]) {
      expect(lookAroundChange({ ...initial, driver, enabled: true })).toBe("unsupported");
    }
  });

  it("requires permission and a working folder to start, but allows stopping a broken Bot", () => {
    expect(lookAroundChange({ ...initial, enabled: true, canEdit: false })).toBe("forbidden");
    expect(lookAroundChange({ ...initial, enabled: true, folderStatus: "missing" })).toBe(
      "missing",
    );
    const broken = {
      ...initial,
      wasEnabled: true,
      folderStatus: "missing",
      driver: undefined,
    } as const;
    expect(lookAroundChange(broken)).toBe("disable");
    expect(lookAroundChange({ ...broken, canEdit: false })).toBe("forbidden");
  });

  it("blocks changing to an unsupported model while enabled without blocking unrelated edits", () => {
    const running = { ...initial, wasEnabled: true, enabled: true, driver: "cursor" };
    expect(lookAroundChange(running)).toBe("unchanged");
    expect(lookAroundChange({ ...running, changedModel: true })).toBe("unsupported");
    expect(lookAroundChange({ ...running, changedModel: true, enabled: false })).toBe("disable");
  });
});

describe("Bot suggestions", () => {
  it("ignores repeated clicks and dismissal during and after a successful request", async () => {
    const submit = createSuggestionGuard();
    const actions: string[] = [];
    const act = (name: string) =>
      submit(async () => {
        actions.push(name);
        return true;
      });
    await Promise.all([act("accept"), act("accept"), act("dismiss")]);
    await act("accept");
    expect(actions).toEqual(["accept"]);
  });

  it("allows retrying after a failed request", async () => {
    const submit = createSuggestionGuard();
    let attempts = 0;
    const act = () => submit(async () => ++attempts > 1);
    await act();
    await act();
    await act();
    expect(attempts).toBe(2);
  });
});
