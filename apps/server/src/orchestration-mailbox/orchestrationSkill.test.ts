import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";

import {
  ORCHESTRATION_SKILL_MARKDOWN,
  installOrchestrationSkill,
  orchestrationSkillDirectories,
} from "./orchestrationSkill.ts";

describe("orchestration skill install", () => {
  it.live("writes the skill and licence, and a reinstall overwrites its own copy", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "skill-home-" });
      const directories = yield* orchestrationSkillDirectories(home);
      expect(directories.map((directory) => directory.slice(home.length))).toEqual([
        "/.agents/skills/amu-orchestration",
        "/.claude/skills/amu-orchestration",
      ]);
      const first = yield* installOrchestrationSkill(directories);
      expect(first.paths).toHaveLength(2);
      for (const directory of directories) {
        expect(yield* fs.readFileString(`${directory}/SKILL.md`)).toBe(
          ORCHESTRATION_SKILL_MARKDOWN,
        );
        expect(yield* fs.readFileString(`${directory}/LICENSE-ORCA.txt`)).toContain(
          "Lovecast Inc.",
        );
      }
      const again = yield* installOrchestrationSkill(directories);
      expect(again.paths).toEqual(first.paths);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("leaves a same-named skill it did not write untouched", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "skill-home-" });
      const [agents] = yield* orchestrationSkillDirectories(home);
      yield* fs.makeDirectory(agents!, { recursive: true });
      yield* fs.writeFileString(`${agents}/SKILL.md`, "my own skill\n");
      const exit = yield* Effect.exit(installOrchestrationSkill([agents!]));
      expect(Exit.isFailure(exit)).toBe(true);
      expect(yield* fs.readFileString(`${agents}/SKILL.md`)).toBe("my own skill\n");
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("leaves a licence file it did not write untouched, and writes nothing beside it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "skill-home-" });
      const [agents] = yield* orchestrationSkillDirectories(home);
      yield* fs.makeDirectory(agents!, { recursive: true });
      yield* fs.writeFileString(`${agents}/LICENSE-ORCA.txt`, "mine\n");
      const exit = yield* Effect.exit(installOrchestrationSkill([agents!]));
      expect(Exit.isFailure(exit)).toBe(true);
      expect(yield* fs.readFileString(`${agents}/LICENSE-ORCA.txt`)).toBe("mine\n");
      expect(yield* fs.exists(`${agents}/SKILL.md`)).toBe(false);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});
