import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  ProjectId,
  ProviderInstanceId,
  ROUTING_AUTO_STREAK,
  ThreadId,
  type RoutingState,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as Duration from "effect/Duration";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as RoutingService from "./RoutingService.ts";
import { normalizeRoutingLabel, routingLabel } from "./routingRules.ts";
import { aggregateDraft, stripWorkerPreamble } from "./routingDraft.ts";
import * as SqlClient from "effect/sql/SqlClient";

const claude = createModelSelection(ProviderInstanceId.make("claudeAgent"), "claude-opus");
const codex = createModelSelection(ProviderInstanceId.make("codex"), "gpt-6");
const gemini = createModelSelection(ProviderInstanceId.make("antigravity"), "gemini-4");
const threadId = ThreadId.make("thread-coordinator");
const projectId = ProjectId.make("project-1");

const testLayer = RoutingService.layer.pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(NodeServices.layer),
);

let counter = 0;
const routeInput = (
  overrides: Partial<RoutingService.RouteInput> = {},
): RoutingService.RouteInput => {
  counter += 1;
  return {
    decisionId: `rt_test_${counter}`,
    threadId,
    projectId,
    categoryLabel: "動画編集",
    explicit: undefined,
    fallback: claude,
    task: `edit the video ${counter}`,
    title: null,
    role: null,
    workspace: "new",
    ...overrides,
  };
};

/** Waits, through the change stream, until the decision is shown as pending. */
const pendingShown = (service: RoutingService.RoutingService["Service"], decisionId: string) =>
  service.changes(Effect.succeed(true)).pipe(
    Stream.filter((state: RoutingState) =>
      state.decisions.some(
        (decision) => decision.id === decisionId && decision.status === "pending",
      ),
    ),
    Stream.runHead,
  );

/** One worker_start answered by a person, as the card would. */
const routeAnswered = (
  service: RoutingService.RoutingService["Service"],
  input: RoutingService.RouteInput,
  answer: Parameters<RoutingService.RoutingService["Service"]["respond"]>[0]["action"],
  modelSelection?: typeof claude,
) =>
  Effect.gen(function* () {
    const fiber = yield* service.route(input).pipe(Effect.forkChild);
    yield* pendingShown(service, input.decisionId);
    yield* service.respond({
      decisionId: input.decisionId,
      action: answer,
      ...(modelSelection === undefined ? {} : { modelSelection }),
    });
    return yield* Fiber.join(fiber);
  });

const ruleFor = (service: RoutingService.RoutingService["Service"]) =>
  service.state(true).pipe(Effect.map((state) => state.rules[0]));

describe("routing labels", () => {
  it("uses the category, else the role's label", () => {
    assert.strictEqual(routingLabel(" 動画編集 ", "review"), "動画編集");
    assert.strictEqual(routingLabel(undefined, "review"), "レビュー");
    assert.strictEqual(routingLabel(undefined, undefined), "その他");
  });

  it("treats width, case and spacing as the same label", () => {
    assert.strictEqual(
      normalizeRoutingLabel("ＣＯＤＥ  Review"),
      normalizeRoutingLabel("code review"),
    );
  });
});

describe("RoutingService", () => {
  it.effect("asks first, then learns a rule from the approval", () =>
    Effect.gen(function* () {
      const service = yield* RoutingService.RoutingService;
      const outcome = yield* routeAnswered(service, routeInput(), "approve");
      assert.deepStrictEqual(outcome.kind, "start");
      if (outcome.kind !== "start") return;
      assert.strictEqual(outcome.modelSelection.instanceId, claude.instanceId);
      assert.isFalse(outcome.auto);
      const rule = yield* ruleFor(service);
      assert.strictEqual(rule?.stage, "confirm");
      assert.strictEqual(rule?.streak, 1);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("starts without asking after five approvals in a row", () =>
    Effect.gen(function* () {
      const service = yield* RoutingService.RoutingService;
      for (let index = 0; index < ROUTING_AUTO_STREAK; index += 1) {
        yield* routeAnswered(service, routeInput(), "approve");
      }
      assert.strictEqual((yield* ruleFor(service))?.stage, "auto");
      // No card: route returns without anyone answering.
      const outcome = yield* service.route(routeInput());
      assert.strictEqual(outcome.kind, "start");
      if (outcome.kind === "start") assert.isTrue(outcome.auto);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("asks again when the coordinator names another CLI than an auto rule's", () =>
    Effect.gen(function* () {
      const service = yield* RoutingService.RoutingService;
      for (let index = 0; index < ROUTING_AUTO_STREAK; index += 1) {
        yield* routeAnswered(service, routeInput(), "approve");
      }
      const input = routeInput({ explicit: codex });
      const fiber = yield* service.route(input).pipe(Effect.forkChild);
      const shown = yield* pendingShown(service, input.decisionId);
      assert.isTrue(Option.isSome(shown));
      yield* service.respond({ decisionId: input.decisionId, action: "decline" });
      const outcome = yield* Fiber.join(fiber);
      assert.strictEqual(outcome.kind, "declined");
      // Declining is not a correction: the rule keeps its stage.
      assert.strictEqual((yield* ruleFor(service))?.stage, "auto");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("a change sends the rule back to confirm with a new version", () =>
    Effect.gen(function* () {
      const service = yield* RoutingService.RoutingService;
      for (let index = 0; index < ROUTING_AUTO_STREAK - 1; index += 1) {
        yield* routeAnswered(service, routeInput(), "approve");
      }
      const before = yield* ruleFor(service);
      const outcome = yield* routeAnswered(service, routeInput(), "change", codex);
      assert.strictEqual(outcome.kind, "start");
      if (outcome.kind === "start")
        assert.strictEqual(outcome.modelSelection.instanceId, codex.instanceId);
      const after = yield* ruleFor(service);
      assert.strictEqual(after?.stage, "confirm");
      assert.strictEqual(after?.streak, 0);
      assert.strictEqual(after?.version, (before?.version ?? 0) + 1);
      assert.strictEqual(after?.modelSelection.instanceId, codex.instanceId);
      assert.strictEqual(after?.corrections, 1);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("a card shown for an older rule version expires instead of counting", () =>
    Effect.gen(function* () {
      const service = yield* RoutingService.RoutingService;
      yield* routeAnswered(service, routeInput(), "approve");
      const first = routeInput();
      const second = routeInput();
      const firstFiber = yield* service.route(first).pipe(Effect.forkChild);
      const secondFiber = yield* service.route(second).pipe(Effect.forkChild);
      yield* pendingShown(service, first.decisionId);
      yield* pendingShown(service, second.decisionId);
      yield* service.respond({
        decisionId: first.decisionId,
        action: "change",
        modelSelection: gemini,
      });
      assert.strictEqual((yield* Fiber.join(firstFiber)).kind, "start");
      // The second card was for the old version: it expires and cannot be approved.
      assert.strictEqual((yield* Fiber.join(secondFiber)).kind, "expired");
      const late = yield* service
        .respond({ decisionId: second.decisionId, action: "approve" })
        .pipe(Effect.flip);
      assert.include(late.message, "already answered");
      assert.strictEqual((yield* ruleFor(service))?.streak, 0);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("expires a card nobody answers in time", () =>
    Effect.gen(function* () {
      const service = yield* RoutingService.RoutingService;
      const input = routeInput({ waitSeconds: 30 });
      const fiber = yield* service.route(input).pipe(Effect.forkChild);
      yield* pendingShown(service, input.decisionId);
      yield* TestClock.adjust(Duration.seconds(31));
      const outcome = yield* Fiber.join(fiber);
      assert.strictEqual(outcome.kind, "expired");
      assert.lengthOf((yield* service.state(true)).rules, 0);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("refuses a reused request id with a different task", () =>
    Effect.gen(function* () {
      const service = yield* RoutingService.RoutingService;
      const input = routeInput();
      yield* routeAnswered(service, input, "approve");
      // The same worker_start retried gets the same answer without a new card.
      const retry = yield* service.route(input);
      assert.strictEqual(retry.kind, "start");
      const other = yield* service.route({ ...input, task: "something else" }).pipe(Effect.flip);
      assert.include(other.message, "clientRequestId");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("correcting an auto start demotes the rule and hands out the redo once", () =>
    Effect.gen(function* () {
      const service = yield* RoutingService.RoutingService;
      for (let index = 0; index < ROUTING_AUTO_STREAK; index += 1) {
        yield* routeAnswered(service, routeInput(), "approve");
      }
      const input = routeInput({ title: "Cut the intro", workspace: "current" });
      const outcome = yield* service.route(input);
      assert.strictEqual(outcome.kind, "start");
      // Before the worker's thread exists there is nothing to stop, so no redo yet.
      const early = yield* service
        .checkCorrectable({ decisionId: input.decisionId, action: "redo", modelSelection: gemini })
        .pipe(Effect.flip);
      assert.include(early.message, "still starting");
      yield* service.attachChild(input.decisionId, ThreadId.make("thread-worker"));
      const decision = yield* service.correct({
        decisionId: input.decisionId,
        action: "redo",
        modelSelection: gemini,
      });
      assert.isNotNull(decision.correctedAt);
      const rule = yield* ruleFor(service);
      assert.strictEqual(rule?.stage, "confirm");
      assert.strictEqual(rule?.modelSelection.instanceId, gemini.instanceId);
      // A second correction of the same start is refused.
      yield* service
        .correct({ decisionId: input.decisionId, action: "confirm-next-time" })
        .pipe(Effect.flip);
      // Another thread cannot take this redo.
      yield* service
        .takeRedo(ThreadId.make("thread-other"), input.decisionId, "cmd-1")
        .pipe(Effect.flip);
      const redo = yield* service.takeRedo(threadId, input.decisionId, "cmd-1");
      assert.strictEqual(redo?.task, input.task);
      assert.strictEqual(redo?.title, "Cut the intro");
      assert.strictEqual(redo?.workspace, "current");
      assert.strictEqual(redo?.modelSelection.instanceId, gemini.instanceId);
      // A retry of the same worker_start gets the same redo; another is refused.
      const retried = yield* service.takeRedo(threadId, input.decisionId, "cmd-1");
      assert.strictEqual(retried?.task, input.task);
      const again = yield* service.takeRedo(threadId, input.decisionId, "cmd-2").pipe(Effect.flip);
      assert.include(again.message, "already started");
      // A start that failed hands it back.
      yield* service.releaseRedo(input.decisionId, "cmd-1");
      const afterRelease = yield* service.takeRedo(threadId, input.decisionId, "cmd-2");
      assert.strictEqual(afterRelease?.task, input.task);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("reset sends every rule back to confirm", () =>
    Effect.gen(function* () {
      const service = yield* RoutingService.RoutingService;
      for (let index = 0; index < ROUTING_AUTO_STREAK; index += 1) {
        yield* routeAnswered(service, routeInput(), "approve");
      }
      yield* service.reset;
      const rule = yield* ruleFor(service);
      assert.strictEqual(rule?.stage, "confirm");
      assert.strictEqual(rule?.streak, 0);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("every project shares a rule made for every project", () =>
    Effect.gen(function* () {
      const service = yield* RoutingService.RoutingService;
      yield* routeAnswered(service, routeInput(), "approve");
      const global = (yield* ruleFor(service))!;
      yield* service.updateRule({ ruleId: global.id, stage: "auto" });
      // The other project shares the global rule.
      const shared = yield* service.route(routeInput({ projectId: ProjectId.make("project-2") }));
      assert.strictEqual(shared.kind, "start");
      if (shared.kind === "start")
        assert.strictEqual(shared.modelSelection.instanceId, claude.instanceId);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("builds a draft from past requests and adopts it in confirm", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const worker = (
        id: string,
        task: string,
        instance: string,
        model: string,
        status = "completed",
      ) =>
        sql`INSERT INTO orchestration_v2_projection_subagents
          (subagent_id, thread_id, parent_node_id, provider, origin, status, provider_instance_id, updated_at, payload_json)
          VALUES (${id}, 'th0', 'n0', ${instance}, 'app_owned', ${status}, ${instance}, ${id},
          ${JSON.stringify({ prompt: `You are a worker.\n=== TASK ===\n${task}`, model })})`;
      yield* worker("s1", "cut the intro of the video", "codex", "gpt-6");
      yield* worker("s2", "cut the outro of the video", "codex", "gpt-6");
      yield* worker("s3", "trim the video", "claudeAgent", "claude-opus");
      yield* worker("s4", "a failed video task", "antigravity", "gemini-4", "failed");
      yield* sql`INSERT INTO orchestration_v2_projection_threads
        (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
        VALUES ('th1', 'p1', 't', 'codex', 'full-access', 'default', '1', '1',
        ${JSON.stringify({ createdBy: "user", modelSelection: { instanceId: "codex", model: "gpt-6" } })})`;
      yield* sql`INSERT INTO orchestration_v2_projection_messages
        (message_id, thread_id, role, streaming, created_at, updated_at, payload_json)
        VALUES ('m1', 'th1', 'user', 0, '1', '1', ${JSON.stringify({ text: "edit my video please" })})`;

      const service = yield* RoutingService.RoutingService;
      const sent: Array<string> = [];
      yield* service.buildDraft((input) => {
        sent.push(...input.tasks.map((task) => task.text));
        return Effect.succeed(input.tasks.map((task) => ({ id: task.id, category: "動画編集" })));
      });
      const ready = yield* service.changes(Effect.succeed(true)).pipe(
        Stream.filter((state: RoutingState) => state.draft?.status === "ready"),
        Stream.runHead,
      );
      assert.isTrue(Option.isSome(ready));
      // The failed worker is not history worth learning from, and the brief is stripped.
      assert.lengthOf(sent, 4);
      assert.isFalse(sent.some((text) => text.includes("You are a worker")));
      const draft = (yield* service.state(true)).draft!;
      assert.lengthOf(draft.items, 1);
      const item = draft.items[0]!;
      assert.strictEqual(item.categoryLabel, "動画編集");
      assert.strictEqual(item.modelSelection.instanceId, codex.instanceId);
      assert.strictEqual(item.matching, 3);
      assert.strictEqual(item.total, 4);

      // A card shown before the kind had a rule expires when the draft is adopted.
      const early = routeInput();
      const earlyFiber = yield* service.route(early).pipe(Effect.forkChild);
      yield* pendingShown(service, early.decisionId);
      yield* service.adoptDraft([item.id]);
      assert.strictEqual((yield* Fiber.join(earlyFiber)).kind, "expired");
      const after = yield* service.state(true);
      assert.lengthOf(after.rules, 1);
      assert.strictEqual(after.rules[0]?.stage, "confirm");
      assert.strictEqual(after.rules[0]?.origin, "history");
      assert.strictEqual(after.rules[0]?.streak, 0);
      assert.isTrue(after.draft?.items[0]?.hasRule);
      // The adopted rule now proposes for this kind of work, and still asks first.
      const input = routeInput();
      const fiber = yield* service.route(input).pipe(Effect.forkChild);
      const shown = yield* pendingShown(service, input.decisionId);
      assert.isTrue(Option.isSome(shown));
      if (Option.isSome(shown)) {
        const card = shown.value.decisions.find((decision) => decision.id === input.decisionId);
        assert.strictEqual(card?.proposed.instanceId, codex.instanceId);
      }
      yield* service.respond({ decisionId: input.decisionId, action: "decline" });
      yield* Fiber.join(fiber);

      yield* service.dismissDraft;
      assert.isNull((yield* service.state(true)).draft);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("a sorting failure leaves a failed draft with its reason", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO orchestration_v2_projection_subagents
        (subagent_id, thread_id, parent_node_id, provider, origin, status, provider_instance_id, updated_at, payload_json)
        VALUES ('s1', 'th0', 'n0', 'codex', 'app_owned', 'completed', 'codex', '1',
        ${JSON.stringify({ prompt: "x", model: "gpt-6" })})`;
      const service = yield* RoutingService.RoutingService;
      yield* service.buildDraft(() => Effect.fail("the AI is signed out"));
      const failed = yield* service.changes(Effect.succeed(true)).pipe(
        Stream.filter((state: RoutingState) => state.draft?.status === "failed"),
        Stream.runHead,
      );
      assert.isTrue(Option.isSome(failed));
      if (Option.isSome(failed)) assert.include(failed.value.draft?.error ?? "", "signed out");
    }).pipe(Effect.provide(testLayer)),
  );
  it.effect("a new target for an auto rule asks first again", () =>
    Effect.gen(function* () {
      const service = yield* RoutingService.RoutingService;
      for (let index = 0; index < ROUTING_AUTO_STREAK; index += 1) {
        yield* routeAnswered(service, routeInput(), "approve");
      }
      const rule = (yield* ruleFor(service))!;
      assert.strictEqual(rule.stage, "auto");
      yield* service.updateRule({ ruleId: rule.id, modelSelection: codex });
      assert.strictEqual((yield* ruleFor(service))?.stage, "confirm");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("asking next time from an older start keeps the current target", () =>
    Effect.gen(function* () {
      const service = yield* RoutingService.RoutingService;
      for (let index = 0; index < ROUTING_AUTO_STREAK; index += 1) {
        yield* routeAnswered(service, routeInput(), "approve");
      }
      const first = routeInput();
      const second = routeInput();
      yield* service.route(first);
      yield* service.route(second);
      yield* service.attachChild(first.decisionId, ThreadId.make("thread-a"));
      yield* service.correct({
        decisionId: first.decisionId,
        action: "redo",
        modelSelection: gemini,
      });
      yield* service.correct({ decisionId: second.decisionId, action: "confirm-next-time" });
      const rule = yield* ruleFor(service);
      assert.strictEqual(rule?.modelSelection.instanceId, gemini.instanceId);
      assert.strictEqual(rule?.stage, "confirm");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("a card shown before its kind had a rule expires once the rule exists", () =>
    Effect.gen(function* () {
      const service = yield* RoutingService.RoutingService;
      const first = routeInput();
      const second = routeInput();
      const firstFiber = yield* service.route(first).pipe(Effect.forkChild);
      const secondFiber = yield* service.route(second).pipe(Effect.forkChild);
      yield* pendingShown(service, first.decisionId);
      yield* pendingShown(service, second.decisionId);
      yield* service.respond({ decisionId: first.decisionId, action: "approve" });
      assert.strictEqual((yield* Fiber.join(firstFiber)).kind, "start");
      assert.strictEqual((yield* Fiber.join(secondFiber)).kind, "expired");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("an answer right after the card appears still wakes the worker_start", () =>
    Effect.gen(function* () {
      const service = yield* RoutingService.RoutingService;
      const input = routeInput();
      const fiber = yield* service.route(input).pipe(Effect.forkChild);
      yield* pendingShown(service, input.decisionId);
      yield* service.respond({ decisionId: input.decisionId, action: "approve" });
      const outcome = yield* Fiber.join(fiber).pipe(Effect.timeoutOption(Duration.seconds(1)));
      assert.isTrue(Option.isSome(outcome));
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("routing draft lifecycle", () => {
  it.effect("closing a draft stops its build, and a new draft is not overwritten", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO orchestration_v2_projection_subagents
        (subagent_id, thread_id, parent_node_id, provider, origin, status, provider_instance_id, updated_at, payload_json)
        VALUES ('s1', 'th0', 'n0', 'codex', 'app_owned', 'completed', 'codex', '1',
        ${JSON.stringify({ prompt: "x", model: "gpt-6" })})`;
      const service = yield* RoutingService.RoutingService;
      const started = yield* Deferred.make<void>();
      // The first build never finishes on its own.
      yield* service.buildDraft(() =>
        Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
      );
      yield* Deferred.await(started);
      yield* service.dismissDraft;
      yield* service.buildDraft((input) =>
        Effect.succeed(input.tasks.map((task) => ({ id: task.id, category: "調査" }))),
      );
      const ready = yield* service.changes(Effect.succeed(true)).pipe(
        Stream.filter((state: RoutingState) => state.draft?.status === "ready"),
        Stream.runHead,
      );
      assert.isTrue(Option.isSome(ready));
      assert.strictEqual((yield* service.state(true)).draft?.status, "ready");
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("routing draft", () => {
  it("strips the worker brief", () => {
    assert.strictEqual(stripWorkerPreamble("brief\n=== TASK ===\ndo it"), "do it");
    assert.strictEqual(stripWorkerPreamble("plain request"), "plain request");
  });

  it("drops kinds seen once and marks kinds that already have a rule", () => {
    const requests = [
      { id: "a", text: "x", modelSelection: claude },
      { id: "b", text: "y", modelSelection: claude },
      { id: "c", text: "z", modelSelection: codex },
    ];
    const items = aggregateDraft({
      requests,
      labels: new Map([
        ["a", "調査"],
        ["b", "調査 "],
        ["c", "実装"],
      ]),
      ruleCategories: [{ id: "cat1", label: "調査", createdAt: "2026-12-02T00:00:00.000Z" }],
      newId: (index) => `d${index}`,
    });
    assert.lengthOf(items, 1);
    assert.isTrue(items[0]?.hasRule);
    assert.strictEqual(items[0]?.total, 2);
  });
});
