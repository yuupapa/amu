import { it, expect } from "@effect/vitest";
import { videoPaths } from "./videos.ts";
it("extracts local videos, decodes escaped paths, ignores external resources and code", () => {
  expect(
    videoPaths(
      "![試写](/tmp/My%20Video.MP4) [次](<素材/動画 (1).mov>) [short](./a.webm) [最終](file:///tmp/last.m4v) [外](https://example.org/a.mp4) [危険](//server/b.mp4) [画像](x.jpg)\n```\n[x](x.mp4)\n```",
    ),
  ).toEqual(["/tmp/My Video.MP4", "素材/動画 (1).mov", "./a.webm", "/tmp/last.m4v"]);
});
