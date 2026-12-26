import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { filterCommandPaletteGroups } from "../../components/CommandPalette.logic";
import { buildBotActions } from "./CommandPaletteBots";

it("searches same-name Bots by destination without offering creation on read-only machines", async () => {
  const bot = { id: ProjectId.make("one"), name: "調査役", workspaceRoot: "/data/research" };
  const local = EnvironmentId.make("local");
  const remote = EnvironmentId.make("remote");
  const open = vi.fn(async () => {});
  const items = buildBotActions(
    [
      { environmentId: local, label: "自宅", canCreate: true, bots: [bot] },
      { environmentId: remote, label: "外出先", canCreate: false, bots: [bot] },
    ],
    open,
  );
  const search = (query: string) =>
    filterCommandPaletteGroups({
      activeGroups: [{ value: "actions", label: "", items }],
      query,
      isInSubmenu: false,
      projectSearchItems: [],
      threadSearchItems: [],
    }).flatMap((group) => group.items);
  expect(search("Botを作成")).toHaveLength(1);
  expect(search(">ボット 調査役")).toHaveLength(2);
  const [match] = search("外出先 調査役");
  expect(match?.kind).toBe("action");
  if (match?.kind === "action") await match.run();
  expect(open).toHaveBeenCalledWith(remote, bot.id);
  expect(buildBotActions([], open)).toEqual([]);
});
