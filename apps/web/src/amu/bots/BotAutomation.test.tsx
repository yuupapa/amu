// @vitest-environment jsdom
import * as Option from "effect/Option";
import { act, type ReactNode, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import {
  type Bot,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import { BotAutomation } from "./BotAutomation";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const state = vi.hoisted(() => ({
  toggle: vi.fn(),
  run: vi.fn(),
  open: vi.fn(),
}));

// The real hooks notify subscribers even when BotAutomation's props stay the same.
const initialFlags = { operate: true, connected: true, enabled: true, synced: true };
let flags = initialFlags;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
function useFlag(key: keyof typeof flags) {
  return useSyncExternalStore(subscribe, () => flags[key]);
}
function updateFlags(changes: Partial<typeof flags>) {
  flags = { ...flags, ...changes };
  for (const listener of listeners) listener();
}

vi.mock("~/state/environments", () => ({
  useEnvironment: () => ({ connection: { phase: useFlag("connected") ? "connected" : "offline" } }),
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: useFlag }));
vi.mock("~/state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("~/state/server", () => {
  const command = { permissionAtom: () => "operate" };
  return {
    serverEnvironment: {
      scheduledTasksLive: () => ({}),
      setBotLookAround: command,
      updateBot: command,
      upsertScheduledTask: command,
      setScheduledTaskEnabled: { ...command, action: state.toggle },
      openBotHome: { ...command, action: state.open },
      runScheduledTaskNow: { ...command, action: state.run },
    },
  };
});
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (command: { action: unknown }) => command.action,
}));
vi.mock("~/state/query", () => ({
  useEnvironmentQuery: () => ({
    data: {
      tasks: [
        { ...weekly, enabled: useFlag("enabled") },
        { ...weekly, id: patrolId, title: "旧名称の見回り", enabled: false },
        { ...weekly, projectId: "unrelated", title: "別のBotの仕事" },
      ],
    },
    isSuccess: true,
    refresh: vi.fn(),
  }),
}));
vi.mock("~/state/threads", () => ({
  useEnvironmentThread: () => ({
    error: Option.none(),
    status: useFlag("synced") ? "live" : "cached",
    data: Option.some({
      thread: { id: weekly.threadId, projectId: bot.id },
      runs: [
        {
          ...weekly,
          userMessageId:
            "scheduled-task-message:weekly:" + Date.parse(weekly.lastRunAt) + ":scheduled",
          status: "failed",
        },
        { ...weekly, userMessageId: "other", status: "completed" },
      ],
    }),
  }),
}));
vi.mock("@tanstack/react-router", () => ({
  useBlocker: () => {},
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));
vi.mock("~/components/settings/ScheduledTasksSettings", () => ({}));
vi.mock("~/components/settings/SettingsScopeContext", () => ({}));
vi.mock("~/components/settings/scheduledTasksSettings.logic", () => ({}));
vi.mock("~/confirmDialog", () => ({}));

const environmentId = EnvironmentId.make("mac");
const patrolId = ScheduledTaskId.make("amu-look-around:1");
const bot: Bot = {
  id: ProjectId.make("bot"),
  name: "整理Bot",
  workspaceRoot: "/bot",
  homeThreadId: ThreadId.make("home"),
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
  runtimeMode: "approval-required",
  folderStatus: "ok",
  lookAround: { enabled: true, taskId: patrolId },
  createdAt: "2026-12-01T00:00:00Z",
};
const weekly = {
  id: ScheduledTaskId.make("weekly"),
  projectId: bot.id,
  threadId: bot.homeThreadId,
  title: "週1回の整理",
  schedule: { type: "fixed_time", weekdays: [1], timeOfDay: "09:10" },
  lastRunStatus: "succeeded",
  lastRunAt: "2026-12-28T00:10:00Z",
  nextRunAt: "2027-01-04T00:10:00Z",
};
beforeEach(() => {
  vi.clearAllMocks();
  flags = initialFlags;
  state.toggle.mockImplementation(({ input }) => {
    updateFlags({ enabled: input.enabled });
    return { _tag: "Success" };
  });
});

it("checks the matched run on demand and keeps the patrol enabled across pause and resume", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const action = (name: string) =>
    Array.from(host.querySelectorAll("button")).find((b) => b.textContent === name)!;
  try {
    act(() => root.render(<BotAutomation environmentId={environmentId} bot={bot} />));
    expect(host.textContent).toContain("起動済み");
    expect(host.textContent).not.toMatch(/別のBot|旧名称|実行に失敗|完了/);
    act(() => updateFlags({ synced: false }));
    act(() => action("結果を確認").click());
    expect(host.textContent).toContain("結果を確認中");
    act(() => updateFlags({ synced: true }));
    expect(host.textContent).toContain("実行に失敗");
    expect(state.toggle).not.toHaveBeenCalled();
    await act(async () => action("一時停止").click());
    expect(host.textContent).toContain("一時停止中");
    expect(host.textContent).toContain("見回り　オン");
    await act(async () => action("再開").click());
    expect(state.toggle.mock.calls.map(([args]) => args.input)).toEqual([
      { id: "weekly", enabled: false },
      { id: "weekly", enabled: true },
    ]);
    expect(host.textContent).not.toContain("一時停止中");
    expect(state.run).not.toHaveBeenCalled();
    expect(state.open).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
  }
});

it("does not offer mutations while read-only or disconnected", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  updateFlags({ operate: false });
  try {
    act(() => root.render(<BotAutomation environmentId={environmentId} bot={bot} />));
    expect(host.textContent).toContain("操作権限");
    expect(host.querySelectorAll("button:enabled")).toHaveLength(1);
    expect(host.querySelector("button:enabled")?.textContent).toBe("結果を確認");
    act(() => updateFlags({ operate: true }));
    expect(host.querySelector('button[aria-label="週1回の整理を一時停止"]:enabled')).not.toBeNull();
    act(() => updateFlags({ connected: false }));
    expect(host.textContent).toContain("再接続");
    expect(host.querySelectorAll("button:enabled")).toHaveLength(0);
  } finally {
    act(() => root.unmount());
  }
});
