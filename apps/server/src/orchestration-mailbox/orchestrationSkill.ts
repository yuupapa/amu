// Portions adapted from Orca (https://github.com/stablyai/orca),
// skill-guides/orchestration.md.
// Copyright (c) 2026 Lovecast Inc. MIT License; see ./ORCA-LICENSE.

import * as NodeOS from "node:os";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { OrchestrationSkillInstallError } from "@t3tools/contracts";

export const ORCHESTRATION_SKILL_NAME = "amu-orchestration";

/** Written into every file we own, so a later install never overwrites someone else's skill. */
const OWNERSHIP_MARKER = "<!-- amu-orchestration-skill: installed by Amu -->";

const LICENSE_MARKER =
  "Installed by Amu with the amu-orchestration skill. Orca's licence follows unchanged.";

const ORCA_LICENSE_TEXT = `${LICENSE_MARKER}

MIT License

Copyright (c) 2026 Lovecast Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;

export const ORCHESTRATION_SKILL_MARKDOWN = `---
name: ${ORCHESTRATION_SKILL_NAME}
description: >-
  Run work in separate Amu worker agents and get their results back. Use when
  the user asks to split, parallelize or fan out code changes across agents or
  worktrees, asks for a different agent (such as Codex from Claude) to do or
  review something and report back, or asks for workers, a coordinator, or
  ask/reply between agents. Also use when you are a dispatched worker (your
  prompt starts with an Amu worker brief naming your coordinator). Searches,
  reads and research in your own workspace stay with your own subagents.
---
${OWNERSHIP_MARKER}

# Amu orchestration

Amu runs workers as their own threads. Each worker gets its own git worktree
by default, so it cannot touch your checkout or another worker's. You talk to
workers through Amu's mailbox, and Amu wakes you when something arrives.
All tools below are on Amu's \`t3-code\` MCP server. Without MCP (for
example a CLI in an Amu terminal), the same calls are \`t3 orch start\`,
\`send\`, \`ask\`, \`reply\`, \`check\` and \`done\`; run \`t3 orch help\`.

If your prompt starts with an Amu worker brief, you are a worker: follow the
brief. Ask your coordinator with \`agent_ask\`, send notes with \`agent_send\`,
and finish with exactly one \`worker_done\`, then stop.

## Coordinator recipe

1. Write one self-contained task per worker: the target, the change, the
   constraints, what the worker may edit, and the evidence that proves it is
   done. The worker sees only that text and Amu's brief.
2. Start each one with \`worker_start\` (\`task\`, \`category\`, optional \`title\`,
   \`role\`, \`target\`, \`workspace\`, \`clientRequestId\`).
   - \`category\` is the kind of work in the user's language (動画編集,
     コードレビュー, 調査). Amu's routing notebook picks the CLI by it. Until
     the user trusts a rule, the call waits for the user to approve or change
     the pick in Amu; a declined worker is not started again unless asked.
   - \`workspace: "new"\` (default) makes a worktree on a branch named
     \`amu-worker/...\` from your committed HEAD. Commit first if the worker
     needs your latest changes.
   - \`workspace: "current"\` shares your checkout; use it only for read-only
     work such as review or research.
   - Leave out \`target\` to let the routing notebook (or, with it off,
     Settings → Orchestration) choose. Pass \`target\` only when the user named
     an agent or model; it is still only a proposal the user confirms.
   - Start independent workers together, up to the limit in settings
     (4 by default). Start the rest as those finish.
3. **End your turn.** "Tell me when it's done" still means end your turn. Amu
   wakes you when a worker reports, asks, or sends a note.

\`startHold\` in a result means the task is accepted and waits for memory or a
free slot on this machine. It starts by itself; do not start it again.

Never poll, loop on \`task_status\`, or sleep while waiting. Amu wakes you.
Never make worktrees yourself; \`worker_start\` makes them.

## When Amu wakes you

- A note about new mail means: call \`mailbox_check\` once, then act on each
  message. If it returns \`hasMore\`, call it again.
- A question: answer it with \`agent_reply\` (\`messageId\` of the question,
  \`text\`) when the
  answer follows from the task or the user's instructions. Otherwise ask the
  user first, then reply.
- To steer a worker, use \`agent_send\` with \`to\` set to its thread. A busy
  worker reads it after its current turn; a finished one is woken with it as a
  follow-up task.
- A worker's \`worker_done\` settles its task. Never mark a reported failure
  as succeeded.
- Use \`task_status\` to look at a task when you need detail, and
  \`task_cancel\` only when the user asks to stop it.
- When every worker has settled, report to the user per task: outcome,
  evidence, open blockers, and the worker branch to merge or drop.

## Worker recipe

- Work only in the folder named in your brief.
- Blocked on a decision only the coordinator can make? Call \`agent_ask\`
  with your \`question\`.
  It waits up to \`waitSeconds\` (default 600) for the answer. If it returns
  \`waiting\`, end your turn; Amu wakes you with the answer.
- For progress worth knowing, call \`agent_send\` (leave \`to\` out).
- When the task is finished, or you cannot finish it, call \`worker_done\`
  once with \`outcome\` (\`succeeded\` or \`failed\`), a three-sentence
  \`summary\`, and any \`filesModified\`, \`commits\`, or \`reportPath\`. A task
  you finished with bad findings is still \`succeeded\`. Then stop.

## Task spec

Make each spec self-contained. Say what the deliverable is. A failing command
the worker ran is a result to report, not a failed task, unless it kept the
worker from finishing. Send fixes to the worker that made the change.

## Safety

Silence or a timeout alone does not prove a worker stopped. Report what you
know and ask the user before retrying or cancelling.

---

Adapted from Orca's orchestration guide (https://github.com/stablyai/orca),
Copyright (c) 2026 Lovecast Inc., MIT License. See LICENSE-ORCA.txt beside
this file.
`;

/** The skill folders Claude Code and the other agents read. */
export const orchestrationSkillDirectories = Effect.fn("orchestrationSkillDirectories")(function* (
  home: string = NodeOS.homedir(),
) {
  const path = yield* Path.Path;
  return [
    path.join(home, ".agents", "skills", ORCHESTRATION_SKILL_NAME),
    path.join(home, ".claude", "skills", ORCHESTRATION_SKILL_NAME),
  ];
});

/**
 * Writes SKILL.md and the licence into each skill folder. A folder that
 * already holds a SKILL.md Amu did not write is left alone and reported, so a
 * user's own skill of the same name is never overwritten.
 */
export const installOrchestrationSkill = Effect.fn("installOrchestrationSkill")(function* (
  directoriesOverride?: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directories = directoriesOverride ?? (yield* orchestrationSkillDirectories());
  const installed: Array<string> = [];
  for (const directory of directories) {
    const fail = (reason: string) =>
      new OrchestrationSkillInstallError({ path: directory, reason });
    const skillPath = path.join(directory, "SKILL.md");
    const licensePath = path.join(directory, "LICENSE-ORCA.txt");
    const readIfPresent = (file: string) =>
      fs.readFileString(file).pipe(
        Effect.map((text): string | null => text),
        Effect.catchTag("PlatformError", (error) =>
          error.reason._tag === "NotFound"
            ? Effect.succeed(null)
            : Effect.fail(fail(error.message)),
        ),
      );
    // Both files are checked before either is written, so a folder holding
    // anyone else's file is left exactly as it was.
    const existingSkill = yield* readIfPresent(skillPath);
    if (existingSkill !== null && !existingSkill.includes(OWNERSHIP_MARKER)) {
      return yield* fail(
        "a SKILL.md that Amu did not write is already there; it was left unchanged",
      );
    }
    const existingLicense = yield* readIfPresent(licensePath);
    if (existingLicense !== null && !existingLicense.startsWith(LICENSE_MARKER)) {
      return yield* fail(
        "a LICENSE-ORCA.txt that Amu did not write is already there; it was left unchanged",
      );
    }
    yield* fs
      .makeDirectory(directory, { recursive: true })
      .pipe(Effect.mapError((error) => fail(error.message)));
    yield* fs
      .writeFileString(skillPath, ORCHESTRATION_SKILL_MARKDOWN)
      .pipe(Effect.mapError((error) => fail(error.message)));
    yield* fs
      .writeFileString(licensePath, ORCA_LICENSE_TEXT)
      .pipe(Effect.mapError((error) => fail(error.message)));
    installed.push(skillPath);
  }
  return { paths: installed };
});
