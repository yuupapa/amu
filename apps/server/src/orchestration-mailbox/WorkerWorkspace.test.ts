import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as WorkerWorkspace from "./WorkerWorkspace.ts";

// The real git driver against a temporary repository. The workflow service is
// reduced to the calls the provisioner makes, placing worktrees in the test's
// managed folder the way the app's settings would.
const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const config = yield* ServerConfig.ServerConfig;
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const repo = yield* fs.makeTempDirectoryScoped({ prefix: "worker-repo-" });
  const git = (cwd: string, args: string[]) =>
    driver.execute({ operation: "worker-workspace-test", cwd, args });
  yield* git(repo, ["init", "-b", "main"]);
  yield* git(repo, ["config", "user.email", "worker@example.test"]);
  yield* git(repo, ["config", "user.name", "Worker test"]);
  yield* fs.writeFileString(`${repo}/tracked.txt`, "original\n");
  yield* git(repo, ["add", "."]);
  yield* git(repo, ["commit", "-m", "initial"]);
  yield* fs.makeDirectory(config.worktreesDir, { recursive: true });
  const workflow = {
    localStatus: ({ cwd }: { cwd: string }) => driver.statusDetailsLocal(cwd),
    listLocalBranchNames: driver.listLocalBranchNames,
    createWorktree: (
      input: Parameters<GitWorkflow.GitWorkflowService["Service"]["createWorktree"]>[0],
    ) => driver.createWorktree(input, { worktreesDirectory: config.worktreesDir }),
    removeWorktree: driver.removeWorktree,
  } as unknown as GitWorkflow.GitWorkflowService["Service"];
  const context = yield* Layer.build(WorkerWorkspace.layer).pipe(
    Effect.provideService(GitWorkflow.GitWorkflowService, workflow),
  );
  const provisioner = Context.get(context, WorkerWorkspace.WorkerWorkspaceProvisioner);
  const head = (cwd: string) =>
    git(cwd, ["rev-parse", "HEAD"]).pipe(Effect.map((result) => result.stdout.trim()));
  return { fs, repo, git, head, provisioner, worktreesDir: config.worktreesDir };
});

const testLayer = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "worker-workspace-" })),
  Layer.provideMerge(NodeServices.layer),
);

describe("worker worktrees", () => {
  it.live("a retry reuses the worktree the first attempt made", () =>
    Effect.gen(function* () {
      const { fs, repo, head, provisioner } = yield* fixture;
      const input = { projectRoot: repo, sourceCwd: repo, commandId: "command:retry" };
      const first = yield* provisioner.provision(input);
      const second = yield* provisioner.provision(input);
      expect(first.created).toBe(true);
      expect(second.created).toBe(false);
      expect(yield* fs.realPath(second.workspace.worktreePath)).toBe(
        yield* fs.realPath(first.workspace.worktreePath),
      );
      expect(first.workspace.branch).toBe(WorkerWorkspace.workerBranchName("command:retry"));
      expect(first.workspace.baseCommit).toBe(yield* head(repo));
    }).pipe(Effect.provide(testLayer), Effect.scoped),
  );

  it.live("two concurrent retries of one request agree on one worktree", () =>
    Effect.gen(function* () {
      const { fs, repo, provisioner } = yield* fixture;
      const input = { projectRoot: repo, sourceCwd: repo, commandId: "command:race" };
      const [a, b] = yield* Effect.all(
        [provisioner.provision(input), provisioner.provision(input)],
        {
          concurrency: 2,
        },
      );
      expect(yield* fs.realPath(a.workspace.worktreePath)).toBe(
        yield* fs.realPath(b.workspace.worktreePath),
      );
      expect([a.created, b.created].toSorted()).toEqual([false, true]);
    }).pipe(Effect.provide(testLayer), Effect.scoped),
  );

  it.live("a checkout switched to another branch is not reused", () =>
    Effect.gen(function* () {
      const { repo, git, provisioner } = yield* fixture;
      const input = { projectRoot: repo, sourceCwd: repo, commandId: "command:switched" };
      const first = yield* provisioner.provision(input);
      // Someone moves the worker's checkout onto another branch; the folder
      // name still matches, but it no longer holds the worker's branch.
      yield* git(first.workspace.worktreePath, ["switch", "-c", "elsewhere"]);
      const retry = yield* Effect.exit(provisioner.provision(input));
      // Refused with an explanation rather than starting a worker on "elsewhere".
      expect(Exit.isFailure(retry)).toBe(true);
      expect(String(Exit.isFailure(retry) ? retry.cause : "")).toContain("has no checkout");
      const branch = yield* git(first.workspace.worktreePath, ["branch", "--show-current"]);
      expect(branch.stdout.trim()).toBe("elsewhere");
    }).pipe(Effect.provide(testLayer), Effect.scoped),
  );

  it.live("refuses a coordinator checkout from another repository", () =>
    Effect.gen(function* () {
      const { fs, repo, git, provisioner } = yield* fixture;
      const other = yield* fs.makeTempDirectoryScoped({ prefix: "worker-other-" });
      yield* git(other, ["init", "-b", "main"]);
      yield* git(other, [
        "-c",
        "user.email=o@example.test",
        "-c",
        "user.name=O",
        "commit",
        "--allow-empty",
        "-m",
        "x",
      ]);
      const exit = yield* Effect.exit(
        provisioner.provision({ projectRoot: repo, sourceCwd: other, commandId: "command:other" }),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      expect(String(Exit.isFailure(exit) ? exit.cause : "")).toContain(
        "not a checkout of the project's repository",
      );
    }).pipe(Effect.provide(testLayer), Effect.scoped),
  );

  it.live("release removes only an untouched fresh worktree", () =>
    Effect.gen(function* () {
      const { fs, repo, git, provisioner } = yield* fixture;
      const fresh = yield* provisioner.provision({
        projectRoot: repo,
        sourceCwd: repo,
        commandId: "command:refused",
      });
      expect(yield* provisioner.release({ projectRoot: repo, workspace: fresh.workspace })).toBe(
        true,
      );
      expect(yield* fs.exists(fresh.workspace.worktreePath)).toBe(false);
      const branches = yield* git(repo, ["branch", "--list", fresh.workspace.branch]);
      expect(branches.stdout.trim()).toBe("");

      // A worktree with any local file is left alone.
      const touched = yield* provisioner.provision({
        projectRoot: repo,
        sourceCwd: repo,
        commandId: "command:touched",
      });
      yield* fs.writeFileString(`${touched.workspace.worktreePath}/notes.txt`, "keep me\n");
      expect(yield* provisioner.release({ projectRoot: repo, workspace: touched.workspace })).toBe(
        false,
      );
      expect(yield* fs.readFileString(`${touched.workspace.worktreePath}/notes.txt`)).toBe(
        "keep me\n",
      );
    }).pipe(Effect.provide(testLayer), Effect.scoped),
  );
});

describe("parseWorktreeList", () => {
  it("skips the main checkout and prunable records", () => {
    const stdout = [
      "worktree /repo\0HEAD aaa\0branch refs/heads/main\0",
      "worktree /wt/amu-worker-1\0HEAD bbb\0branch refs/heads/amu-worker/1\0",
      "worktree /wt/gone\0HEAD ccc\0branch refs/heads/amu-worker/2\0prunable gitdir file points to non-existent location\0",
      "",
    ].join("\0");
    const records = WorkerWorkspace.parseWorktreeList(stdout);
    expect(records.map((record) => [record.path, record.branch, record.main])).toEqual([
      ["/repo", "refs/heads/main", true],
      ["/wt/amu-worker-1", "refs/heads/amu-worker/1", false],
    ]);
  });
});
