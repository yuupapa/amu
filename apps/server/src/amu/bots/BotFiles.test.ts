import { vi } from "vite-plus/test";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Inject a failure into the native rename used by BotFiles.
import * as NodeFSP from "node:fs/promises";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as BotFiles from "./BotFiles.ts";

vi.mock("node:fs/promises", { spy: true });

const setup = Effect.gen(function* () {
  const files = yield* BotFiles.BotFiles;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "amu-bots-" });
  const input = { name: "../調査 担当", id: "12345678-1", soul: "資料を調べます。", stateDir };
  return { files, fs, path, input };
});

it.layer(BotFiles.layer.pipe(Layer.provideMerge(NodeServices.layer)))("BotFiles", (it) => {
  it.effect.each(["failure", "changed", "append", "during rollback"] as const)(
    "recovers a two-file edit on %s",
    (scenario) =>
      Effect.gen(function* () {
        const { files, path, input } = yield* setup;
        const root = yield* files.prepare(input);
        const { revision } = yield* files.read(root);
        const original = yield* Effect.promise(
          async () => (await vi.importActual<typeof NodeFSP>("node:fs/promises")).rename,
        );
        const soul = path.join(root, "SOUL.md");
        const memory = path.join(root, "MEMORY.md");
        vi.mocked(NodeFSP.rename).mockImplementation(async (from, to) => {
          if (to === memory) {
            if (scenario === "changed") await NodeFSP.writeFile(soul, "other writer");
            throw new Error("replace failed");
          }
          await original(from, to);
          if (from === soul && scenario === "during rollback")
            await NodeFSP.writeFile(soul, "other writer");
          if (to === soul && scenario === "append") await NodeFSP.appendFile(memory, "new entry");
        });
        const error = yield* Effect.flip(
          files.write(root, { revision, soul: "edited", memory: "mine" }),
        ).pipe(Effect.ensuring(Effect.sync(() => vi.mocked(NodeFSP.rename).mockReset())));
        const concurrent = scenario === "changed" || scenario === "during rollback";
        expect(error.reason).toBe(
          concurrent ? "rollback" : scenario === "append" ? "conflict" : "files",
        );
        const profile = yield* files.read(root);
        expect(profile.soul).toBe(concurrent ? "other writer" : input.soul);
        expect(profile.memory).toBe(scenario === "append" ? "new entry" : "");
      }),
  );

  it.effect("creates separate, contained folders and instructions even for identical names", () =>
    Effect.gen(function* () {
      const { files, fs, path, input } = yield* setup;
      const root = yield* files.prepare(input);
      const other = yield* files.prepare({ ...input, id: "87654321-2" });
      expect(other).not.toBe(root);
      expect(path.dirname(root)).toBe(path.join(input.stateDir, "bots"));
      expect(path.basename(root)).not.toMatch(/\s/);
      expect((yield* fs.readFileString(path.join(root, "CLAUDE.md"))).trim()).toBe("@AGENTS.md");
      const instructions = yield* fs.readFileString(path.join(root, "AGENTS.md"));
      expect(instructions).not.toContain("読み直す必要はありません");
      for (const term of ["SOUL.md", "MEMORY.md", "bot_list", "bot_ask", "日付", "課金"]) {
        expect(instructions).toContain(term);
      }
      expect((yield* files.read(root)).soul).toBe(input.soul);
      if (symlinksSupported) {
        expect(yield* fs.readLink(path.join(root, ".claude", "skills"))).toBe(
          path.join("..", ".agents", "skills"),
        );
        expect((yield* files.read(root)).claudeSkillsWarning).toBeNull();
      }
    }),
  );

  it.effect("bounds Bot context without splitting characters or truncating the saved files", () =>
    Effect.gen(function* () {
      const { files, fs, path, input } = yield* setup;
      const soul = "名前はタロウ。" + "🍏".repeat(100_000);
      const memory = "長い記憶".repeat(100_000) + "最後の記憶";
      const root = yield* files.prepare({ ...input, soul });
      yield* fs.writeFileString(path.join(root, "MEMORY.md"), memory);
      const text = yield* files.context(root);
      expect(Buffer.byteLength(text)).toBeLessThan(24_000);
      expect(text).toContain("名前はタロウ");
      expect(text).toContain("最後の記憶");
      expect(text).toContain("省略");
      expect(text).not.toContain("�");
      expect((yield* files.read(root)).memory).toBe(memory);
    }),
  );

  it.effect("keeps the readable half and distinguishes a missing file from permissions", () =>
    Effect.gen(function* () {
      const { files, fs, path, input } = yield* setup;
      const root = yield* files.prepare(input);
      const memory = path.join(root, "MEMORY.md");
      yield* fs.rename(memory, path.join(root, "old-memory.md"));
      const text = yield* files.context(root);
      expect(text).toContain(input.soul);
      expect(text).toContain("MEMORY.md が見つかりません");
      const error = yield* Effect.flip(files.read(root));
      expect(error.message).toContain("MEMORY.md が見つかりません");
      expect(error.message).not.toContain("権限");
      yield* fs.writeFileString(memory, "伝える記憶");
      yield* fs.rename(path.join(root, "SOUL.md"), path.join(root, "old-soul.md"));
      yield* fs.makeDirectory(path.join(root, "SOUL.md"));
      expect(yield* files.context(root)).toContain("伝える記憶");
      expect(yield* files.context(root)).toContain("SOUL.md");
    }),
  );

  it.effect("adopts all existing files byte-for-byte and reports a blocked Claude link", () =>
    Effect.gen(function* () {
      const { files, fs, path, input } = yield* setup;
      const workspaceRoot = input.stateDir;
      const names = ["SOUL.md", "MEMORY.md", "AGENTS.md", "CLAUDE.md", ".claude/skills"];
      yield* fs.makeDirectory(path.join(workspaceRoot, ".claude"));
      for (const name of names) {
        yield* fs.writeFileString(path.join(workspaceRoot, name), name + "\r\n  ");
      }
      const root = yield* files.prepare({ ...input, workspaceRoot });
      for (const name of names) {
        expect(yield* fs.readFileString(path.join(root, name))).toBe(name + "\r\n  ");
      }
      const skill = path.join(root, ".agents", "skills", "find");
      yield* fs.makeDirectory(skill);
      yield* fs.writeFileString(
        path.join(skill, "SKILL.md"),
        "---\nname: search\ndescription: 資料を探す\n---\n",
      );
      const profile = yield* files.read(root);
      expect(profile.claudeSkillsWarning).toBeTruthy();
      expect(profile.skills).toEqual([{ name: "search", description: "資料を探す" }]);
      expect(profile.soul).toBe("SOUL.md\r\n  ");
    }),
  );

  it.effect("refuses stale revisions after an external memory edit, even for a soul edit", () =>
    Effect.gen(function* () {
      const { files, fs, path, input } = yield* setup;
      const root = yield* files.prepare(input);
      const { revision } = yield* files.read(root);
      yield* fs.writeFileString(path.join(root, "MEMORY.md"), "new");
      const error = yield* Effect.flip(files.write(root, { revision, soul: "stale" }));
      expect(error.reason).toBe("conflict");
      const current = yield* files.read(root);
      expect(current).toMatchObject({ memory: "new", soul: input.soul });
      const saved = yield* files.write(root, { revision: current.revision, soul: "fresh" });
      expect(saved).toMatchObject({ memory: "new", soul: "fresh" });
      expect(saved.revision).not.toBe(current.revision);
    }),
  );

  it.effect("allows only one of two simultaneous writes to the same revision", () =>
    Effect.gen(function* () {
      const { files, input } = yield* setup;
      const root = yield* files.prepare(input);
      const { revision } = yield* files.read(root);
      const results = yield* Effect.forEach(
        ["A", "B"],
        (memory) => Effect.result(files.write(root, { revision, memory })),
        { concurrency: 2 },
      );
      expect(results.map((result) => result._tag).sort()).toEqual(["Failure", "Success"]);
    }),
  );

  it.effect("does not create a missing user-selected folder", () =>
    Effect.gen(function* () {
      const { files, fs, path, input } = yield* setup;
      const workspaceRoot = path.join(input.stateDir, "unmounted");
      const error = yield* Effect.flip(files.prepare({ ...input, workspaceRoot }));
      expect(error.reason).toBe("missing");
      expect(yield* files.status(workspaceRoot)).toBe("missing");
      expect(yield* fs.exists(workspaceRoot)).toBe(false);
    }),
  );

  it.effect.skipIf(!symlinksSupported)("refuses profile reads and writes through symlinks", () =>
    Effect.gen(function* () {
      const { files, fs, path, input } = yield* setup;
      const root = yield* files.prepare(input);
      const { revision } = yield* files.read(root);
      const outside = path.join(input.stateDir, "outside.md");
      const soul = path.join(root, "SOUL.md");
      yield* fs.rename(soul, outside);
      yield* fs.symlink(outside, soul);
      const error = yield* Effect.flip(files.read(root));
      expect(error.reason).toBe("unsafe");
      expect(error.message).toContain("SOUL.md");
      const text = yield* files.context(root);
      expect(text).toContain("SOUL.md");
      expect(text).not.toContain(input.soul);
      expect((yield* Effect.flip(files.write(root, { revision, soul: "bad" }))).reason).toBe(
        "unsafe",
      );
      expect(yield* fs.readFileString(outside)).toBe(input.soul);
    }),
  );

  it.effect.skipIf(!symlinksSupported)("never creates skills through a linked .agents folder", () =>
    Effect.gen(function* () {
      const { files, fs, path, input } = yield* setup;
      const workspaceRoot = path.join(input.stateDir, "workspace");
      yield* fs.makeDirectory(workspaceRoot);
      yield* fs.symlink(input.stateDir, path.join(workspaceRoot, ".agents"));
      expect((yield* Effect.flip(files.prepare({ ...input, workspaceRoot }))).reason).toBe(
        "unsafe",
      );
      expect(yield* fs.exists(path.join(input.stateDir, "skills"))).toBe(false);
    }),
  );

  it.effect("leaves a user's later edits in place on registration failure", () =>
    Effect.gen(function* () {
      const { files, fs, path, input } = yield* setup;
      const { root, rollback } = yield* files.begin({ ...input, workspaceRoot: input.stateDir });
      const edited = path.join(root, "MEMORY.md");
      yield* fs.writeFileString(edited, "登録中に書いた文");
      yield* rollback;
      expect(yield* fs.readFileString(edited)).toBe("登録中に書いた文");
      expect(yield* fs.readDirectory(root)).toEqual(["MEMORY.md"]);
    }),
  );
  for (const name of [
    "SOUL.md",
    "MEMORY.md",
    "AGENTS.md",
    "CLAUDE.md",
    ".agents",
    ".agents/skills",
    ".claude",
    ".claude/skills",
  ]) {
    it.effect.skipIf(!symlinksSupported)(
      "preflights " + name + " without leaving partial files",
      () =>
        Effect.gen(function* () {
          const { files, fs, path, input } = yield* setup;
          const workspaceRoot = path.join(input.stateDir, "workspace");
          const dest = path.join(workspaceRoot, name);
          yield* fs.makeDirectory(path.dirname(dest), { recursive: true });
          const outside = path.join(input.stateDir, "outside");
          if (name.endsWith(".md")) yield* fs.writeFileString(outside, "untouched");
          else yield* fs.makeDirectory(outside);
          yield* fs.symlink(outside, dest);
          const before = yield* fs.readDirectory(workspaceRoot, { recursive: true });
          const error = yield* Effect.flip(files.prepare({ ...input, workspaceRoot }));
          expect(error.message).toContain(name);
          expect(yield* fs.readDirectory(workspaceRoot, { recursive: true })).toEqual(before);
          if (name.endsWith(".md")) expect(yield* fs.readFileString(outside)).toBe("untouched");
          else expect(yield* fs.readDirectory(outside)).toEqual([]);
        }),
    );
  }
});
