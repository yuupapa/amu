import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { BotAppearance, type Bot } from "@t3tools/contracts";

export type MochiBot = Pick<Bot, "id" | "name" | "appearance">;
export type MochiState = "idle" | "working" | "needsYou" | "done";
const CELEBRATE_MS = 10 * 60_000;
/** The board keeps results for a week; the character celebrates only a fresh one. */
export function mochiState(
  board: Record<"working" | "needsYou", readonly unknown[]> & {
    readonly done: ReadonlyArray<Pick<EnvironmentThreadShell, "latestRun" | "updatedAt">>;
  },
  now: number,
): MochiState {
  const latest = board.done[0];
  return board.needsYou.length
    ? "needsYou"
    : board.working.length
      ? "working"
      : latest && now - Date.parse(latest.latestRun?.completedAt ?? latest.updatedAt) < CELEBRATE_MS
        ? "done"
        : "idle";
}

export function automaticAppearance({ id, name }: MochiBot): BotAppearance {
  let hash = 2166136261;
  for (const char of id) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  const { color, face, prop } = BotAppearance.fields;
  return {
    color: color.literals[(hash >>> 0) % color.literals.length] ?? "violet",
    face: face.literals[(hash >>> 8) % face.literals.length] ?? "round",
    prop: name.includes("参謀")
      ? "fan"
      : name.includes("調査")
        ? "lens"
        : name.includes("編集")
          ? "clap"
          : (prop.literals[(hash >>> 16) % prop.literals.length] ?? "none"),
  };
}

export function sameAppearance(a: BotAppearance | null, b: BotAppearance | null) {
  return a?.color === b?.color && a?.face === b?.face && a?.prop === b?.prop;
}
