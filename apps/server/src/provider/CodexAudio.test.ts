import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { isCodexAudio } from "./CodexAudio.ts";

it.effect("checks audio headers, skips MP3 tags and excludes video or mislabeled files", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const check = Effect.fn(function* (extension: string, bytes: Buffer) {
      const path = yield* fs.makeTempFileScoped();
      yield* fs.writeFile(path, bytes);
      const file = yield* fs.open(path);
      return yield* isCodexAudio(file, extension, bytes.length);
    });
    const wav = Buffer.alloc(50);
    wav.write("RIFF");
    wav.writeUInt32LE(42, 4);
    wav.write("WAVE", 8);
    assert.isTrue(yield* check(".wav", wav));
    assert.isFalse(yield* check(".mp3", wav));
    const mp3 = Buffer.alloc(3510);
    mp3.write("ID3");
    mp3[8] = 23;
    mp3[9] = 56;
    mp3.set([255, 251, 144, 0], 3010);
    assert.isTrue(yield* check(".mp3", mp3));
    const mp4 = Buffer.alloc(5044);
    mp4.writeUInt32BE(5000);
    mp4.write("ftyp", 4);
    mp4.writeUInt32BE(44, 5000);
    mp4.write("moov", 5004);
    mp4.writeUInt32BE(36, 5008);
    mp4.write("trak", 5012);
    mp4.writeUInt32BE(28, 5016);
    mp4.write("mdia", 5020);
    mp4.writeUInt32BE(20, 5024);
    mp4.write("hdlr", 5028);
    mp4.write("soun", 5040);
    assert.isTrue(yield* check(".m4a", mp4));
    mp4.write("vide", 5040);
    assert.isFalse(yield* check(".m4a", mp4));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
