import {
  ROUTING_AUTO_STREAK,
  type ModelSelection,
  type ProjectId,
  type RoutingCategory,
  type RoutingRule,
} from "@t3tools/contracts";

/** The label a worker gets when the coordinator gives neither a category nor a role. */
export const DEFAULT_ROUTING_LABEL = "その他";

const ROLE_LABELS: Record<string, string> = {
  implementation: "実装",
  research: "調査",
  review: "レビュー",
  design: "設計",
  test: "テスト",
  general: DEFAULT_ROUTING_LABEL,
};

/** The category label for a worker_start: its category, else its role's label. */
export function routingLabel(category: string | undefined, role: string | undefined): string {
  const named = category?.trim();
  if (named !== undefined && named.length > 0) return named;
  return (role === undefined ? undefined : ROLE_LABELS[role]) ?? DEFAULT_ROUTING_LABEL;
}

/** Labels that differ only in width, case or spacing are one category. */
export function normalizeRoutingLabel(label: string): string {
  return label.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " ");
}

export function findCategory(
  categories: ReadonlyArray<RoutingCategory>,
  label: string,
): RoutingCategory | undefined {
  const wanted = normalizeRoutingLabel(label);
  return categories.find((category) => normalizeRoutingLabel(category.label) === wanted);
}

/** A project's own rule wins over the rule for every project. */
export function pickRule(
  rules: ReadonlyArray<RoutingRule>,
  categoryId: string,
  projectId: ProjectId | null,
): RoutingRule | undefined {
  const forCategory = rules.filter((rule) => rule.categoryId === categoryId);
  return (
    (projectId === null ? undefined : forCategory.find((rule) => rule.projectId === projectId)) ??
    forCategory.find((rule) => rule.projectId === null)
  );
}

/** Same CLI instance and model. Options (effort and such) do not make a different pick. */
export function sameSelection(left: ModelSelection, right: ModelSelection): boolean {
  return left.instanceId === right.instanceId && left.model === right.model;
}

/**
 * A person confirmed `final` for a worker under this rule. The same target
 * extends the streak and may earn auto; another target is a correction.
 */
export function ruleAfterConfirmation(
  rule: RoutingRule,
  final: ModelSelection,
  now: string,
): RoutingRule {
  if (!sameSelection(rule.modelSelection, final)) {
    return ruleAfterCorrection(rule, final, now, { approved: true });
  }
  const streak = rule.streak + 1;
  return {
    ...rule,
    // Keep the newest options the person approved with.
    modelSelection: final,
    streak,
    approvals: rule.approvals + 1,
    stage: rule.stage === "auto" || streak >= ROUTING_AUTO_STREAK ? "auto" : "confirm",
    lastUsedAt: now,
    updatedAt: now,
  };
}

/**
 * Any correction sends the rule back to confirm with a new version, so cards
 * shown for the old version can no longer count toward auto.
 */
export function ruleAfterCorrection(
  rule: RoutingRule,
  target: ModelSelection,
  now: string,
  options: { readonly approved: boolean },
): RoutingRule {
  return {
    ...rule,
    modelSelection: target,
    stage: "confirm",
    version: rule.version + 1,
    streak: 0,
    approvals: rule.approvals + (options.approved ? 1 : 0),
    corrections: rule.corrections + 1,
    lastUsedAt: now,
    updatedAt: now,
  };
}

/** The first rule for a category, from the first pick a person confirmed. */
export function newRule(input: {
  readonly id: string;
  readonly categoryId: string;
  readonly target: ModelSelection;
  readonly now: string;
}): RoutingRule {
  return {
    id: input.id,
    categoryId: input.categoryId,
    projectId: null,
    modelSelection: input.target,
    stage: "confirm",
    version: 1,
    streak: 1,
    approvals: 1,
    corrections: 0,
    origin: "learned",
    lastUsedAt: input.now,
    updatedAt: input.now,
  };
}

/** The first characters of a worker task, for the approval card. */
export function taskExcerpt(task: string, max = 400): string {
  const flat = task.trim().replace(/\s+/gu, " ");
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}
