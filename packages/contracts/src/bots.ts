import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { RuntimeMode } from "./providerPolicy.ts";
import { ScheduledTaskUpsertSchedule } from "./scheduledTask.ts";

export const BotAppearance = Schema.Struct({
  color: Schema.Literals(["violet", "mint", "coral", "sky", "honey", "rose", "lime", "sand"]),
  face: Schema.Literals(["round", "smile", "calm", "bold"]),
  prop: Schema.Literals([
    "fan",
    "lens",
    "clap",
    "pencil",
    "book",
    "star",
    "flag",
    "flower",
    "brush",
    "letter",
    "none",
  ]),
});
export type BotAppearance = typeof BotAppearance.Type;
const appearance = Schema.optionalKey(
  Schema.NullOr(BotAppearance).pipe(Schema.catchDecoding(() => Effect.succeedSome(null))),
);

export const Bot = Schema.Struct({
  id: ProjectId,
  appearance,
  name: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
  homeThreadId: Schema.NullOr(ThreadId),
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  folderStatus: Schema.Literals(["ok", "missing", "unreadable"]),
  lookAround: Schema.Struct({
    enabled: Schema.Boolean,
    taskId: Schema.NullOr(ScheduledTaskId),
  }),
  createdAt: IsoDateTime,
});
export type Bot = typeof Bot.Type;

export const BotProfile = Schema.Struct({
  soul: Schema.String,
  memory: Schema.String,
  revision: TrimmedNonEmptyString,
  skills: Schema.Array(Schema.Struct({ name: Schema.String, description: Schema.String })),
  claudeSkillsWarning: Schema.NullOr(Schema.String),
});
export type BotProfile = typeof BotProfile.Type;

export const BotIdInput = Schema.Struct({ botId: ProjectId });

export const BotCreateInput = Schema.Struct({
  clientRequestId: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  soul: Schema.String,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  workspaceRoot: Schema.optionalKey(TrimmedNonEmptyString),
});
export type BotCreateInput = typeof BotCreateInput.Type;

export const BotUpdateInput = Schema.Struct({
  botId: ProjectId,
  name: Schema.optionalKey(TrimmedNonEmptyString),
  appearance,
  modelSelection: Schema.optionalKey(ModelSelection),
  runtimeMode: Schema.optionalKey(RuntimeMode),
});
export type BotUpdateInput = typeof BotUpdateInput.Type;

export const BotWriteProfileInput = Schema.Struct({
  botId: ProjectId,
  revision: TrimmedNonEmptyString,
  soul: Schema.optionalKey(Schema.String),
  memory: Schema.optionalKey(Schema.String),
});
export type BotWriteProfileInput = typeof BotWriteProfileInput.Type;

// Only these known, user-facing schedule errors can be displayed verbatim.
export const BOT_LOOK_AROUND_ERRORS = {
  interrupted: "見回りが中断されました。もう一度実行してください。",
  missingReport:
    "提案の保存を確認できませんでした。AI の接続と権限を確認して、もう一度実行してください。",
  storage:
    "提案を保存できませんでした。空き容量と書き込み権限を確認して、もう一度実行してください。",
} as const;

export const BotLookAroundInput = Schema.Struct({
  botId: ProjectId,
  enabled: Schema.Boolean,
  schedule: Schema.optionalKey(
    ScheduledTaskUpsertSchedule.pipe(
      Schema.refine(
        (schedule): schedule is Exclude<ScheduledTaskUpsertSchedule, { type: "webhook" }> =>
          schedule.type !== "webhook",
      ),
    ),
  ),
});
export type BotLookAroundInput = typeof BotLookAroundInput.Type;

export const BotSuggestionItem = Schema.Struct({
  title: TrimmedNonEmptyString.annotate({ description: "A short name for the proposed task." }),
  reason: TrimmedNonEmptyString.annotate({ description: "Why this task would help the user now." }),
  prompt: TrimmedNonEmptyString.annotate({
    description: "The exact message to send to the Bot only if the user accepts.",
  }),
});
export type BotSuggestionItem = typeof BotSuggestionItem.Type;

export const BotSuggestion = Schema.Struct({
  id: TrimmedNonEmptyString,
  botId: ProjectId,
  ...BotSuggestionItem.fields,
  createdAt: IsoDateTime,
});
export type BotSuggestion = typeof BotSuggestion.Type;

export class BotError extends Schema.TaggedError<BotError>()("BotError", {
  reason: Schema.Literals([
    "missing",
    "conflict",
    "rollback",
    "unsafe",
    "files",
    "invalid",
    "not-found",
    "exists",
    "service",
    "database",
    "unsupported",
    "home-mode",
  ]),
  file: Schema.optionalKey(Schema.String),
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.reason) {
      case "missing":
        return this.file
          ? this.file + " が見つかりません。ファイルを元の場所に戻して再読み込みしてください。"
          : "フォルダが見つかりません。";
      case "rollback":
        return "保存に失敗し、SOUL.md を元に戻せませんでした。SOUL.md と MEMORY.md の内容を確認してください。";
      case "conflict":
        return "役割か記憶が変更されました。最新の内容を読み込んでから、もう一度編集してください。";
      case "unsafe":
        return this.file
          ? this.file + " がリンクまたは想定外の種類です。ファイルとフォルダを確認してください。"
          : "安全のため、このファイルやリンクは開けません。";
      case "files":
        return (
          (this.file ?? "Bot のファイル") +
          " にアクセスできません。フォルダの権限を確認してください。"
        );
      case "invalid":
        return "Bot の設定を確認してください。";
      case "not-found":
        return "Bot が見つかりません。";
      case "exists":
        return "このフォルダはすでに Bot に登録されています。";
      case "service":
        return "Bot の操作を完了できませんでした。";
      case "database":
        return "Bot の登録情報にアクセスできません。";
      case "home-mode":
        return "ホームチャットの権限が Bot の設定を超えています。ホームチャットの権限を Bot と同じかそれ以下にして、もう一度「頼む」を押してください。";
      case "unsupported":
        return "このモデルでは利用できません。";
    }
  }
}
