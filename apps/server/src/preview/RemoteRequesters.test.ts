import { MessageId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as RemoteRequesters from "./RemoteRequesters.ts";

const threadId = ThreadId.make("thread-remote-requesters");
const desk = MessageId.make("message-desk");
const phone = MessageId.make("message-phone");

const setup = Effect.gen(function* () {
  const runs: Array<{ status: string; userMessageId: MessageId; startedAt: null }> = [];
  const requesters = yield* RemoteRequesters.make.pipe(
    Effect.provide(
      Layer.mock(ThreadManagementService.ThreadManagementService)({
        getThreadRecords: () => Effect.sync(() => ({ runs }) as never),
      }),
    ),
  );
  return { runs, requesters };
});

it.effect("a message queued from the phone counts only once its run starts", () =>
  Effect.gen(function* () {
    const { runs, requesters } = yield* setup;
    yield* requesters.note({ threadId, messageId: desk, remote: false });
    yield* requesters.note({ threadId, messageId: phone, remote: true });
    runs.push(
      { status: "running", userMessageId: desk, startedAt: null },
      { status: "queued", userMessageId: phone, startedAt: null },
    );
    expect(yield* requesters.isRemote(threadId)).toBe(false);
    runs[0]!.status = "completed";
    runs[1]!.status = "running";
    expect(yield* requesters.isRemote(threadId)).toBe(true);
  }),
);

it.effect("a message queued at the desktop leaves the phone's run on the phone", () =>
  Effect.gen(function* () {
    const { runs, requesters } = yield* setup;
    yield* requesters.note({ threadId, messageId: phone, remote: true });
    yield* requesters.note({ threadId, messageId: desk, remote: false });
    runs.push(
      { status: "running", userMessageId: phone, startedAt: null },
      { status: "queued", userMessageId: desk, startedAt: null },
    );
    expect(yield* requesters.isRemote(threadId)).toBe(true);
    // Answering a question of the running turn at the desktop moves it there.
    yield* requesters.note({ threadId, messageId: null, remote: false });
    expect(yield* requesters.isRemote(threadId)).toBe(false);
  }),
);

it.effect("a message from the phone that never reached the agent does not count", () =>
  Effect.gen(function* () {
    const { runs, requesters } = yield* setup;
    runs.push({ status: "running", userMessageId: desk, startedAt: null });
    yield* requesters.note({ threadId, messageId: desk, remote: false });
    yield* requesters.note({ threadId, messageId: phone, remote: true });
    // Still being dispatched: it may yet be queued.
    expect(yield* requesters.isRemote(threadId)).toBe(false);
    runs.push({ status: "queued", userMessageId: phone, startedAt: null });
    yield* requesters.accepted(threadId, phone);
    expect(yield* requesters.isRemote(threadId)).toBe(false);
    runs[1]!.status = "cancelled";
    expect(yield* requesters.isRemote(threadId)).toBe(false);
  }),
);

it.effect("a message steered from the phone into the desktop's turn moves it to the phone", () =>
  Effect.gen(function* () {
    const { runs, requesters } = yield* setup;
    runs.push({ status: "running", userMessageId: desk, startedAt: null });
    yield* requesters.note({ threadId, messageId: phone, remote: true });
    yield* requesters.accepted(threadId, phone);
    expect(yield* requesters.isRemote(threadId)).toBe(true);
  }),
);
