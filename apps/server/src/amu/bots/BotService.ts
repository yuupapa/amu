import {
  type Bot,
  BotAppearance,
  type BotCreateInput,
  type BotLookAroundInput,
  type BotSuggestion,
  type BotSuggestionItem,
  MessageId,
  BotError,
  type BotProfile,
  type BotUpdateInput,
  type BotWriteProfileInput,
  CommandId,
  ProjectId,
  type RuntimeMode,
  type ScheduledTaskError,
  type ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../../config.ts";
import { DispatchModeLimit } from "../../orchestration-v2/DispatchModeLimit.ts";
import * as Receipts from "../../orchestration-v2/CommandReceiptStore.ts";
import * as Providers from "../../provider/ProviderRegistry.ts";
import * as Schedules from "../../scheduledTasks/ScheduledTaskService.ts";
import * as Lifecycle from "./BotLifecycle.ts";
import * as Suggestions from "./BotSuggestions.ts";
import {
  botSuggestionMessagePrefix,
  lookAroundPrompt,
  lookAroundTaskId,
  managingLookAround,
} from "./lookAround.ts";
import * as Launch from "../../orchestration-v2/ThreadLaunchService.ts";
import * as Threads from "../../orchestration-v2/ThreadManagementService.ts";
import * as Projects from "../../project/ProjectService.ts";
import { ensureBotRegistry } from "./BotContext.ts";
import * as Defaults from "./BotProjectDefaults.ts";
import * as Files from "./BotFiles.ts";

const storedAppearance = Schema.fromJsonString(BotAppearance);
const readAppearance = Schema.decodeUnknownOption(storedAppearance);
const writeAppearance = Schema.encodeSync(storedAppearance);
interface Row {
  readonly appearance: string | null;
  readonly project_id: ProjectId;
  readonly home_thread_id: ThreadId | null;
  readonly runtime_mode: RuntimeMode;
  readonly look_around_task_id: ScheduledTaskId | null;
  readonly created_at: string;
}

export class BotService extends Context.Service<
  BotService,
  {
    readonly list: () => Effect.Effect<readonly Bot[], BotError>;
    readonly changes: () => Stream.Stream<readonly Bot[], BotError>;
    readonly create: (input: BotCreateInput) => Effect.Effect<Bot, BotError>;
    readonly update: (input: BotUpdateInput) => Effect.Effect<Bot, BotError>;
    readonly readProfile: (id: ProjectId) => Effect.Effect<BotProfile, BotError>;
    readonly writeProfile: (input: BotWriteProfileInput) => Effect.Effect<BotProfile, BotError>;
    readonly openHome: (id: ProjectId) => Effect.Effect<ThreadId, BotError>;
    readonly setLookAround: (input: BotLookAroundInput) => Effect.Effect<Bot, BotError>;
    readonly suggest: (
      id: ProjectId,
      taskId: ScheduledTaskId,
      items: readonly BotSuggestionItem[],
      threadId: ThreadId,
    ) => Effect.Effect<number, BotError>;
    readonly suggestions: (id: ProjectId) => Effect.Effect<readonly BotSuggestion[], BotError>;
    readonly acceptSuggestion: (id: string) => Effect.Effect<ThreadId, BotError>;
    readonly dismissSuggestion: (id: string) => Effect.Effect<void, BotError>;
    readonly restoreSuggestion: (id: string) => Effect.Effect<void, BotError>;
    readonly remove: (id: ProjectId) => Effect.Effect<void, BotError>;
  }
>()("t3/amu/bots/BotService") {}

const isBotError = Schema.is(BotError);
const databaseError = (cause: unknown) => new BotError({ reason: "database", cause });
const serviceError = (cause: unknown) => new BotError({ reason: "service", cause });

const make = Effect.gen(function* () {
  const uuid = (yield* Crypto.Crypto).randomUUIDv4.pipe(Effect.orDie);
  const command = Effect.map(uuid, (id) => CommandId.make(id));
  const sql = yield* SqlClient.SqlClient;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const files = yield* Files.BotFiles;
  const defaults = yield* Defaults.make;
  const projects = yield* Projects.ProjectService;
  const launch = yield* Launch.ThreadLaunchService;
  const threads = yield* Threads.ThreadManagementService;
  const proposals = yield* Suggestions.make;
  const schedules = yield* Schedules.ScheduledTaskService;
  const providers = yield* Providers.ProviderRegistry;
  const lock = yield* Semaphore.make(1);
  const version = yield* SubscriptionRef.make(0);
  const changed = SubscriptionRef.update(version, (n) => n + 1);
  const lifecycle = yield* Lifecycle.BotLifecycle;
  const schedulesChanged = PubSub.publish(lifecycle.scheduleChanges, undefined);
  yield* ensureBotRegistry(sql);
  // Older builds could crash between writing the schedule and its binding.
  // Never adopt an unregistered patrol or alter a user's ordinary schedule.
  const orphans = yield* sql
    .withTransaction(
      Effect.gen(function* () {
        yield* sql`UPDATE amu_bots SET look_around_task_id=NULL
      WHERE look_around_task_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM scheduled_tasks t WHERE t.task_id=amu_bots.look_around_task_id
          AND t.project_id=amu_bots.project_id AND t.task_id GLOB 'amu-look-around:*'
      )`;
        return yield* sql`DELETE FROM scheduled_tasks WHERE task_id GLOB 'amu-look-around:*'
      AND NOT EXISTS (SELECT 1 FROM amu_bots b WHERE b.project_id=scheduled_tasks.project_id
        AND b.look_around_task_id=scheduled_tasks.task_id) RETURNING task_id`;
      }),
    )
    .pipe(Effect.mapError(databaseError));
  if (orphans.length) yield* schedulesChanged;
  // Upgrade only managed patrols saved by the first Bots build.
  const legacy = yield* sql<{
    task_id: string;
    instance: string;
  }>`SELECT task_id,json_extract(model_selection_json,'$.instanceId') AS instance
    FROM scheduled_tasks JOIN amu_bots ON task_id=look_around_task_id
    WHERE enabled=1 AND task_id GLOB 'amu-look-around:*'`.pipe(Effect.mapError(databaseError));
  if (legacy.length) {
    const available = yield* providers.getProviders;
    for (const task of legacy) {
      const mode =
        available.find((p) => p.instanceId === task.instance)?.driver === "claudeAgent"
          ? "default"
          : "plan";
      yield* sql`UPDATE scheduled_tasks SET enabled=0,interaction_mode=${mode},prompt=${lookAroundPrompt} WHERE task_id=${task.task_id}`.pipe(
        Effect.mapError(databaseError),
      );
    }
  }

  const hydrate = Effect.fn("BotService.hydrate")(function* (
    row: Row,
  ): Effect.fn.Return<Bot | null, BotError> {
    const project = Option.getOrNull(
      yield* projects.getById(row.project_id).pipe(Effect.mapError(serviceError)),
    );
    if (!project) return null;
    const modelSelection =
      project.defaultModelSelection ??
      (row.home_thread_id
        ? (yield* threads.getThreadShell(row.home_thread_id).pipe(Effect.mapError(serviceError)))
            ?.modelSelection
        : null);
    if (!modelSelection) return null;
    return {
      id: row.project_id,
      appearance: Option.getOrNull(readAppearance(row.appearance)),
      name: project.title,
      workspaceRoot: project.workspaceRoot,
      homeThreadId: row.home_thread_id,
      modelSelection,
      runtimeMode: row.runtime_mode,
      folderStatus: yield* files.status(project.workspaceRoot),
      lookAround: { enabled: row.look_around_task_id !== null, taskId: row.look_around_task_id },
      createdAt: row.created_at,
    };
  });
  const list = Effect.fn("BotService.list")(function* () {
    const rows = yield* sql<Row>`SELECT * FROM amu_bots ORDER BY created_at, rowid`.pipe(
      Effect.mapError(databaseError),
    );
    return (yield* Effect.forEach(rows, hydrate, { concurrency: 8 })).filter((bot) => bot !== null);
  });
  const find = Effect.fn("BotService.find")(function* (id: ProjectId) {
    const [row] = yield* sql<Row>`SELECT * FROM amu_bots WHERE project_id=${id}`.pipe(
      Effect.mapError(databaseError),
    );
    const bot = row && (yield* hydrate(row));
    if (!bot) return yield* new BotError({ reason: "not-found" });
    return bot;
  });
  const launchHome = (
    bot: Pick<Bot, "id" | "name" | "modelSelection" | "runtimeMode">,
    threadId: ThreadId,
  ) =>
    Effect.gen(function* () {
      return yield* launch
        .launch(
          {
            commandId: yield* command,
            threadId,
            projectId: bot.id,
            title: bot.name,
            modelSelection: bot.modelSelection,
            runtimeMode: bot.runtimeMode,
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
            createdBy: "user",
            creationSource: "web",
          },
          "bot-home",
        )
        .pipe(Effect.mapError(serviceError));
    });
  const discardUnused = (threadId: ThreadId) =>
    Effect.gen(function* () {
      yield* threads
        .dispatch({
          type: "thread.delete",
          commandId: yield* command,
          threadId,
          onlyIfUnused: true,
        })
        .pipe(Effect.ignore);
    });
  const create = Effect.fn("BotService.create")(
    function* (input: BotCreateInput) {
      const [prior] =
        yield* sql<Row>`SELECT * FROM amu_bots WHERE create_request_id=${input.clientRequestId}`.pipe(
          Effect.mapError(databaseError),
        );
      if (prior) return yield* find(prior.project_id);
      const id = yield* uuid;
      const { root: workspaceRoot, rollback } = yield* files.begin({ ...input, id, stateDir });
      const { project, created } = yield* projects
        .bootstrap({
          commandId: yield* command,
          projectId: ProjectId.make(id),
          title: input.name,
          workspaceRoot,
        })
        .pipe(
          Effect.mapError(serviceError),
          Effect.onError(() => rollback),
        );
      const projectId = project.id;
      const home = ThreadId.make(yield* uuid);
      const createdAt = DateTime.formatIso(yield* DateTime.now);
      return yield* Effect.gen(function* () {
        const existing = yield* sql`SELECT 1 FROM amu_bots WHERE project_id=${projectId}`.pipe(
          Effect.mapError(databaseError),
        );
        if (existing.length) return yield* new BotError({ reason: "exists" });
        yield* launchHome({ ...input, id: projectId }, home);
        yield* sql`INSERT INTO amu_bots (project_id,create_request_id,home_thread_id,runtime_mode,created_at)
        VALUES (${projectId},${input.clientRequestId},${home},${input.runtimeMode},${createdAt})`.pipe(
          Effect.mapError(databaseError),
        );
        if (!created) yield* defaults.capture(project, input);
        yield* projects
          .update({
            projectId,
            commandId: yield* command,
            title: input.name,
            defaultModelSelection: input.modelSelection,
          })
          .pipe(Effect.mapError(serviceError));
        return yield* find(projectId);
      }).pipe(
        Effect.onError(() =>
          Effect.gen(function* () {
            yield* sql`DELETE FROM amu_bots WHERE project_id=${projectId} AND home_thread_id=${home}`.pipe(
              Effect.ignore,
            );
            if (!created)
              yield* defaults
                .restore(projectId, yield* command, input.clientRequestId)
                .pipe(
                  Effect.catch((cause) =>
                    Effect.logError("Could not restore Bot project defaults", { projectId, cause }),
                  ),
                );
            yield* discardUnused(home);
            yield* rollback;
            if (created)
              yield* projects.delete({ projectId, commandId: yield* command }).pipe(Effect.ignore);
          }),
        ),
      );
    },
    Effect.tap(() => changed),
    Effect.uninterruptible,
    lock.withPermits(1),
  );

  const activeHome = Effect.fn("BotService.activeHome")(function* (bot: Bot) {
    if (!bot.homeThreadId) return null;
    const shell = yield* threads
      .getThreadShell(bot.homeThreadId)
      .pipe(Effect.mapError(serviceError));
    return shell?.projectId === bot.id && !shell.archivedAt && !shell.deletedAt ? shell : null;
  });
  const ensureHome = Effect.fn("BotService.openHome")(function* (bot: Bot) {
    const { id } = bot;
    if (bot.folderStatus !== "ok")
      return yield* new BotError({ reason: bot.folderStatus === "missing" ? "missing" : "files" });
    const shell = yield* activeHome(bot);
    if (shell) return shell.id;
    const home = ThreadId.make(yield* uuid);
    yield* launchHome(bot, home);
    // Move only the old home's bindings. A full upsert could change a pending
    // run's due time, webhook credentials, or concurrent edits to its prompt.
    const moved = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`UPDATE amu_bots SET home_thread_id=${home} WHERE project_id=${id}`;
          return yield* sql`UPDATE scheduled_tasks SET thread_id=${home}
        WHERE project_id=${id} AND thread_id=${bot.homeThreadId} RETURNING task_id`;
        }),
      )
      .pipe(
        Effect.mapError(databaseError),
        Effect.onError(() => discardUnused(home)),
      );
    if (moved.length) yield* schedulesChanged;
    yield* changed;
    return home;
  });
  const openHome = (id: ProjectId) =>
    find(id).pipe(Effect.flatMap(ensureHome), lock.withPermits(1));
  const requireSupportedModel = Effect.fn("BotService.requireSupportedModel")(function* (
    model: Bot["modelSelection"],
  ) {
    const driver = (yield* providers.getProviders).find(
      (provider) => provider.instanceId === model.instanceId,
    )?.driver;
    if (driver !== "codex" && driver !== "claudeAgent")
      return yield* new BotError({ reason: "unsupported" });
    return driver;
  });
  const commitPatrol = (
    projectId: ProjectId,
    taskId: ScheduledTaskId | null,
    mutation: Effect.Effect<unknown, ScheduledTaskError>,
  ) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          yield* mutation.pipe(
            Effect.provideService(managingLookAround, true),
            Effect.mapError(serviceError),
          );
          const rows = yield* sql`UPDATE amu_bots SET look_around_task_id=${taskId}
        WHERE project_id=${projectId} RETURNING project_id`;
          if (!rows.length) return yield* new BotError({ reason: "not-found" });
        }),
      )
      .pipe(
        Effect.mapError((e) => (isBotError(e) ? e : databaseError(e))),
        Effect.andThen(schedulesChanged),
      );
  const disableLookAround = (projectId: ProjectId, id: ScheduledTaskId) =>
    commitPatrol(projectId, null, schedules.delete({ id }));
  const projectDeleted = Effect.fn("BotService.projectDeleted")(function* (projectId: ProjectId) {
    // A failed create may clean up its unused project while already holding
    // the Bot lock. It has removed its registration before deleting the project.
    const registered = yield* sql`SELECT 1 FROM amu_bots WHERE project_id=${projectId}`.pipe(
      Effect.mapError(databaseError),
    );
    if (!registered.length) return;
    yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const [patrol] = yield* sql<{ task_id: ScheduledTaskId }>`
        SELECT t.task_id FROM amu_bots b JOIN scheduled_tasks t
        ON b.project_id=t.project_id AND b.look_around_task_id=t.task_id
        WHERE b.project_id=${projectId} AND t.task_id GLOB 'amu-look-around:*'
      `.pipe(Effect.mapError(databaseError));
        if (patrol) yield* disableLookAround(projectId, patrol.task_id);
        yield* defaults.forget(projectId);
        yield* sql`DELETE FROM amu_bots WHERE project_id=${projectId}`.pipe(
          Effect.mapError(databaseError),
        );
        yield* changed;
      }),
    );
  });
  // A crash can separate the project deletion commit from the hook. Only an
  // explicit tombstone qualifies, never an unavailable workspace or folder.
  const deleted = yield* sql<{ project_id: ProjectId }>`
    SELECT b.project_id FROM amu_bots b JOIN projection_projects p ON p.project_id=b.project_id
    WHERE p.deleted_at IS NOT NULL
  `.pipe(Effect.mapError(databaseError));
  for (const { project_id } of deleted) yield* projectDeleted(project_id);
  yield* lifecycle.register({
    projectDeleted,
    scheduledThread: (taskId, projectId, threadId) =>
      Effect.gen(function* () {
        // The home may already have been repaired after the scheduler loaded
        // this task. Resolve the current binding, including that race.
        const bound = yield* sql`SELECT 1 FROM amu_bots b JOIN scheduled_tasks t
        ON b.project_id=t.project_id AND b.home_thread_id=t.thread_id
        WHERE t.project_id=${projectId} AND t.task_id=${taskId}`.pipe(
          Effect.mapError(databaseError),
        );
        return bound.length ? yield* openHome(projectId) : threadId;
      }),
  });
  const configureLookAround = Effect.fn("BotService.configureLookAround")(function* (
    bot: Bot,
    input: BotLookAroundInput,
  ) {
    const current = bot.lookAround.taskId;
    const taskId = input.enabled ? (current ?? lookAroundTaskId(yield* uuid)) : null;
    if (taskId) {
      if (bot.folderStatus !== "ok")
        return yield* new BotError({
          reason: bot.folderStatus === "missing" ? "missing" : "files",
        });
      const driver = yield* requireSupportedModel(bot.modelSelection);
      const prior = current
        ? (yield* schedules.list().pipe(Effect.mapError(serviceError))).tasks.find(
            (task) => task.id === current,
          )
        : undefined;
      const schedule = input.schedule ??
        prior?.schedule ?? {
          type: "fixed_time" as const,
          timeOfDay: "09:00",
          weekdays: [1, 2, 3, 4, 5],
        };
      if (schedule.type === "webhook") return yield* new BotError({ reason: "invalid" });
      yield* commitPatrol(
        bot.id,
        taskId,
        schedules.upsert({
          id: taskId,
          title: bot.name + " の見回り",
          enabled: true,
          projectId: bot.id,
          threadId: null,
          workspaceStrategy: { type: "root" },
          schedule,
          prompt: lookAroundPrompt,
          modelSelection: bot.modelSelection,
          runtimeMode: "approval-required",
          interactionMode: driver === "claudeAgent" ? "default" : "plan",
        }),
      );
    } else if (current) yield* disableLookAround(bot.id, current);
    return yield* find(bot.id);
  });
  const setLookAround = Effect.fn("BotService.setLookAround")(
    function* (input: BotLookAroundInput) {
      return yield* configureLookAround(yield* find(input.botId), input);
    },
    Effect.tap(() => changed),
    Effect.uninterruptible,
    lock.withPermits(1),
  );

  const update = Effect.fn("BotService.update")(
    function* (input: BotUpdateInput) {
      const bot = yield* find(input.botId);
      if (bot.lookAround.enabled && input.modelSelection)
        yield* requireSupportedModel(input.modelSelection);
      const shell = yield* activeHome(bot);
      if (input.runtimeMode) {
        if (shell && shell.runtimeMode !== input.runtimeMode)
          yield* threads
            .dispatch({
              type: "thread.runtime-mode.set",
              threadId: shell.id,
              commandId: yield* command,
              runtimeMode: input.runtimeMode,
            })
            .pipe(Effect.mapError(serviceError));
        yield* sql`UPDATE amu_bots SET runtime_mode=${input.runtimeMode} WHERE project_id=${bot.id}`.pipe(
          Effect.mapError(databaseError),
        );
      }
      if (shell && input.name && shell.title !== input.name)
        yield* threads
          .dispatch({
            type: "thread.metadata.update",
            threadId: shell.id,
            commandId: yield* command,
            title: input.name,
          })
          .pipe(Effect.mapError(serviceError));
      if (shell && input.modelSelection)
        yield* threads
          .dispatch({
            type: "thread.model-selection.set",
            threadId: shell.id,
            commandId: yield* command,
            modelSelection: input.modelSelection,
          })
          .pipe(Effect.mapError(serviceError));
      if (input.name || input.modelSelection) {
        yield* projects
          .update({
            projectId: bot.id,
            commandId: yield* command,
            ...(input.name ? { title: input.name } : {}),
            ...(input.modelSelection ? { defaultModelSelection: input.modelSelection } : {}),
          })
          .pipe(Effect.mapError(serviceError));
        yield* defaults.track(input);
      }
      if (input.appearance !== undefined) {
        yield* sql`UPDATE amu_bots SET appearance=${input.appearance === null ? null : writeAppearance(input.appearance)} WHERE project_id=${bot.id}`.pipe(
          Effect.mapError(databaseError),
        );
      }
      const updated = yield* find(bot.id);
      if (updated.lookAround.enabled && (input.modelSelection || input.name))
        return yield* configureLookAround(updated, { botId: bot.id, enabled: true });
      return updated;
    },
    Effect.tap(() => changed),
    lock.withPermits(1),
  );

  const remove = Effect.fn("BotService.remove")(
    function* (id: ProjectId) {
      const [row] = yield* sql<Row>`SELECT * FROM amu_bots WHERE project_id=${id}`.pipe(
        Effect.mapError(databaseError),
      );
      if (row?.look_around_task_id) yield* disableLookAround(id, row.look_around_task_id);
      yield* defaults.restore(id, yield* command);
      yield* sql`DELETE FROM amu_bots WHERE project_id=${id}`.pipe(Effect.mapError(databaseError));
      yield* changed;
    },
    Effect.uninterruptible,
    lock.withPermits(1),
  );

  const suggest = Effect.fn("BotService.suggest")(
    function* (
      id: ProjectId,
      taskId: ScheduledTaskId,
      items: readonly BotSuggestionItem[],
      threadId: ThreadId,
    ) {
      const bot = yield* find(id);
      if (bot.lookAround.taskId !== taskId) return yield* new BotError({ reason: "invalid" });
      // The report and the proposals commit together. A late response must
      // never finish the next patrol or revive a disabled task.
      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const count = items.length ? yield* proposals.save(id, items) : 0;
            yield* schedules.reportLookAround(taskId, threadId).pipe(Effect.mapError(serviceError));
            return count;
          }),
        )
        .pipe(
          Effect.mapError((e) => (isBotError(e) ? e : databaseError(e))),
          // Persist the explanation only after the proposal transaction rolled back.
          Effect.tapError((error) =>
            error.reason === "database"
              ? schedules.reportLookAround(taskId, threadId, "storage-failed").pipe(Effect.ignore)
              : Effect.void,
          ),
        );
    },
    Effect.tap(() => changed),
    lock.withPermits(1),
  );
  const acceptSuggestion = (id: string) =>
    proposals
      .accept(id, (botId, prompt, commandId) =>
        Effect.gen(function* () {
          const bot = yield* find(botId);
          const threadId = yield* ensureHome(bot);
          yield* threads
            .sendToThread({
              projectId: botId,
              threadId,
              commandId,
              messageId: MessageId.make(botSuggestionMessagePrefix + id),
              text: prompt,
              attachments: [],
              mode: "queue",
              createdBy: "user",
              creationSource: "web",
            })
            .pipe(
              // Check under the thread dispatch lock, including requests racing a mode change.
              Effect.provideService(DispatchModeLimit, {
                runtimeMode: bot.runtimeMode,
                interactionMode: "default",
              }),
              Effect.mapError((error) =>
                error._tag === "OrchestratorThreadAboveModeLimitError"
                  ? new BotError({ reason: "home-mode" })
                  : serviceError(error),
              ),
            );
          return threadId;
        }),
      )
      .pipe(
        Effect.tap(() => changed),
        Effect.uninterruptible,
        lock.withPermits(1),
      );
  return BotService.of({
    setLookAround,
    suggest,
    acceptSuggestion,
    suggestions: (id) => find(id).pipe(Effect.andThen(proposals.list(id))),
    dismissSuggestion: (id) =>
      proposals.dismiss(id).pipe(Effect.andThen(changed), lock.withPermits(1)),
    restoreSuggestion: (id) =>
      proposals.restore(id).pipe(Effect.andThen(changed), lock.withPermits(1)),
    list,
    changes: () => SubscriptionRef.changes(version).pipe(Stream.mapEffect(() => list())),
    create,
    update,
    openHome,
    remove,
    readProfile: (id) => find(id).pipe(Effect.flatMap((bot) => files.read(bot.workspaceRoot))),
    writeProfile: (input) =>
      find(input.botId).pipe(
        Effect.flatMap((bot) => files.write(bot.workspaceRoot, input)),
        lock.withPermits(1),
      ),
  });
});
export const layer = Layer.effect(BotService, make).pipe(
  Layer.provide(Layer.mergeAll(Files.layer, Receipts.layer, Lifecycle.layer)),
);
