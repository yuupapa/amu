import { describe, expect, it } from "@effect/vitest";

import {
  expectedAntigravityArchiveUrl,
  isNewerAntigravityVersion,
  resolveAntigravityReleaseAsset,
} from "./antigravityRelease.ts";

const platforms: ReadonlyArray<[NodeJS.Platform, string]> = [
  ["darwin", "arm64"],
  ["darwin", "x64"],
  ["linux", "x64"],
  ["linux", "arm64"],
  ["win32", "x64"],
  ["win32", "arm64"],
];

describe("expectedAntigravityArchiveUrl", () => {
  it("matches Google's archive names for every pinned release", () => {
    for (const [platform, arch] of platforms) {
      const pinned = resolveAntigravityReleaseAsset(platform, arch);
      expect(pinned).not.toBeNull();
      expect(expectedAntigravityArchiveUrl(platform, arch, pinned!.version)).toBe(pinned!.url);
    }
  });

  it("puts the version into the only accepted URL", () => {
    expect(expectedAntigravityArchiveUrl("darwin", "arm64", "1.6.2")).toBe(
      "https://dl.google.com/agy-extensions/releases/macos/agy-acp-server-1.6.2-darwin-arm64.zip",
    );
  });

  it("refuses versions that could change the path, and unsupported platforms", () => {
    expect(expectedAntigravityArchiveUrl("darwin", "arm64", "1.6.0/../../other")).toBeNull();
    expect(expectedAntigravityArchiveUrl("darwin", "arm64", "1.6.0-beta")).toBeNull();
    expect(expectedAntigravityArchiveUrl("freebsd", "x64", "1.6.0")).toBeNull();
    expect(expectedAntigravityArchiveUrl("darwin", "ia32", "1.6.0")).toBeNull();
  });
});

describe("isNewerAntigravityVersion", () => {
  it("compares dotted versions", () => {
    expect(isNewerAntigravityVersion("1.5.1", "1.5.0")).toBe(true);
    expect(isNewerAntigravityVersion("1.5.0", "1.5.0")).toBe(false);
    expect(isNewerAntigravityVersion("1.4.9", "1.5.0")).toBe(false);
    expect(isNewerAntigravityVersion("2.0", "1.5.0")).toBe(true);
    expect(isNewerAntigravityVersion("latest", "1.5.0")).toBe(false);
  });
});
