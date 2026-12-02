import type { OrchestrationV2WorkerWorkspace } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";

import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";

import { workerBranchName } from "./workerBranch.ts";

export { WORKER_BRANCH_PREFIX, workerBranchName } from "./workerBranch.ts";

export interface ProvisionWorkerWorkspaceInput {
  /** The project's main checkout; worktrees hang off its repository. */
  readonly projectRoot: string;
  /** The coordinator's checkout, whose committed HEAD the worker starts from. */
  readonly sourceCwd: string;
  readonly commandId: string;
}

export interface ProvisionedWorkerWorkspace {
  readonly workspace: OrchestrationV2WorkerWorkspace;
  /** False when a retry found the worktree an earlier attempt made. */
  readonly created: boolean;
}

interface WorktreeRecord {
  readonly path: string;
  readonly branch: string | null;
  readonly head: string | null;
  readonly main: boolean;
}

/**
 * Creates (or, on retry, finds) the worker's worktree before its thread
 * exists. A start the orchestrator then refuses hands the fresh worktree back
 * to `releaseWorkerWorkspace`, so refusals do not pile up checkouts.
 */
export const provisionWorkerWorkspace = Effect.fn("WorkerWorkspace.provision")(function* (
  input: ProvisionWorkerWorkspaceInput,
) {
  const git = yield* GitWorkflow.GitWorkflowService;
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const branch = workerBranchName(input.commandId);

  const source = yield* git.localStatus({ cwd: input.sourceCwd });
  if (!source.isRepo) {
    return yield* new WorkerWorkspaceError({
      message: `${input.sourceCwd} is not a git repository, so a worker cannot get its own worktree. Use workspace="current" for read-only work.`,
    });
  }
  // The coordinator may sit in a linked worktree; it must still be this
  // project's repository, or the worker would start from someone else's HEAD.
  const [sourceRepository, projectRepository] = yield* Effect.all([
    commonGitDir(driver, input.sourceCwd),
    commonGitDir(driver, input.projectRoot),
  ]);
  if (sourceRepository !== projectRepository) {
    return yield* new WorkerWorkspaceError({
      message: `${input.sourceCwd} is not a checkout of the project's repository, so a worker cannot branch from it.`,
    });
  }
  const baseCommit = (yield* driver.resolveCommit({ cwd: input.sourceCwd, revision: "HEAD" }))
    .commitSha;

  const existing = yield* findLinkedWorktree(driver, input.projectRoot, branch);
  if (existing !== null) {
    return {
      workspace: {
        worktreePath: existing.path,
        branch,
        baseCommit,
        sourceHadUncommittedChanges: source.hasWorkingTreeChanges,
      },
      created: false,
    } satisfies ProvisionedWorkerWorkspace;
  }
  // The branch can outlive its checkout (a user removed the folder); check it
  // out again rather than failing on "branch already exists".
  const branchExists = (yield* git.listLocalBranchNames(input.projectRoot)).includes(branch);
  const created = yield* git
    .createWorktree(
      branchExists
        ? { cwd: input.projectRoot, refName: branch, path: null }
        : { cwd: input.projectRoot, refName: baseCommit, newRefName: branch, path: null },
    )
    .pipe(
      Effect.mapError((error) =>
        branchExists
          ? new WorkerWorkspaceError({
              message: `The worker's branch ${branch} has no checkout, and its worktree folder could not be recreated (${error.message}). Its folder may now hold another branch; check it before retrying with a new clientRequestId.`,
            })
          : error,
      ),
    );
  return {
    workspace: {
      worktreePath: created.worktree.path,
      branch,
      baseCommit,
      sourceHadUncommittedChanges: source.hasWorkingTreeChanges,
    },
    created: true,
  } satisfies ProvisionedWorkerWorkspace;
});

/**
 * Undoes a fresh provision whose start was refused. Only removes a linked
 * worktree still on the worker's branch with no commits and no local files;
 * anything else is left for the user. Never forces.
 */
export const releaseWorkerWorkspace = Effect.fn("WorkerWorkspace.release")(function* (input: {
  readonly projectRoot: string;
  readonly workspace: OrchestrationV2WorkerWorkspace;
}) {
  const git = yield* GitWorkflow.GitWorkflowService;
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const fs = yield* FileSystem.FileSystem;
  const record = yield* findLinkedWorktree(driver, input.projectRoot, input.workspace.branch);
  if (record === null) return false;
  // Git reports canonical paths (/private/var on macOS); compare those.
  const [recordPath, recordedPath] = yield* Effect.all([
    fs.realPath(record.path),
    fs.realPath(input.workspace.worktreePath),
  ]);
  if (recordPath !== recordedPath) return false;
  if (input.workspace.baseCommit === null || record.head !== input.workspace.baseCommit) {
    return false;
  }
  const status = yield* driver.execute({
    operation: "WorkerWorkspace.releaseStatus",
    cwd: record.path,
    args: ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored"],
    maxOutputBytes: 4096,
  });
  if (status.stdout !== "" || status.stdoutTruncated) return false;
  yield* git.removeWorktree({ cwd: input.projectRoot, path: record.path });
  yield* driver.deleteLocalBranch({ cwd: input.projectRoot, refName: input.workspace.branch });
  return true;
});

const commonGitDir = (driver: GitVcsDriver.GitVcsDriver["Service"], cwd: string) =>
  driver
    .execute({
      operation: "WorkerWorkspace.commonGitDir",
      cwd,
      args: ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    })
    .pipe(Effect.map((result) => result.stdout.trim()));

/** The live linked worktree checked out on exactly `branch`, if any. */
const findLinkedWorktree = (
  driver: GitVcsDriver.GitVcsDriver["Service"],
  projectRoot: string,
  branch: string,
) =>
  driver
    .execute({
      operation: "WorkerWorkspace.listWorktrees",
      cwd: projectRoot,
      args: ["worktree", "list", "--porcelain", "-z"],
    })
    .pipe(
      Effect.map((result) => {
        const records = parseWorktreeList(result.stdout);
        return (
          records.find((record) => !record.main && record.branch === `refs/heads/${branch}`) ?? null
        );
      }),
    );

/** `git worktree list --porcelain -z`: records end with an empty field; the first is the main checkout. */
export function parseWorktreeList(stdout: string): ReadonlyArray<WorktreeRecord> {
  const records: WorktreeRecord[] = [];
  for (const raw of stdout.split("\0\0")) {
    const fields = raw.split("\0").filter((field) => field !== "");
    const worktree = fields.find((field) => field.startsWith("worktree "));
    if (worktree === undefined) continue;
    const main = records.length === 0;
    if (fields.some((field) => field.startsWith("prunable") || field === "bare")) {
      records.push({ path: "", branch: null, head: null, main });
      continue;
    }
    records.push({
      path: worktree.slice("worktree ".length),
      branch: fields.find((field) => field.startsWith("branch "))?.slice("branch ".length) ?? null,
      head: fields.find((field) => field.startsWith("HEAD "))?.slice("HEAD ".length) ?? null,
      main,
    });
  }
  return records.filter((record) => record.path !== "" || record.main);
}

export class WorkerWorkspaceError extends Data.TaggedError("WorkerWorkspaceError")<{
  readonly message: string;
}> {}

/**
 * Worktree provisioning for worker_start, as a service so the MCP layer can
 * read it optionally: environments without git services (and unit tests that
 * do not exercise workers) simply cannot start workers in a new worktree.
 */
export class WorkerWorkspaceProvisioner extends Context.Service<
  WorkerWorkspaceProvisioner,
  {
    readonly provision: (
      input: ProvisionWorkerWorkspaceInput,
    ) => Effect.Effect<ProvisionedWorkerWorkspace, WorkerWorkspaceError>;
    /** Best effort: true when the fresh worktree and branch were removed. */
    readonly release: (input: {
      readonly projectRoot: string;
      readonly workspace: OrchestrationV2WorkerWorkspace;
    }) => Effect.Effect<boolean>;
  }
>()("t3/orchestration-mailbox/WorkerWorkspace/WorkerWorkspaceProvisioner") {}

export const layer = Layer.effect(
  WorkerWorkspaceProvisioner,
  Effect.gen(function* () {
    const git = yield* GitWorkflow.GitWorkflowService;
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const fs = yield* FileSystem.FileSystem;
    // Provisioning is a few git calls; one at a time keeps two retries of the
    // same request from both deciding to create the same branch.
    const lock = yield* Semaphore.make(1);
    const provide = <A, E>(
      effect: Effect.Effect<
        A,
        E,
        GitWorkflow.GitWorkflowService | GitVcsDriver.GitVcsDriver | FileSystem.FileSystem
      >,
    ) =>
      effect.pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(GitWorkflow.GitWorkflowService, git),
        Effect.provideService(GitVcsDriver.GitVcsDriver, driver),
        lock.withPermit,
      );
    return {
      provision: (input) =>
        provide(provisionWorkerWorkspace(input)).pipe(
          Effect.mapError((error) =>
            error instanceof WorkerWorkspaceError
              ? error
              : new WorkerWorkspaceError({
                  message: `Unable to prepare the worker's worktree: ${error.message}`,
                }),
          ),
        ),
      release: (input) =>
        provide(releaseWorkerWorkspace(input)).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not remove a refused worker's worktree.", {
              worktreePath: input.workspace.worktreePath,
              cause,
            }).pipe(Effect.as(false)),
          ),
        ),
    };
  }),
);
