import type { Bot, EnvironmentId, ProjectId } from "@t3tools/contracts";
import { Mochi } from "./Mochi";
import { PlusIcon } from "lucide-react";
import {
  ITEM_ICON_CLASS,
  type CommandPaletteActionItem,
} from "../../components/CommandPalette.logic";

interface BotDestination {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly canCreate: boolean;
  readonly bots: ReadonlyArray<Pick<Bot, "id" | "name" | "workspaceRoot" | "appearance">>;
}

export function buildBotActions(
  destinations: readonly BotDestination[],
  open: (environmentId: EnvironmentId, botId: ProjectId | "new") => Promise<void>,
): CommandPaletteActionItem[] {
  const items: CommandPaletteActionItem[] = [];
  for (const { environmentId, label, canCreate, bots } of destinations) {
    if (canCreate) {
      items.push({
        kind: "action",
        value: `action:create-bot:${environmentId}`,
        title: "Botを作成",
        description: label,
        searchTerms: ["Botを作成", "ボットを作成", "new bot", "create bot", label],
        icon: <PlusIcon className={ITEM_ICON_CLASS} />,
        run: () => open(environmentId, "new"),
      });
    }
    for (const bot of bots) {
      const folder = bot.workspaceRoot.split(/[/\\]/).at(-1);
      items.push({
        kind: "action",
        value: `bot:${environmentId}:${bot.id}`,
        title: <span translate="no">{bot.name}</span>,
        description: `Botを開く · ${label} · ${folder || bot.workspaceRoot}`,
        searchTerms: [
          bot.name,
          "Botを開く",
          "ボット",
          "bots",
          "open bot",
          label,
          bot.workspaceRoot,
        ],
        icon: <Mochi bot={bot} mini />,
        run: () => open(environmentId, bot.id),
      });
    }
  }
  return items;
}
