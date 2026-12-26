import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId, ThreadId } from "@t3tools/contracts";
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
