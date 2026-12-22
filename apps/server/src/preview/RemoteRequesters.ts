/**
 * RemoteRequesters: which threads were last driven from another device, such as
 * the T3 Code phone app over T3 Connect. Amu Gallery and Creator open in this
 * computer's desktop windows, which other clients never list; for these threads
 * they open as a server tab instead, which every client can stream.
 *
 * Kept in memory: after a restart a thread counts as local until its next message.
 */
import type { ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export class RemoteRequesters extends Context.Service<
  RemoteRequesters,
  {
    /** Records where the user's newest message or answer in a thread came from. */
    readonly note: (threadId: ThreadId, remote: boolean) => Effect.Effect<void>;
    readonly isRemote: (threadId: ThreadId) => Effect.Effect<boolean>;
  }
>()("t3/preview/RemoteRequesters") {}

export const make = Effect.sync(() => {
  const remoteThreads = new Set<ThreadId>();
  return RemoteRequesters.of({
    note: (threadId, remote) =>
      Effect.sync(() => {
        if (remote) remoteThreads.add(threadId);
        else remoteThreads.delete(threadId);
      }),
    isRemote: (threadId) => Effect.sync(() => remoteThreads.has(threadId)),
  });
});

export const layer = Layer.effect(RemoteRequesters, make);
