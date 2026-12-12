import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";

const COMPOSER_THREAD_RESULT_LIMIT = 5;

export interface ComposerThreadCandidate {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly title: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
  readonly latestUserMessageAt?: string | null | undefined;
  readonly lineage?:
    | {
        readonly sideChat?: boolean | undefined;
        readonly parentThreadId?: ThreadId | null | undefined;
      }
    | undefined;
}

export interface ComposerThreadItem {
  readonly id: string;
  readonly type: "thread";
  readonly thread: ScopedThreadRef;
  readonly label: string;
  readonly description: string;
}

/**
 * Threads the `@` picker offers next to file paths. The agent can only read threads on its
 * own server, so candidates stay within the composer's environment. A query is required:
 * bare `@` stays a file picker. Side chats stay out, like the sidebar, except the composer
 * thread's own side chats that have a message.
 */
export function matchComposerThreadItems(input: {
  shells: ReadonlyArray<ComposerThreadCandidate>;
  environmentId: EnvironmentId;
  excludeThreadId: ThreadId | null;
  query: string;
}): ComposerThreadItem[] {
  const query = input.query.trim().toLowerCase();
  if (query.length === 0) return [];
  // Closing an unused side chat deletes it, so only one with a message is offered.
  const isOwnSideChat = (shell: ComposerThreadCandidate) =>
    shell.lineage?.sideChat === true &&
    input.excludeThreadId !== null &&
    shell.lineage.parentThreadId === input.excludeThreadId &&
    (shell.latestUserMessageAt ?? null) !== null;
  return input.shells
    .filter(
      (shell) =>
        shell.environmentId === input.environmentId &&
        shell.id !== input.excludeThreadId &&
        shell.archivedAt === null &&
        (shell.lineage?.sideChat !== true || isOwnSideChat(shell)) &&
        shell.title.toLowerCase().includes(query),
    )
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, COMPOSER_THREAD_RESULT_LIMIT)
    .map((shell) => ({
      id: `thread:${shell.environmentId}:${shell.id}`,
      type: "thread",
      thread: { environmentId: shell.environmentId, threadId: shell.id },
      label: shell.title,
      description: isOwnSideChat(shell) ? "Side chat" : "Thread",
    }));
}
