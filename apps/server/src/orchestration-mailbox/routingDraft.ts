import {
  ModelSelection,
  ProviderInstanceId,
  type RoutingCategory,
  type RoutingDraftItem,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { normalizeRoutingLabel, sameSelection, taskExcerpt } from "./routingRules.ts";

/** Requests read from each source of history. Newest first. */
export const DRAFT_HISTORY_LIMIT = 150;
/** Requests sent to the sorting AI in one prompt. */
export const DRAFT_BATCH_SIZE = 50;
/** Characters of each request sent to the sorting AI. */
export const DRAFT_EXCERPT_CHARS = 300;
/** Kinds of work seen fewer times than this are left out of the draft. */
export const DRAFT_MIN_REQUESTS = 2;

/** One past request and the CLI and model that handled it. */
export interface HistoryRequest {
  readonly id: string;
  readonly text: string;
  readonly modelSelection: ModelSelection;
}

const WORKER_TASK_MARKER = "=== TASK ===\n";

/** The task a worker was given, without the brief Amu puts before it. */
export function stripWorkerPreamble(prompt: string): string {
  const index = prompt.lastIndexOf(WORKER_TASK_MARKER);
  return index === -1 ? prompt : prompt.slice(index + WORKER_TASK_MARKER.length);
}

const decodeSelection = Schema.decodeUnknownOption(Schema.fromJsonString(ModelSelection));

/**
 * A fresh database has no projection tables yet: that reads as no history.
 * Any other failure is a failure, so the draft says it could not read history.
 */
const emptyWhenNoTable = <A, E extends { readonly message: string }, R>(
  effect: Effect.Effect<ReadonlyArray<A>, E, R>,
) =>
  effect.pipe(
    Effect.catch((error) =>
      /no such table/iu.test(
        `${error.message} ${String((error as { cause?: unknown }).cause ?? "")}`,
      )
        ? Effect.succeed([] as ReadonlyArray<A>)
        : Effect.fail(`Could not read past requests: ${error.message}`),
    ),
  );

/**
 * Past requests from Amu's own history, read only:
 * - workers and delegated tasks that finished, with the CLI and model they ran on;
 * - threads a person started, with their first message and the CLI and model they chose.
 * Missing tables (a fresh database) read as no history.
 */
export const readHistory = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const workers = yield* sql<{
    readonly id: string;
    readonly prompt: string | null;
    readonly instance_id: string | null;
    readonly model: string | null;
  }>`
    SELECT subagent_id AS id,
           json_extract(payload_json, '$.prompt') AS prompt,
           COALESCE(provider_instance_id, json_extract(payload_json, '$.providerInstanceId')) AS instance_id,
           json_extract(payload_json, '$.model') AS model
    FROM orchestration_v2_projection_subagents
    WHERE origin = 'app_owned' AND status = 'completed'
    ORDER BY updated_at DESC
    LIMIT ${DRAFT_HISTORY_LIMIT}
  `.pipe(emptyWhenNoTable);
  const threads = yield* sql<{
    readonly id: string;
    readonly selection: string | null;
    readonly text: string | null;
  }>`
    SELECT t.thread_id AS id,
           json_extract(t.payload_json, '$.modelSelection') AS selection,
           (SELECT json_extract(m.payload_json, '$.text')
              FROM orchestration_v2_projection_messages m
             WHERE m.thread_id = t.thread_id AND m.role = 'user'
             ORDER BY m.created_at LIMIT 1) AS text
    FROM orchestration_v2_projection_threads t
    WHERE json_extract(t.payload_json, '$.createdBy') = 'user' AND t.deleted_at IS NULL
    ORDER BY t.created_at DESC
    LIMIT ${DRAFT_HISTORY_LIMIT}
  `.pipe(emptyWhenNoTable);

  const requests: Array<HistoryRequest> = [];
  for (const row of workers) {
    if (row.prompt === null || row.instance_id === null || row.model === null) continue;
    const text = stripWorkerPreamble(row.prompt).trim();
    if (text.length === 0) continue;
    requests.push({
      id: `w${requests.length + 1}`,
      text: text.slice(0, DRAFT_EXCERPT_CHARS),
      modelSelection: createModelSelection(ProviderInstanceId.make(row.instance_id), row.model),
    });
  }
  for (const row of threads) {
    if (row.text === null || row.selection === null) continue;
    const selection = decodeSelection(row.selection);
    const text = row.text.trim();
    if (selection._tag === "None" || text.length === 0) continue;
    requests.push({
      id: `t${requests.length + 1}`,
      text: text.slice(0, DRAFT_EXCERPT_CHARS),
      modelSelection: selection.value,
    });
  }
  return requests;
});

/**
 * One draft item per kind of work: the CLI and model most often used for it.
 * Labels are matched loosely, so the AI's 調査 and ＃調査 are one kind.
 */
export function aggregateDraft(input: {
  readonly requests: ReadonlyArray<HistoryRequest>;
  readonly labels: ReadonlyMap<string, string>;
  readonly ruleCategories: ReadonlyArray<RoutingCategory>;
  readonly newId: (index: number) => string;
}): ReadonlyArray<RoutingDraftItem> {
  const groups = new Map<string, { label: string; requests: Array<HistoryRequest> }>();
  for (const request of input.requests) {
    const label = input.labels.get(request.id)?.trim();
    if (label === undefined || label.length === 0) continue;
    const key = normalizeRoutingLabel(label);
    const group = groups.get(key) ?? { label, requests: [] };
    group.requests.push(request);
    groups.set(key, group);
  }
  const withRule = new Set(
    input.ruleCategories.map((category) => normalizeRoutingLabel(category.label)),
  );
  const items: Array<RoutingDraftItem> = [];
  for (const [key, group] of groups) {
    if (group.requests.length < DRAFT_MIN_REQUESTS) continue;
    const tally: Array<{ selection: ModelSelection; count: number }> = [];
    for (const request of group.requests) {
      const entry = tally.find((candidate) =>
        sameSelection(candidate.selection, request.modelSelection),
      );
      if (entry === undefined) tally.push({ selection: request.modelSelection, count: 1 });
      else entry.count += 1;
    }
    // Most used first; ties keep the newest, which history lists first.
    const top = tally.reduce((best, entry) => (entry.count > best.count ? entry : best));
    items.push({
      id: input.newId(items.length),
      categoryLabel: group.label,
      modelSelection: top.selection,
      matching: top.count,
      total: group.requests.length,
      examples: group.requests.slice(0, 3).map((request) => taskExcerpt(request.text, 120)),
      hasRule: withRule.has(key),
    });
  }
  return items.sort((left, right) => right.total - left.total);
}
