import type { BotProfile } from "@t3tools/contracts";

type ProfileText = Pick<BotProfile, "soul" | "memory" | "revision">;

export interface ProfileDraft {
  readonly base: ProfileText;
  readonly soul: string;
  readonly memory: string;
}

// Keep only the fields the user actually edited. A role-only edit must never revert
// the Bot's new memory when the user resolves a revision conflict.
export function rebaseProfileDraft(draft: ProfileDraft, latest: ProfileText): ProfileDraft {
  return {
    base: latest,
    soul: draft.soul === draft.base.soul ? latest.soul : draft.soul,
    memory: draft.memory === draft.base.memory ? latest.memory : draft.memory,
  };
}
