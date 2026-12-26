import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { BotError, type CommandId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";
import * as Receipts from "../../orchestration-v2/CommandReceiptStore.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import * as Suggestions from "./BotSuggestions.ts";

const layer = Receipts.layer.pipe(
  Layer.provideMerge(Sqlite.layerMemory),
  Layer.provideMerge(NodeServices.layer),
);
const item = {
  title: "次の調査",
  reason: "資料に更新があります",
  prompt: "内容を調べてください。",
};
const bot = ProjectId.make("bot");
it.effect("undoes a dismissal without sending and cannot reopen an accepted suggestion", () =>
  Effect.gen(function* () {
    const store = yield* Suggestions.make;
    yield* store.save(bot, [item]);
    const [first] = yield* store.list(bot);
    assert.isDefined(first);
    yield* store.dismiss(first.id);
    const restored = yield* Suggestions.make;
    yield* restored.restore(first.id);
    yield* restored.restore(first.id);
    assert.deepEqual(yield* restored.list(bot), [first]);
    assert.equal(yield* restored.save(bot, [item]), 0);
    yield* restored.accept(first.id, () => Effect.succeed(ThreadId.make("home")));
    yield* Effect.flip(restored.restore(first.id));
    assert.isEmpty(yield* restored.list(bot));
  }).pipe(Effect.provide(layer)),
);

it.effect("retries only rejected sends and recovers a committed retry after a lost response", () =>
  Effect.gen(function* () {
    const store = yield* Suggestions.make;
    const receipts = yield* Receipts.CommandReceiptStoreV2;
    yield* store.save(bot, [item]);
    const [first] = yield* store.list(bot);
    assert.isDefined(first);
    const home = ThreadId.make("repaired-home");
    const attempted: CommandId[] = [];
    for (const status of ["rejected", "rejected", "accepted"] as const) {
      yield* Effect.flip(
        store.accept(first.id, (id, prompt, commandId) =>
          Effect.gen(function* () {
            assert.equal(id, bot);
            assert.equal(prompt, item.prompt);
            assert.notInclude(attempted, commandId);
            attempted.push(commandId);
            yield* receipts
              .upsert({
                commandId,
                threadId: home,
                commandType: "message.dispatch",
                acceptedAt: yield* DateTime.now,
                resultSequence: 1,
                status,
                error: status === "rejected" ? "拒否" : null,
              })
              .pipe(Effect.orDie);
            return yield* new BotError({ reason: "service" });
          }),
        ),
      );
    }
    assert.equal(attempted[0], Suggestions.commandFor(first.id));
    assert.lengthOf(attempted, 3);
    const restored = yield* Suggestions.make;
    const retry = () => restored.accept(first.id, () => Effect.die("sent twice"));
    assert.equal(yield* retry(), home);
    assert.equal(yield* retry(), home);
    assert.isEmpty(yield* restored.list(bot));
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "caps a report at five and suppresses open or dismissed titles only for the same Bot",
  () =>
    Effect.gen(function* () {
      const store = yield* Suggestions.make;
      yield* Effect.flip(store.save(bot, []));
      yield* Effect.flip(
        store.save(
          bot,
          Array.from({ length: 6 }, () => ({ ...item })),
        ),
      );
      assert.equal(yield* store.save(bot, [item, item]), 1);
      assert.equal(yield* store.save(bot, [item]), 0);
      const [first] = yield* store.list(bot);
      assert.isDefined(first);
      yield* store.dismiss(first.id);
      assert.equal(yield* store.save(bot, [item]), 0);
      assert.equal(yield* store.save(ProjectId.make("other"), [item]), 1);
      assert.isEmpty(yield* store.list(bot));
      yield* Effect.flip(store.accept(first.id, () => Effect.die("dismissed")));
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "recovers a committed request even if the server stopped before updating its status",
  () =>
    Effect.gen(function* () {
      const store = yield* Suggestions.make;
      const receipts = yield* Receipts.CommandReceiptStoreV2;
      yield* store.save(bot, [item]);
      const [first] = yield* store.list(bot);
      assert.isDefined(first);
      const threadId = ThreadId.make("home");
      yield* receipts.upsert({
        commandId: Suggestions.commandFor(first.id),
        threadId,
        commandType: "message.dispatch",
        acceptedAt: yield* DateTime.now,
        resultSequence: 1,
        status: "accepted",
        error: null,
      });
      const restored = yield* Suggestions.make;
      assert.equal(yield* restored.accept(first.id, () => Effect.die("already sent")), threadId);
      assert.isEmpty(yield* restored.list(bot));
      assert.equal(yield* restored.save(bot, [item]), 1);
    }).pipe(Effect.provide(layer)),
);
