import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

const ANTIGRAVITY_RELEASE_VERSION = "1.5.0";
const ANTIGRAVITY_REGISTRY_URL =
  "https://raw.githubusercontent.com/agentclientprotocol/registry/main/antigravity-acp/agent.json";
const ANTIGRAVITY_DOWNLOAD_PREFIX = "https://dl.google.com/agy-extensions/releases/";
const REGISTRY_TIMEOUT = "10 seconds";
const REGISTRY_MAX_BYTES = 64 * 1024;

export interface AntigravityReleaseAsset {
  readonly version: string;
  readonly url: string;
  readonly sha256: string;
  /**
   * Sizes are pinned for the release this build ships with. A newer release
   * found in the registry has none: its archive hash is the integrity check.
   */
  readonly archiveBytes: number | null;
  readonly executable: {
    readonly name: string;
    readonly bytes: number | null;
  };
  readonly harness: {
    readonly name: string;
    readonly bytes: number | null;
  };
}

// URLs and hashes come from the official registry. Sizes were read from the
// archives on 2026-11-18.
// https://github.com/agentclientprotocol/registry/blob/main/antigravity-acp/agent.json
const releaseAssets = new Map<string, AntigravityReleaseAsset>([
  [
    "darwin-arm64",
    {
      version: ANTIGRAVITY_RELEASE_VERSION,
      url: "https://dl.google.com/agy-extensions/releases/macos/agy-acp-server-1.5.0-darwin-arm64.zip",
      sha256: "c82ecb4ef476bfc35cbe5b2745cdddef873b99c9f5bd7fd11e5ca1fc1667a3fc",
      archiveBytes: 100_401_185,
      executable: { name: "agy_acp_server.par", bytes: 179_756_208 },
      harness: { name: "localharness_external", bytes: 129_572_384 },
    },
  ],
  [
    "darwin-x64",
    {
      version: ANTIGRAVITY_RELEASE_VERSION,
      url: "https://dl.google.com/agy-extensions/releases/macos/agy-acp-server-1.5.0-darwin-x86_64.zip",
      sha256: "86a94e33b25d4a38ff30526ad844546860aa9ed98698498d9e87d30eb794426e",
      archiveBytes: 106_461_356,
      executable: { name: "agy_acp_server.par", bytes: 184_151_792 },
      harness: { name: "localharness_external", bytes: 134_730_544 },
    },
  ],
  [
    "linux-x64",
    {
      version: ANTIGRAVITY_RELEASE_VERSION,
      url: "https://dl.google.com/agy-extensions/releases/linux/agy-acp-server-1.5.0-linux-x86_64.zip",
      sha256: "36f373e8948edf1727b39c7d62b5722d6a4474bdfd72b04ad3d6def571808c9f",
      archiveBytes: 274_069_093,
      executable: { name: "agy_acp_server.par", bytes: 714_224_576 },
      harness: { name: "localharness_external", bytes: 139_570_072 },
    },
  ],
  [
    "linux-arm64",
    {
      version: ANTIGRAVITY_RELEASE_VERSION,
      url: "https://dl.google.com/agy-extensions/releases/linux/agy-acp-server-1.5.0-linux-arm64.zip",
      sha256: "1e184f439477b54138e94440056b26a78c0a8075a8fd2ffda637ec31267c6459",
      archiveBytes: 264_366_319,
      executable: { name: "agy_acp_server.par", bytes: 721_489_411 },
      harness: { name: "localharness_external", bytes: 132_951_888 },
    },
  ],
  [
    "win32-x64",
    {
      version: ANTIGRAVITY_RELEASE_VERSION,
      url: "https://dl.google.com/agy-extensions/releases/windows/agy-acp-server-1.5.0-windows-x86_64.zip",
      sha256: "6163f6b59b381bae419652dbae167bc8cda0ef29d665c0ba8af3d8c7fddd8867",
      archiveBytes: 105_513_364,
      executable: { name: "agy_acp_server.exe", bytes: 58_314_376 },
      harness: { name: "localharness_external.exe", bytes: 155_782_808 },
    },
  ],
  [
    "win32-arm64",
    {
      version: ANTIGRAVITY_RELEASE_VERSION,
      url: "https://dl.google.com/agy-extensions/releases/windows/agy-acp-server-1.5.0-windows-arm64.zip",
      sha256: "340092b8af6dafc71eb15f4a8ec54b4d1f0bce16d1fa4d163b562c50b905f8f4",
      archiveBytes: 108_145_235,
      executable: { name: "agy_acp_server.exe", bytes: 65_077_040 },
      harness: { name: "localharness_external.exe", bytes: 147_104_920 },
    },
  ],
]);

export function resolveAntigravityReleaseAsset(
  platform: NodeJS.Platform,
  arch: string,
): AntigravityReleaseAsset | null {
  return releaseAssets.get(`${platform}-${arch}`) ?? null;
}

const RegistryEntry = Schema.Struct({
  version: Schema.String,
  distribution: Schema.Struct({
    binary: Schema.Record(
      Schema.String,
      Schema.Struct({ archive: Schema.String, sha256: Schema.String }),
    ),
  }),
});
const decodeRegistryEntry = Schema.decodeUnknownEffect(Schema.fromJsonString(RegistryEntry));

const registryPlatforms: Partial<Record<NodeJS.Platform, string>> = {
  darwin: "darwin",
  linux: "linux",
  win32: "windows",
};
const registryArchitectures: Record<string, string> = { arm64: "aarch64", x64: "x86_64" };
// How Google names its archives, e.g. macos/agy-acp-server-1.5.0-darwin-arm64.zip
const archiveDirectories: Partial<Record<NodeJS.Platform, string>> = {
  darwin: "macos",
  linux: "linux",
  win32: "windows",
};
const archiveArchitectures: Record<string, string> = { arm64: "arm64", x64: "x86_64" };

/**
 * The only archive URL accepted for `version` on this platform. The registry is
 * a public file outside this repository, so a newer entry is trusted only when
 * it points at Google's archive with exactly the expected name.
 */
export function expectedAntigravityArchiveUrl(
  platform: NodeJS.Platform,
  arch: string,
  version: string,
): string | null {
  const directory = archiveDirectories[platform];
  const system = registryPlatforms[platform];
  const architecture = archiveArchitectures[arch];
  if (!directory || !system || !architecture || !versionParts(version)) return null;
  return `${ANTIGRAVITY_DOWNLOAD_PREFIX}${directory}/agy-acp-server-${version}-${system}-${architecture}.zip`;
}

function versionParts(version: string): ReadonlyArray<number> | null {
  return /^\d+(\.\d+){1,3}$/u.test(version) ? version.split(".").map(Number) : null;
}

/** True when `candidate` is a plain dotted version above `current`. */
export function isNewerAntigravityVersion(candidate: string, current: string): boolean {
  const next = versionParts(candidate);
  const base = versionParts(current);
  if (!next || !base) return false;
  for (let index = 0; index < Math.max(next.length, base.length); index += 1) {
    const difference = (next[index] ?? 0) - (base[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}

/**
 * Reads the official registry for a release newer than `pinned`. Google ships
 * agent releases more often than T3 Code, and an old agent can stop working
 * against Google's service. Only Google's archive with the exact expected name
 * for that version is accepted, and the installer checks it against the
 * registry's SHA-256.
 * Any failure returns null, which keeps the pinned release.
 */
export const fetchNewerAntigravityRelease = Effect.fn("fetchNewerAntigravityRelease")(function* (
  platform: NodeJS.Platform,
  arch: string,
  pinned: AntigravityReleaseAsset,
) {
  const http = yield* HttpClient.HttpClient;
  const key = `${registryPlatforms[platform]}-${registryArchitectures[arch]}`;
  return yield* http.execute(HttpClientRequest.get(ANTIGRAVITY_REGISTRY_URL)).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap((response) => response.text),
    Effect.flatMap((text) =>
      text.length <= REGISTRY_MAX_BYTES ? decodeRegistryEntry(text) : Effect.succeed(null),
    ),
    Effect.map((entry): AntigravityReleaseAsset | null => {
      const binary = entry?.distribution.binary[key];
      if (
        !entry ||
        !binary ||
        !isNewerAntigravityVersion(entry.version, pinned.version) ||
        binary.archive !== expectedAntigravityArchiveUrl(platform, arch, entry.version) ||
        !/^[a-f0-9]{64}$/u.test(binary.sha256)
      ) {
        return null;
      }
      return {
        version: entry.version,
        url: binary.archive,
        sha256: binary.sha256,
        archiveBytes: null,
        executable: { name: pinned.executable.name, bytes: null },
        harness: { name: pinned.harness.name, bytes: null },
      };
    }),
    Effect.timeout(REGISTRY_TIMEOUT),
    Effect.orElseSucceed(() => null),
  );
});
