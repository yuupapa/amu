import { assert, describe, it } from "@effect/vitest";
import {
  ContextTransferId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ContextHandoff,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ContextHandoffService from "./ContextHandoffService.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { ProjectionStoreThreadNotFoundError } from "./ProjectionStore.ts";

const layerTest = ContextHandoffService.layer.pipe(Layer.provide(IdAllocator.layer));

function importedItem(
  input:
    | {
        readonly role: "user";
        readonly id: string;
        readonly text: string;
        readonly ordinal: number;
      }
    | {
        readonly role: "assistant";
        readonly id: string;
        readonly text: string;
        readonly ordinal: number;
      },
): OrchestrationV2TurnItem {
  const now = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
  const base = {
    id: TurnItemId.make(`turn-item:${input.id}`),
    threadId: ThreadId.make("thread:legacy-context"),
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: input.ordinal,
    status: "completed" as const,
    title: null,
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    messageId: MessageId.make(`message:${input.id}`),
    text: input.text,
  };
  return input.role === "user"
    ? {
        ...base,
        createdBy: "user",
        creationSource: "server",
        type: "user_message",
        inputIntent: "turn_start",
        attachments: [],
      }
    : {
        ...base,
        type: "assistant_message",
        streaming: false,
      };
}

it.layer(layerTest)("ContextHandoffService legacy import", (it) => {
  it.effect("prepares imported history for the first native v2 turn", () =>
    Effect.gen(function* () {
      const service = yield* ContextHandoffService.ContextHandoffServiceV2;
      const handoff = yield* service.prepareLegacyImport({
        threadId: ThreadId.make("thread:legacy-context"),
        targetRunId: RunId.make("run:first-v2"),
        toProviderThreadId: ProviderThreadId.make("provider-thread:first-v2"),
        toProviderInstanceId: ProviderInstanceId.make("codex"),
        items: [
          importedItem({ role: "user", id: "one", text: "What did we decide?", ordinal: 1 }),
          importedItem({
            role: "assistant",
            id: "two",
            text: "We decided to keep the migration lightweight.",
            ordinal: 2,
          }),
        ],
        createdAt: DateTime.makeUnsafe("2026-01-02T00:00:00.000Z"),
      });

      assert.equal(handoff.strategy, "manual_context");
      assert.deepStrictEqual(handoff.fromProviderThreadIds, []);
      assert.include(handoff.summaryText, "What did we decide?");
      assert.include(handoff.summaryText, "keep the migration lightweight");
      const providerMessage = ContextHandoffService.providerMessageWithContextHandoff({
        handoff,
        userText: "Continue from there.",
      });
      assert.include(providerMessage, handoff.summaryText);
      assert.include(providerMessage, "User message:\nContinue from there.");
    }),
  );

  it.effect("preserves role attribution when truncating imported history", () =>
    Effect.gen(function* () {
      const service = yield* ContextHandoffService.ContextHandoffServiceV2;
      const handoff = yield* service.prepareLegacyImport({
        threadId: ThreadId.make("thread:legacy-context"),
        targetRunId: RunId.make("run:first-v2"),
        toProviderThreadId: ProviderThreadId.make("provider-thread:first-v2"),
        toProviderInstanceId: ProviderInstanceId.make("codex"),
        items: [
          importedItem({
            role: "user",
            id: "long",
            text: `${"x".repeat(35_000)} retained final words`,
            ordinal: 1,
          }),
        ],
        createdAt: DateTime.makeUnsafe("2026-01-02T00:00:00.000Z"),
      });

      assert.isAtMost(handoff.summaryText.length, 32_000);
      assert.include(handoff.summaryText, "User:\n... retained final words");
      assert.notMatch(handoff.summaryText, /\n+x+ retained final words/);
    }),
  );

  it.effect("retains the newest oversized import even when it has no whitespace", () =>
    Effect.gen(function* () {
      const service = yield* ContextHandoffService.ContextHandoffServiceV2;
      const handoff = yield* service.prepareLegacyImport({
        threadId: ThreadId.make("thread:legacy-context"),
        targetRunId: RunId.make("run:first-v2"),
        toProviderThreadId: ProviderThreadId.make("provider-thread:first-v2"),
        toProviderInstanceId: ProviderInstanceId.make("codex"),
        items: [
          importedItem({
            role: "assistant",
            id: "older",
            text: "older message",
            ordinal: 1,
          }),
          importedItem({
            role: "user",
            id: "long-single-token",
            text: `${"🧪".repeat(20_000)}LATEST_SINGLE_TOKEN`,
            ordinal: 2,
          }),
        ],
        createdAt: DateTime.makeUnsafe("2026-01-02T00:00:00.000Z"),
      });

      assert.include(
        handoff.history?.omittedItemIds ?? [],
        TurnItemId.make("turn-item:long-single-token"),
      );
      assert.isAtMost(handoff.summaryText.length, 32_000);
      assert.include(handoff.summaryText, "User:\n... ");
      assert.include(handoff.summaryText, "LATEST_SINGLE_TOKEN");
      assert.notInclude(handoff.summaryText, "\ufffd");
    }),
  );
});

it.effect("caps the side chat context block without summarizing discarded parent history", () =>
  Effect.gen(function* () {
    const parentThreadId = ThreadId.make("thread:side-chat-parent");
    let summarizedItems = 0;
    const parentItems = Array.from({ length: 60 }, (_, index) => ({
      ...importedItem({
        role: index % 2 === 0 ? "user" : "assistant",
        id: `parent-${index}`,
        text: `item-${index} ${"x".repeat(228)}😀${"x".repeat(70)}`,
        ordinal: index,
      }),
      get text() {
        summarizedItems++;
        return `item-${index} ${"x".repeat(228)}😀${"x".repeat(70)}`;
      },
    }));
    const service = yield* ContextHandoffService.ContextHandoffServiceV2;
    const handoff = yield* service.prepareSideChatContext({
      parentThreadId,
      threadId: ThreadId.make("thread:side-chat"),
      targetRunId: RunId.make("run:side-chat"),
      transferId: ContextTransferId.make("transfer:side-chat"),
      toProviderThreadId: ProviderThreadId.make("provider-thread:side-chat"),
      fromProviderInstanceId: ProviderInstanceId.make("codex"),
      toProviderInstanceId: ProviderInstanceId.make("codex"),
      coveredRunOrdinals: { from: 1, to: 1 },
      parentItems,
      createdAt: DateTime.makeUnsafe(0),
    });
    const context = handoff.summaryText;
    assert.isBelow(summarizedItems, parentItems.length);

    assert.include(context, "- Earlier items truncated.");
    assert.notInclude(context, "item-0 ");
    assert.include(context, "- Assistant: item-59 ");
    assert.isAtMost(context.length, 8_000);
    assert.isTrue(context.isWellFormed());
    assert.isTrue(
      context.endsWith(
        `Use t3_thread_read on thread ${parentThreadId} to see the main thread's live state.`,
      ),
    );

    const framingOnly = ContextHandoffService.makeSideChatContext({
      parentThreadId,
      digest: [],
    });
    assert.isTrue(framingOnly.startsWith("You are in a side chat beside the main thread."));
    assert.notInclude(framingOnly, "Main thread activity");
  }).pipe(Effect.provide(layerTest)),
);

it("covers the run range of a very long delta", () => {
  const runs = [
    { id: RunId.make("run:long-delta-early"), ordinal: 2 },
    { id: RunId.make("run:long-delta-late"), ordinal: 5 },
  ];
  const items = Array.from({ length: 150_000 }, (_, index) => ({
    runId: runs[index % 2]!.id,
  }));

  assert.deepEqual(
    ContextHandoffService.visibleDeltaRunOrdinals({ runs }, [...items, { runId: null }]),
    { from: 2, to: 5 },
  );
});

it.effect("inherited history stops at a missing fork ancestor", () =>
  Effect.gen(function* () {
    const now = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
    const threadId = ThreadId.make("thread:fork-of-missing");
    const thread: OrchestrationV2AppThread = {
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId: ProjectId.make("project:fork-of-missing"),
      title: "Fork of a missing thread",
      providerInstanceId: ProviderInstanceId.make("codex"),
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: {
        type: "run",
        threadId: ThreadId.make("thread:missing-ancestor"),
        runId: RunId.make("run:missing-ancestor"),
      },
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      snoozedUntil: null,
      snoozedAt: null,
      deletedAt: null,
    };
    const items = yield* ContextHandoffService.readInheritedHandoffItems(
      {
        getHandoffItems: () => Effect.succeed([]),
        getThreadRecords: (missing) =>
          Effect.fail(new ProjectionStoreThreadNotFoundError({ threadId: missing })),
      },
      thread,
    );
    assert.deepEqual(items, []);
  }),
);

describe("side chat parent activity reads", () => {
  const at = (seconds: number) => DateTime.makeUnsafe(Date.UTC(2026, 0, 1, 0, 0, seconds));
  const parentThreadId = ThreadId.make("thread:side-chat-read-parent");
  type ItemFields = {
    readonly text?: string;
    readonly status?: "running" | "completed";
    readonly updatedAt: number;
  };
  const item = (id: string, ordinal: number, fields: ItemFields) =>
    ({
      ...importedItem({ role: "assistant", id, text: fields.text ?? id, ordinal }),
      threadId: parentThreadId,
      runId: RunId.make(`run:parent-${ordinal}`),
      status: fields.status ?? "completed",
      streaming: fields.status === "running",
      updatedAt: at(fields.updatedAt),
    }) as OrchestrationV2TurnItem;
  // A parent whose runs and items each test changes between questions.
  const makeParent = (runs: ReadonlyArray<{ ordinal: number; completedAt: number | null }>) => {
    const state = { items: [] as Array<OrchestrationV2TurnItem>, requested: [] as Array<unknown> };
    const store = {
      getThreadRecords: (
        _threadId: ThreadId,
        fields: ReadonlyArray<string>,
        filter?: { readonly turnItemRunIds?: ReadonlyArray<RunId | null> },
      ) =>
        Effect.sync(() => {
          if (fields.includes("turnItems")) state.requested.push(filter?.turnItemRunIds ?? []);
          return {
            thread: { id: parentThreadId, historyOrigin: "native" },
            runs: runs.map((run) => ({
              id: RunId.make(`run:parent-${run.ordinal}`),
              threadId: parentThreadId,
              ordinal: run.ordinal,
              status: run.completedAt === null ? "running" : "completed",
              activeAttemptId: null,
              completedAt: run.completedAt === null ? null : at(run.completedAt),
            })),
            attempts: [],
            turnItems: state.items.filter((candidate) =>
              (filter?.turnItemRunIds ?? []).includes(candidate.runId),
            ),
          };
        }),
    } as unknown as Parameters<typeof ContextHandoffService.readSideChatParentActivity>[0];
    return { state, store };
  };
  const record = (
    createdAt: number,
    delivery: OrchestrationV2ContextHandoff["delivery"],
  ): OrchestrationV2ContextHandoff =>
    ({
      id: `context-handoff:${createdAt}`,
      transferId: ContextTransferId.make("transfer:side-chat"),
      threadId: ThreadId.make("thread:side-chat"),
      targetRunId: RunId.make(`run:side-chat-${createdAt}`),
      fromProviderThreadIds: [],
      toProviderThreadId: ProviderThreadId.make("provider-thread:side-chat"),
      coveredRunOrdinals: null,
      strategy: "manual_context",
      status: "ready",
      summaryMessageId: null,
      summaryText: "previous",
      createdByProviderInstanceId: null,
      createdAt: at(createdAt),
      updatedAt: at(createdAt),
      delivery,
    }) as never;
  // Reads and renders one question the way ProviderTurnStartService does, at `seconds`.
  const ask = (
    store: Parameters<typeof ContextHandoffService.readSideChatParentActivity>[0],
    sent: Array<OrchestrationV2ContextHandoff>,
    seconds: number,
  ) =>
    Effect.gen(function* () {
      const activity = yield* ContextHandoffService.readSideChatParentActivity(store, {
        parentThreadId,
        forkRunId: RunId.make("run:parent-1"),
        sent,
      });
      const rendered = ContextHandoffService.renderSideChatContext({
        parentThreadId,
        digest: activity!.items,
        update: sent.length > 0,
      });
      if (rendered.text !== "") {
        sent.push(
          record(seconds, {
            nativeThreadId: "native",
            status: "inline",
            itemIds: rendered.sentItems.map((candidate) => candidate.id),
            itemDigests: ContextHandoffService.sideChatItemDigests(rendered.sentItems),
          }),
        );
      }
      return { ids: activity!.items.map((candidate) => candidate.id), rendered };
    });
  const id = (name: string) => TurnItemId.make(`turn-item:${name}`);

  it.effect("sends an item again only when what the side chat was shown of it changed", () =>
    Effect.gen(function* () {
      const { state, store } = makeParent([
        { ordinal: 1, completedAt: 0 },
        { ordinal: 2, completedAt: 5 },
        { ordinal: 3, completedAt: null },
      ]);
      const sent: Array<OrchestrationV2ContextHandoff> = [];
      state.items = [
        item("done", 2, { updatedAt: 5 }),
        item("progress", 3, { status: "running", text: "step 1", updatedAt: 10 }),
      ];
      const first = yield* ask(store, sent, 10);
      assert.deepEqual(first.ids, [id("done"), id("progress")]);
      assert.include(first.rendered.text, "- Assistant (in progress): step 1");

      // Same content, even with a newer `updatedAt` and one equal to the read time: not resent.
      state.items = [
        item("done", 2, { updatedAt: 10 }),
        item("progress", 3, { status: "running", text: "step 1", updatedAt: 20 }),
      ];
      const unchanged = yield* ask(store, sent, 20);
      assert.deepEqual(unchanged.ids, []);
      assert.equal(unchanged.rendered.text, "");

      // Changed at the very time of the previous read: resent.
      state.items[1] = item("progress", 3, { status: "running", text: "step 2", updatedAt: 20 });
      const changed = yield* ask(store, sent, 30);
      assert.deepEqual(changed.ids, [id("progress")]);
      assert.include(changed.rendered.text, "- Assistant (in progress): step 2");
      // Every run after the fork point is read, whatever its state or completion time.
      assert.deepEqual(state.requested.at(-1), [
        RunId.make("run:parent-2"),
        RunId.make("run:parent-3"),
      ]);
    }),
  );

  it.effect("sends an item the context cap left out with the next question", () =>
    Effect.gen(function* () {
      const { state, store } = makeParent([
        { ordinal: 1, completedAt: 0 },
        { ordinal: 2, completedAt: null },
      ]);
      const sent: Array<OrchestrationV2ContextHandoff> = [];
      state.items = Array.from({ length: 40 }, (_, index) =>
        item(`long-${index}`, 2, {
          status: index === 0 ? "running" : "completed",
          text: `long-${index} ${"x".repeat(400)}`,
          updatedAt: 1,
        }),
      );
      const first = yield* ask(store, sent, 1);
      assert.include(first.rendered.text, "- Earlier items truncated.");
      const left = first.rendered.truncatedItems.map((candidate) => candidate.id);
      // The unfinished oldest item is among the ones left out.
      assert.include(left, id("long-0"));

      const next = yield* ask(store, sent, 2);
      assert.deepEqual(next.ids, left);
      assert.include(next.rendered.text, "- Assistant (in progress): long-0 ");
    }),
  );

  it.effect("sends a result saved long after its run completed", () =>
    Effect.gen(function* () {
      const { state, store } = makeParent([
        { ordinal: 1, completedAt: 0 },
        { ordinal: 2, completedAt: 5 },
      ]);
      const sent: Array<OrchestrationV2ContextHandoff> = [];
      state.items = [item("late", 2, { status: "running", text: "partial", updatedAt: 5 })];
      yield* ask(store, sent, 600);
      // The final text lands ten minutes after the run's completion time.
      state.items = [item("late", 2, { text: "final answer", updatedAt: 1_200 })];
      const next = yield* ask(store, sent, 1_300);
      assert.deepEqual(next.ids, [id("late")]);
      assert.include(next.rendered.text, "- Assistant: final answer");
    }),
  );

  const tool = (
    name: string,
    fields: { readonly input: unknown; readonly output?: unknown; readonly updatedAt: number },
  ) =>
    ({
      id: id(name),
      threadId: parentThreadId,
      runId: RunId.make("run:parent-2"),
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 2,
      status: "running",
      title: null,
      startedAt: at(0),
      completedAt: null,
      updatedAt: at(fields.updatedAt),
      type: "dynamic_tool",
      toolName: "search",
      input: fields.input,
      ...(fields.output === undefined ? {} : { output: fields.output }),
    }) as OrchestrationV2TurnItem;

  it.effect("sends a tool call again when data its summary leaves out changes", () =>
    Effect.gen(function* () {
      const { state, store } = makeParent([
        { ordinal: 1, completedAt: 0 },
        { ordinal: 2, completedAt: null },
      ]);
      const sent: Array<OrchestrationV2ContextHandoff> = [];
      state.items = [tool("tool", { input: { query: "parser", limit: 5 }, updatedAt: 1 })];
      const first = yield* ask(store, sent, 1);
      assert.include(first.rendered.text, "- Tool (in progress): search");

      // Same data with its keys in another order and a newer `updatedAt`: not resent.
      state.items = [tool("tool", { input: { limit: 5, query: "parser" }, updatedAt: 2 })];
      assert.deepEqual((yield* ask(store, sent, 2)).ids, []);

      // Output arrives: the summary line reads the same, but the item is sent again.
      state.items = [
        tool("tool", { input: { query: "parser", limit: 5 }, output: { hits: 3 }, updatedAt: 3 }),
      ];
      const withOutput = yield* ask(store, sent, 3);
      assert.deepEqual(withOutput.ids, [id("tool")]);
      assert.include(withOutput.rendered.text, "- Tool (in progress): search");
    }),
  );

  it.effect("compares an item with the newest record that showed it", () =>
    Effect.gen(function* () {
      const { state, store } = makeParent([
        { ordinal: 1, completedAt: 0 },
        { ordinal: 2, completedAt: null },
      ]);
      const sent: Array<OrchestrationV2ContextHandoff> = [];
      const progress = (text: string, updatedAt: number) =>
        item("progress", 2, { status: "running", text, updatedAt });
      state.items = [progress("step A", 1)];
      yield* ask(store, sent, 1);
      state.items = [progress("step B", 2)];
      yield* ask(store, sent, 2);
      // Back to what an older record showed: the newest record showed B, so A goes again.
      state.items = [progress("step A", 3)];
      assert.deepEqual((yield* ask(store, sent, 3)).ids, [id("progress")]);
      // Each record lists only what its question showed.
      assert.deepEqual(
        sent.map((handoff) => handoff.delivery?.itemDigests?.length),
        [1, 1, 1],
      );
    }),
  );
});

// Run with SIDE_CHAT_BENCH=1 to time one side chat question against a large parent.
describe.skipIf(process.env.SIDE_CHAT_BENCH !== "1")("side chat parent activity bench", () => {
  it.effect("diffs 10,000 parent items", () =>
    Effect.gen(function* () {
      const at = (seconds: number) => DateTime.makeUnsafe(Date.UTC(2026, 0, 1, 0, 0, seconds));
      const parentThreadId = ThreadId.make("thread:side-chat-bench-parent");
      const runId = RunId.make("run:bench-2");
      const items = Array.from({ length: 10_000 }, (_, index): OrchestrationV2TurnItem => {
        const base = {
          id: TurnItemId.make(`turn-item:bench-${index}`),
          threadId: parentThreadId,
          runId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: index,
          status: "completed" as const,
          title: null,
          startedAt: at(0),
          completedAt: at(1),
          updatedAt: at(1),
        };
        return index % 2 === 0
          ? {
              ...base,
              type: "assistant_message",
              messageId: MessageId.make(`message:bench-${index}`),
              text: `answer ${index} ${"x".repeat(600)}`,
              streaming: false,
            }
          : {
              ...base,
              type: "dynamic_tool",
              toolName: "search",
              input: { query: `query ${index}`, options: { limit: 20, paths: ["a", "b", "c"] } },
              output: {
                hits: Array.from({ length: 10 }, (_, hit) => `src/file-${hit}.ts:${index}`),
              },
            };
      });
      const store = {
        getThreadRecords: () =>
          Effect.succeed({
            thread: { id: parentThreadId, historyOrigin: "native" },
            runs: [
              { id: RunId.make("run:bench-1"), ordinal: 1, status: "completed" },
              { id: runId, ordinal: 2, status: "running" },
            ],
            attempts: [],
            turnItems: items,
          }),
      } as unknown as Parameters<typeof ContextHandoffService.readSideChatParentActivity>[0];
      // 200 earlier questions that each showed 50 items: every item has been shown once.
      const sent = Array.from({ length: 200 }, (_, question) => ({
        createdAt: at(10 + question),
        delivery: {
          nativeThreadId: "native",
          status: "inline",
          itemIds: [],
          itemDigests: ContextHandoffService.sideChatItemDigests(
            items.slice(question * 50, question * 50 + 50),
          ),
        },
      })) as unknown as ReadonlyArray<OrchestrationV2ContextHandoff>;
      const time = (label: string, records: ReadonlyArray<OrchestrationV2ContextHandoff>) =>
        Effect.gen(function* () {
          const started = performance.now();
          const activity = yield* ContextHandoffService.readSideChatParentActivity(store, {
            parentThreadId,
            forkRunId: RunId.make("run:bench-1"),
            sent: records,
          });
          const rendered = ContextHandoffService.renderSideChatContext({
            parentThreadId,
            digest: activity!.items,
            update: records.length > 0,
          });
          const elapsed = performance.now() - started;
          process.stderr.write(
            `${label}: ${elapsed.toFixed(1)} ms, ${activity!.items.length} new items, ${rendered.text.length} chars\n`,
          );
        });
      for (let round = 0; round < 3; round++) {
        yield* time(`first question (round ${round})`, []);
        yield* time(`after 200 questions (round ${round})`, sent);
      }
    }),
  );
});
