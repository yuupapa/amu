import {
  BotError,
  EnvironmentId,
  ProjectId,
  ThreadId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ModelCapabilities,
  type ModelSelection,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import {
  botFolderHints,
  botModelName,
  botErrorMessage,
  chooseBotModel,
  projectBotChats,
} from "./botPresentation";

const decodeBotError = Schema.decodeUnknownSync(BotError);

describe("Bot model preferences", () => {
  const instanceId = ProviderInstanceId.make("codex_work");
  const selection = createModelSelection(instanceId, "gpt-6-astra", [
    { id: "reasoningEffort", value: "ultra" },
    { id: "serviceTier", value: "priority" },
  ]);
  const caps: ModelCapabilities = {
    optionDescriptors: [
      {
        type: "select",
        id: "reasoningEffort",
        label: "Effort",
        options: [{ id: "ultra", label: "Ultra" }],
      },
      {
        type: "select",
        id: "serviceTier",
        label: "Speed",
        options: [{ id: "priority", label: "Fast" }],
      },
    ],
  };

  it("keeps effort and speed on reselection, even without the catalog, and on supported models", () => {
    expect(chooseBotModel(selection, instanceId, selection.model, {})).toEqual(selection);
    expect(chooseBotModel(selection, instanceId, "gpt-next", caps)).toEqual({
      ...selection,
      model: "gpt-next",
    });
  });

  it("does not carry unsupported values or stale options to an incompatible model", () => {
    expect(
      chooseBotModel(selection, instanceId, "basic", {
        optionDescriptors: [
          {
            type: "select",
            id: "reasoningEffort",
            label: "Effort",
            options: [{ id: "low", label: "Low" }],
          },
        ],
      }),
    ).toEqual({ instanceId, model: "basic" });
  });

  it("restores a model's preferences after temporarily switching to an incompatible model", () => {
    const drafts = new Map<string, ModelSelection>();
    const basic = chooseBotModel(selection, instanceId, "basic", {}, drafts);
    expect(chooseBotModel(basic, instanceId, selection.model, caps, drafts)).toEqual(selection);
  });

  it("uses catalog names and aliases and keeps a readable name while disconnected", () => {
    expect(
      botModelName(selection.model, {
        driver: ProviderDriverKind.make("codex"),
        models: [
          {
            slug: "new",
            aliases: [selection.model],
            name: "GPT-6 Astra",
            isCustom: false,
            capabilities: null,
          },
        ],
      }),
    ).toBe("GPT-6 Astra");
    expect(botModelName(selection.model, undefined)).toBe("GPT-6-Astra");
    expect(botModelName("internal_model_id", undefined)).not.toContain("internal_model_id");
  });
});

describe("Bot home and sidebar", () => {
  it("keeps the problem file name after an RPC round trip without exposing arbitrary errors", () => {
    const received = decodeBotError({
      _tag: "BotError",
      reason: "unsafe",
      file: "CLAUDE.md",
    });
    expect(botErrorMessage(received, "再試行してください。")).toContain("CLAUDE.md");
    expect(botErrorMessage(new Error("provider runtime"), "再試行してください。")).toBe(
      "再試行してください。",
    );
  });
  const id = ProjectId.make("project");
  const environmentId = EnvironmentId.make("local");
  it("distinguishes identical names even with the same leaf folder, leaving unique names alone", () => {
    const other = ProjectId.make("other");
    const unique = ProjectId.make("unique");
    const hints = botFolderHints([
      { id, name: "担当", workspaceRoot: "/work/a/bot" },
      { id: other, name: "担当", workspaceRoot: "C:\\work\\b\\bot" },
      { id: unique, name: "調査", workspaceRoot: "/work/c/bot" },
    ]);
    expect(hints.get(id)).toContain("a/bot");
    expect(hints.get(other)).toContain("b/bot");
    expect(hints.has(unique)).toBe(false);
  });

  it("shows all project chats without the recent completion limit or cross-environment leaks", () => {
    const local = Array.from({ length: 69 }, (_, i) => ({
      id: ThreadId.make("chat-" + i),
      environmentId,
      projectId: id,
      title: "相談" + i,
      deletedAt: null,
      updatedAt: new Date(2025, 1, i + 1).toISOString(),
    }));
    const rows = [
      ...local,
      { ...local[0]!, deletedAt: "2026-01-01" },
      { ...local[0]!, environmentId: EnvironmentId.make("remote") },
      { ...local[0]!, projectId: ProjectId.make("elsewhere") },
    ];
    expect(projectBotChats(rows, environmentId, id, "")).toEqual(local.toReversed());
    // The archive is a separate query, and a recently restored chat can
    // still occur in its last snapshot.
    const older = {
      ...local[0]!,
      id: ThreadId.make("archived"),
      title: "古い相談",
      updatedAt: "2023-01-01T00:00:00.000Z",
    };
    expect(
      projectBotChats(rows, environmentId, id, "", [
        older,
        { ...local[0]!, title: "before restore" },
      ]),
    ).toEqual([...local.toReversed(), older]);
    expect(projectBotChats(rows, environmentId, id, " 相談68 ")).toEqual([local[68]]);
  });
});
