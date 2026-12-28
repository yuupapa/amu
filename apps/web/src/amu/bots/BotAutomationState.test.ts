import { MessageId, ProjectId, ScheduledTaskId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { automationForBot, launchSummary, scheduledRunResult } from "./BotAutomationState";

const projectId = ProjectId.make("owner");
const threadId = ThreadId.make("home");
const lastRunAt = "2026-12-28T00:10:00.000Z";
const task = {
  id: ScheduledTaskId.make("weekly"),
  projectId,
  threadId,
  enabled: true,
  schedule: { type: "fixed_time", weekdays: [1], timeOfDay: "09:10" },
  nextRunAt: "2027-01-04T00:10:00.000Z",
  lastRunAt,
  lastRunStatus: "succeeded",
} as const;
const patrol = { ...task, id: ScheduledTaskId.make("amu-look-around:1"), enabled: false };
const run = {
  threadId,
  userMessageId: MessageId.make(
    "scheduled-task-message:weekly:" + Date.parse(lastRunAt) + ":scheduled",
  ),
  status: "completed",
} as const;

describe("Bot automation", () => {
  it("separates the bound patrol from weekly tasks and never exposes another Bot's work", () => {
    const items = [
      task,
      patrol,
      { ...patrol, id: ScheduledTaskId.make("amu-look-around:old") },
      { ...task, projectId: ProjectId.make("elsewhere") },
    ];
    const bot = { id: projectId, lookAround: { enabled: true, taskId: patrol.id } };
    expect(automationForBot(bot, items)).toEqual({ schedules: [task], patrol });
    expect(
      automationForBot({ ...bot, lookAround: { enabled: false, taskId: null } }, items),
    ).toEqual({ schedules: [task], patrol: undefined });
  });

  it("keeps the previous launch when the next one is paused and never claims work completion", () => {
    expect(launchSummary(task)).toMatchObject({
      launch: "起動済み",
      next: task.nextRunAt,
      inspect: true,
    });
    expect(launchSummary({ ...task, enabled: false })).toMatchObject({
      launch: "起動済み",
      next: "一時停止中",
      inspect: true,
    });
    expect(launchSummary({ ...task, lastRunAt: null, lastRunStatus: "never" })).toMatchObject({
      launch: "未実行",
      inspect: false,
    });
    expect(launchSummary({ ...task, lastRunStatus: "failed" })).toMatchObject({
      launch: "起動失敗",
      inspect: false,
    });
    expect(launchSummary({ ...task, lastRunStatus: "running" })).toMatchObject({
      launch: "起動を確認中",
      inspect: false,
    });
    expect(
      launchSummary({ ...task, schedule: { type: "webhook", signature: null } }),
    ).toMatchObject({
      next: "Webhook の受信時",
      result: "不明",
      inspect: false,
    });
    expect(launchSummary({ ...task, threadId: null })).toMatchObject({
      result: "不明",
      inspect: false,
    });
  });

  it("ignores unrelated later work and reports only the exact scheduled or manual invocation", () => {
    const later = { ...run, userMessageId: MessageId.make("later") };
    expect(scheduledRunResult(task, [{ ...run, status: "failed" }, later])).toBe("実行に失敗");
    expect(scheduledRunResult(task, [run])).toBe(
      "AIの実行は終了。成果はチャットで確認してください。",
    );
    const manual = {
      ...run,
      userMessageId: MessageId.make(run.userMessageId.replace(":scheduled", ":manual")),
    };
    expect(scheduledRunResult(task, [{ ...manual, status: "running" }])).toBe("作業中");
    expect(scheduledRunResult(task, [{ ...manual, status: "queued", queueHeld: true }])).toBe(
      "再開待ち",
    );
    expect(scheduledRunResult(task, [run, manual])).toBe("不明");
  });

  it("never associates stale, missing, or cross-thread runs with a schedule", () => {
    expect(scheduledRunResult(task, [])).toBe("不明");
    expect(scheduledRunResult(task, [{ ...run, threadId: ThreadId.make("other") }])).toBe("不明");
    expect(scheduledRunResult({ ...task, lastRunAt: task.nextRunAt }, [run])).toBe("不明");
    expect(scheduledRunResult({ ...task, id: ScheduledTaskId.make("other") }, [run])).toBe("不明");
    expect(launchSummary({ ...task, nextRunAt: "bad", lastRunAt: "bad" })).toMatchObject({
      next: "不明",
      result: "不明",
      inspect: false,
    });
  });
});
