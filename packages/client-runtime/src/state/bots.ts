import type {
  Bot,
  EnvironmentId,
  ExecutionEnvironmentCapabilities,
  ProjectId,
} from "@t3tools/contracts";

export function supportsBots(
  capabilities: Pick<ExecutionEnvironmentCapabilities, "bots"> | undefined,
) {
  return capabilities?.bots === true;
}

export function excludeBotProjects<T extends { environmentId: EnvironmentId; id: ProjectId }>(
  projects: readonly T[],
  environments: readonly { environmentId: EnvironmentId; bots: readonly Bot[] }[],
) {
  if (!environments.some(({ bots }) => bots.length > 0)) return projects;
  const ids = new Map(
    environments.map(({ environmentId, bots }) => [
      environmentId,
      new Set(bots.map((bot) => bot.id)),
    ]),
  );
  return projects.filter((project) => !ids.get(project.environmentId)?.has(project.id));
}

type BotStatus = "idle" | "working" | "needsYou" | "failed";

/** The input belongs to one environment. Project IDs can repeat on another host. */
export function botSidebarRows(
  bots: readonly Bot[],
  threads: readonly {
    projectId: ProjectId;
    hasPendingApprovals: boolean;
    hasPendingUserInput: boolean;
    working: boolean;
    failed?: boolean;
  }[],
) {
  const status = new Map<ProjectId, BotStatus>();
  for (const thread of threads) {
    if (thread.hasPendingApprovals || thread.hasPendingUserInput) {
      status.set(thread.projectId, "needsYou");
    } else if (thread.working && status.get(thread.projectId) !== "needsYou") {
      status.set(thread.projectId, "working");
    } else if (thread.failed && !status.has(thread.projectId)) {
      status.set(thread.projectId, "failed");
    }
  }
  return bots.map((bot) => ({ bot, status: status.get(bot.id) ?? ("idle" as const) }));
}
