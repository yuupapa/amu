import { assert, it } from "@effect/vitest";
import { CommandId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Sqlite from "../../persistence/Sqlite.ts";
import * as Delegation from "./BotDelegation.ts";

it.effect(
  "follows completed and cyclic child links across restarts without blocking unrelated tasks",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const link = (parent: string, child: string, bot: string | null = null) =>
        sql`INSERT INTO orchestration_v2_projection_subagents
        (subagent_id,thread_id,parent_node_id,provider,driver,provider_instance_id,child_thread_id,origin,status,updated_at,payload_json)
        VALUES (${parent + ":" + child},${parent},'root','codex','codex','codex',${child},'app_owned','completed','2026-12-26',json_object('botProjectId',${bot}))`;
      yield* link("home", "research", "bot");
      yield* link("research", "first");
      yield* link("first", "second");
      yield* link("second", "third");
      yield* link("third", "second");
      yield* link("ordinary", "unrelated");
      const ask = (caller: string) =>
        Effect.gen(function* () {
          const gate = yield* Delegation.BotDelegation;
          return yield* gate.start(
            {
              caller: ThreadId.make(caller),
              commandId: CommandId.make(caller),
              botId: ProjectId.make("other"),
              prompt: "調査",
            },
            () => Effect.void,
          );
        }).pipe(Effect.provide(Layer.fresh(Delegation.layer)));
      assert.equal((yield* Effect.flip(ask("third"))).code, "capability_denied");
      yield* ask("unrelated");
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "counts committed Bot requests across callers and restarts, refuses recursion, frees a failed slot and replays before counting",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const request = (key: string, parent = key) => ({
        caller: ThreadId.make(parent),
        commandId: CommandId.make(key),
        botId: ProjectId.make("target"),
        prompt: "調査",
      });
      const ask = (key: string, parent?: string) =>
        Effect.gen(function* () {
          const delegation = yield* Delegation.BotDelegation;
          const input = request(key, parent);
          return yield* delegation.start(input, (taskId) =>
            sql`
     INSERT INTO orchestration_v2_projection_subagents
     (subagent_id,thread_id,parent_node_id,provider,driver,provider_instance_id,child_thread_id,origin,status,updated_at,payload_json)
     VALUES (${taskId},${input.caller},'root','codex','codex','codex',${"child-" + key},'app_owned','running','2026-12-26',json_object('botProjectId',${input.botId},'prompt',${input.prompt}))
   `.pipe(Effect.orDie, Effect.asVoid),
          );
        });
      const [a, b] = yield* Effect.all([ask("A"), ask("A")], { concurrency: 2 }).pipe(
        Effect.provide(Delegation.layer),
      );
      assert.equal(a, b);
      const run = Effect.gen(function* () {
        assert.equal((yield* Effect.flip(ask("nested", "child-A"))).code, "capability_denied");
        yield* ask("B");
        assert.equal(yield* ask("A"), a);
        assert.include((yield* Effect.flip(ask("C"))).message, "2件");
      });
      yield* run.pipe(Effect.provide(Layer.fresh(Delegation.layer)));
      yield* sql`UPDATE orchestration_v2_projection_subagents SET status='failed' WHERE subagent_id=${a}`;
      yield* ask("C").pipe(Effect.provide(Layer.fresh(Delegation.layer)));
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);
