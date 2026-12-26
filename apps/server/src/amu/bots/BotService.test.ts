import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as HostProcess from "@t3tools/shared/HostProcess";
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
  Layer.mock(Setup.ProjectSetupScriptRunner)({}),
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
      assert.equal(result.task.lastRunStatus, "succeeded", result.task.lastRunError ?? undefined);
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
      const [proposal] = yield* bots.suggestions(bot.id);
      assert.isDefined(proposal);
      assert.isEmpty((yield* manager.getThreadProjection(home)).messages);
      const accepted = yield* Effect.all(
        [bots.acceptSuggestion(proposal.id), bots.acceptSuggestion(proposal.id)],
        { concurrency: 2 },
      );
      assert.deepEqual(accepted, [home, home]);
      assert.deepEqual(
        (yield* manager.getThreadProjection(home)).messages.map((m) => m.text),
        [item.prompt],
      );
      assert.isEmpty(yield* bots.suggestions(bot.id));
      yield* bots.setLookAround({ botId: bot.id, enabled: false });
      yield* Effect.flip(bots.suggest(bot.id, id, [item]));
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

it.effect("supplies current role and memory only for registered Bot projects", () =>
  Effect.gen(function* () {
    const bots = yield* Bots.BotService;
    const context = yield* BotContext.BotContext;
    const fs = yield* FileSystem.FileSystem;
    const workspaceRoot = yield* fs.makeTempDirectoryScoped();
    for (const name of ["AGENTS.md", "CLAUDE.md"])
      yield* fs.writeFileString(workspaceRoot + "/" + name, "user instructions");
    const bot = yield* bots.create({ ...input, workspaceRoot });
    assert.include(yield* context.forTurn(bot.id), input.soul);
    const { revision } = yield* bots.readProfile(bot.id);
    yield* bots.writeProfile({
      botId: bot.id,
      revision,
      soul: "編集した役割",
      memory: "編集した記録",
    });
    const next = yield* context.forTurn(bot.id);
    assert.include(next, "編集した役割");
    assert.include(next, "編集した記録");
    assert.notInclude(next, input.soul);
    for (const name of ["AGENTS.md", "CLAUDE.md"])
      assert.equal(yield* fs.readFileString(workspaceRoot + "/" + name), "user instructions");
    yield* bots.remove(bot.id);
    assert.equal(yield* context.forTurn(bot.id), "");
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
