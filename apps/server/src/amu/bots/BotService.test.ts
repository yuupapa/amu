import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as ServerConfig from "../../config.ts";
import * as GitWorkflow from "../../git/GitWorkflowService.ts";
import * as OrchestratorMcp from "../../mcp/OrchestratorMcpService.ts";
import { CodexProviderCapabilitiesV2 } from "../../orchestration-v2/Adapters/CodexAdapterV2.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Receipts from "../../orchestration-v2/CommandReceiptStore.ts";
import * as Registry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as Runtime from "../../orchestration-v2/runtimeLayer.ts";
import * as Harness from "../../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as Launch from "../../orchestration-v2/ThreadLaunchService.ts";
import * as Threads from "../../orchestration-v2/ThreadManagementService.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import * as Managed from "../../project/ManagedProjectFolders.ts";
import * as Clone from "../../project/ProjectCloneTracker.ts";
import * as Enrichment from "../../project/ProjectEnrichmentService.ts";
import * as Projects from "../../project/ProjectService.ts";
import * as Setup from "../../project/ProjectSetupScriptRunner.ts";
import * as Tracker from "../../project/WorktreeSetupTracker.ts";
import * as Providers from "../../provider/testUtils/providerRegistryMock.ts";
import * as Schedules from "../../scheduledTasks/ScheduledTaskService.ts";
import * as Scheduler from "../../scheduling/Scheduler.ts";
import * as Secrets from "../../secrets/SecretRequests.ts";
import * as Settings from "../../serverSettings.ts";
import * as Terminals from "../../terminal/Manager.ts";
import * as Text from "../../textGeneration/TextGeneration.ts";
import * as Paths from "../../workspace/WorkspacePaths.ts";
import * as BotContext from "./BotContext.ts";
import * as Bots from "./BotService.ts";
import * as Suggestions from "./BotSuggestions.ts";

const database = Sqlite.layerMemory;
const registry = Registry.layerFromAdapters(
  ["codex", "claudeAgent", "other"].map((driver): ProviderAdapter.ProviderAdapterV2["Service"] => ({
    instanceId: ProviderInstanceId.make(driver),
    driver: ProviderDriverKind.make(driver),
    getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: () => Effect.die("No real provider in tests"),
  })),
);
const threads = Threads.layer.pipe(
  Layer.provide(
    Harness.layerWithRegistry({ name: "bots" }, registry, {
      databaseLayer: database,
      runEffectWorker: false,
    }),
  ),
);
const setupCalls = new Set<string>();
const services = Layer.mergeAll(
  Runtime.layerProjectService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(Paths.WorkspacePaths)({ normalizeWorkspaceRoot: Effect.succeed }),
        Layer.mock(Enrichment.ProjectEnrichmentService)({
          getAvailable: () =>
            Effect.succeed({
              repositoryIdentity: null,
              faviconPath: null,
              repositoryIdentityResolved: true,
            }),
          invalidate: () => Effect.void,
          peek: () =>
            Effect.succeed({
              repositoryIdentity: null,
              faviconPath: null,
              repositoryIdentityResolved: true,
            }),
        }),
      ),
    ),
  ),
  threads,
  registry,
  Receipts.layer,
  IdAllocator.layer,
  Tracker.layer,
  Providers.layer(
    ["codex", "claudeAgent", "other"].map((driver) => ({
      instanceId: ProviderInstanceId.make(driver),
      driver: ProviderDriverKind.make(driver),
      enabled: true,
      installed: true,
      version: "test",
      status: "ready" as const,
      auth: { status: "authenticated" as const },
      checkedAt: "2026-12-26T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    })),
  ),
  Scheduler.layer,
  Layer.mock(Secrets.SecretRequests)({}),
  Settings.layerTest(),
  Layer.mock(Clone.ProjectCloneTracker)({ get: () => Effect.succeed(null) }),
  Layer.mock(Managed.ManagedProjectFolders)({
    namedProjectsRoot: "/unused",
    folderForThread: () => Effect.succeed(Option.none()),
  }),
  Layer.mock(Terminals.TerminalManager)({}),
  Layer.mock(GitWorkflow.GitWorkflowService)({}),
  Layer.mock(Setup.ProjectSetupScriptRunner)({
    runForThread: ({ threadId }) => {
      setupCalls.add(threadId);
      return threadId.startsWith("amu-look-around:")
        ? Effect.die("Patrol attempted to execute a project script")
        : Effect.succeed({ status: "no-script" as const });
    },
  }),
  Layer.mock(Text.TextGeneration)({}),
);
const layer = OrchestratorMcp.layer.pipe(
  Layer.provideMerge(Bots.layer),
  Layer.provideMerge(BotContext.layer),
  Layer.provideMerge(Schedules.layer),
  Layer.provideMerge(Launch.layer.pipe(Layer.provideMerge(services))),
  Layer.provideMerge(database),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "amu-bots-" })),
  Layer.provideMerge(NodeServices.layer),
);
const input = {
  name: "調査 担当",
  clientRequestId: "create-first",
  soul: "調査を担当します。",
  runtimeMode: "approval-required" as const,
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.1-codex" },
};

it.effect("adds appearance once and keeps old registry inserts and reads working", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE amu_bots(project_id TEXT PRIMARY KEY,create_request_id TEXT NOT NULL UNIQUE,home_thread_id TEXT,runtime_mode TEXT NOT NULL,look_around_task_id TEXT,created_at TEXT NOT NULL)`;
    yield* sql`INSERT INTO amu_bots VALUES ('old','a',NULL,'auto',NULL,'then')`;
    yield* Effect.all([BotContext.ensureBotRegistry(sql), BotContext.ensureBotRegistry(sql)], {
      concurrency: 2,
    });
    yield* BotContext.ensureBotRegistry(sql);
    yield* sql`INSERT INTO amu_bots (project_id,create_request_id,home_thread_id,runtime_mode,created_at) VALUES ('new','b',NULL,'auto','now')`;
    const rows = yield* sql<{
      project_id: string;
      appearance: string | null;
    }>`SELECT * FROM amu_bots ORDER BY rowid`;
    assert.deepEqual(
      rows.map((row) => [row.project_id, row.appearance]),
      [
        ["old", null],
        ["new", null],
      ],
    );
  }).pipe(Effect.provide(database)),
);

it.effect(
  "stores appearance on a fresh registry, preserves it across edits and falls back safely",
  () =>
    Effect.gen(function* () {
      const bots = yield* Bots.BotService;
      const sql = yield* SqlClient.SqlClient;
      const { id: botId, appearance: initial } = yield* bots.create(input);
      assert.isNull(initial);
      const appearance = { color: "mint", face: "bold", prop: "none" } as const;
      assert.deepEqual((yield* bots.update({ botId, appearance })).appearance, appearance);
      assert.deepEqual((yield* bots.update({ botId, name: "参謀" })).appearance, appearance);
      assert.isNull((yield* bots.update({ botId, appearance: null })).appearance);
      for (const value of ["{", JSON.stringify({ ...appearance, face: "future" })]) {
        yield* sql`UPDATE amu_bots SET appearance=${value} WHERE project_id=${botId}`;
        assert.isNull((yield* bots.list())[0]?.appearance);
      }
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "creates distinct projects and homes, updates defaults, and detaches without deleting files or threads",
  () =>
    Effect.gen(function* () {
      const bots = yield* Bots.BotService;
      const projects = yield* Projects.ProjectService;
      const manager = yield* Threads.ThreadManagementService;
      const bot = yield* bots.create(input);
      const second = yield* bots.create({ ...input, clientRequestId: "create-second" });
      assert.notEqual(bot.workspaceRoot, second.workspaceRoot);
      assert.equal(bot.name, input.name);
      assert.deepEqual(bot.lookAround, { enabled: false, taskId: null });
      const home = yield* bots.openHome(bot.id);
      assert.equal(home, bot.homeThreadId);
      assert.isFalse(setupCalls.has(home));
      assert.isEmpty((yield* manager.getThreadProjection(home)).runs);
      assert.equal((yield* manager.getThreadShell(home))?.projectId, bot.id);
      assert.equal((yield* bots.readProfile(bot.id)).soul, input.soul);
      const updated = yield* bots.update({ botId: bot.id, name: "担当者", runtimeMode: "auto" });
      assert.equal(updated.name, "担当者");
      assert.equal((yield* manager.getThreadShell(home))?.runtimeMode, "auto");
      yield* bots.remove(bot.id);
      assert.deepEqual(
        (yield* bots.list()).map((row) => row.id),
        [second.id],
      );
      assert.isTrue(Option.isSome(yield* projects.getById(bot.id)));
      assert.equal((yield* manager.getThreadShell(home))?.deletedAt, null);
      const adopted = yield* bots.create({
        ...input,
        clientRequestId: "adopt",
        workspaceRoot: bot.workspaceRoot,
        soul: "別の役割",
      });
      assert.equal(adopted.id, bot.id);
      assert.isFalse(setupCalls.has(adopted.homeThreadId!));
      assert.equal((yield* bots.readProfile(bot.id)).soul, input.soul);
      assert.equal(
        (yield* Effect.flip(
          bots.create({ ...input, clientRequestId: "duplicate", workspaceRoot: bot.workspaceRoot }),
        )).reason,
        "exists",
      );
      assert.equal(Option.getOrThrow(yield* Stream.runHead(bots.changes())).length, 2);
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "repairs archived and deleted homes once, keeps memory, and never recreates missing folders",
  () =>
    Effect.gen(function* () {
      const bots = yield* Bots.BotService;
      const manager = yield* Threads.ThreadManagementService;
      const fs = yield* FileSystem.FileSystem;
      const bot = yield* bots.create(input);
      const { revision } = yield* bots.readProfile(bot.id);
      yield* bots.writeProfile({ botId: bot.id, memory: "記録", revision });
      assert.equal(
        (yield* Effect.flip(bots.writeProfile({ botId: bot.id, memory: "古い", revision }))).reason,
        "conflict",
      );
      for (const type of ["thread.archive", "thread.delete"] as const) {
        const threadId = yield* bots.openHome(bot.id);
        yield* manager.dispatch({ type, threadId, commandId: CommandId.make(type) });
        const [a, b] = yield* Effect.all([bots.openHome(bot.id), bots.openHome(bot.id)], {
          concurrency: 2,
        });
        assert.notEqual(a, threadId);
        assert.equal(a, b);
        assert.isFalse(setupCalls.has(a));
        assert.equal((yield* bots.readProfile(bot.id)).memory, "記録");
      }
      yield* fs.rename(bot.workspaceRoot, bot.workspaceRoot + "-offline");
      assert.equal((yield* bots.list())[0]?.folderStatus, "missing");
      assert.equal((yield* Effect.flip(bots.openHome(bot.id))).reason, "missing");
      assert.isFalse(yield* fs.exists(bot.workspaceRoot));
    }).pipe(Effect.provide(layer)),
);

it.effect("deduplicates concurrent requests and retries while retaining a long display name", () =>
  Effect.gen(function* () {
    const bots = yield* Bots.BotService;
    const fs = yield* FileSystem.FileSystem;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const request = { ...input, name: "調査 / 資料!?".repeat(60) };
    const [first, second] = yield* Effect.all([bots.create(request), bots.create(request)], {
      concurrency: 2,
    });
    assert.equal(first.id, second.id);
    assert.equal((yield* bots.create(request)).homeThreadId, first.homeThreadId);
    assert.equal(first.name, request.name);
    assert.equal((yield* fs.readDirectory(stateDir + "/bots")).length, 1);
    assert.equal((yield* bots.list()).length, 1);
  }).pipe(Effect.provide(layer)),
);

it.effect("does not raise the home mode under queued Bot suggestions", () =>
  Effect.gen(function* () {
    const bots = yield* Bots.BotService;
    const manager = yield* Threads.ThreadManagementService;
    const bot = yield* bots.create({ ...input, runtimeMode: "auto" });
    const threadId = yield* bots.openHome(bot.id);
    yield* manager.dispatch({
      type: "thread.runtime-mode.set",
      threadId,
      commandId: CommandId.make("lower"),
      runtimeMode: input.runtimeMode,
    });
    const id = "ordinary";
    yield* manager.sendToThread({
      projectId: bot.id,
      threadId,
      commandId: CommandId.make(id),
      messageId: MessageId.make(id),
      text: "調査",
      attachments: [],
      mode: "queue",
      createdBy: "user",
      creationSource: "web",
    });
    const store = yield* Suggestions.make;
    yield* store.save(bot.id, [item]);
    const [proposal] = yield* bots.suggestions(bot.id);
    assert.isDefined(proposal);
    assert.equal(yield* bots.acceptSuggestion(proposal.id), threadId);
    assert.equal((yield* manager.getThreadShell(threadId))?.runtimeMode, input.runtimeMode);
    const queued = (yield* manager.getThreadProjection(threadId)).runs.at(-1);
    assert.equal(queued?.status, "queued");
    const raise = (id: string) =>
      manager.dispatch({
        type: "thread.runtime-mode.set",
        threadId,
        commandId: CommandId.make(id),
        runtimeMode: "full-access",
      });
    const denied = yield* Effect.flip(raise("while-queued"));
    assert.ok(denied._tag === "OrchestratorDispatchError");
    assert.include(String(denied.cause), "提案");
    assert.equal((yield* manager.getThreadShell(threadId))?.runtimeMode, input.runtimeMode);
    assert.isDefined(queued);
    yield* manager.dispatch({
      type: "queued-run.cancel",
      commandId: CommandId.make("cancel-queued"),
      threadId,
      runId: queued.id,
    });
    yield* raise("after-cancel");
    assert.equal((yield* manager.getThreadShell(threadId))?.runtimeMode, "full-access");
  }).pipe(Effect.provide(layer)),
);

const item = { title: "調査", reason: "更新", prompt: "新しい情報を調べてください。" };
it.effect(
  "keeps look-around opt-in and separate from home, rejects tampering, deduplicates accept and removes only its own schedule",
  () =>
    Effect.gen(function* () {
      const bots = yield* Bots.BotService;
      const tasks = yield* Schedules.ScheduledTaskService;
      const manager = yield* Threads.ThreadManagementService;
      const bot = yield* bots.create(input);
      const home = yield* bots.openHome(bot.id);
      assert.isEmpty((yield* tasks.list()).tasks);
      const enabled = yield* bots.setLookAround({ botId: bot.id, enabled: true });
      const id = enabled.lookAround.taskId;
      assert.isNotNull(id);
      yield* bots.setLookAround({ botId: bot.id, enabled: true });
      const { tasks: rows } = yield* tasks.list();
      assert.lengthOf(rows, 1);
      const [task] = rows;
      assert.isDefined(task);
      assert.deepEqual(task.schedule, {
        type: "fixed_time",
        timeOfDay: "09:00",
        weekdays: [1, 2, 3, 4, 5],
      });
      assert.equal(task.runtimeMode, "approval-required");
      assert.equal(task.interactionMode, "plan");
      assert.isNull(task.threadId);
      const ordinary = {
        title: "他の予定",
        projectId: bot.id,
        schedule: { type: "interval" as const, everyMs: 60000 },
        workspaceStrategy: { type: "root" as const },
        modelSelection: input.modelSelection,
        prompt: "別の作業",
        enabled: true,
        interactionMode: "default" as const,
        runtimeMode: "full-access" as const,
      };
      yield* Effect.flip(tasks.upsert({ ...ordinary, id }));
      yield* tasks.upsert(ordinary);
      const result = yield* tasks.runNow({ id });
      assert.equal(result.task.lastRunStatus, "running", result.task.lastRunError ?? undefined);
      const check = (yield* manager.getShellSnapshot()).threads.find((t) => t.id !== home);
      assert.isDefined(check);
      assert.isTrue(check.id.startsWith("amu-look-around:"));
      const run = (yield* manager.getThreadProjection(check.id)).messages[0];
      assert.equal(run?.scheduledTaskId, id);
      const mcp = yield* OrchestratorMcp.OrchestratorMcpService;
      const { saved } = yield* mcp.botSuggest(
        {
          environmentId: EnvironmentId.make("test"),
          requestNamespace: "test",
          capabilities: new Set(["orchestration"]),
          issuedAt: 1,
          thread: {
            threadId: check.id,
            providerSessionId: "test",
            providerInstanceId: input.modelSelection.instanceId,
          },
          client: undefined,
        },
        { items: [item] },
      );
      assert.equal(saved, 1);
      assert.equal(
        (yield* tasks.list()).tasks.find((t) => t.id === id)?.lastRunStatus,
        "succeeded",
      );
      const [proposal] = yield* bots.suggestions(bot.id);
      assert.isDefined(proposal);
      assert.isEmpty((yield* manager.getThreadProjection(home)).messages);
      const setMode = (runtimeMode: "full-access" | "approval-required", key = "home-mode-") =>
        manager.dispatch({
          type: "thread.runtime-mode.set",
          commandId: CommandId.make(key + runtimeMode),
          threadId: home,
          runtimeMode,
        });
      yield* setMode("full-access");
      const refused = yield* Effect.flip(bots.acceptSuggestion(proposal.id));
      assert.include(refused.message, "ホームチャット");
      assert.equal((yield* manager.getThreadShell(home))?.runtimeMode, "full-access");
      assert.isEmpty((yield* manager.getThreadProjection(home)).messages);
      assert.equal((yield* bots.suggestions(bot.id))[0]?.id, proposal.id);
      yield* setMode("approval-required");
      const accepted = yield* Effect.all(
        [bots.acceptSuggestion(proposal.id), bots.acceptSuggestion(proposal.id)],
        { concurrency: 2 },
      );
      assert.deepEqual(accepted, [home, home]);
      yield* Effect.flip(setMode("full-access", "after-accept-"));
      assert.deepEqual(
        (yield* manager.getThreadProjection(home)).messages.map((m) => m.text),
        [item.prompt],
      );
      assert.isEmpty(yield* bots.suggestions(bot.id));
      yield* bots.setLookAround({ botId: bot.id, enabled: false });
      yield* Effect.flip(bots.suggest(bot.id, id, [item], check.id));
      assert.lengthOf((yield* tasks.list()).tasks, 1);
      yield* bots.setLookAround({ botId: bot.id, enabled: true });
      yield* bots.remove(bot.id);
      assert.deepEqual(
        (yield* tasks.list()).tasks.map((t) => t.title),
        ["他の予定"],
      );
    }).pipe(Effect.provide(layer)),
);
it.effect(
  "requires Codex or Claude and never silently switches a running schedule to an unsupported model",
  () =>
    Effect.gen(function* () {
      const bots = yield* Bots.BotService;
      const other = { instanceId: ProviderInstanceId.make("other"), model: "unsupported" };
      const { id: botId } = yield* bots.create({ ...input, modelSelection: other });
      assert.equal(
        (yield* Effect.flip(bots.setLookAround({ botId, enabled: true }))).reason,
        "unsupported",
      );
      yield* bots.update({
        botId,
        modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude" },
      });
      yield* bots.setLookAround({ botId, enabled: true });
      assert.equal(
        (yield* Effect.flip(bots.update({ botId, modelSelection: other }))).reason,
        "unsupported",
      );
    }).pipe(Effect.provide(layer)),
);

it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32" || process.getuid?.() === 0)(
  "distinguishes unreadable folders without losing other Bots or starting work",
  () =>
    Effect.gen(function* () {
      const bots = yield* Bots.BotService;
      const fs = yield* FileSystem.FileSystem;
      const bot = yield* bots.create(input);
      const other = yield* bots.create({ ...input, clientRequestId: "other" });
      yield* fs.chmod(bot.workspaceRoot, 0);
      yield* Effect.gen(function* () {
        const list = yield* bots.list();
        assert.equal(list.find((b) => b.id === other.id)?.folderStatus, "ok");
        assert.equal(list.find((b) => b.id === bot.id)?.folderStatus, "unreadable");
        assert.equal((yield* Effect.flip(bots.openHome(bot.id))).reason, "files");
        assert.equal(
          (yield* Effect.flip(bots.setLookAround({ botId: bot.id, enabled: true }))).reason,
          "files",
        );
      }).pipe(Effect.ensuring(fs.chmod(bot.workspaceRoot, 0o700).pipe(Effect.orDie)));
      assert.equal(yield* bots.openHome(bot.id), bot.homeThreadId);
    }).pipe(Effect.provide(layer)),
);

it.effect("runs Claude patrols outside plan mode and accepts an explicit empty report", () =>
  Effect.gen(function* () {
    const bots = yield* Bots.BotService;
    const tasks = yield* Schedules.ScheduledTaskService;
    const manager = yield* Threads.ThreadManagementService;
    const instanceId = ProviderInstanceId.make("claudeAgent");
    const bot = yield* bots.create({ ...input, modelSelection: { instanceId, model: "sonnet" } });
    const {
      lookAround: { taskId: id },
    } = yield* bots.setLookAround({ botId: bot.id, enabled: true });
    assert.isNotNull(id);
    const task = (yield* tasks.runNow({ id })).task;
    assert.equal(task.interactionMode, "default");
    assert.equal(task.lastRunStatus, "running");
    yield* Effect.flip(tasks.runNow({ id }));
    const check = (yield* manager.getShellSnapshot()).threads.find(
      (t) => t.id !== bot.homeThreadId,
    );
    assert.isDefined(check);
    assert.equal(check.interactionMode, "default");
    const mcp = yield* OrchestratorMcp.OrchestratorMcpService;
    const result = yield* mcp.botSuggest(
      {
        environmentId: EnvironmentId.make("test"),
        requestNamespace: "test",
        capabilities: new Set(["orchestration"]),
        issuedAt: 1,
        thread: { threadId: check.id, providerSessionId: "test", providerInstanceId: instanceId },
        client: undefined,
      },
      { items: [] },
    );
    assert.equal(result.saved, 0);
    assert.equal((yield* tasks.list()).tasks[0]?.lastRunStatus, "succeeded");
    assert.isEmpty(yield* bots.suggestions(bot.id));
  }).pipe(Effect.provide(layer)),
);

it.effect("hides managed schedules from legacy pollers and removes them on project deletion", () =>
  Effect.gen(function* () {
    const bots = yield* Bots.BotService;
    const tasks = yield* Schedules.ScheduledTaskService;
    const projects = yield* Projects.ProjectService;
    const sql = yield* SqlClient.SqlClient;
    const bot = yield* bots.create(input);
    yield* bots.setLookAround({ botId: bot.id, enabled: true });
    assert.isEmpty(yield* sql`SELECT task_id FROM scheduled_tasks WHERE enabled=1`);
    const due = yield* Schedules.listDueTasks(DateTime.makeUnsafe("2030-01-01T00:00:00.000Z"));
    assert.lengthOf(due, 1);
    assert.isTrue(due[0]?.enabled);
    yield* projects.delete({
      commandId: CommandId.make("delete-bot"),
      projectId: bot.id,
      force: true,
    });
    assert.isEmpty((yield* tasks.list()).tasks);
    assert.isEmpty(yield* bots.list());
  }).pipe(Effect.provide(layer)),
);

it.effect("supplies current role and memory only for registered Bot projects", () =>
  Effect.gen(function* () {
    const bots = yield* Bots.BotService;
    const context = yield* BotContext.BotContext;
    const fs = yield* FileSystem.FileSystem;
    const workspaceRoot = yield* fs.makeTempDirectoryScoped();
    for (const name of ["AGENTS.md", "CLAUDE.md"])
      yield* fs.writeFileString(workspaceRoot + "/" + name, "user instructions");
    const bot = yield* bots.create({ ...input, workspaceRoot });
    const profile = context
      .forTurn({
        projectId: bot.id,
        threadId: bot.homeThreadId!,
        providerThreadId: ProviderThreadId.make("home"),
        sessionId: "home",
        nativeId: "native",
        compacted: false,
        command: false,
      })
      .pipe(Effect.map((delivery) => (typeof delivery === "object" ? delivery.text : "")));
    assert.include(yield* profile, input.soul);
    const { revision } = yield* bots.readProfile(bot.id);
    yield* bots.writeProfile({
      botId: bot.id,
      revision,
      soul: "編集した役割",
      memory: "編集した記録",
    });
    const next = yield* profile;
    assert.include(next, "編集した役割");
    assert.include(next, "編集した記録");
    assert.notInclude(next, input.soul);
    for (const name of ["AGENTS.md", "CLAUDE.md"])
      assert.equal(yield* fs.readFileString(workspaceRoot + "/" + name), "user instructions");
    yield* bots.remove(bot.id);
    assert.equal(yield* profile, "");
  }).pipe(Effect.provide(layer)),
);

it.effect.each(["thread.archive", "thread.delete"] as const)(
  "moves bound schedules on home repair, including a repair triggered by firing after %s",
  (type) =>
    Effect.gen(function* () {
      const bots = yield* Bots.BotService;
      const tasks = yield* Schedules.ScheduledTaskService;
      const manager = yield* Threads.ThreadManagementService;
      const bot = yield* bots.create(input);
      const home = yield* bots.openHome(bot.id);
      const ordinary = {
        title: "定期確認",
        projectId: bot.id,
        threadId: home,
        schedule: { type: "interval" as const, everyMs: 60000 },
        workspaceStrategy: { type: "root" as const },
        modelSelection: input.modelSelection,
        prompt: "進捗を確認してください。",
        enabled: true,
        interactionMode: "default" as const,
        runtimeMode: input.runtimeMode,
      };
      const { task } = yield* tasks.upsert(ordinary);
      const paused = (yield* tasks.upsert({ ...ordinary, enabled: false })).task;
      const separate = (yield* tasks.upsert({ ...ordinary, threadId: null })).task;
      yield* manager.dispatch({ type, threadId: home, commandId: CommandId.make(type) });
      if (type === "thread.archive") {
        const next = yield* bots.openHome(bot.id);
        const bound = (yield* tasks.list()).tasks.find((row) => row.id === task.id);
        assert.equal(bound?.threadId, next);
        assert.equal(bound?.nextRunAt, task.nextRunAt);
      }
      const result = (yield* tasks.runNow({ id: task.id })).task;
      assert.equal(result.lastRunStatus, "succeeded", result.lastRunError ?? undefined);
      const next = yield* bots.openHome(bot.id);
      assert.notEqual(next, home);
      assert.equal(result.threadId, next);
      assert.deepEqual(
        (yield* manager.getThreadProjection(next)).messages.map((m) => m.text),
        [ordinary.prompt],
      );
      const { tasks: rows } = yield* tasks.list();
      assert.deepEqual(
        rows.find((row) => row.id === paused.id),
        { ...paused, threadId: next },
      );
      assert.deepEqual(
        rows.find((row) => row.id === separate.id),
        separate,
      );
    }).pipe(Effect.provide(layer)),
);

it.effect("cleans only the deleted project's managed patrol after a successful delete", () =>
  Effect.gen(function* () {
    const bots = yield* Bots.BotService;
    const tasks = yield* Schedules.ScheduledTaskService;
    const projects = yield* Projects.ProjectService;
    const one = yield* bots.create(input);
    const two = yield* bots.create({ ...input, clientRequestId: "second" });
    yield* bots.setLookAround({ botId: one.id, enabled: true });
    yield* bots.setLookAround({ botId: two.id, enabled: true });
    yield* Effect.flip(projects.delete({ projectId: one.id, commandId: CommandId.make("reject") }));
    assert.lengthOf((yield* tasks.list()).tasks, 2);
    const remove = { commandId: CommandId.make("remove"), projectId: one.id, force: true };
    yield* projects.delete(remove);
    yield* projects.delete(remove);
    assert.deepEqual(
      (yield* tasks.list()).tasks.map((task) => task.projectId),
      [two.id],
    );
    assert.deepEqual(
      (yield* bots.list()).map((bot) => bot.id),
      [two.id],
    );
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "accepts multiple reports from one patrol, counting once and rejecting the old patrol",
  () =>
    Effect.gen(function* () {
      const bots = yield* Bots.BotService;
      const tasks = yield* Schedules.ScheduledTaskService;
      const manager = yield* Threads.ThreadManagementService;
      const bot = yield* bots.create(input);
      const {
        lookAround: { taskId: id },
      } = yield* bots.setLookAround({ botId: bot.id, enabled: true });
      assert.isNotNull(id);
      yield* tasks.runNow({ id });
      const first = (yield* manager.getShellSnapshot()).threads.find(
        (t) => t.id !== bot.homeThreadId,
      );
      assert.isDefined(first);
      const other = { title: "資料の整理", reason: "散在", prompt: "資料を整理してください。" };
      assert.equal(yield* bots.suggest(bot.id, id, [item], first.id), 1);
      assert.equal(yield* bots.suggest(bot.id, id, [other], first.id), 1);
      assert.sameMembers(
        (yield* bots.suggestions(bot.id)).map((p) => p.title),
        [item.title, other.title],
      );
      const [done] = (yield* tasks.list()).tasks;
      assert.equal(done?.lastRunStatus, "succeeded");
      assert.equal(done?.runCount, 1);
      // The test clock is frozen. Two manual runs still need distinct identities.
      yield* tasks.runNow({ id });
      const second = (yield* manager.getShellSnapshot()).threads.find(
        (t) => t.id !== first.id && t.id !== bot.homeThreadId,
      );
      assert.isDefined(second);
      yield* Effect.flip(
        bots.suggest(
          bot.id,
          id,
          [{ title: "古い報告", reason: "旧", prompt: "古い内容" }],
          first.id,
        ),
      );
      assert.lengthOf(yield* bots.suggestions(bot.id), 2);
      assert.equal((yield* tasks.list()).tasks[0]?.lastRunStatus, "running");
      yield* bots.suggest(bot.id, id, [], second.id);
      assert.equal((yield* tasks.list()).tasks[0]?.runCount, 2);
      yield* Effect.flip(bots.suggest(bot.id, id, [], first.id));
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "commits the managed schedule and its Bot registration together on enable and disable",
  () =>
    Effect.gen(function* () {
      const bots = yield* Bots.BotService;
      const tasks = yield* Schedules.ScheduledTaskService;
      const sql = yield* SqlClient.SqlClient;
      const bot = yield* bots.create(input);
      const toggle = (enabled: boolean) => bots.setLookAround({ botId: bot.id, enabled });
      yield* sql`CREATE TRIGGER fail_registration BEFORE UPDATE OF look_around_task_id ON amu_bots
      BEGIN SELECT RAISE(ABORT,'test'); END`;
      // Compensating deletion is not a substitute for rolling back the insert.
      yield* sql`CREATE TRIGGER fail_cleanup BEFORE DELETE ON scheduled_tasks
      BEGIN SELECT RAISE(ABORT,'test'); END`;
      yield* Effect.flip(toggle(true));
      assert.isEmpty((yield* tasks.list()).tasks);
      assert.isFalse((yield* bots.list())[0]!.lookAround.enabled);
      yield* sql`DROP TRIGGER fail_cleanup`;
      yield* sql`DROP TRIGGER fail_registration`;
      const enabled = yield* toggle(true);
      yield* sql`CREATE TRIGGER fail_detach BEFORE UPDATE OF look_around_task_id ON amu_bots
      BEGIN SELECT RAISE(ABORT,'test'); END`;
      yield* Effect.flip(toggle(false));
      assert.equal((yield* tasks.list()).tasks[0]?.id, enabled.lookAround.taskId);
      assert.deepEqual((yield* bots.list())[0]?.lookAround, enabled.lookAround);
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "repairs missing patrol bindings without claiming orphan schedules or deleting ordinary work",
  () =>
    Effect.gen(function* () {
      const bots = yield* Bots.BotService;
      const tasks = yield* Schedules.ScheduledTaskService;
      const sql = yield* SqlClient.SqlClient;
      const bot = yield* bots.create(input);
      const second = yield* bots.create({ ...input, clientRequestId: "second" });
      const enabled = yield* bots.setLookAround({ botId: bot.id, enabled: true });
      const other = yield* bots.setLookAround({ botId: second.id, enabled: true });
      const ordinary = yield* tasks.upsert({
        projectId: bot.id,
        title: "通常の予定",
        schedule: { type: "interval", everyMs: 60000 },
        workspaceStrategy: { type: "root" },
        modelSelection: input.modelSelection,
        prompt: "資料を読む",
        enabled: true,
        interactionMode: "default",
        runtimeMode: "approval-required",
      });
      yield* sql`UPDATE amu_bots SET look_around_task_id='amu-look-around:missing' WHERE project_id=${bot.id}`;
      const orphan = enabled.lookAround.taskId;
      assert.isNotNull(orphan);
      yield* Effect.flip(tasks.runNow({ id: orphan }));
      const restarted = yield* Bots.BotService.pipe(Effect.provide(Layer.fresh(Bots.layer)));
      const list = yield* restarted.list();
      assert.deepEqual(list.find((b) => b.id === bot.id)?.lookAround, {
        enabled: false,
        taskId: null,
      });
      assert.deepEqual(list.find((b) => b.id === second.id)?.lookAround, other.lookAround);
      assert.sameMembers(
        (yield* tasks.list()).tasks.map((t) => t.id),
        [ordinary.task.id, other.lookAround.taskId],
      );
    }).pipe(Effect.provide(layer)),
);

it.effect.each([false, true])(
  "records storage failure without losing an earlier batch (%s)",
  (earlier) =>
    Effect.gen(function* () {
      const bots = yield* Bots.BotService;
      const tasks = yield* Schedules.ScheduledTaskService;
      const manager = yield* Threads.ThreadManagementService;
      const sql = yield* SqlClient.SqlClient;
      const bot = yield* bots.create(input);
      const {
        lookAround: { taskId: id },
      } = yield* bots.setLookAround({ botId: bot.id, enabled: true });
      assert.isNotNull(id);
      yield* tasks.runNow({ id });
      const check = (yield* manager.getShellSnapshot()).threads.find(
        (t) => t.id !== bot.homeThreadId,
      );
      assert.isDefined(check);
      if (earlier)
        yield* bots.suggest(
          bot.id,
          id,
          [{ title: "既存", reason: "前回", prompt: "既存の提案" }],
          check.id,
        );
      yield* sql`CREATE TRIGGER fail_second BEFORE INSERT ON amu_bot_suggestions
      WHEN NEW.title='二件目' BEGIN SELECT RAISE(ABORT,'test'); END`;
      yield* Effect.flip(bots.suggest(bot.id, id, [item, { ...item, title: "二件目" }], check.id));
      const task = (yield* tasks.list()).tasks[0];
      assert.equal(task?.lastRunStatus, "failed");
      assert.include(task?.lastRunError ?? "", "空き容量");
      assert.equal(task?.runCount, 1);
      assert.deepEqual(
        (yield* bots.suggestions(bot.id)).map((s) => s.title),
        earlier ? ["既存"] : [],
      );
    }).pipe(Effect.provide(layer)),
);

it.effect("reports a patrol that ended without saving instead of claiming success", () =>
  Effect.gen(function* () {
    const bots = yield* Bots.BotService;
    const tasks = yield* Schedules.ScheduledTaskService;
    const manager = yield* Threads.ThreadManagementService;
    const bot = yield* bots.create(input);
    const {
      lookAround: { taskId: id },
    } = yield* bots.setLookAround({ botId: bot.id, enabled: true });
    assert.isNotNull(id);
    const task = (yield* tasks.runNow({ id })).task;
    assert.equal(task.lastRunStatus, "running");
    const check = (yield* manager.getShellSnapshot()).threads.find(
      (t) => t.id !== bot.homeThreadId,
    );
    assert.isDefined(check);
    yield* manager.dispatch({
      type: "thread.delete",
      threadId: check.id,
      commandId: CommandId.make("end-patrol"),
    });
    const result = yield* tasks.subscribeList().pipe(
      Stream.filter(({ tasks }) => tasks[0]?.lastRunStatus === "failed"),
      Stream.runHead,
    );
    assert.include(Option.getOrThrow(result).tasks[0]?.lastRunError ?? "", "見回りが中断");
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "restores an adopted project on detach, respecting independent edits and updating the home title",
  () =>
    Effect.gen(function* () {
      const bots = yield* Bots.BotService;
      const projects = yield* Projects.ProjectService;
      const manager = yield* Threads.ThreadManagementService;
      const original = yield* bots.create(input);
      yield* bots.remove(original.id);
      const modelSelection = { ...input.modelSelection, model: "alternative" };
      const adopt = (clientRequestId: string) =>
        bots.create({
          ...input,
          clientRequestId,
          name: "登録名",
          workspaceRoot: original.workspaceRoot,
          modelSelection,
        });
      const bot = yield* adopt("adopt");
      yield* bots.update({
        botId: bot.id,
        name: "別名",
        modelSelection: { ...modelSelection, model: "third" },
      });
      const home = yield* bots.openHome(bot.id);
      assert.equal((yield* manager.getThreadShell(home))?.title, "別名");
      yield* bots.remove(bot.id);
      const current = () => projects.getById(bot.id).pipe(Effect.map(Option.getOrThrow));
      assert.equal((yield* current()).title, input.name);
      assert.deepEqual((yield* current()).defaultModelSelection, input.modelSelection);
      yield* adopt("again");
      yield* projects.update({
        projectId: bot.id,
        title: "後から指定",
        commandId: CommandId.make("edited"),
      });
      yield* bots.remove(bot.id);
      assert.equal((yield* current()).title, "後から指定");
      assert.deepEqual((yield* current()).defaultModelSelection, input.modelSelection);
      yield* adopt("again-2");
      yield* projects.update({
        projectId: bot.id,
        defaultModelSelection: null,
        commandId: CommandId.make("cleared"),
      });
      yield* bots.remove(bot.id);
      assert.equal((yield* current()).title, "後から指定");
      assert.isNull((yield* current()).defaultModelSelection);
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "rolls back the original project and only newly prepared files on failed registration",
  () =>
    Effect.gen(function* () {
      const bots = yield* Bots.BotService;
      const projects = yield* Projects.ProjectService;
      const sql = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;
      const original = yield* bots.create(input);
      yield* bots.remove(original.id);
      const workspaceRoot = original.workspaceRoot;
      yield* fs.rename(workspaceRoot + "/SOUL.md", workspaceRoot + "/saved.md");
      // Simulate a failure after the metadata commit by invalidating hydration.
      yield* sql`CREATE TRIGGER fail_registration AFTER UPDATE ON projection_projects
   WHEN NEW.title='fail' BEGIN DELETE FROM amu_bots WHERE project_id=NEW.project_id; END`;
      yield* Effect.flip(
        bots.create({
          ...input,
          name: "fail",
          workspaceRoot,
          clientRequestId: "fail",
          modelSelection: { ...input.modelSelection, model: "other" },
        }),
      );
      const project = Option.getOrThrow(yield* projects.getById(original.id));
      assert.equal(project.title, original.name);
      assert.deepEqual(project.defaultModelSelection, original.modelSelection);
      assert.isFalse(yield* fs.exists(workspaceRoot + "/SOUL.md"));
      assert.equal(yield* fs.readFileString(workspaceRoot + "/saved.md"), input.soul);
    }).pipe(Effect.provide(layer)),
);

it.effect("recovers a committed project deletion when patrol cleanup was interrupted", () =>
  Effect.gen(function* () {
    const bots = yield* Bots.BotService;
    const tasks = yield* Schedules.ScheduledTaskService;
    const sql = yield* SqlClient.SqlClient;
    const bot = yield* bots.create(input);
    yield* bots.setLookAround({ botId: bot.id, enabled: true });
    yield* sql`UPDATE projection_projects SET deleted_at='2026-12-26T00:00:00.000Z' WHERE project_id=${bot.id}`;
    const restarted = yield* Bots.BotService.pipe(Effect.provide(Layer.fresh(Bots.layer)));
    assert.isEmpty(yield* restarted.list());
    assert.isEmpty((yield* tasks.list()).tasks);
    assert.isEmpty(yield* sql`SELECT 1 FROM amu_bots WHERE project_id=${bot.id}`);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "upgrades only the previous build's active Claude patrol, including its mode and reporting instructions",
  () =>
    Effect.gen(function* () {
      const bots = yield* Bots.BotService;
      const sql = yield* SqlClient.SqlClient;
      const schedules = yield* Schedules.ScheduledTaskService;
      const bot = yield* bots.create({
        ...input,
        modelSelection: { model: "sonnet", instanceId: ProviderInstanceId.make("claudeAgent") },
      });
      yield* bots.setLookAround({ botId: bot.id, enabled: true });
      yield* sql`UPDATE scheduled_tasks SET enabled=1,interaction_mode='plan',prompt='old'`;
      yield* Bots.BotService.pipe(Effect.provide(Layer.fresh(Bots.layer)));
      const task = (yield* schedules.list()).tasks[0];
      assert.equal(task?.interactionMode, "default");
      assert.isTrue(task?.enabled);
      assert.include(task?.prompt ?? "", "bot_suggest");
      assert.isEmpty(yield* sql`SELECT task_id FROM scheduled_tasks WHERE enabled=1`);
    }).pipe(Effect.provide(layer)),
);
