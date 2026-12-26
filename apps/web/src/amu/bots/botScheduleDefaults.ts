import type { Bot, ThreadId } from "@t3tools/contracts";

export function botScheduleDefaults(
  bot: Pick<Bot, "id" | "modelSelection" | "runtimeMode">,
  homeThreadId: ThreadId,
) {
  return {
    projectId: bot.id,
    threadId: homeThreadId,
    workspaceMode: "root" as const,
    runtimeMode: bot.runtimeMode,
    modelKey: `${bot.modelSelection.instanceId}:${bot.modelSelection.model}`,
    baseModelSelection: bot.modelSelection,
  };
}
