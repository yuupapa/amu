import {
  isActiveSubagentStatus,
  type RuntimeSubagentStatus,
} from "@t3tools/client-runtime/state/subagentRuntime";

export function activeSubagents<T extends { status: RuntimeSubagentStatus }>(agents: readonly T[]) {
  return agents.filter((agent) => isActiveSubagentStatus(agent.status));
}
