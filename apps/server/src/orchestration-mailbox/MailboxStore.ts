// Portions adapted from Orca (https://github.com/stablyai/orca),
// src/main/runtime/orchestration/db.ts (messages and per-recipient delivery).
// Copyright (c) 2026 Lovecast Inc. MIT License; see ./ORCA-LICENSE.

import type { ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

export type MailboxMessageKind = "note" | "question" | "answer";

export interface MailboxMessage {
  readonly messageId: string;
  readonly senderThreadId: ThreadId;
  readonly recipientThreadId: ThreadId;
  readonly kind: MailboxMessageKind;
  readonly replyTo: string | null;
  readonly text: string;
  readonly createdAt: string;
  readonly readAt: string | null;
}

export interface MailboxWakeState {
  /** The pointer message last queued on the recipient. */
  readonly pointerMessageId: string;
  /** The newest message (by rowid) that pointer was queued for. */
  readonly wokenForRowid: number;
}

interface MessageRow {
  readonly message_id: string;
  readonly sender_thread_id: string;
  readonly recipient_thread_id: string;
  readonly kind: string;
  readonly reply_to: string | null;
  readonly text: string;
  readonly created_at: string;
  readonly read_at: string | null;
}

const toMessage = (row: MessageRow): MailboxMessage => ({
  messageId: row.message_id,
  senderThreadId: row.sender_thread_id as ThreadId,
  recipientThreadId: row.recipient_thread_id as ThreadId,
  kind: row.kind as MailboxMessageKind,
  replyTo: row.reply_to,
  text: row.text,
  createdAt: row.created_at,
  readAt: row.read_at,
});

/** At most this many messages per mailbox_check; the rest wait for the next. */
export const MAILBOX_CHECK_BATCH = 50;

const MessageIdsJson = Schema.fromJsonString(Schema.Array(Schema.String));
const decodeMessageIds = Schema.decodeUnknownEffect(MessageIdsJson);
const encodeMessageIds = Schema.encodeEffect(MessageIdsJson);

/**
 * Durable messages between a coordinator and its workers, plus the one live
 * thing that is not durable: an agent_ask blocked on its answer. Everything a
 * restart must not lose (unread messages, which wake covered which mail) is
 * in SQLite; a blocked ask lost to a restart finds its answer through
 * mailbox_check after the wake.
 *
 * The tables are created here rather than by a numbered migration: the fork's
 * migration ids have collided with upstream's before (see amuForkMigrations).
 */
export class MailboxStore extends Context.Service<
  MailboxStore,
  {
    /**
     * Inserts once per id. A retry gets the row the first attempt wrote; a
     * different message under a reused id is a conflict and is not stored.
     */
    readonly put: (
      message: Omit<MailboxMessage, "readAt">,
    ) => Effect.Effect<{ readonly message: MailboxMessage; readonly conflict: boolean }>;
    readonly get: (messageId: string) => Effect.Effect<MailboxMessage | null>;
    readonly answerTo: (questionId: string) => Effect.Effect<MailboxMessage | null>;
    readonly markRead: (messageId: string) => Effect.Effect<void>;
    /**
     * Up to MAILBOX_CHECK_BATCH unread messages, now marked read. With a
     * request key, a retry returns the batch the first call took (even an
     * empty one) instead of new mail.
     */
    readonly takeUnread: (
      recipient: ThreadId,
      requestKey: string | null,
    ) => Effect.Effect<{
      readonly messages: ReadonlyArray<MailboxMessage>;
      readonly hasMore: boolean;
    }>;
    /** Unread mail waiting for the recipient, without marking any of it read. */
    readonly countUnread: (recipient: ThreadId) => Effect.Effect<number>;
    readonly newestUnread: (
      recipient: ThreadId,
    ) => Effect.Effect<{ readonly rowid: number; readonly senderThreadId: ThreadId } | null>;
    readonly wakeState: (recipient: ThreadId) => Effect.Effect<MailboxWakeState | null>;
    readonly recordWake: (recipient: ThreadId, state: MailboxWakeState) => Effect.Effect<void>;
    readonly recipientsWithUnread: Effect.Effect<ReadonlyArray<ThreadId>>;
    /** Forgets read messages and check receipts older than the cutoff. */
    readonly prune: (olderThan: DateTime.Utc) => Effect.Effect<void>;
    /** Registers (or joins) the waiter for a blocked agent_ask. */
    readonly awaitAnswer: (questionId: string) => Effect.Effect<Deferred.Deferred<string>>;
    readonly forgetWaiter: (
      questionId: string,
      waiter: Deferred.Deferred<string>,
    ) => Effect.Effect<void>;
    /** True when a blocked agent_ask took the answer. */
    readonly offerAnswer: (questionId: string, answer: string) => Effect.Effect<boolean>;
  }
>()("t3/orchestration-mailbox/MailboxStore") {}

export const layer = Layer.effect(
  MailboxStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      CREATE TABLE IF NOT EXISTS amu_mailbox_messages (
        message_id TEXT PRIMARY KEY,
        sender_thread_id TEXT NOT NULL,
        recipient_thread_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        reply_to TEXT,
        text TEXT NOT NULL,
        created_at TEXT NOT NULL,
        read_at TEXT,
        read_request_key TEXT
      )
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS amu_mailbox_unread
      ON amu_mailbox_messages (recipient_thread_id, read_at)
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS amu_mailbox_reply_to ON amu_mailbox_messages (reply_to)
    `;
    yield* sql`
      CREATE TABLE IF NOT EXISTS amu_mailbox_wakes (
        recipient_thread_id TEXT PRIMARY KEY,
        pointer_message_id TEXT NOT NULL,
        woken_for_rowid INTEGER NOT NULL DEFAULT 0
      )
    `;
    yield* sql`
      CREATE TABLE IF NOT EXISTS amu_mailbox_checks (
        recipient_thread_id TEXT NOT NULL,
        request_key TEXT NOT NULL,
        message_ids_json TEXT NOT NULL,
        has_more INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (recipient_thread_id, request_key)
      )
    `;
    const waiters = new Map<string, Deferred.Deferred<string>>();
    const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

    const get = (messageId: string) =>
      sql<MessageRow>`SELECT * FROM amu_mailbox_messages WHERE message_id = ${messageId}`.pipe(
        Effect.orDie,
        Effect.map((rows) => (rows[0] === undefined ? null : toMessage(rows[0]))),
      );

    return {
      put: (message) =>
        Effect.gen(function* () {
          yield* sql`
            INSERT OR IGNORE INTO amu_mailbox_messages
              (message_id, sender_thread_id, recipient_thread_id, kind, reply_to, text, created_at)
            VALUES (${message.messageId}, ${message.senderThreadId}, ${message.recipientThreadId},
              ${message.kind}, ${message.replyTo}, ${message.text}, ${message.createdAt})
          `.pipe(Effect.orDie);
          const stored = (yield* get(message.messageId))!;
          const conflict =
            stored.senderThreadId !== message.senderThreadId ||
            stored.recipientThreadId !== message.recipientThreadId ||
            stored.kind !== message.kind ||
            stored.replyTo !== message.replyTo ||
            stored.text !== message.text;
          return { message: stored, conflict };
        }),
      get,
      answerTo: (questionId) =>
        sql<MessageRow>`
          SELECT * FROM amu_mailbox_messages
          WHERE reply_to = ${questionId} AND kind = 'answer'
          ORDER BY rowid LIMIT 1
        `.pipe(
          Effect.orDie,
          Effect.map((rows) => (rows[0] === undefined ? null : toMessage(rows[0]))),
        ),
      markRead: (messageId) =>
        Effect.gen(function* () {
          const now = yield* nowIso;
          yield* sql`
            UPDATE amu_mailbox_messages SET read_at = ${now}
            WHERE message_id = ${messageId} AND read_at IS NULL
          `.pipe(Effect.orDie);
        }),
      takeUnread: (recipient, requestKey) =>
        sql
          .withTransaction(
            Effect.gen(function* () {
              if (requestKey !== null) {
                const receipt = yield* sql<{
                  readonly message_ids_json: string;
                  readonly has_more: number;
                }>`
                  SELECT message_ids_json, has_more FROM amu_mailbox_checks
                  WHERE recipient_thread_id = ${recipient} AND request_key = ${requestKey}
                `;
                if (receipt[0] !== undefined) {
                  const ids = yield* decodeMessageIds(receipt[0].message_ids_json);
                  const rows =
                    ids.length === 0
                      ? []
                      : yield* sql<MessageRow>`
                          SELECT * FROM amu_mailbox_messages
                          WHERE message_id IN ${sql.in(ids)} ORDER BY rowid
                        `;
                  return { messages: rows.map(toMessage), hasMore: receipt[0].has_more === 1 };
                }
              }
              const unread = yield* sql<MessageRow>`
                SELECT * FROM amu_mailbox_messages
                WHERE recipient_thread_id = ${recipient} AND read_at IS NULL
                ORDER BY rowid LIMIT ${MAILBOX_CHECK_BATCH + 1}
              `;
              const batch = unread.slice(0, MAILBOX_CHECK_BATCH);
              const hasMore = unread.length > MAILBOX_CHECK_BATCH;
              const now = yield* nowIso;
              const ids = batch.map((row) => row.message_id);
              if (ids.length > 0) {
                yield* sql`
                  UPDATE amu_mailbox_messages SET read_at = ${now}, read_request_key = ${requestKey}
                  WHERE message_id IN ${sql.in(ids)}
                `;
              }
              if (requestKey !== null) {
                const idsJson = yield* encodeMessageIds(ids);
                yield* sql`
                  INSERT INTO amu_mailbox_checks
                    (recipient_thread_id, request_key, message_ids_json, has_more, created_at)
                  VALUES (${recipient}, ${requestKey}, ${idsJson}, ${hasMore ? 1 : 0}, ${now})
                `;
              }
              return {
                messages: batch.map((row) => toMessage({ ...row, read_at: now })),
                hasMore,
              };
            }),
          )
          .pipe(Effect.orDie),
      countUnread: (recipient) =>
        sql<{ readonly unread: number }>`
          SELECT COUNT(*) AS unread FROM amu_mailbox_messages
          WHERE recipient_thread_id = ${recipient} AND read_at IS NULL
        `.pipe(
          Effect.orDie,
          Effect.map((rows) => Number(rows[0]?.unread ?? 0)),
        ),
      newestUnread: (recipient) =>
        sql<{ readonly rowid: number; readonly sender_thread_id: string }>`
          SELECT rowid, sender_thread_id FROM amu_mailbox_messages
          WHERE recipient_thread_id = ${recipient} AND read_at IS NULL
          ORDER BY rowid DESC LIMIT 1
        `.pipe(
          Effect.orDie,
          Effect.map((rows) =>
            rows[0] === undefined
              ? null
              : { rowid: rows[0].rowid, senderThreadId: rows[0].sender_thread_id as ThreadId },
          ),
        ),
      wakeState: (recipient) =>
        sql<{ readonly pointer_message_id: string; readonly woken_for_rowid: number }>`
          SELECT pointer_message_id, woken_for_rowid FROM amu_mailbox_wakes
          WHERE recipient_thread_id = ${recipient}
        `.pipe(
          Effect.orDie,
          Effect.map((rows) =>
            rows[0] === undefined
              ? null
              : {
                  pointerMessageId: rows[0].pointer_message_id,
                  wokenForRowid: rows[0].woken_for_rowid,
                },
          ),
        ),
      recordWake: (recipient, state) =>
        sql`
          INSERT INTO amu_mailbox_wakes (recipient_thread_id, pointer_message_id, woken_for_rowid)
          VALUES (${recipient}, ${state.pointerMessageId}, ${state.wokenForRowid})
          ON CONFLICT (recipient_thread_id) DO UPDATE SET
            pointer_message_id = excluded.pointer_message_id,
            woken_for_rowid = excluded.woken_for_rowid
        `.pipe(Effect.orDie, Effect.asVoid),
      recipientsWithUnread: sql<{ readonly recipient_thread_id: string }>`
        SELECT DISTINCT recipient_thread_id FROM amu_mailbox_messages WHERE read_at IS NULL
      `.pipe(
        Effect.orDie,
        Effect.map((rows) => rows.map((row) => row.recipient_thread_id as ThreadId)),
      ),
      prune: (olderThan) =>
        Effect.gen(function* () {
          const cutoff = DateTime.formatIso(olderThan);
          yield* sql`
            DELETE FROM amu_mailbox_messages WHERE read_at IS NOT NULL AND read_at < ${cutoff}
          `;
          yield* sql`DELETE FROM amu_mailbox_checks WHERE created_at < ${cutoff}`;
        }).pipe(Effect.orDie),
      awaitAnswer: (questionId) =>
        Effect.gen(function* () {
          const existing = waiters.get(questionId);
          if (existing !== undefined) return existing;
          const deferred = yield* Deferred.make<string>();
          waiters.set(questionId, deferred);
          return deferred;
        }),
      forgetWaiter: (questionId, waiter) =>
        Effect.sync(() => {
          if (waiters.get(questionId) === waiter) waiters.delete(questionId);
        }),
      offerAnswer: (questionId, answer) =>
        Effect.gen(function* () {
          const waiter = waiters.get(questionId);
          if (waiter === undefined) return false;
          waiters.delete(questionId);
          return yield* Deferred.succeed(waiter, answer);
        }),
    };
  }),
);
