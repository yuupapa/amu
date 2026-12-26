import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import {
  ProjectId,
  ScheduledTaskId,
  ThreadId,
  type OrchestrationV2RunStatus,
} from "@t3tools/contracts";
import { deriveBotBoard } from "./botBoard.ts";

const now = Date.parse("2026-12-26T08:00:00Z");
const day = 86400000;
const bot = { id: ProjectId.make("ours"), lookAround: { taskId: ScheduledTaskId.make("look") } };
const other = ProjectId.make("other");
const thread = (name: string, status: OrchestrationV2RunStatus, age = 0, parent?: string) => ({
  id: ThreadId.make(name),
  projectId: parent ? other : bot.id,
  title: name,
  lineage: { parentThreadId: parent ? ThreadId.make(parent) : null },
  archivedAt: null,
  deletedAt: null,
  latestRun: { status, completedAt: DateTime.formatIso(DateTime.makeUnsafe(now - age)) },
  hasPendingUserInput: false,
  hasPendingApprovals: false,
  runtime: { status },
  updatedAt: DateTime.formatIso(DateTime.makeUnsafe(now - age)),
});
const base = { bot, now, routingDecisions: [], scheduledTasks: [] };
describe("Bot work", () => {
  it("prioritizes approvals, questions and pending choices over work with no duplicate entries", () => {
    const a = { ...thread("A", "running"), hasPendingApprovals: true };
    const b = { ...thread("B", "waiting"), hasPendingUserInput: true };
    const c = thread("C", "completed");
    const board = deriveBotBoard({
      ...base,
      threads: [a, b, c, a, thread("D", "running")],
      routingDecisions: [{ threadId: c.id, status: "pending" }],
    });
    expect(board.needsYou.map((row) => row.id).sort()).toEqual(["A", "B", "C"]);
    expect(board.working.map((row) => row.id)).toEqual(["D"]);
    expect(board.done).toEqual([]);
  });
  it("includes descendants across projects, flags failures and stops, and skips unrelated work", () => {
    const board = deriveBotBoard({
      ...base,
      threads: [
        thread("grandchild", "waiting", 0, "child"),
        thread("child", "failed", 0, "root"),
        thread("root", "running"),
        thread("cancel", "cancelled"),
        thread("interrupt", "interrupted"),
        thread("unrelated", "running", 0, "elsewhere"),
        { ...thread("gone", "failed"), deletedAt: "yesterday" },
      ],
    });
    expect(board.needsYou.map((row) => row.id).sort()).toEqual(["cancel", "child", "interrupt"]);
    expect(board.working.map((row) => row.id).sort()).toEqual(["grandchild", "root"]);
    expect(board.done).toHaveLength(0);
  });
  it("uses completion time, includes exactly seven days and keeps the latest twenty", () => {
    const entries = [
      thread("edge", "completed", 7 * day),
      {
        ...thread("old", "completed", 7 * day + 1),
        updatedAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
      },
    ];
    expect(deriveBotBoard({ ...base, threads: entries }).done.map((row) => row.id)).toEqual([
      "edge",
    ]);
    const recent = Array.from({ length: 21 }, (_, i) =>
      thread("result" + i, "completed", i * 1000),
    );
    expect(
      deriveBotBoard({ ...base, threads: [...entries, ...recent.toReversed()] }).done.map(
        (row) => row.id,
      ),
    ).toEqual(recent.slice(0, 20).map((row) => row.id));
  });
  it("only lists the Bot's own regular schedules", () => {
    const own = { projectId: bot.id, id: ScheduledTaskId.make("normal") };
    expect(
      deriveBotBoard({
        ...base,
        threads: [],
        scheduledTasks: [own, { ...own, projectId: other }, { ...own, id: bot.lookAround.taskId }],
      }).schedules,
    ).toEqual([own]);
  });
});
