import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { matchComposerThreadItems } from "./composerThreadItems.ts";

const env = EnvironmentId.make("env-1");
const otherEnv = EnvironmentId.make("env-2");
const shell = (
  id: string,
  title: string,
  overrides: Partial<Parameters<typeof matchComposerThreadItems>[0]["shells"][number]> = {},
) => ({
  environmentId: env,
  id: ThreadId.make(id),
  title,
  updatedAt: "2026-01-01T00:00:00.000Z",
  archivedAt: null,
  ...overrides,
});

describe("matchComposerThreadItems", () => {
  it("offers nothing for a bare @ so the picker stays a file picker", () => {
    expect(
      matchComposerThreadItems({
        shells: [shell("t1", "Fix login")],
        environmentId: env,
        excludeThreadId: null,
        query: "  ",
      }),
    ).toEqual([]);
  });

  it("matches titles within the environment, newest first, skipping self and archived", () => {
    const items = matchComposerThreadItems({
      shells: [
        shell("old", "Login flow", { updatedAt: "2026-01-01T00:00:00.000Z" }),
        shell("new", "Login redesign", { updatedAt: "2026-02-01T00:00:00.000Z" }),
        shell("self", "Login self"),
        shell("gone", "Login archived", { archivedAt: "2026-01-02T00:00:00.000Z" }),
        shell("foreign", "Login elsewhere", { environmentId: otherEnv }),
        shell("nope", "Unrelated"),
      ],
      environmentId: env,
      excludeThreadId: ThreadId.make("self"),
      query: "LOGIN",
    });
    expect(items.map((item) => item.thread.threadId)).toEqual(["new", "old"]);
    expect(items[0]).toMatchObject({ type: "thread", label: "Login redesign" });
  });

  it("offers the composer thread's own used side chats, but not other threads' side chats", () => {
    const sideChatOf = (parent: string) => ({
      sideChat: true,
      parentThreadId: ThreadId.make(parent),
    });
    const latestUserMessageAt = "2026-10-22T00:00:00.000Z";
    const items = matchComposerThreadItems({
      shells: [
        shell("mine", "Why is the build slow?", {
          lineage: sideChatOf("main"),
          latestUserMessageAt,
        }),
        shell("unused", "Slow side chat", { lineage: sideChatOf("main") }),
        shell("theirs", "Why is the test slow?", {
          lineage: sideChatOf("other"),
          latestUserMessageAt,
        }),
        shell("plain", "Slow queries"),
      ],
      environmentId: env,
      excludeThreadId: ThreadId.make("main"),
      query: "slow",
    });
    expect(items.map(({ thread, description }) => ({ id: thread.threadId, description }))).toEqual([
      { id: "mine", description: "Side chat" },
      { id: "plain", description: "Thread" },
    ]);
  });
});
