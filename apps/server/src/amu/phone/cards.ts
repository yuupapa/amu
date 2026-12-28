import type { PhoneCard } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export const itemSchema = Schema.Struct({
  type: Schema.String,
  prompt: Schema.optional(Schema.String),
  requestKind: Schema.optional(Schema.String),
  providerTurnId: Schema.optional(Schema.NullOr(Schema.String)),
  nativeItemRef: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        driver: Schema.String,
        nativeId: Schema.NullOr(Schema.String),
        strength: Schema.String,
      }),
    ),
  ),
  questions: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        question: Schema.String,
        multiSelect: Schema.optional(Schema.Boolean),
        allowCustomAnswer: Schema.optional(Schema.Boolean),
        options: Schema.Array(
          Schema.Struct({
            label: Schema.String,
            description: Schema.String,
            value: Schema.optional(Schema.String),
          }),
        ),
      }),
    ),
  ),
});
export function safeText(text: string) {
  return text.length > 16000 ||
    /(?:bearer\s+|(?:token|password|secret|api[_-]?key|authorization|credential)["'\s]*[:=]|sk-[\w-]{12,}|gh[pousr]_|-----BEGIN .*PRIVATE KEY|eyJ[\w-]+\.[\w-]+\.|\/api\/assets\/)/i.test(
      text,
    )
    ? null
    : text;
}
export interface OperationRow {
  readonly type: string;
  readonly value: unknown;
}

export function presentRequest<T extends typeof itemSchema.Type>(
  item: T,
  operations: readonly OperationRow[] = [],
): Omit<PhoneCard, "threadId" | "at"> {
  if (item.type === "secret_request") return { kind: "secret", text: "秘密情報の入力が必要です" };
  if (item.type === "approval_request") {
    const chat = { kind: "chat", text: "チャットで確認してください" } as const;
    const driver = item.nativeItemRef?.driver;
    const op = operations.length === 1 ? operations[0] : undefined;
    if (
      !item.prompt?.trim() ||
      !safeText(item.prompt) ||
      !op ||
      typeof op.value !== "string" ||
      !op.value.trim() ||
      !safeText(op.value) ||
      (driver !== "codex" && driver !== "claudeAgent")
    )
      return chat;
    if (item.requestKind === "command" && op.type === "command_execution") {
      return {
        kind: "approval",
        text: item.prompt,
        operation: { kind: "command", value: op.value },
      };
    }
    if (item.requestKind === "file-change" && op.type === "file_change") {
      // Codex projects only changes[0]. Never authorize an unknown set of files.
      if (driver === "codex") return { ...chat, operation: { kind: "file", value: op.value } };
      if (!/ result$/i.test(op.value))
        return {
          kind: "approval",
          text: item.prompt,
          operation: { kind: "file", value: op.value },
        };
    }
    return chat;
  }
  const q = item.questions?.[0];
  if (
    item.type === "user_input_request" &&
    q &&
    item.questions?.length === 1 &&
    !q.multiSelect &&
    (q.allowCustomAnswer !== false || q.options.length > 0) &&
    safeText(JSON.stringify(q))
  ) {
    return {
      kind: "question",
      text: q.question,
      questionId: q.id,
      options: q.options,
      custom: q.allowCustomAnswer !== false,
    };
  }
  return {
    kind: "chat",
    ...(item.type === "user_input_request" && item.questions && item.questions.length > 1
      ? { questionCount: item.questions.length }
      : {}),
    text:
      item.questions?.map((q) => safeText(q.question) ?? "チャットで確認してください").join("\n") ||
      "チャットで内容を確認してください",
  };
}
