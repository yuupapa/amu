/**
 * RemoteRequesters: whether the user is driving a thread from another device,
 * such as the T3 Code phone app over T3 Connect. Amu Gallery and Creator open in
 * this computer's desktop windows, which other clients never list; for these
 * threads they open as a server tab instead, which every client can stream.
 *
 * Only a message that reached the agent counts: its run started, or it was
 * accepted into the running turn. One still being dispatched, queued, or
 * cancelled before it ran never moves what the running turn opens.
 *
 * Kept in memory: after a restart a thread counts as local until its next message.
 */
import type { MessageId, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import * as Layer from "effect/Layer";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";

export class RemoteRequesters extends Context.Service<
  RemoteRequesters,
  {
    readonly answer: <A, E, R>(
      threadId: ThreadId,
      remote: boolean,
      dispatch: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, R>;
    /** Records where a user's message came from; `messageId` is null for an answer to a request. */
    readonly note: (input: {
      readonly threadId: ThreadId;
      readonly messageId: MessageId | null;
      readonly remote: boolean;
    }) => Effect.Effect<void>;
    /** The message's dispatch committed. Until then only a started run makes it count. */
    readonly accepted: (threadId: ThreadId, messageId: MessageId) => Effect.Effect<void>;
    /** Where the user's newest message or answer that reached the agent came from. */
    readonly isRemote: (threadId: ThreadId) => Effect.Effect<boolean>;
  }
>()("t3/preview/RemoteRequesters") {}

interface Note {
  readonly messageId: MessageId | null;
  readonly remote: boolean;
  readonly accepted: boolean;
}

/** Newest notes kept per thread; far more than a queue holds. */
const NOTES_PER_THREAD = 50;

export const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const notesByThread = new Map<ThreadId, ReadonlyArray<Note>>();
  // Serialize answers with routing reads: a provider may open a window
  // before the accepting dispatch returns. Never publish speculative notes.
  const gates = new Map<ThreadId, { lock: Semaphore.Semaphore; users: number }>();
  const serialized = <A, E, R>(id: ThreadId, work: Effect.Effect<A, E, R>) =>
    Effect.suspend(() => {
      const gate = gates.get(id) ?? { lock: Semaphore.makeUnsafe(1), users: 0 };
      gates.set(id, gate);
      gate.users++;
      return gate.lock.withPermit(work).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (--gate.users === 0) gates.delete(id);
          }),
        ),
      );
    });
  const note: RemoteRequesters["Service"]["note"] = ({ threadId, messageId, remote }) =>
    Effect.sync(() => {
      const notes = notesByThread.get(threadId) ?? [];
      // A thread only ever used at the desktop needs no notes.
      if (!remote && notes.length === 0) return;
      notesByThread.set(
        threadId,
        [...notes, { messageId, remote, accepted: messageId === null }].slice(-NOTES_PER_THREAD),
      );
    });
  return RemoteRequesters.of({
    note,
    answer: (threadId, remote, dispatch) =>
      serialized(
        threadId,
        dispatch.pipe(Effect.tap(() => note({ threadId, messageId: null, remote }))),
      ),
    accepted: (threadId, messageId) =>
      Effect.sync(() => {
        const notes = notesByThread.get(threadId);
        if (notes === undefined) return;
        notesByThread.set(
          threadId,
          notes.map((note) => (note.messageId === messageId ? { ...note, accepted: true } : note)),
        );
      }),
    isRemote: Effect.fn("RemoteRequesters.isRemote")(function* (threadId) {
      return yield* serialized(
        threadId,
        Effect.gen(function* () {
          const notes = notesByThread.get(threadId) ?? [];
          if (!notes.some((note) => note.remote)) return false;
          const reached = yield* threads.getThreadRecords(threadId, ["runs"]).pipe(
            Effect.map(
              ({ runs }) =>
                new Map(
                  runs.map((run) => [
                    run.userMessageId,
                    run.status !== "queued" &&
                      !(run.status === "cancelled" && run.startedAt === null),
                  ]),
                ),
            ),
            Effect.orElseSucceed(() => new Map<MessageId, boolean>()),
          );
          // A message without a run of its own was steered into the running turn.
          return (
            notes.findLast((note) =>
              note.messageId === null ? true : (reached.get(note.messageId) ?? note.accepted),
            )?.remote ?? false
          );
        }),
      );
    }),
  });
});

export const layer = Layer.effect(RemoteRequesters, make);
