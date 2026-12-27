import { BotAppearance, type Bot } from "@t3tools/contracts";

export type MochiBot = Pick<Bot, "id" | "name" | "appearance">;
export type MochiState = "idle" | "working" | "needsYou" | "done";
export function mochiState(
  board: Record<"working" | "needsYou" | "done", readonly unknown[]>,
): MochiState {
  return board.needsYou.length
    ? "needsYou"
    : board.working.length
      ? "working"
      : board.done.length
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
