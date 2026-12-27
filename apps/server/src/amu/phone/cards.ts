import type { PhoneCard } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const itemSchema = Schema.Struct({
  type: Schema.String,
  prompt: Schema.optional(Schema.String),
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
export function presentRequest(input: unknown): Omit<PhoneCard, "threadId" | "at"> {
  const item = Schema.decodeUnknownSync(itemSchema)(input);
  if (item.type === "secret_request") return { kind: "secret", text: "秘密情報の入力が必要です" };
  if (item.type === "approval_request" && item.prompt?.trim() && safeText(item.prompt))
    return { kind: "approval", text: item.prompt };
  const q = item.questions?.[0];
  if (
    item.type === "user_input_request" &&
    q &&
    item.questions?.length === 1 &&
    !q.multiSelect &&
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
    text:
      item.questions?.map((q) => safeText(q.question) ?? "チャットで確認してください").join("\n") ||
      "チャットで内容を確認してください",
  };
}
