#!/usr/bin/env node
// Builds an Amu release for Apple Silicon Macs and, with --publish, puts it on
// GitHub (yuupapa/amu). The installed Amu checks the release's manifest,
// downloads the whole signed Amu.app and swaps it in as one bundle
// (apps/desktop/src/updates).
//
//   node scripts/amu-release.mjs --notes-file notes.md            # build only
//   node scripts/amu-release.mjs --notes-file notes.md --publish  # build and publish
//
// Publishing needs `gh` logged in to an account that can write to yuupapa/amu,
// and the current commit pushed there. The release starts as a draft; the
// amu-windows-release.yml workflow adds the Windows installer and publishes it,
// so Windows updaters never find a release without its latest.yml.

import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { amuConnectConfig, checkAmuConnect } from "./lib/amu-connect.mjs";

const REPOSITORY = "yuupapa/amu";
const ARCH = "arm64";
const root = NodePath.resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const publish = args.includes("--publish");
const notesIndex = args.indexOf("--notes-file");
const notesFile = notesIndex >= 0 ? args[notesIndex + 1] : undefined;
if (!notesFile) throw new Error("Pass --notes-file with the release notes (Markdown list).");
const releaseNotes = NodeFS.readFileSync(notesFile, "utf8").trim();

const version = JSON.parse(
  NodeFS.readFileSync(NodePath.join(root, "apps/desktop/package.json"), "utf8"),
).version;
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Not a release version: ${version}`);
const tag = `v${version}`;
// The release zip must be built from exactly the commit the tag points at.
// Untracked files count too (a new source file would be in the zip but not in
// the tag); only notes under docs/, which the app does not contain, are ignored.
const dirty = NodeChildProcess.execFileSync(
  "git",
  ["status", "--porcelain", "--untracked-files=all"],
  {
    cwd: root,
  },
)
  .toString()
  .split("\n")
  .filter(
    (line) =>
      line.trim() !== "" &&
      // A rename lists both paths; both must be under docs/ to be ignored.
      !line
        .slice(3)
        .split(" -> ")
        .every((path) => path.replace(/^"/, "").startsWith("docs/")),
  )
  .join("\n");
if (dirty && publish) throw new Error(`Commit these changes before publishing:\n${dirty}`);
if (dirty) console.warn("Building from uncommitted changes; this build cannot be published.");
const out = NodePath.join(root, "release", `amu-${version}`);
const run = (command, commandArgs, options = {}) =>
  NodeChildProcess.execFileSync(command, commandArgs, { stdio: "inherit", cwd: root, ...options });
const plist = (path, key) =>
  NodeChildProcess.execFileSync("/usr/libexec/PlistBuddy", ["-c", `Print ${key}`, path])
    .toString()
    .trim();
const sha256 = (path) =>
  NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(path)).digest("hex");

// The resource monitor needs Rust 1.95 or newer (sysinfo 0.39.3). Check before
// the long build; cargo runs from the repo root, so ask rustc from there too.
const rustc = NodeChildProcess.execFileSync("rustc", ["--version"], { cwd: root })
  .toString()
  .trim();
const [, rustMajor, rustMinor] = rustc.match(/^rustc (\d+)\.(\d+)\./) ?? [];
if (!rustMajor || Number(rustMajor) * 1000 + Number(rustMinor) < 1095) {
  throw new Error(
    `The resource monitor needs Rust 1.95 or newer, but rustc is "${rustc}".\n` +
      "Run with RUSTUP_TOOLCHAIN=1.95.0 (install it with: rustup toolchain install 1.95.0).",
  );
}

NodeFS.rmSync(out, { recursive: true, force: true });
NodeFS.mkdirSync(out, { recursive: true });

run(
  "node",
  [
    "scripts/build-desktop-artifact.ts",
    "--platform",
    "mac",
    "--target",
    "zip",
    "--arch",
    ARCH,
    "--output-dir",
    NodePath.join(out, "build"),
  ],
  { env: { ...process.env, ...amuConnectConfig() } },
);

const builtZip = NodePath.join(out, "build", `T3-Code-${version}-${ARCH}.zip`);
run("/usr/bin/ditto", ["-x", "-k", builtZip, NodePath.join(out, "app")]);
const app = NodePath.join(out, "app", "Amu.app");
checkAmuConnect(
  NodePath.join(app, "Contents/MacOS/Amu"),
  NodePath.join(app, "Contents/Resources/app.asar/apps/server/dist/bin.mjs"),
);
const builtVersion = plist(
  NodePath.join(app, "Contents/Info.plist"),
  ":CFBundleShortVersionString",
);
if (builtVersion !== version) throw new Error(`Built ${builtVersion}, expected ${version}.`);
// Amu's identity (withAmuMacIdentity in build-desktop-artifact.ts). A new
// update replaces the whole app, so a new Info.plist arrives with each version.
const info = JSON.parse(
  NodeChildProcess.execFileSync("/usr/bin/plutil", [
    "-convert",
    "json",
    "-o",
    "-",
    NodePath.join(app, "Contents/Info.plist"),
  ]).toString(),
);
const [urlType, ...otherUrlTypes] = info.CFBundleURLTypes ?? [];
const identityProblems = [
  info.CFBundleIdentifier !== "local.amu.desktop" &&
    `CFBundleIdentifier is ${info.CFBundleIdentifier}, expected local.amu.desktop`,
  (otherUrlTypes.length > 0 ||
    urlType?.CFBundleURLName !== "Amu" ||
    urlType?.CFBundleTypeRole !== "Editor" ||
    JSON.stringify(urlType?.CFBundleURLSchemes) !== '["amu"]') &&
    `CFBundleURLTypes is ${JSON.stringify(info.CFBundleURLTypes)}, expected only amu`,
  info.CFBundleDocumentTypes && "CFBundleDocumentTypes is present",
  ...Object.entries(info)
    .filter(([, value]) => /T3 Code|t3code/.test(JSON.stringify(value)))
    .map(([key]) => `${key} still names T3 Code`),
].filter(Boolean);
if (identityProblems.length > 0) {
  throw new Error(`Amu.app does not have Amu's identity:\n- ${identityProblems.join("\n- ")}`);
}
const electronVersion = plist(
  NodePath.join(app, "Contents/Frameworks/Electron Framework.framework/Resources/Info.plist"),
  ":CFBundleVersion",
);

// Amu uses an ad-hoc signature. Finish signing after branding and packaging,
// before making either archive; otherwise Info.plist changes invalidate it.
run("/usr/bin/codesign", [
  "--force",
  "--deep",
  "--sign",
  "-",
  "--preserve-metadata=entitlements,flags,runtime",
  app,
]);
run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);

// The whole signed app, both for a new install and for the in-app update:
// the updater swaps the installed Amu.app for this one as a whole, so its
// signature stays valid (apps/desktop/src/updates/AmuUpdateFeed.ts).
const appZipName = `Amu-${version}-mac-${ARCH}.zip`;
const appZipPath = NodePath.join(out, appZipName);
run("/usr/bin/ditto", ["-c", "-k", "--keepParent", app, appZipPath]);

const manifestName = `amu-app-darwin-${ARCH}.json`;
const manifest = {
  schema: 2,
  version,
  releaseNotes,
  releasePageUrl: `https://github.com/${REPOSITORY}/releases/tag/${tag}`,
  platform: "darwin",
  arch: ARCH,
  bundleIdentifier: info.CFBundleIdentifier,
  archive: {
    url: `https://github.com/${REPOSITORY}/releases/download/${tag}/${appZipName}`,
    sha256: sha256(appZipPath),
    size: NodeFS.statSync(appZipPath).size,
  },
};
NodeFS.writeFileSync(NodePath.join(out, manifestName), `${JSON.stringify(manifest, null, 2)}\n`);

console.log(`\nAmu ${version} (Electron ${electronVersion}) is in ${out}`);
if (!publish) process.exit(0);

const commit = NodeChildProcess.execFileSync("git", ["rev-parse", "HEAD"], { cwd: root })
  .toString()
  .trim();
run("gh", [
  "release",
  "create",
  tag,
  "--repo",
  REPOSITORY,
  "--draft",
  "--target",
  commit,
  "--title",
  `Amu ${version}`,
  "--notes-file",
  notesFile,
  NodePath.join(out, manifestName),
  appZipPath,
]);
// Amus up to 0.0.81 read amu-update-darwin-<arch>.json and swap files inside
// the bundle, which breaks its signature. Each release carries that feed over
// unchanged from the previous release (frozen at 0.0.71), so they never take
// a partial update; they move to whole-app updates by one manual install.
const legacyManifestName = `amu-update-darwin-${ARCH}.json`;
NodeFS.mkdirSync(NodePath.join(out, "legacy-feed"), { recursive: true });
const legacyManifest = NodePath.join(out, "legacy-feed", legacyManifestName);
run("gh", [
  "release",
  "download",
  "--repo",
  REPOSITORY,
  "--pattern",
  legacyManifestName,
  "--output",
  legacyManifest,
]);
const legacy = JSON.parse(NodeFS.readFileSync(legacyManifest, "utf8"));
if (legacy.schema !== 1 || legacy.version !== "0.0.71") {
  throw new Error(`Expected the legacy Mac feed frozen at 0.0.71, found ${legacy.version}.`);
}
run("gh", ["release", "upload", tag, "--repo", REPOSITORY, legacyManifest]);
run("gh", [
  "workflow",
  "run",
  "amu-windows-release.yml",
  "--repo",
  REPOSITORY,
  "-f",
  `tag=${tag}`,
  "-f",
  `commit=${commit}`,
]);
console.log(
  `\n${tag} is a draft until the Windows build publishes it. If that build fails,\n` +
    `publish the Mac release alone: gh release edit ${tag} --repo ${REPOSITORY} --draft=false --latest`,
);
