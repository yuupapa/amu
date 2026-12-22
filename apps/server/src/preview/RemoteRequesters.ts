/**
 * RemoteRequesters: whether the user is driving a thread from another device,
 * such as the T3 Code phone app over T3 Connect. Amu Gallery and Creator open in
 * this computer's desktop windows, which other clients never list; for these
 * threads they open as a server tab instead, which every client can stream.
 *
 * A message still waiting in the thread's queue does not count, so queueing from
 * the phone never moves what a run started at the desktop opens.
 *
 * Kept in memory: after a restart a thread counts as local until its next message.
 */
import type { MessageId, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";

export class RemoteRequesters extends Context.Service<
  RemoteRequesters,
  {
    /** Records where a user's message came from; `messageId` is null for an answer to a request. */
    readonly note: (input: {
      readonly threadId: ThreadId;
      readonly messageId: MessageId | null;
      readonly remote: boolean;
    }) => Effect.Effect<void>;
    /** Where the user's newest message or answer that is not queued came from. */
    readonly isRemote: (threadId: ThreadId) => Effect.Effect<boolean>;
  }
>()("t3/preview/RemoteRequesters") {}

interface Note {
  readonly messageId: MessageId | null;
  readonly remote: boolean;
}

/** Newest notes kept per thread; far more than a queue holds. */
const NOTES_PER_THREAD = 50;

export const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const notesByThread = new Map<ThreadId, ReadonlyArray<Note>>();
  return RemoteRequesters.of({
    note: ({ threadId, messageId, remote }) =>
      Effect.sync(() => {
        const notes = notesByThread.get(threadId) ?? [];
        // A thread only ever used at the desktop needs no notes.
        if (!remote && notes.length === 0) return;
        notesByThread.set(threadId, [...notes, { messageId, remote }].slice(-NOTES_PER_THREAD));
      }),
    isRemote: Effect.fn("RemoteRequesters.isRemote")(function* (threadId) {
      const notes = notesByThread.get(threadId) ?? [];
      if (!notes.some((note) => note.remote)) return false;
      const queued = yield* threads.getThreadRecords(threadId, ["runs"]).pipe(
        Effect.map(
          ({ runs }) =>
            new Set(runs.filter((run) => run.status === "queued").map((run) => run.userMessageId)),
        ),
        Effect.orElseSucceed(() => new Set<MessageId>()),
      );
      return (
        notes.findLast((note) => note.messageId === null || !queued.has(note.messageId))?.remote ??
        false
      );
    }),
  });
});

export const layer = Layer.effect(RemoteRequesters, make);
