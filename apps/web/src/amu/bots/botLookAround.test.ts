import { describe, expect, it } from "vite-plus/test";

import { createSuggestionGuard, lookAroundChange, lookAroundStatus } from "./botLookAround";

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

describe("Bot look-around progress", () => {
  const task = {
    enabled: true,
    lastRunStatus: "never",
    lastRunError: null,
    nextRunAt: "2026-12-28T00:00:00.000Z",
  } as const;
  it("offers a manual run with the next run time and disables it while awaiting the report", () => {
    expect(lookAroundStatus(task)).toMatchObject({
      canRun: true,
      nextRunAt: task.nextRunAt,
      status: "オン",
    });
    expect(lookAroundStatus({ ...task, lastRunStatus: "running" })).toMatchObject({
      canRun: false,
      status: "報告待ち",
    });
    expect(lookAroundStatus({ ...task, lastRunStatus: "succeeded" })).toMatchObject({
      canRun: true,
      status: "報告済み",
    });
    expect(lookAroundStatus({ ...task, enabled: false })).toMatchObject({
      canRun: false,
      nextRunAt: null,
    });
  });

  it("allows retrying failed runs and displays only the approved storage and connection explanations", () => {
    const failed = { ...task, lastRunStatus: "failed" } as const;
    for (const lastRunError of [
      "提案の保存を確認できませんでした。AI の接続と権限を確認して、もう一度実行してください。",
      "見回りが中断されました。もう一度実行してください。",
      "提案を保存できませんでした。空き容量と書き込み権限を確認して、もう一度実行してください。",
    ]) {
      expect(lookAroundStatus({ ...failed, lastRunError })).toMatchObject({
        error: lastRunError,
        canRun: true,
      });
    }
    const unexpected = "見回りが中断されました。もう一度実行してください。 provider runtime token";
    const state = lookAroundStatus({ ...failed, lastRunError: unexpected });
    expect(state.error).not.toContain("provider");
    expect(state.error).toContain("もう一度");
    expect(lookAroundStatus({ ...task, lastRunError: unexpected }).error).toBeNull();
  });
});
