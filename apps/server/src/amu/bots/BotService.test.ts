import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { CommandId, ProviderInstanceId } from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as ServerConfig from "../../config.ts";
import * as GitWorkflow from "../../git/GitWorkflowService.ts";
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
import * as Settings from "../../serverSettings.ts";
import * as Terminals from "../../terminal/Manager.ts";
import * as Text from "../../textGeneration/TextGeneration.ts";
import * as Paths from "../../workspace/WorkspacePaths.ts";
import * as Bots from "./BotService.ts";

const database = Sqlite.layerMemory;
const threads = Threads.layer.pipe(
  Layer.provide(
    Harness.layerWithRegistry({ name: "bots" }, Registry.layerFromAdapters([]), {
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
  Receipts.layer,
  IdAllocator.layer,
  Tracker.layer,
  Providers.layer(),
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
const layer = Bots.layer.pipe(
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
