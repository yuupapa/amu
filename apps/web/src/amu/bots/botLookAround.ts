import type { Bot } from "@t3tools/contracts";

export function lookAroundChange({
  wasEnabled,
  enabled,
  driver,
  changedModel,
  folderStatus,
  canEdit,
}: {
  wasEnabled: boolean;
  enabled: boolean;
  driver: string | undefined;
  changedModel: boolean;
  folderStatus: Bot["folderStatus"];
  canEdit: boolean;
}) {
  if (wasEnabled !== enabled && !canEdit) return "forbidden";
  if (enabled && (!wasEnabled || changedModel) && driver !== "codex" && driver !== "claudeAgent")
    return "unsupported";
  if (wasEnabled === enabled) return "unchanged";
  if (!enabled) return "disable";
  return folderStatus === "ok" ? "enable" : "missing";
}

// Both buttons share a lock until the refreshed list removes the suggestion.
export function createSuggestionGuard() {
  let locked = false;
  return async (action: () => Promise<boolean>) => {
    if (locked) return;
    locked = true;
    let succeeded = false;
    try {
      succeeded = await action();
    } finally {
      locked = succeeded;
    }
  };
}
