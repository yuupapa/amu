// @effect-diagnostics nodeBuiltinImport:off - Serves a real manifest and zip over loopback.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";

import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";

import { makeAmuReleaseUpdater } from "./AmuReleaseUpdater.ts";

const isMac = HostProcess.Platform.defaultValue() === "darwin";

/** A tiny Amu.app, signed ad hoc like the real one. */
function writeApp(
  path: string,
  options: { version: string; identifier?: string; sign?: boolean; extra?: string },
) {
  const contents = NodePath.join(path, "Contents");
  NodeFS.mkdirSync(NodePath.join(contents, "MacOS"), { recursive: true });
  NodeFS.mkdirSync(NodePath.join(contents, "Resources"), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(contents, "MacOS/Amu"), "#!/bin/sh\nsleep 1\n", {
    mode: 0o755,
  });
  NodeFS.writeFileSync(NodePath.join(contents, "Resources/app.txt"), options.version);
  NodeFS.writeFileSync(
    NodePath.join(contents, "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${options.identifier ?? "local.amu.desktop"}</string>
<key>CFBundleExecutable</key><string>Amu</string>
<key>CFBundleShortVersionString</key><string>${options.version}</string>
</dict></plist>`,
  );
  if (options.sign !== false) {
    NodeChildProcess.execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", path]);
  }
  // Written after signing, so the seal no longer matches.
  if (options.extra) NodeFS.writeFileSync(NodePath.join(contents, "Resources", options.extra), "x");
}

let root: string;
let server: NodeHttp.Server;
let baseUrl: string;
let files: Map<string, Buffer>;

beforeEach(async () => {
  root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "amu-updater-"));
  files = new Map();
  if (isMac) {
    const installed = NodePath.join(root, "installed/Amu.app");
    writeApp(installed, { version: "0.0.44" });
    // Kept by the install, never shipped by a build.
    NodeFS.writeFileSync(NodePath.join(installed, "Contents/Resources/amu-local.json"), "{}");
  }
  server = NodeHttp.createServer((request, response) => {
    const body = files.get(request.url ?? "");
    if (body === undefined) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-length": body.length }).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  NodeFS.rmSync(root, { recursive: true, force: true });
});

interface PublishOptions {
  readonly version: string;
  readonly appVersion?: string;
  readonly corruptZip?: boolean;
  readonly tampered?: boolean;
}

function publish(options: PublishOptions) {
  const appDir = NodePath.join(root, "release");
  NodeFS.rmSync(appDir, { recursive: true, force: true });
  writeApp(NodePath.join(appDir, "Amu.app"), {
    version: options.appVersion ?? options.version,
    ...(options.tampered ? { extra: "injected.txt" } : {}),
  });
  const zipPath = NodePath.join(root, "Amu.zip");
  NodeFS.rmSync(zipPath, { force: true });
  NodeChildProcess.execFileSync("/usr/bin/ditto", [
    "-c",
    "-k",
    "--keepParent",
    NodePath.join(appDir, "Amu.app"),
    zipPath,
  ]);
  const zip = NodeFS.readFileSync(zipPath);
  files.set("/Amu.zip", options.corruptZip ? Buffer.concat([zip, Buffer.from("!")]) : zip);
  files.set(
    "/manifest.json",
    Buffer.from(
      JSON.stringify({
        schema: 2,
        version: options.version,
        releaseNotes: "- New things",
        platform: "darwin",
        arch: "arm64",
        bundleIdentifier: "local.amu.desktop",
        archive: {
          url: `${baseUrl}/Amu.zip`,
          sha256: NodeCrypto.createHash("sha256").update(zip).digest("hex"),
          size: zip.length,
        },
      }),
    ),
  );
}

/** An updater whose events are recorded for the rest of the test's scope. */
const makeUpdater = Effect.gen(function* () {
  const events: Array<[string, unknown]> = [];
  const updater = makeAmuReleaseUpdater({
    manifestUrl: `${baseUrl}/manifest.json`,
    updatesDir: NodePath.join(root, "updates"),
    appVersion: "0.0.44",
    arch: "arm64",
    executablePath: NodePath.join(root, "installed/Amu.app/Contents/MacOS/Amu"),
    port: undefined,
    quitApp: () => undefined,
  });
  yield* Effect.forEach(
    ["update-available", "update-not-available", "update-downloaded", "download-progress"],
    (name) => updater.on(name, (payload: unknown) => events.push([name, payload])),
  );
  return { updater, events };
});

const publishing = (options: PublishOptions) => Effect.sync(() => publish(options));

describe.skipIf(!isMac)("makeAmuReleaseUpdater", () => {
  it.effect("reports no update when no release has a manifest yet", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { updater, events } = yield* makeUpdater;
        yield* updater.checkForUpdates;
        expect(events.map(([name]) => name)).toEqual(["update-not-available"]);
      }),
    ),
  );

  it.effect("reports no update for the same version", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* publishing({ version: "0.0.44" });
        const { updater, events } = yield* makeUpdater;
        yield* updater.checkForUpdates;
        expect(events.map(([name]) => name)).toEqual(["update-not-available"]);
      }),
    ),
  );

  it.effect("offers, downloads and stages a newer release", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* publishing({ version: "0.0.45" });
        const { updater, events } = yield* makeUpdater;
        yield* updater.checkForUpdates;
        expect(events[0]).toEqual([
          "update-available",
          { version: "0.0.45", releaseNotes: "- New things" },
        ]);

        yield* updater.downloadUpdate;
        expect(events.at(-1)).toEqual([
          "update-downloaded",
          { version: "0.0.45", releaseNotes: "- New things" },
        ]);
        expect(events.some(([name]) => name === "download-progress")).toBe(true);
        const staged = NodePath.join(root, "updates/0.0.45/staging/Amu.app");
        expect(
          NodeFS.readFileSync(NodePath.join(staged, "Contents/Resources/app.txt"), "utf8"),
        ).toBe("0.0.45");
        NodeChildProcess.execFileSync("/usr/bin/codesign", [
          "--verify",
          "--deep",
          "--strict",
          staged,
        ]);
      }),
    ),
  );

  it.effect("refuses an app whose signature does not match its files", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* publishing({ version: "0.0.45", tampered: true });
        const { updater, events } = yield* makeUpdater;
        yield* updater.checkForUpdates;
        const exit = yield* Effect.exit(updater.downloadUpdate);
        expect(Exit.isFailure(exit)).toBe(true);
        expect(JSON.stringify(exit)).toContain("signature");
        expect(events.some(([name]) => name === "update-downloaded")).toBe(false);
      }),
    ),
  );

  it.effect("refuses an archive whose app is another version", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* publishing({ version: "0.0.45", appVersion: "0.0.46" });
        const { updater } = yield* makeUpdater;
        yield* updater.checkForUpdates;
        const exit = yield* Effect.exit(updater.downloadUpdate);
        expect(Exit.isFailure(exit)).toBe(true);
      }),
    ),
  );

  it.effect("refuses a damaged download", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* publishing({ version: "0.0.45", corruptZip: true });
        const { updater, events } = yield* makeUpdater;
        yield* updater.checkForUpdates;
        const exit = yield* Effect.exit(updater.downloadUpdate);
        expect(Exit.isFailure(exit)).toBe(true);
        expect(events.some(([name]) => name === "update-downloaded")).toBe(false);
      }),
    ),
  );

  it.effect("will not install before a download is staged", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { updater } = yield* makeUpdater;
        const exit = yield* Effect.exit(
          updater.quitAndInstall({ isSilent: true, isForceRunAfter: true }),
        );
        expect(Exit.isFailure(exit)).toBe(true);
      }),
    ),
  );
});
