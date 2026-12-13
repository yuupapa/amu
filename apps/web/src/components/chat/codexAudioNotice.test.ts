import { it, expect } from "vite-plus/test";
import { codexAudioNotice } from "./codexAudioNotice";
const file = { name: "声.WAV", mimeType: "audio/wav", sizeBytes: 25 * 1024 * 1024 };
const target = { model: "voice", supported: true };
it("warns only above the cumulative native audio limit", () => {
  expect(codexAudioNotice([file, file], [target])).toBeNull();
  expect(codexAudioNotice([file, file, { ...file, sizeBytes: 1 }], [target])).toContain("50 MiB");
});
it("names the affected model and ignores video and non-Codex turns", () => {
  const targets = [target, { model: "silent", supported: false }];
  expect(codexAudioNotice([file], targets)).toContain("silent");
  expect(
    codexAudioNotice([{ ...file, name: "movie.webm", mimeType: "video/webm" }], targets),
  ).toBeNull();
  expect(codexAudioNotice([file], [])).toBeNull();
  expect(codexAudioNotice([{ ...file, name: "声.flac" }], [target])).toContain("WAV");
});
