import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { BotError } from "@t3tools/contracts";
import type {
  Bot,
  EnvironmentId,
  ModelCapabilities,
  ModelSelection,
  ProjectId,
  ProviderInstanceId,
  ServerProvider,
} from "@t3tools/contracts";
import {
  createModelSelection,
  formatModelSlugName,
  resolveSelectableModel,
} from "@t3tools/shared/model";
import { getDisplayModelName } from "../../components/chat/providerIconUtils";
import * as Schema from "effect/Schema";

export const isBotError = Schema.is(BotError);

export function botErrorMessage(cause: unknown, fallback: string) {
  return isBotError(cause) ? cause.message : fallback;
}

export function chooseBotModel(
  current: ModelSelection,
  instanceId: ProviderInstanceId,
  model: string,
  capabilities: ModelCapabilities,
  drafts?: Map<string, ModelSelection>,
) {
  if (current.instanceId === instanceId && current.model === model) return current;
  drafts?.set(JSON.stringify([current.instanceId, current.model]), current);
  const saved = drafts?.get(JSON.stringify([instanceId, model]));
  if (saved) return saved;
  const options = current.options?.filter(({ id, value }) => {
    const descriptor = capabilities.optionDescriptors?.find((item) => item.id === id);
    return descriptor?.type === "boolean"
      ? typeof value === "boolean"
      : descriptor?.options.some((option) => option.id === value);
  });
  return createModelSelection(instanceId, model, options);
}

export function botModelName(
  model: string,
  provider: Pick<ServerProvider, "driver" | "models"> | undefined,
) {
  if (provider) {
    const slug = resolveSelectableModel(provider.driver, model, provider.models);
    const match = provider.models.find((item) => item.slug === slug);
    if (match && (match.name !== match.slug || match.isCustom)) return getDisplayModelName(match);
  }
  const formatted = formatModelSlugName(model);
  return formatted === model ? "モデル名を取得できません" : formatted;
}

export function botFolderHints(bots: readonly Pick<Bot, "id" | "name" | "workspaceRoot">[]) {
  const names = new Map<string, number>();
  const folders = new Map<string, number>();
  const folderName = (path: string) => path.split(/[/\\]/).at(-1) || path;
  for (const bot of bots) {
    names.set(bot.name, (names.get(bot.name) ?? 0) + 1);
    const folder = folderName(bot.workspaceRoot);
    folders.set(folder, (folders.get(folder) ?? 0) + 1);
  }
  const hints = new Map<ProjectId, string>();
  for (const bot of bots) {
    if (names.get(bot.name) === 1) continue;
    const folder = folderName(bot.workspaceRoot);
    hints.set(bot.id, folders.get(folder) === 1 ? folder : bot.workspaceRoot.replaceAll("\\", "/"));
  }
  return hints;
}

export function projectBotChats<
  T extends Pick<
    EnvironmentThreadShell,
    "id" | "environmentId" | "projectId" | "title" | "deletedAt" | "updatedAt"
  >,
>(
  threads: readonly T[],
  environmentId: EnvironmentId,
  projectId: ProjectId,
  query: string,
  archived: readonly T[] = [],
) {
  const term = query.trim().toLowerCase();
  const unique = new Map<string, T>();
  for (const group of [threads, archived]) {
    for (const thread of group) {
      if (
        thread.environmentId === environmentId &&
        thread.projectId === projectId &&
        !thread.deletedAt &&
        !unique.has(thread.id)
      )
        unique.set(thread.id, thread);
    }
  }
  return Array.from(unique.values())
    .filter((thread) => !term || thread.title.toLowerCase().includes(term))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}
