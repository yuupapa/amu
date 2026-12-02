// Portions adapted from Orca (https://github.com/stablyai/orca),
// src/main/runtime/orchestration/workers/launch/worker-dispatch-preamble.ts.
// Copyright (c) 2026 Lovecast Inc. MIT License; see ./ORCA-LICENSE.

import type { OrchestrationV2WorkerWorkspace, ThreadId } from "@t3tools/contracts";

export interface WorkerPreambleInput {
  readonly coordinatorThreadId: ThreadId;
  readonly role: string | undefined;
  readonly workspace: OrchestrationV2WorkerWorkspace | null;
  readonly task: string;
  /** Settings → Orchestration → workers may start workers. */
  readonly mayStartWorkers?: boolean;
}

/**
 * The brief a worker_start child receives before its task. The worker cannot
 * see the coordinator's conversation, so this is the whole contract: where it
 * works, how to report, and that it must stop once it reports.
 */
export function buildWorkerPreamble(input: WorkerPreambleInput): string {
  const workspaceLines =
    input.workspace === null
      ? [
          "You share the coordinator's checkout. Do not modify files unless the task explicitly asks.",
        ]
      : [
          `Your workspace is a dedicated git worktree: ${input.workspace.worktreePath}`,
          `It is on its own branch ${input.workspace.branch}, created from the coordinator's committed HEAD${
            input.workspace.baseCommit === null ? "" : ` (${input.workspace.baseCommit})`
          }.`,
          ...(input.workspace.sourceHadUncommittedChanges
            ? [
                "The coordinator's checkout had uncommitted changes; they are NOT in your worktree. Ask with agent_ask if the task depends on them.",
              ]
            : []),
          "Work and commit only inside this worktree. Never write to the coordinator's checkout or another worker's worktree, and never merge or push to the base branch.",
        ];
  const roleLine =
    input.role === undefined || input.role === "general"
      ? []
      : [`Act as the ${input.role} worker for this task.`];
  return [
    "You are a worker started by a coordinator agent inside Amu.",
    `Your coordinator's thread is ${input.coordinatorThreadId}. It cannot see this conversation.`,
    ...roleLine,
    ...workspaceLines,
    "",
    input.mayStartWorkers === true
      ? "Do this task. You may split it with worker_start only when parts are truly independent; you then coordinate them and report once for all of it."
      : "Do only this task, yourself. Do not start subagents or other workers.",
    "Do not use a local question prompt such as AskUserQuestion; nobody is watching this conversation.",
    "",
    "=== QUESTIONS AND NOTES ===",
    "If you are blocked on a decision only the coordinator can make, call agent_ask with one specific question; it waits for the answer in the same call.",
    "If agent_ask returns status waiting, stop working; the answer arrives later as a mailbox notification, and you then read it with mailbox_check.",
    "Use agent_send only for a short note the coordinator must see before your report. Do not narrate progress.",
    "When a mailbox notification arrives, call mailbox_check once and act on what it holds. Never poll the mailbox.",
    "",
    "=== REPORTING ===",
    "Finish by calling the worker_done tool exactly once:",
    "- outcome: succeeded when you finished the task, even if the results are bad; failed only when you could not finish it.",
    "- summary: three sentences: what you did, what you found, what is left.",
    "- filesModified, commits, reportPath when they apply.",
    "If worker_done is unavailable, end your final message with the same three sentences instead.",
    "",
    "=== AFTER worker_done ===",
    "worker_done ends this task. Stop: do not start other work, do not poll, and do not wait in a loop.",
    "More work, if any, arrives later as a new message in this conversation.",
    "",
    "=== TASK ===",
    input.task,
  ].join("\n");
}
