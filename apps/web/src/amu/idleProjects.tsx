import { useState, type ReactNode } from "react";

import { CollapsibleSectionHeader } from "../components/ui/collapsible-section-header";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";

/**
 * Amu: projects with no chat left in the list move into a folded section
 * (docs/user/thread-sidebar.md). Nothing is stored or deleted: a project comes
 * back by itself with its next chat, or when one is taken out of the archive.
 */

/** A project added recently stays in the list while it waits for its first chat. */
export const NEW_PROJECT_DAYS = 21;

type ThreadLike = { readonly environmentId: string; readonly archivedAt: unknown };
type ProjectLike = Pick<SidebarProjectSnapshot, "projectKey"> & {
  readonly memberProjects: ReadonlyArray<{
    readonly environmentId: string;
    readonly createdAt: string;
  }>;
};

export function splitIdleProjects<P extends ProjectLike>(input: {
  readonly projects: readonly P[];
  readonly listedThreadsByProjectKey: ReadonlyMap<string, readonly ThreadLike[]>;
  /** Environments whose chats have arrived; before that, "no chats" means nothing. */
  readonly loadedEnvironmentIds: ReadonlySet<string>;
  readonly now: number;
}): { readonly active: readonly P[]; readonly idle: readonly P[] } {
  const newest = input.now - NEW_PROJECT_DAYS * 86_400_000;
  const active: P[] = [];
  const idle: P[] = [];
  for (const project of input.projects) {
    const hasChat = input.listedThreadsByProjectKey
      .get(project.projectKey)
      ?.some((thread) => thread.archivedAt === null);
    const settled = project.memberProjects.every(
      (member) =>
        input.loadedEnvironmentIds.has(member.environmentId) &&
        Date.parse(member.createdAt) < newest,
    );
    (hasChat || !settled ? active : idle).push(project);
  }
  return { active, idle };
}

export function IdleProjectsSection(props: { count: number; children: ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  if (props.count === 0) return null;
  return (
    <div className="mt-2" data-testid="amu-idle-projects">
      <CollapsibleSectionHeader
        expanded={expanded}
        onClick={() => setExpanded((current) => !current)}
        accessory={<span>{props.count}</span>}
      >
        使っていないプロジェクト
      </CollapsibleSectionHeader>
      {expanded ? props.children : null}
    </div>
  );
}
