import type { OrchestrationV2Subagent } from "@t3tools/contracts";
import {
  isActiveSubagentStatus,
  type RuntimeSubagentStatus,
} from "@t3tools/client-runtime/state/subagentRuntime";

type SubagentState = Pick<OrchestrationV2Subagent, "status" | "startHold">;

export function activeSubagents<T extends { status: RuntimeSubagentStatus }>(agents: readonly T[]) {
  return agents.filter((agent) => isActiveSubagentStatus(agent.status));
}

/** An accepted task whose start is held is live to its coordinator, but is not running yet. */
export function subagentPhase(agent: SubagentState): "running" | "waiting" | "pending" {
  if (agent.status === "waiting") return "waiting";
  return agent.status === "running" && agent.startHold === undefined ? "running" : "pending";
}

export function subagentStatusLabel(agent: SubagentState): string {
  const phase = subagentPhase(agent);
  if (phase === "running") return "実行中";
  if (phase === "waiting") return "応答待ち";
  if (agent.startHold?.reason === "memory") return "メモリの空き待ち";
  return agent.startHold?.reason === "limit" ? "順番待ち" : "開始待ち";
}
