import { describe, expect, it } from "vite-plus/test";

import { splitIdleProjects } from "./idleProjects";

const now = Date.parse("2026-12-28T00:00:00Z");
const project = (
  projectKey: string,
  createdAt = "2026-10-01T00:00:00Z",
  environmentId = "mac",
) => ({
  projectKey,
  memberProjects: [{ environmentId, createdAt }],
});
const chat = (archivedAt: string | null) => ({ environmentId: "mac", archivedAt });
const split = (
  projects: ReturnType<typeof project>[],
  chats: Record<string, ReturnType<typeof chat>[]>,
  loaded = ["mac"],
) => {
  const { active, idle } = splitIdleProjects({
    projects,
    listedThreadsByProjectKey: new Map(Object.entries(chats)),
    loadedEnvironmentIds: new Set(loaded),
    now,
  });
  return [active.map((p) => p.projectKey), idle.map((p) => p.projectKey)];
};

describe("splitIdleProjects", () => {
  it("folds projects whose chats are all archived or gone, keeping the order", () => {
    expect(
      split([project("a"), project("b"), project("c"), project("d")], {
        a: [chat("2026-12-28T00:00:00Z")],
        b: [chat("2026-12-28T00:00:00Z"), chat(null)],
        d: [chat(null)],
      }),
    ).toEqual([
      ["b", "d"],
      ["a", "c"],
    ]);
  });

  it("keeps a recently added project that has no chat yet", () => {
    expect(split([project("new", "2026-12-20T00:00:00Z")], {})).toEqual([["new"], []]);
  });

  it("keeps projects of a machine whose chats have not arrived", () => {
    expect(split([project("a", undefined, "remote")], {})).toEqual([["a"], []]);
    expect(split([project("a")], {}, [])).toEqual([["a"], []]);
  });
});
