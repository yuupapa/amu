import { ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { botScheduleDefaults } from "./botScheduleDefaults";

it("binds a new schedule to the current home and keeps the Bot's limits and model options", () => {
  const bot = {
    id: ProjectId.make("bot"),
    runtimeMode: "approval-required" as const,
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
      options: [{ id: "effort", value: "high" }],
    },
  };
  const home = ThreadId.make("restored-home");
  expect(botScheduleDefaults(bot, home)).toMatchObject({
    projectId: bot.id,
    threadId: home,
    workspaceMode: "root",
    runtimeMode: "approval-required",
    modelKey: "codex:gpt-5.4",
    baseModelSelection: bot.modelSelection,
  });
});
