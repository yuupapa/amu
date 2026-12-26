import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, ProjectId, ProviderInstanceId, type Bot } from "@t3tools/contracts";
import { botSidebarRows, excludeBotProjects, supportsBots } from "./bots.ts";

const env = EnvironmentId.make("one");
const other = EnvironmentId.make("two");
const bot: Bot = {
  id: ProjectId.make("p"),
  name: "調査",
  homeThreadId: null,
  workspaceRoot: "/tmp/a",
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "m" },
  runtimeMode: "approval-required",
  folderStatus: "ok",
  lookAround: { enabled: false, taskId: null },
  createdAt: "2026-12-26T00:00:00Z",
};
const projects = [
  { environmentId: env, id: bot.id },
  { environmentId: other, id: bot.id },
];
describe("Bots sidebar", () => {
  it("never subscribes for servers without the capability", () => {
    expect(supportsBots(undefined)).toBe(false);
    expect(supportsBots({})).toBe(false);
    expect(supportsBots({ bots: true })).toBe(true);
  });
  it("only excludes matching projects in the same environment and restores them after detach", () => {
    expect(excludeBotProjects(projects, [{ environmentId: env, bots: [bot] }])).toEqual([
      projects[1],
    ]);
    expect(excludeBotProjects(projects, [{ environmentId: env, bots: [] }])).toEqual(projects);
  });
  it("prioritizes a decision over work and ignores other projects", () => {
    const busy = {
      projectId: bot.id,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      working: true,
    };
    expect(botSidebarRows([bot], [busy, { ...busy, hasPendingUserInput: true }])[0]?.status).toBe(
      "needsYou",
    );
    expect(botSidebarRows([bot], [busy])[0]?.status).toBe("working");
    expect(botSidebarRows([bot], [{ ...busy, hasPendingApprovals: true }, busy])[0]?.status).toBe(
      "needsYou",
    );
    expect(botSidebarRows([bot], [{ ...busy, working: false, failed: true }])[0]?.status).toBe(
      "failed",
    );
    expect(botSidebarRows([bot], [{ ...busy, projectId: ProjectId.make("q") }])[0]?.status).toBe(
      "idle",
    );
  });
});
