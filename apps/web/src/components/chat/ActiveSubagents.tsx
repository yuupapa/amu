import { memo, useMemo } from "react";
import type { OrchestrationV2Subagent, ThreadId } from "@t3tools/contracts";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import { activeSubagents } from "./activeSubagentList";

function label(agent: OrchestrationV2Subagent) {
  return (
    formatSubagentDisplayTitle(agent.title?.trim() || agent.prompt.slice(0, 90)) ||
    agent.model ||
    "サブエージェント"
  );
}

export const ActiveSubagents = memo(function ActiveSubagents({
  agents,
  onOpen,
}: {
  agents: readonly OrchestrationV2Subagent[];
  onOpen: (id: ThreadId, intent: "primary") => void;
}) {
  const active = useMemo(() => activeSubagents(agents), [agents]);
  if (!active.length) return null;
  const running = active.filter((agent) => agent.status === "running");
  const waiting = active.filter((agent) => agent.status === "waiting");
  const pending = active.length - running.length - waiting.length;
  const first = waiting[0] ?? running[0] ?? active[0]!;
  return (
    <details className="mx-2 mb-1 rounded-xl border border-border bg-background text-xs">
      <summary className="cursor-pointer px-3 py-2">
        <span className="font-medium">サブエージェント</span>
        {waiting.length > 0 && (
          <strong className="ms-2 whitespace-nowrap">応答待ち {waiting.length}</strong>
        )}
        {running.length > 0 && (
          <span className="ms-2 whitespace-nowrap">実行中 {running.length}</span>
        )}
        {pending > 0 && <span className="ms-2 whitespace-nowrap">開始待ち {pending}</span>}
        <span className="block truncate text-muted-foreground">{label(first)}</span>
      </summary>
      <ul className="max-h-40 overflow-y-auto border-t border-border">
        {active.map((agent) => {
          const child = agent.childThreadId;
          return (
            <li key={agent.id} className="flex min-w-0 items-center gap-2 px-3 py-1.5">
              <span
                className={
                  agent.status === "running"
                    ? "font-medium text-foreground"
                    : agent.status === "waiting"
                      ? "font-semibold"
                      : "text-muted-foreground"
                }
              >
                {agent.status === "running"
                  ? "実行中"
                  : agent.status === "pending"
                    ? "開始待ち"
                    : "応答待ち"}
              </span>
              {child ? (
                <button
                  type="button"
                  className="min-w-0 flex-1 wrap-anywhere text-left enabled:cursor-pointer enabled:hover:underline"
                  onClick={() => onOpen(child, "primary")}
                >
                  {label(agent)}
                </button>
              ) : (
                <span className="min-w-0 flex-1 wrap-anywhere">
                  {label(agent)}（個別スレッドなし）
                </span>
              )}
              <span className="max-w-1/3 truncate text-muted-foreground">{agent.model ?? ""}</span>
            </li>
          );
        })}
      </ul>
    </details>
  );
});
