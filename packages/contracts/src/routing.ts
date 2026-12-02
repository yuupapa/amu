import * as Schema from "effect/Schema";

import { IsoDateTime, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";

/**
 * Amu: the worker routing notebook. A rule says which CLI and model a kind of
 * worker task goes to. A rule starts in "confirm": every worker_start that
 * uses it waits for a person to approve the pick in Amu. After
 * ROUTING_AUTO_STREAK approvals in a row of the same rule version, it moves
 * to "auto" and starts without asking. Any correction sends it back.
 *
 * Approvals arrive only through the authenticated client RPCs below, never
 * through MCP, so an agent cannot approve its own pick.
 */
export const ROUTING_AUTO_STREAK = 5;

export const RoutingStage = Schema.Literals(["confirm", "auto"]);
export type RoutingStage = typeof RoutingStage.Type;

export const RoutingRuleOrigin = Schema.Literals(["learned", "user", "history"]);
export type RoutingRuleOrigin = typeof RoutingRuleOrigin.Type;

export const RoutingCategory = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  createdAt: IsoDateTime,
});
export type RoutingCategory = typeof RoutingCategory.Type;

export const RoutingRule = Schema.Struct({
  id: TrimmedNonEmptyString,
  categoryId: TrimmedNonEmptyString,
  /** Null applies to every project; a project's own rule wins over it. */
  projectId: Schema.NullOr(ProjectId),
  modelSelection: ModelSelection,
  stage: RoutingStage,
  /** Bumped by every change of target, stage demotion or manual edit; older cards expire. */
  version: Schema.Int,
  /** Approvals in a row of this version and target. */
  streak: Schema.Int,
  approvals: Schema.Int,
  corrections: Schema.Int,
  origin: RoutingRuleOrigin,
  lastUsedAt: Schema.NullOr(IsoDateTime),
  updatedAt: IsoDateTime,
});
export type RoutingRule = typeof RoutingRule.Type;

export const RoutingDecisionStatus = Schema.Literals([
  /** Waiting for a person. */
  "pending",
  /** A person approved the proposal as it was. */
  "approved",
  /** A person picked another CLI or model. */
  "changed",
  /** A person chose not to start this worker. */
  "declined",
  /** Nobody answered in time, the coordinator stopped waiting, or the rule changed. */
  "expired",
  /** Started without asking under an auto rule. */
  "auto",
]);
export type RoutingDecisionStatus = typeof RoutingDecisionStatus.Type;

export const RoutingDecision = Schema.Struct({
  id: TrimmedNonEmptyString,
  threadId: ThreadId,
  projectId: Schema.NullOr(ProjectId),
  categoryId: Schema.NullOr(TrimmedNonEmptyString),
  categoryLabel: TrimmedNonEmptyString,
  /** The start of the worker's task, for the card. */
  taskExcerpt: Schema.String,
  title: Schema.NullOr(Schema.String),
  ruleId: Schema.NullOr(TrimmedNonEmptyString),
  ruleVersion: Schema.NullOr(Schema.Int),
  proposed: ModelSelection,
  final: Schema.NullOr(ModelSelection),
  status: RoutingDecisionStatus,
  /** The worker's thread once it started. */
  childThreadId: Schema.NullOr(ThreadId),
  /** Set once a person corrected an auto start, so the card stops offering it. */
  correctedAt: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
  resolvedAt: Schema.NullOr(IsoDateTime),
});
export type RoutingDecision = typeof RoutingDecision.Type;

/** One kind of work in the draft built from past requests. */
export const RoutingDraftItem = Schema.Struct({
  id: TrimmedNonEmptyString,
  categoryLabel: TrimmedNonEmptyString,
  /** The CLI and model most often used for this kind of work. */
  modelSelection: ModelSelection,
  /** Requests of this kind that used modelSelection. */
  matching: Schema.Int,
  /** All requests of this kind. */
  total: Schema.Int,
  /** A few request excerpts, so the person can see what the kind means. */
  examples: Schema.Array(Schema.String),
  /** A rule for this kind already exists; adopting skips it. */
  hasRule: Schema.Boolean,
});
export type RoutingDraftItem = typeof RoutingDraftItem.Type;

export const RoutingDraftStatus = Schema.Literals(["building", "ready", "failed"]);
export type RoutingDraftStatus = typeof RoutingDraftStatus.Type;

/** A one-time draft of rules from past Amu history; nothing is used until adopted. */
export const RoutingDraft = Schema.Struct({
  status: RoutingDraftStatus,
  items: Schema.Array(RoutingDraftItem),
  /** Requests read from history and sent, as excerpts, to the sorting AI. */
  requestCount: Schema.Int,
  error: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
});
export type RoutingDraft = typeof RoutingDraft.Type;

export const RoutingState = Schema.Struct({
  enabled: Schema.Boolean,
  categories: Schema.Array(RoutingCategory),
  rules: Schema.Array(RoutingRule),
  /** Pending decisions, then the most recent others, newest first. */
  decisions: Schema.Array(RoutingDecision),
  draft: Schema.NullOr(RoutingDraft),
});
export type RoutingState = typeof RoutingState.Type;

export const RoutingSubscribeInput = Schema.Struct({});
export type RoutingSubscribeInput = typeof RoutingSubscribeInput.Type;

export const RoutingRespondInput = Schema.Struct({
  decisionId: TrimmedNonEmptyString,
  action: Schema.Literals(["approve", "change", "decline"]),
  /** Required for change. */
  modelSelection: Schema.optional(ModelSelection),
});
export type RoutingRespondInput = typeof RoutingRespondInput.Type;

/** After an auto start: send the rule back to confirm, or also stop the worker and redo it. */
export const RoutingCorrectInput = Schema.Struct({
  decisionId: TrimmedNonEmptyString,
  action: Schema.Literals(["confirm-next-time", "redo"]),
  /** Required for redo. */
  modelSelection: Schema.optional(ModelSelection),
});
export type RoutingCorrectInput = typeof RoutingCorrectInput.Type;

export const RoutingUpdateRuleInput = Schema.Struct({
  ruleId: TrimmedNonEmptyString,
  modelSelection: Schema.optional(ModelSelection),
  stage: Schema.optional(RoutingStage),
  categoryLabel: Schema.optional(TrimmedNonEmptyString),
});
export type RoutingUpdateRuleInput = typeof RoutingUpdateRuleInput.Type;

export const RoutingDeleteRuleInput = Schema.Struct({
  ruleId: TrimmedNonEmptyString,
});
export type RoutingDeleteRuleInput = typeof RoutingDeleteRuleInput.Type;

export const RoutingResetInput = Schema.Struct({});
export type RoutingResetInput = typeof RoutingResetInput.Type;

/** Build a draft from past requests. modelSelection is the AI that sorts them. */
export const RoutingBuildDraftInput = Schema.Struct({
  modelSelection: ModelSelection,
});
export type RoutingBuildDraftInput = typeof RoutingBuildDraftInput.Type;

/** Adopt the chosen draft items as rules; each starts in confirm. */
export const RoutingAdoptDraftInput = Schema.Struct({
  itemIds: Schema.Array(TrimmedNonEmptyString),
});
export type RoutingAdoptDraftInput = typeof RoutingAdoptDraftInput.Type;

export const RoutingDismissDraftInput = Schema.Struct({});
export type RoutingDismissDraftInput = typeof RoutingDismissDraftInput.Type;

export class RoutingError extends Schema.TaggedError<RoutingError>()("RoutingError", {
  message: Schema.String,
  decisionId: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {}
