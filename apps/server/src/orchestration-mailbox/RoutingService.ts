import {
  ModelSelection,
  RoutingError,
  type ProjectId,
  type RoutingCategory,
  type RoutingCorrectInput,
  type RoutingDecision,
  type RoutingDecisionStatus,
  RoutingDraft,
  type RoutingDraftItem,
  type RoutingRespondInput,
  type RoutingRule,
  type RoutingState,
  type RoutingUpdateRuleInput,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import {
  findCategory,
  newRule,
  pickRule,
  ruleAfterConfirmation,
  ruleAfterCorrection,
  normalizeRoutingLabel,
  sameSelection,
  taskExcerpt,
} from "./routingRules.ts";
import { aggregateDraft, DRAFT_BATCH_SIZE, readHistory } from "./routingDraft.ts";

/** Sorts request excerpts into kinds of work; the caller supplies the AI. */
export type Categorize = (input: {
  readonly tasks: ReadonlyArray<{ readonly id: string; readonly text: string }>;
  readonly knownCategories: ReadonlyArray<string>;
}) => Effect.Effect<ReadonlyArray<{ readonly id: string; readonly category: string }>, string>;

/** How long worker_start waits for a person to answer an approval card. */
export const ROUTING_WAIT_SECONDS = 600;
/** Answered decisions kept in the state for the cards and the notebook. */
const RECENT_DECISIONS = 30;

/** What worker_start should do after routing. */
export type RouteOutcome =
  | {
      readonly kind: "start";
      readonly modelSelection: ModelSelection;
      readonly decisionId: string | null;
      readonly auto: boolean;
    }
  | { readonly kind: "declined"; readonly decisionId: string }
  | { readonly kind: "expired"; readonly decisionId: string; readonly reason: string };

export interface RouteInput {
  readonly decisionId: string;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId | null;
  readonly categoryLabel: string;
  /** The coordinator's own pick. Only a proposal: it never skips a confirm rule. */
  readonly explicit: ModelSelection | undefined;
  /** Settings → Orchestration's pick, used when there is no rule and no explicit pick. */
  readonly fallback: ModelSelection;
  readonly task: string;
  readonly title: string | null;
  readonly role: string | null;
  readonly workspace: "new" | "current";
  readonly waitSeconds?: number;
}

/** A worker the user asked to redo with another CLI, as first requested. */
export interface RedoSpec {
  readonly decision: RoutingDecision;
  readonly task: string;
  readonly title: string | null;
  readonly role: string | null;
  readonly workspace: "new" | "current";
  readonly modelSelection: ModelSelection;
}

type Resolution =
  | { readonly kind: "start"; readonly modelSelection: ModelSelection }
  | { readonly kind: "declined" }
  | { readonly kind: "expired"; readonly reason: string };

interface DecisionRow {
  readonly decision_id: string;
  readonly thread_id: string;
  readonly project_id: string | null;
  readonly category_id: string | null;
  readonly category_label: string;
  readonly task_text: string;
  readonly title: string | null;
  readonly role: string | null;
  readonly workspace: string;
  readonly rule_id: string | null;
  readonly rule_version: number | null;
  readonly proposed_json: string;
  readonly final_json: string | null;
  readonly status: string;
  readonly child_thread_id: string | null;
  readonly corrected_at: string | null;
  readonly redo_json: string | null;
  readonly redo_taken_at: string | null;
  readonly redo_command_id: string | null;
  readonly created_at: string;
  readonly resolved_at: string | null;
}

interface RuleRow {
  readonly rule_id: string;
  readonly category_id: string;
  readonly project_id: string | null;
  readonly model_selection_json: string;
  readonly stage: string;
  readonly version: number;
  readonly streak: number;
  readonly approvals: number;
  readonly corrections: number;
  readonly origin: string;
  readonly last_used_at: string | null;
  readonly updated_at: string;
}

interface CategoryRow {
  readonly category_id: string;
  readonly label: string;
  readonly created_at: string;
}

const SelectionJson = Schema.fromJsonString(ModelSelection);
const decodeSelection = Schema.decodeUnknownSync(SelectionJson);
const encodeSelection = Schema.encodeSync(SelectionJson);

const toRule = (row: RuleRow): RoutingRule => ({
  id: row.rule_id,
  categoryId: row.category_id,
  projectId: row.project_id as ProjectId | null,
  modelSelection: decodeSelection(row.model_selection_json),
  stage: row.stage === "auto" ? "auto" : "confirm",
  version: row.version,
  streak: row.streak,
  approvals: row.approvals,
  corrections: row.corrections,
  origin: row.origin === "user" || row.origin === "history" ? row.origin : "learned",
  lastUsedAt: row.last_used_at,
  updatedAt: row.updated_at,
});

const toDecision = (row: DecisionRow): RoutingDecision => ({
  id: row.decision_id,
  threadId: row.thread_id as ThreadId,
  projectId: row.project_id as ProjectId | null,
  categoryId: row.category_id,
  categoryLabel: row.category_label,
  taskExcerpt: taskExcerpt(row.task_text),
  title: row.title,
  ruleId: row.rule_id,
  ruleVersion: row.rule_version,
  proposed: decodeSelection(row.proposed_json),
  final: row.final_json === null ? null : decodeSelection(row.final_json),
  status: row.status as RoutingDecisionStatus,
  childThreadId: row.child_thread_id as ThreadId | null,
  correctedAt: row.corrected_at,
  createdAt: row.created_at,
  resolvedAt: row.resolved_at,
});

const routingError = (message: string, decisionId?: string) =>
  new RoutingError({ message, ...(decisionId === undefined ? {} : { decisionId }) });

/**
 * The worker routing notebook. worker_start asks it which CLI a worker gets;
 * a confirm rule makes worker_start wait here until a person answers through
 * the client RPCs. The tables are created here rather than by a numbered
 * migration, like the mailbox's (see amuForkMigrations).
 *
 * One instance serves both transports: the MCP tool waits on a deferred that
 * the WebSocket RPC completes.
 */
export class RoutingService extends Context.Service<
  RoutingService,
  {
    readonly route: (input: RouteInput) => Effect.Effect<RouteOutcome, RoutingError>;
    /** Records the worker thread a started decision produced. */
    readonly attachChild: (decisionId: string, childThreadId: ThreadId) => Effect.Effect<void>;
    /** Records a worker that started outside the notebook (the redo of a correction). */
    readonly recordRedo: (input: {
      readonly decisionId: string;
      readonly spec: RedoSpec;
      readonly threadId: ThreadId;
    }) => Effect.Effect<void>;
    /**
     * The redo a person asked for, for one worker_start. A retry of that same
     * worker_start (same commandId) gets it again; any other is refused.
     */
    readonly takeRedo: (
      threadId: ThreadId,
      decisionId: string,
      commandId: string,
    ) => Effect.Effect<RedoSpec | null, RoutingError>;
    /**
     * Withdraws a redo whose coordinator could not be told, so the person can
     * ask again. The rule keeps its demotion to confirm.
     */
    readonly withdrawRedo: (decisionId: string) => Effect.Effect<void>;
    /** Hands a taken redo back when its worker_start failed before starting anything. */
    readonly releaseRedo: (decisionId: string, commandId: string) => Effect.Effect<void>;
    readonly state: (enabled: boolean) => Effect.Effect<RoutingState>;
    readonly changes: (enabled: Effect.Effect<boolean>) => Stream.Stream<RoutingState>;
    readonly respond: (input: RoutingRespondInput) => Effect.Effect<void, RoutingError>;
    /**
     * Checks, without changing anything, that a correction may run now. A redo
     * needs the worker's thread, so the caller can stop it before correcting.
     */
    readonly checkCorrectable: (
      input: RoutingCorrectInput,
    ) => Effect.Effect<RoutingDecision, RoutingError>;
    /** Correct an auto start. Returns the decision so the caller can stop and redo its worker. */
    readonly correct: (input: RoutingCorrectInput) => Effect.Effect<RoutingDecision, RoutingError>;
    readonly updateRule: (input: RoutingUpdateRuleInput) => Effect.Effect<void, RoutingError>;
    readonly deleteRule: (ruleId: string) => Effect.Effect<void, RoutingError>;
    /** Every rule back to confirm; pending cards expire. */
    readonly reset: Effect.Effect<void>;
    /**
     * Starts building a draft from past requests in the background. Excerpts
     * of the requests go to the AI behind `categorize`.
     */
    readonly buildDraft: (categorize: Categorize) => Effect.Effect<void, RoutingError>;
    /** Adopts the chosen draft items as rules, each starting in confirm. */
    readonly adoptDraft: (itemIds: ReadonlyArray<string>) => Effect.Effect<void, RoutingError>;
    readonly dismissDraft: Effect.Effect<void>;
  }
>()("t3/orchestration-mailbox/RoutingService") {}

export const layer = Layer.effect(
  RoutingService,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const crypto = yield* Crypto.Crypto;
    yield* sql`
      CREATE TABLE IF NOT EXISTS amu_routing_categories (
        category_id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        created_at TEXT NOT NULL
      )
    `;
    yield* sql`
      CREATE TABLE IF NOT EXISTS amu_routing_rules (
        rule_id TEXT PRIMARY KEY,
        category_id TEXT NOT NULL,
        project_id TEXT,
        model_selection_json TEXT NOT NULL,
        stage TEXT NOT NULL,
        version INTEGER NOT NULL,
        streak INTEGER NOT NULL,
        approvals INTEGER NOT NULL,
        corrections INTEGER NOT NULL,
        origin TEXT NOT NULL,
        last_used_at TEXT,
        updated_at TEXT NOT NULL
      )
    `;
    yield* sql`
      CREATE TABLE IF NOT EXISTS amu_routing_decisions (
        decision_id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        project_id TEXT,
        category_id TEXT,
        category_label TEXT NOT NULL,
        task_text TEXT NOT NULL,
        title TEXT,
        role TEXT,
        workspace TEXT NOT NULL,
        rule_id TEXT,
        rule_version INTEGER,
        proposed_json TEXT NOT NULL,
        final_json TEXT,
        status TEXT NOT NULL,
        child_thread_id TEXT,
        corrected_at TEXT,
        redo_json TEXT,
        redo_taken_at TEXT,
        redo_command_id TEXT,
        created_at TEXT NOT NULL,
        resolved_at TEXT
      )
    `;
    // Tables made before redo_command_id existed (development builds) get the column.
    yield* sql`ALTER TABLE amu_routing_decisions ADD COLUMN redo_command_id TEXT`.pipe(
      Effect.ignore,
    );
    yield* sql`
      CREATE TABLE IF NOT EXISTS amu_routing_draft (
        draft_key TEXT PRIMARY KEY,
        draft_json TEXT NOT NULL
      )
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS amu_routing_decisions_status
      ON amu_routing_decisions (status, created_at)
    `;
    // A restart loses every waiting worker_start, so its cards can no longer start anything.
    const bootNow = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      UPDATE amu_routing_decisions SET status = 'expired', resolved_at = ${bootNow}
      WHERE status = 'pending'
    `;

    const layerScope = yield* Effect.scope;
    const lock = yield* Semaphore.make(1);
    const waiters = new Map<string, Deferred.Deferred<Resolution>>();
    const changesPubSub = yield* PubSub.sliding<void>(1);
    const notifyChanged = PubSub.publish(changesPubSub, undefined).pipe(Effect.asVoid);
    const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));
    const newId = (prefix: string) =>
      crypto.randomUUIDv4.pipe(
        Effect.orDie,
        Effect.map((uuid) => `${prefix}_${uuid}`),
      );

    const loadCategories = sql<CategoryRow>`
      SELECT * FROM amu_routing_categories ORDER BY created_at
    `.pipe(
      Effect.orDie,
      Effect.map((rows) =>
        rows.map((row): RoutingCategory => ({
          id: row.category_id,
          label: row.label,
          createdAt: row.created_at,
        })),
      ),
    );
    const loadRules = sql<RuleRow>`SELECT * FROM amu_routing_rules ORDER BY updated_at DESC`.pipe(
      Effect.orDie,
      Effect.map((rows) => rows.map(toRule)),
    );
    const getRule = (ruleId: string) =>
      sql<RuleRow>`SELECT * FROM amu_routing_rules WHERE rule_id = ${ruleId}`.pipe(
        Effect.orDie,
        Effect.map((rows) => (rows[0] === undefined ? null : toRule(rows[0]))),
      );
    const getDecisionRow = (decisionId: string) =>
      sql<DecisionRow>`SELECT * FROM amu_routing_decisions WHERE decision_id = ${decisionId}`.pipe(
        Effect.orDie,
        Effect.map((rows) => rows[0] ?? null),
      );

    const saveRule = (rule: RoutingRule) =>
      sql`
        INSERT INTO amu_routing_rules
          (rule_id, category_id, project_id, model_selection_json, stage, version, streak,
           approvals, corrections, origin, last_used_at, updated_at)
        VALUES (${rule.id}, ${rule.categoryId}, ${rule.projectId}, ${encodeSelection(rule.modelSelection)},
          ${rule.stage}, ${rule.version}, ${rule.streak}, ${rule.approvals}, ${rule.corrections},
          ${rule.origin}, ${rule.lastUsedAt}, ${rule.updatedAt})
        ON CONFLICT (rule_id) DO UPDATE SET
          category_id = excluded.category_id,
          project_id = excluded.project_id,
          model_selection_json = excluded.model_selection_json,
          stage = excluded.stage,
          version = excluded.version,
          streak = excluded.streak,
          approvals = excluded.approvals,
          corrections = excluded.corrections,
          origin = excluded.origin,
          last_used_at = excluded.last_used_at,
          updated_at = excluded.updated_at
      `.pipe(Effect.orDie, Effect.asVoid);

    const finish = (
      decisionId: string,
      status: RoutingDecisionStatus,
      final: ModelSelection | null,
      resolution: Resolution,
    ) =>
      Effect.gen(function* () {
        const now = yield* nowIso;
        yield* sql`
          UPDATE amu_routing_decisions
          SET status = ${status},
              final_json = ${final === null ? null : encodeSelection(final)},
              resolved_at = ${now}
          WHERE decision_id = ${decisionId} AND status = 'pending'
        `.pipe(Effect.orDie);
        const waiter = waiters.get(decisionId);
        if (waiter !== undefined) yield* Deferred.succeed(waiter, resolution);
      });

    /**
     * A rule changed version: cards still waiting on the old version can no
     * longer be approved, and their worker_start returns so it can ask again.
     */
    const expireStaleCards = (rule: RoutingRule, answering: string | null = null) =>
      Effect.gen(function* () {
        const stale: Array<{ readonly decision_id: string }> = yield* sql<{
          readonly decision_id: string;
        }>`
          SELECT decision_id FROM amu_routing_decisions
          WHERE status = 'pending' AND rule_id = ${rule.id} AND rule_version != ${rule.version}
            AND decision_id != ${answering ?? ""}
        `.pipe(
          Effect.orDie,
          Effect.map((rows) => [...rows]),
        );
        // Cards shown before this kind of work had a rule proposed without it;
        // once the rule exists or changes, they would bypass its version.
        const category = (yield* loadCategories).find(
          (candidate) => candidate.id === rule.categoryId,
        );
        if (category !== undefined) {
          const ruleless = yield* sql<{
            readonly decision_id: string;
            readonly category_label: string;
          }>`
            SELECT decision_id, category_label FROM amu_routing_decisions
            WHERE status = 'pending' AND rule_id IS NULL AND decision_id != ${answering ?? ""}
          `.pipe(Effect.orDie);
          const wanted = normalizeRoutingLabel(category.label);
          for (const row of ruleless) {
            if (normalizeRoutingLabel(row.category_label) === wanted) stale.push(row);
          }
        }
        for (const row of stale) {
          yield* finish(row.decision_id, "expired", null, {
            kind: "expired",
            reason:
              "The routing rule for this kind of work changed while waiting. Call worker_start again.",
          });
        }
      });

    const ensureCategory = (label: string, now: string) =>
      Effect.gen(function* () {
        const existing = findCategory(yield* loadCategories, label);
        if (existing !== undefined) return existing;
        const category: RoutingCategory = {
          id: yield* newId("cat"),
          label: label.trim(),
          createdAt: now,
        };
        yield* sql`
          INSERT INTO amu_routing_categories (category_id, label, created_at)
          VALUES (${category.id}, ${category.label}, ${category.createdAt})
        `.pipe(Effect.orDie);
        return category;
      });

    const outcomeOf = (row: DecisionRow): RouteOutcome | null => {
      switch (row.status) {
        case "approved":
        case "changed":
        case "auto":
          return row.final_json === null
            ? null
            : {
                kind: "start",
                modelSelection: decodeSelection(row.final_json),
                decisionId: row.decision_id,
                auto: row.status === "auto",
              };
        case "declined":
          return { kind: "declined", decisionId: row.decision_id };
        case "expired":
          return {
            kind: "expired",
            decisionId: row.decision_id,
            reason: "This approval card expired before anyone answered it.",
          };
        default:
          return null;
      }
    };

    const waitFor = (decisionId: string, waitSeconds: number) =>
      Effect.gen(function* () {
        const waiter = waiters.get(decisionId) ?? (yield* Deferred.make<Resolution>());
        waiters.set(decisionId, waiter);
        const resolution = yield* Deferred.await(waiter).pipe(
          Effect.timeoutOption(Duration.seconds(waitSeconds)),
          // A coordinator that stops waiting (its turn was stopped) leaves a
          // card nobody may approve any more: it could no longer start anything.
          Effect.onInterrupt(() =>
            lock.withPermit(
              finish(decisionId, "expired", null, {
                kind: "expired",
                reason: "The coordinator stopped waiting.",
              }).pipe(Effect.andThen(notifyChanged)),
            ),
          ),
        );
        if (Option.isNone(resolution)) {
          yield* lock.withPermit(
            finish(decisionId, "expired", null, {
              kind: "expired",
              reason: "Nobody answered in time.",
            }).pipe(Effect.andThen(notifyChanged)),
          );
        }
        waiters.delete(decisionId);
        const row = yield* getDecisionRow(decisionId);
        return (
          (row === null ? null : outcomeOf(row)) ?? {
            kind: "expired" as const,
            decisionId,
            reason: "Nobody answered in time.",
          }
        );
      });

    const route: RoutingService["Service"]["route"] = (input) =>
      Effect.gen(function* () {
        const prepared = yield* lock.withPermit(
          Effect.gen(function* () {
            const existing = yield* getDecisionRow(input.decisionId);
            if (existing !== null) {
              // A retry of the same worker_start. Another task under the same
              // request id is a different request and is refused.
              if (existing.task_text !== input.task || existing.thread_id !== input.threadId) {
                return yield* routingError(
                  "This clientRequestId was already used for a different worker. Use a new clientRequestId.",
                  input.decisionId,
                );
              }
              if (existing.status === "pending" && !waiters.has(existing.decision_id)) {
                waiters.set(existing.decision_id, yield* Deferred.make<Resolution>());
              }
              return { kind: "existing" as const, row: existing };
            }
            const now = yield* nowIso;
            const category = findCategory(yield* loadCategories, input.categoryLabel);
            const rule =
              category === undefined
                ? undefined
                : pickRule(yield* loadRules, category.id, input.projectId);
            const autoRule =
              rule !== undefined &&
              rule.stage === "auto" &&
              (input.explicit === undefined || sameSelection(input.explicit, rule.modelSelection))
                ? rule
                : undefined;
            const autoStart = autoRule !== undefined;
            const proposed =
              autoRule?.modelSelection ?? input.explicit ?? rule?.modelSelection ?? input.fallback;
            yield* sql`
              INSERT INTO amu_routing_decisions
                (decision_id, thread_id, project_id, category_id, category_label, task_text, title,
                 role, workspace, rule_id, rule_version, proposed_json, final_json, status, created_at,
                 resolved_at)
              VALUES (${input.decisionId}, ${input.threadId}, ${input.projectId},
                ${category?.id ?? null}, ${category?.label ?? input.categoryLabel.trim()},
                ${input.task}, ${input.title}, ${input.role}, ${input.workspace},
                ${rule?.id ?? null}, ${rule?.version ?? null}, ${encodeSelection(proposed)},
                ${autoStart ? encodeSelection(proposed) : null}, ${autoStart ? "auto" : "pending"},
                ${now}, ${autoStart ? now : null})
            `.pipe(Effect.orDie);
            if (autoRule !== undefined) yield* saveRule({ ...autoRule, lastUsedAt: now });
            // Register the wait before the card is visible, so an answer that
            // arrives at once still finds someone to wake.
            if (!autoStart) waiters.set(input.decisionId, yield* Deferred.make<Resolution>());
            yield* notifyChanged;
            const row = (yield* getDecisionRow(input.decisionId))!;
            return { kind: autoStart ? ("auto" as const) : ("pending" as const), row };
          }),
        );
        if (prepared.kind !== "pending" && prepared.row.status !== "pending") {
          const outcome = outcomeOf(prepared.row);
          if (outcome !== null) return outcome;
        }
        return yield* waitFor(input.decisionId, input.waitSeconds ?? ROUTING_WAIT_SECONDS);
      });

    const respond: RoutingService["Service"]["respond"] = (input) =>
      lock.withPermit(
        Effect.gen(function* () {
          const row = yield* getDecisionRow(input.decisionId);
          if (row === null)
            return yield* routingError("No such routing decision.", input.decisionId);
          if (row.status !== "pending") {
            return yield* routingError(
              "This card was already answered or has expired.",
              input.decisionId,
            );
          }
          if (input.action === "decline") {
            yield* finish(row.decision_id, "declined", null, { kind: "declined" });
            return yield* notifyChanged;
          }
          const proposed = decodeSelection(row.proposed_json);
          let final: ModelSelection;
          if (input.action === "change") {
            if (input.modelSelection === undefined) {
              return yield* routingError("Pick a CLI and model to change to.", input.decisionId);
            }
            final = input.modelSelection;
          } else {
            final = proposed;
          }
          const now = yield* nowIso;
          if (row.rule_id !== null) {
            const rule = yield* getRule(row.rule_id);
            if (rule === null || rule.version !== row.rule_version) {
              yield* finish(row.decision_id, "expired", null, {
                kind: "expired",
                reason:
                  "The routing rule for this kind of work changed while waiting. Call worker_start again.",
              });
              yield* notifyChanged;
              return yield* routingError(
                "The rule changed after this card was shown, so this card no longer counts. The coordinator will ask again.",
                input.decisionId,
              );
            }
            const next =
              input.action === "change" && !sameSelection(rule.modelSelection, final)
                ? ruleAfterCorrection(rule, final, now, { approved: true })
                : ruleAfterConfirmation(rule, final, now);
            yield* saveRule(next);
            if (next.version !== rule.version) yield* expireStaleCards(next, row.decision_id);
          } else {
            const category = yield* ensureCategory(row.category_label, now);
            const rules = yield* loadRules;
            const existing = pickRule(rules, category.id, row.project_id as ProjectId | null);
            let saved: RoutingRule;
            if (existing === undefined) {
              saved = newRule({
                id: yield* newId("rule"),
                categoryId: category.id,
                target: final,
                now,
              });
              yield* saveRule(saved);
            } else {
              // Another card created the rule first; this answer extends or corrects it.
              saved = ruleAfterConfirmation(existing, final, now);
              yield* saveRule(saved);
            }
            yield* expireStaleCards(saved, row.decision_id);
            // Record the rule this answer made or extended, for the history.
            yield* sql`
              UPDATE amu_routing_decisions
              SET category_id = ${category.id}, rule_id = ${saved.id}, rule_version = ${saved.version}
              WHERE decision_id = ${row.decision_id}
            `.pipe(Effect.orDie);
          }
          const changed = input.action === "change" && !sameSelection(proposed, final);
          yield* finish(row.decision_id, changed ? "changed" : "approved", final, {
            kind: "start",
            modelSelection: final,
          });
          yield* notifyChanged;
        }),
      );

    const correctableRow = (input: RoutingCorrectInput) =>
      Effect.gen(function* () {
        const row = yield* getDecisionRow(input.decisionId);
        if (row === null) return yield* routingError("No such routing decision.", input.decisionId);
        if (row.status !== "auto" || row.corrected_at !== null) {
          return yield* routingError(
            "Only a worker started without asking can be corrected, once.",
            input.decisionId,
          );
        }
        if (input.action === "redo") {
          if (input.modelSelection === undefined) {
            return yield* routingError(
              "Pick a CLI and model to redo the worker with.",
              input.decisionId,
            );
          }
          if (row.child_thread_id === null) {
            return yield* routingError(
              "The worker is still starting. Try again in a moment.",
              input.decisionId,
            );
          }
        }
        return row;
      });

    const checkCorrectable: RoutingService["Service"]["checkCorrectable"] = (input) =>
      correctableRow(input).pipe(Effect.map(toDecision));

    const correct: RoutingService["Service"]["correct"] = (input) =>
      lock.withPermit(
        Effect.gen(function* () {
          const row = yield* correctableRow(input);
          const now = yield* nowIso;
          const started = decodeSelection(row.final_json ?? row.proposed_json);
          if (row.rule_id !== null) {
            const rule = yield* getRule(row.rule_id);
            if (rule !== null) {
              // A start under an older version must not put its old target
              // back: "ask next time" keeps the rule's current target, and a
              // redo uses the CLI the person just picked.
              const current = rule.version === row.rule_version;
              const target =
                input.action === "redo"
                  ? input.modelSelection!
                  : current
                    ? started
                    : rule.modelSelection;
              const unchanged = !current && input.action !== "redo" && rule.stage === "confirm";
              if (!unchanged) {
                const next = ruleAfterCorrection(rule, target, now, { approved: false });
                yield* saveRule(next);
                yield* expireStaleCards(next);
              }
            }
          }
          const target = input.action === "redo" ? input.modelSelection! : started;
          yield* sql`
            UPDATE amu_routing_decisions
            SET corrected_at = ${now},
                redo_json = ${input.action === "redo" ? encodeSelection(target) : null}
            WHERE decision_id = ${row.decision_id}
          `.pipe(Effect.orDie);
          yield* notifyChanged;
          return toDecision((yield* getDecisionRow(row.decision_id))!);
        }),
      );

    const takeRedo: RoutingService["Service"]["takeRedo"] = (threadId, decisionId, commandId) =>
      lock.withPermit(
        Effect.gen(function* () {
          const row = yield* getDecisionRow(decisionId);
          if (row === null || row.thread_id !== threadId || row.redo_json === null) {
            return yield* routingError(
              "There is no redo waiting under that decision id for this thread.",
              decisionId,
            );
          }
          if (row.redo_taken_at !== null && row.redo_command_id !== commandId) {
            return yield* routingError("That redo was already started.", decisionId);
          }
          if (row.redo_taken_at === null) {
            const now = yield* nowIso;
            yield* sql`
              UPDATE amu_routing_decisions SET redo_taken_at = ${now}, redo_command_id = ${commandId}
              WHERE decision_id = ${decisionId} AND redo_taken_at IS NULL
            `.pipe(Effect.orDie);
          }
          return {
            decision: toDecision(row),
            task: row.task_text,
            title: row.title,
            role: row.role,
            workspace: row.workspace === "current" ? ("current" as const) : ("new" as const),
            modelSelection: decodeSelection(row.redo_json),
          };
        }),
      );

    const withdrawRedo: RoutingService["Service"]["withdrawRedo"] = (decisionId) =>
      lock.withPermit(
        sql`
          UPDATE amu_routing_decisions SET corrected_at = NULL, redo_json = NULL
          WHERE decision_id = ${decisionId} AND redo_taken_at IS NULL
        `.pipe(Effect.orDie, Effect.andThen(notifyChanged), Effect.asVoid),
      );

    const releaseRedo: RoutingService["Service"]["releaseRedo"] = (decisionId, commandId) =>
      lock.withPermit(
        sql`
          UPDATE amu_routing_decisions SET redo_taken_at = NULL, redo_command_id = NULL
          WHERE decision_id = ${decisionId} AND redo_command_id = ${commandId}
        `.pipe(Effect.orDie, Effect.asVoid),
      );

    const recordRedo: RoutingService["Service"]["recordRedo"] = (input) =>
      lock.withPermit(
        Effect.gen(function* () {
          const now = yield* nowIso;
          const original = input.spec.decision;
          yield* sql`
            INSERT OR IGNORE INTO amu_routing_decisions
              (decision_id, thread_id, project_id, category_id, category_label, task_text, title, role,
               workspace, rule_id, rule_version, proposed_json, final_json, status, created_at,
               resolved_at)
            VALUES (${input.decisionId}, ${input.threadId}, ${original.projectId},
              ${original.categoryId}, ${original.categoryLabel}, ${input.spec.task}, ${input.spec.title},
              ${input.spec.role}, ${input.spec.workspace}, ${original.ruleId}, null,
              ${encodeSelection(input.spec.modelSelection)}, ${encodeSelection(input.spec.modelSelection)},
              'changed', ${now}, ${now})
          `.pipe(Effect.orDie);
          yield* notifyChanged;
        }),
      );

    const attachChild: RoutingService["Service"]["attachChild"] = (decisionId, childThreadId) =>
      sql`
        UPDATE amu_routing_decisions SET child_thread_id = ${childThreadId}
        WHERE decision_id = ${decisionId}
      `.pipe(Effect.orDie, Effect.andThen(notifyChanged));

    const DraftJson = Schema.fromJsonString(RoutingDraft);
    const decodeDraft = Schema.decodeUnknownOption(DraftJson);
    const encodeDraft = Schema.encodeEffect(DraftJson);
    const loadDraft = sql<{ readonly draft_json: string }>`
      SELECT draft_json FROM amu_routing_draft WHERE draft_key = 'draft'
    `.pipe(
      Effect.orDie,
      Effect.map((rows) => {
        const decoded = rows[0] === undefined ? undefined : decodeDraft(rows[0].draft_json);
        return decoded === undefined || decoded._tag === "None" ? null : decoded.value;
      }),
    );
    const saveDraft = (draft: RoutingDraft) =>
      encodeDraft(draft).pipe(
        Effect.flatMap(
          (json) => sql`
            INSERT INTO amu_routing_draft (draft_key, draft_json) VALUES ('draft', ${json})
            ON CONFLICT (draft_key) DO UPDATE SET draft_json = excluded.draft_json
          `,
        ),
        Effect.orDie,
        Effect.asVoid,
      );
    {
      // A restart stops a draft that was being built.
      const stale = yield* loadDraft;
      if (stale !== null && stale.status === "building") {
        yield* saveDraft({
          ...stale,
          status: "failed",
          error: "Amu restarted while the draft was being built.",
        });
      }
    }
    const categoriesWithRules = Effect.gen(function* () {
      const rules = yield* loadRules;
      const ids = new Set(rules.map((rule) => rule.categoryId));
      return (yield* loadCategories).filter((category) => ids.has(category.id));
    });

    /** The draft being built; closing or replacing the draft stops it. */
    let draftBuild: Fiber.Fiber<void> | null = null;
    /** Saves a result only while it is still the draft on screen. */
    const saveIfCurrent = (createdAt: string, draft: RoutingDraft) =>
      lock.withPermit(
        Effect.gen(function* () {
          const current = yield* loadDraft;
          if (current === null || current.createdAt !== createdAt) return;
          yield* saveDraft(draft);
          yield* notifyChanged;
        }),
      );

    const runDraft = (categorize: Categorize, createdAt: string) =>
      Effect.gen(function* () {
        const requests = yield* readHistory.pipe(Effect.provideService(SqlClient.SqlClient, sql));
        yield* saveIfCurrent(createdAt, {
          status: "building",
          items: [],
          requestCount: requests.length,
          error: null,
          createdAt,
        });
        const labels = new Map<string, string>();
        const known = (yield* loadCategories).map((category) => category.label);
        for (let start = 0; start < requests.length; start += DRAFT_BATCH_SIZE) {
          const batch = requests.slice(start, start + DRAFT_BATCH_SIZE);
          const sorted = yield* categorize({
            tasks: batch.map((request) => ({ id: request.id, text: request.text })),
            knownCategories: known,
          });
          for (const item of sorted) {
            labels.set(item.id, item.category);
            if (!known.some((label) => label === item.category)) known.push(item.category);
          }
        }
        const items = aggregateDraft({
          requests,
          labels,
          ruleCategories: yield* categoriesWithRules,
          newId: (index) => `draft_${createdAt}_${index}`,
        });
        yield* saveIfCurrent(createdAt, {
          status: "ready",
          items,
          requestCount: requests.length,
          error: null,
          createdAt,
        });
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.gen(function* () {
            const failure = Cause.findErrorOption(cause);
            const message =
              failure._tag === "Some"
                ? String(failure.value)
                : "Building the draft stopped unexpectedly.";
            yield* saveIfCurrent(createdAt, {
              status: "failed",
              items: [],
              requestCount: 0,
              error: message,
              createdAt,
            });
          }),
        ),
      );

    const buildDraft: RoutingService["Service"]["buildDraft"] = (categorize) =>
      lock.withPermit(
        Effect.gen(function* () {
          const current = yield* loadDraft;
          if (current !== null && current.status === "building") {
            return yield* routingError("A draft is already being built.");
          }
          const createdAt = yield* nowIso;
          yield* saveDraft({
            status: "building",
            items: [],
            requestCount: 0,
            error: null,
            createdAt,
          });
          yield* notifyChanged;
          draftBuild = yield* runDraft(categorize, createdAt).pipe(Effect.forkIn(layerScope));
        }),
      );

    const adoptDraft: RoutingService["Service"]["adoptDraft"] = (itemIds) =>
      lock.withPermit(
        Effect.gen(function* () {
          const draft = yield* loadDraft;
          if (draft === null || draft.status !== "ready") {
            return yield* routingError("There is no finished draft to adopt.");
          }
          const now = yield* nowIso;
          const chosen = new Set(itemIds);
          const withRule = new Set((yield* categoriesWithRules).map((category) => category.id));
          const items: Array<RoutingDraftItem> = [];
          for (const item of draft.items) {
            if (!chosen.has(item.id) || item.hasRule) {
              items.push(item);
              continue;
            }
            const category = yield* ensureCategory(item.categoryLabel, now);
            if (!withRule.has(category.id)) {
              const adopted: RoutingRule = {
                id: yield* newId("rule"),
                categoryId: category.id,
                projectId: null,
                modelSelection: item.modelSelection,
                stage: "confirm",
                version: 1,
                streak: 0,
                approvals: 0,
                corrections: 0,
                origin: "history",
                lastUsedAt: null,
                updatedAt: now,
              };
              yield* saveRule(adopted);
              // Cards shown before this kind had a rule must not shape it.
              yield* expireStaleCards(adopted);
              withRule.add(category.id);
            }
            items.push({ ...item, hasRule: true });
          }
          yield* saveDraft({ ...draft, items });
          yield* notifyChanged;
        }),
      );

    const dismissDraft: RoutingService["Service"]["dismissDraft"] = Effect.gen(function* () {
      const build = draftBuild;
      draftBuild = null;
      if (build !== null) yield* Fiber.interrupt(build);
      yield* lock.withPermit(
        sql`DELETE FROM amu_routing_draft WHERE draft_key = 'draft'`.pipe(
          Effect.orDie,
          Effect.andThen(notifyChanged),
          Effect.asVoid,
        ),
      );
    });

    const state: RoutingService["Service"]["state"] = (enabled) =>
      Effect.gen(function* () {
        const pending = yield* sql<DecisionRow>`
          SELECT * FROM amu_routing_decisions WHERE status = 'pending' ORDER BY created_at DESC
        `.pipe(Effect.orDie);
        const recent = yield* sql<DecisionRow>`
          SELECT * FROM amu_routing_decisions WHERE status != 'pending'
          ORDER BY created_at DESC LIMIT ${RECENT_DECISIONS}
        `.pipe(Effect.orDie);
        return {
          enabled,
          categories: yield* loadCategories,
          rules: yield* loadRules,
          decisions: [...pending, ...recent].map(toDecision),
          draft: yield* loadDraft,
        };
      });

    const changes: RoutingService["Service"]["changes"] = (enabled) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(changesPubSub);
          const snapshot = enabled.pipe(Effect.flatMap(state));
          return Stream.concat(
            Stream.fromEffect(snapshot),
            Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => snapshot)),
          );
        }),
      );

    const updateRule: RoutingService["Service"]["updateRule"] = (input) =>
      lock.withPermit(
        Effect.gen(function* () {
          const rule = yield* getRule(input.ruleId);
          if (rule === null) return yield* routingError("No such routing rule.");
          const now = yield* nowIso;
          const retarget =
            input.modelSelection !== undefined &&
            !sameSelection(input.modelSelection, rule.modelSelection);
          const demote = input.stage === "confirm" && rule.stage === "auto";
          let next: RoutingRule = { ...rule, updatedAt: now, origin: "user" };
          if (input.modelSelection !== undefined)
            next = { ...next, modelSelection: input.modelSelection };
          if (input.stage !== undefined) next = { ...next, stage: input.stage };
          // A new target has no approvals yet: it asks first unless this same
          // edit turns auto on for it.
          if (retarget && input.stage !== "auto") next = { ...next, stage: "confirm" };
          if (retarget || demote) next = { ...next, version: rule.version + 1, streak: 0 };
          yield* saveRule(next);
          if (input.categoryLabel !== undefined) {
            yield* sql`
              UPDATE amu_routing_categories SET label = ${input.categoryLabel.trim()}
              WHERE category_id = ${rule.categoryId}
            `.pipe(Effect.orDie);
          }
          if (next.version !== rule.version) yield* expireStaleCards(next);
          yield* notifyChanged;
        }),
      );

    const deleteRule: RoutingService["Service"]["deleteRule"] = (ruleId) =>
      lock.withPermit(
        Effect.gen(function* () {
          const rule = yield* getRule(ruleId);
          if (rule === null) return;
          yield* sql`DELETE FROM amu_routing_rules WHERE rule_id = ${ruleId}`.pipe(Effect.orDie);
          yield* expireStaleCards({ ...rule, version: rule.version + 1 });
          yield* notifyChanged;
        }),
      );

    const reset: RoutingService["Service"]["reset"] = lock.withPermit(
      Effect.gen(function* () {
        const now = yield* nowIso;
        for (const rule of yield* loadRules) {
          const next: RoutingRule = {
            ...rule,
            stage: "confirm",
            version: rule.version + 1,
            streak: 0,
            updatedAt: now,
          };
          yield* saveRule(next);
          yield* expireStaleCards(next);
        }
        yield* notifyChanged;
      }),
    );

    return {
      route,
      attachChild,
      recordRedo,
      takeRedo,
      releaseRedo,
      withdrawRedo,
      state,
      changes,
      respond,
      checkCorrectable,
      correct,
      updateRule,
      deleteRule,
      reset,
      buildDraft,
      adoptDraft,
      dismissDraft,
    };
  }),
);
