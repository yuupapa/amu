import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import type { PtyExitEvent, PtySpawnInput } from "@t3tools/shared/PtyAdapter";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { makeClaudeAuth, makeCodexCliAuth } from "./ClaudeAuth.ts";

const instanceId = ProviderInstanceId.make("claude-login-test");
const harness = (
  verified = true,
  make = makeClaudeAuth,
  environment: NodeJS.ProcessEnv = { HOME: "/home/user", CLAUDE_CONFIG_DIR: "/account/two" },
) =>
  Effect.gen(function* () {
    let onExit: (event: PtyExitEvent) => void = () => {};
    let killed = false;
    let spawned: PtySpawnInput | undefined;
    let refreshes = 0;
    const controller = yield* make({
      instanceId,
      enabled: true,
      binaryPath: "/custom/claude",
      cwd: "/workspace",
      environment,
      credentialKey: "claude:home:/account/two",
      pty: {
        spawn: (input) =>
          Effect.sync(() => {
            spawned = input;
            return {
              pid: 42,
              write: () => {},
              resize: () => {},
              kill: () => {
                killed = true;
              },
              onData: () => () => {},
              onExit: (callback) => {
                onExit = callback;
                return () => {};
              },
            };
          }),
      },
      refresh: Effect.sync(() => {
        refreshes++;
        return verified;
      }),
    });
    const wait = (phase: string) =>
      controller.subscribe("owner").pipe(
        Stream.filter((state) => state.phase === phase),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
    yield* controller.start("owner");
    const waiting = yield* wait("waiting");
    return {
      controller,
      waiting,
      wait,
      finish: (exitCode: number) => onExit({ exitCode, signal: null }),
      state: () => ({ killed, spawned, refreshes }),
    };
  });

it.effect("uses the selected account and verifies before reporting success", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    assert.deepEqual(h.state().spawned?.args, ["auth", "login", "--claudeai"]);
    assert.equal(h.state().spawned?.env.CLAUDE_CONFIG_DIR, "/account/two");
    h.finish(0);
    yield* h.wait("succeeded");
    assert.equal(h.state().refreshes, 1);
    assert.isTrue(h.state().killed);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("does not report success when CLI exits zero but auth is still missing", () =>
  Effect.gen(function* () {
    const h = yield* harness(false);
    h.finish(0);
    const failed = yield* h.wait("failed");
    assert.include(failed.message!, "could not be verified");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("reports CLI failures without marking credentials verified", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    h.finish(1);
    yield* h.wait("failed");
    assert.equal(h.state().refreshes, 0);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("hides the terminal from another client and stops only its login on cancellation", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    const other = yield* h.controller
      .subscribe("other")
      .pipe(Stream.runHead, Effect.map(Option.getOrThrow));
    assert.isNull(other.interaction);
    assert.isNull(other.flowId);
    yield* h.controller.cancel("owner", h.waiting.flowId!);
    assert.isTrue(h.state().killed);
    assert.equal(h.state().refreshes, 0);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("Codex uses the same flow with codex login in the instance's CODEX_HOME", () =>
  Effect.gen(function* () {
    const h = yield* harness(true, makeCodexCliAuth, {
      HOME: "/home/user",
      CODEX_HOME: "/codex/two",
    });
    assert.deepEqual(h.state().spawned?.args, ["login"]);
    assert.equal(h.state().spawned?.env.CODEX_HOME, "/codex/two");
    h.finish(0);
    yield* h.wait("succeeded");
    assert.equal(h.state().refreshes, 1);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
