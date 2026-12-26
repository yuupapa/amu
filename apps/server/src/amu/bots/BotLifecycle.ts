import type { BotError, ProjectId, ScheduledTaskId, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";

interface Hooks {
  readonly projectDeleted: (id: ProjectId) => Effect.Effect<void, BotError>;
  readonly scheduledThread: (
    taskId: ScheduledTaskId,
    projectId: ProjectId,
    threadId: ThreadId,
  ) => Effect.Effect<ThreadId, BotError>;
}

// BotService itself needs projects and schedules. Share the hooks through the
// server's layer graph so neither lower-level service has to construct it.
export class BotLifecycle extends Context.Service<
  BotLifecycle,
  Hooks & {
    readonly register: (hooks: Hooks) => Effect.Effect<void, never, Scope.Scope>;
    readonly scheduleChanges: PubSub.PubSub<void>;
  }
>()("t3/amu/bots/BotLifecycle") {}

export const layer = Layer.effect(
  BotLifecycle,
  Effect.gen(function* () {
    const hooks = yield* Ref.make<Hooks | undefined>(undefined);
    return BotLifecycle.of({
      scheduleChanges: yield* PubSub.sliding<void>(1),
      register: (next) =>
        Effect.acquireRelease(Ref.set(hooks, next), () =>
          Ref.update(hooks, (current) => (current === next ? undefined : current)),
        ),
      projectDeleted: (id) =>
        Ref.get(hooks).pipe(
          Effect.flatMap((current) => current?.projectDeleted(id) ?? Effect.void),
        ),
      scheduledThread: (taskId, projectId, threadId) =>
        Ref.get(hooks).pipe(
          Effect.flatMap(
            (current) =>
              current?.scheduledThread(taskId, projectId, threadId) ?? Effect.succeed(threadId),
          ),
        ),
    });
  }),
);
