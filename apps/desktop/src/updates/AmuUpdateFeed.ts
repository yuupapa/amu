import * as Context from "effect/Context";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

// Amu's own update feed. Amu.app is signed ad hoc, so macOS's built-in
// updater (Squirrel.Mac) cannot install it. Each GitHub release instead
// carries a manifest and the whole signed Amu.app as a zip. The installer
// swaps the installed Amu.app for the new one as a whole, so the bundle's
// signature stays valid (design: AmuUpdateInstaller.ts).
//
// Releases up to 0.0.71 swapped files inside the bundle (schema 1, in
// amu-update-darwin-<arch>.json), which broke the signature. That feed stays
// frozen at 0.0.71 so older Amus never take a partial update again; this
// feed has its own file name, so they never read it.

export const AMU_UPDATE_REPOSITORY = "yuupapa/amu";

export const amuAppManifestName = (arch: string) => `amu-app-darwin-${arch}.json`;

/** GitHub serves the newest non-prerelease release under releases/latest. */
export const defaultAmuUpdateManifestUrl = (arch: string) =>
  `https://github.com/${AMU_UPDATE_REPOSITORY}/releases/latest/download/${amuAppManifestName(arch)}`;

/**
 * Reported once by the first check after the installer put the old version
 * back. The web notice matches this exact text (AmuAppUpdateNotification.logic.ts).
 */
export const AMU_ROLLED_BACK_MESSAGE =
  "The new version of Amu did not start, so Amu went back to this version.";

const Sha256Hex = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));
/** Plain x.y.z only; the installer refuses anything else after Amu has quit. */
const ReleaseVersion = Schema.String.check(Schema.isPattern(/^\d+\.\d+\.\d+$/));

export const AmuUpdateManifest = Schema.Struct({
  schema: Schema.Literal(2),
  version: ReleaseVersion,
  releaseNotes: Schema.optional(Schema.String),
  releasePageUrl: Schema.optional(Schema.String),
  platform: Schema.Literal("darwin"),
  arch: Schema.String,
  /** CFBundleIdentifier of the Amu.app inside the archive. */
  bundleIdentifier: Schema.String,
  /** A zip (ditto --keepParent) holding exactly one signed Amu.app. */
  archive: Schema.Struct({
    url: Schema.String,
    sha256: Sha256Hex,
    size: Schema.Number,
  }),
});
export type AmuUpdateManifest = typeof AmuUpdateManifest.Type;

export const decodeAmuUpdateManifest = Schema.decodeUnknownEffect(AmuUpdateManifest);

const parseVersion = (version: string): Option.Option<readonly [number, number, number]> => {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  if (!match) return Option.none();
  return Option.some([Number(match[1]), Number(match[2]), Number(match[3])] as const);
};

/** True when `candidate` is a plain x.y.z release newer than `current`. */
export function isNewerAmuVersion(candidate: string, current: string): boolean {
  const next = parseVersion(candidate);
  const now = parseVersion(current);
  if (Option.isNone(next) || Option.isNone(now)) return false;
  for (let index = 0; index < 3; index += 1) {
    const difference = next.value[index]! - now.value[index]!;
    if (difference !== 0) return difference > 0;
  }
  return false;
}

/**
 * Why this install cannot take the update, or null when it can. The whole
 * app is replaced, so only the CPU and the app's identity must match.
 */
export function amuUpdateIncompatibility(
  manifest: AmuUpdateManifest,
  runtime: { readonly arch: string; readonly bundleIdentifier: string | null },
): string | null {
  if (manifest.arch !== runtime.arch) {
    return `Amu ${manifest.version} is built for ${manifest.arch}, but this Mac runs ${runtime.arch}.`;
  }
  if (runtime.bundleIdentifier !== null && manifest.bundleIdentifier !== runtime.bundleIdentifier) {
    return `Amu ${manifest.version} is a different app (${manifest.bundleIdentifier}). Download it from the release page.`;
  }
  return null;
}

/** Where to look for updates; absent when this build does not use Amu's feed. */
export class AmuUpdateFeed extends Context.Service<
  AmuUpdateFeed,
  {
    readonly manifestUrl: string;
    /** Folder for downloads, staging and backups. */
    readonly updatesDir: string;
  }
>()("@t3tools/desktop/updates/AmuUpdateFeed") {}
