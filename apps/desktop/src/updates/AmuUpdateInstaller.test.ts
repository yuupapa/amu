// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off - Runs the real installer script against fake bundles and times other processes around it.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  AMU_INSTALL_SCRIPT,
  amuInstallEnvironment,
  appBundleFromExecutable,
} from "./AmuUpdateInstaller.ts";

const isMac = HostProcess.Platform.defaultValue() === "darwin";

let root: string;
let fakeAppBinary: string;
let app: string;
let staging: string;
let stagedApp: string;
let updates: string;
let launchctl: string;

const read = (path: string) => NodeFS.readFileSync(path, "utf8");
/** Which build sits at a bundle path: "old", "new", or null when there is none. */
const buildAt = (bundle: string) => {
  const marker = NodePath.join(bundle, "Contents/Resources/build.txt");
  return NodeFS.existsSync(marker) ? read(marker) : null;
};
const leftovers = () => NodeFS.readdirSync(root).filter((name) => name.startsWith(".amu-"));
const oldPath = () => NodePath.join(root, ".amu-old-Amu.app");

function writeBundle(bundle: string, build: string, version: string) {
  NodeFS.mkdirSync(NodePath.join(bundle, "Contents/MacOS"), { recursive: true });
  NodeFS.mkdirSync(NodePath.join(bundle, "Contents/Resources"), { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(bundle, "Contents/Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>`,
  );
  NodeFS.writeFileSync(NodePath.join(bundle, "Contents/Resources/build.txt"), build);
  if (isMac) NodeFS.copyFileSync(fakeAppBinary, NodePath.join(bundle, "Contents/MacOS/Amu"));
}

/** PIDs whose executable lives in a test bundle. */
function bundlePids(): number[] {
  return NodeChildProcess.execFileSync("/bin/ps", ["-axo", "pid=,comm="])
    .toString()
    .split("\n")
    .map((line) => line.trim().match(/^(\d+)\s+(.*)$/))
    .flatMap((match) => (match && match[2]!.startsWith(`${root}/`) ? [Number(match[1])] : []));
}

function installerEnv(extra: Record<string, string>, appPid: number, port?: string) {
  return {
    ...amuInstallEnvironment({
      appPid,
      appBundlePath: app,
      stagingDir: staging,
      stagedAppPath: stagedApp,
      updatesDir: updates,
      logPath: NodePath.join(updates, "install.log"),
      version: "0.0.45",
      oldVersion: "0.0.44",
      port,
    }),
    // Never load a real launchd job from a test; the fake bundles are not signed.
    AMU_LAUNCHCTL: launchctl,
    AMU_CODESIGN: "/usr/bin/true",
    // Not the real ~/Library/LaunchAgents.
    AMU_WATCH_PLIST: NodePath.join(updates, "update-watchdog.plist"),
    ...extra,
  };
}

function writeScript() {
  const scriptPath = NodePath.join(updates, "install-update.sh");
  NodeFS.writeFileSync(scriptPath, AMU_INSTALL_SCRIPT, { mode: 0o700 });
  return scriptPath;
}

function runInstaller(extra: Record<string, string>) {
  const scriptPath = writeScript();
  // A process that has already exited stands in for the quitting Amu.
  const quitPid = NodeChildProcess.spawnSync("/usr/bin/true").pid ?? 999_999;
  return NodeChildProcess.spawnSync("/bin/bash", [scriptPath], {
    env: installerEnv(extra, quitPid),
    timeout: 30_000,
  });
}

const launchctlCalls = () =>
  NodeFS.existsSync(NodePath.join(root, "launchctl.log"))
    ? read(NodePath.join(root, "launchctl.log")).trim().split("\n")
    : [];

const bootTime = () =>
  NodeChildProcess.execFileSync("/usr/sbin/sysctl", ["-n", "kern.boottime"])
    .toString()
    .match(/sec = (\d+)/)![1]!;

/** An `open` stand-in that starts the bundle's executable in the background. */
function writeLauncher() {
  const launcher = NodePath.join(root, "launch.sh");
  NodeFS.writeFileSync(launcher, '#!/bin/sh\n"$1/Contents/MacOS/Amu" 20 >/dev/null 2>&1 &\n', {
    mode: 0o755,
  });
  return launcher;
}

/** The folder as an installer that died between its two renames left it. */
function leaveHalfSwapped(journal: { phase: string; pid: number; boot?: string }) {
  const command = NodeChildProcess.spawnSync("/bin/ps", [
    "-p",
    String(journal.pid),
    "-o",
    "command=",
  ])
    .stdout.toString()
    .trim();
  NodeFS.renameSync(app, oldPath());
  NodeFS.cpSync(stagedApp, NodePath.join(root, ".amu-new-Amu.app"), { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(updates, "install-journal"),
    `phase=${journal.phase}\npid=${journal.pid}\nboot=${journal.boot ?? bootTime()}\ncommand=${command}\n`,
  );
}

async function waitForVerifyPhase() {
  const journal = NodePath.join(updates, "install-journal");
  const deadline = Date.now() + 10_000;
  while (
    !(NodeFS.existsSync(journal) && read(journal).startsWith("phase=verify")) &&
    Date.now() < deadline
  ) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

// A tiny "app" that sleeps. macOS kills copies of its own system binaries
// started from another path, so build one instead.
beforeAll(() => {
  if (!isMac) return;
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "amu-fake-app-"));
  fakeAppBinary = NodePath.join(dir, "Amu");
  NodeChildProcess.execFileSync("/usr/bin/cc", ["-x", "c", "-", "-o", fakeAppBinary], {
    input:
      "#include <stdlib.h>\n#include <unistd.h>\nint main(int c, char **v) { sleep(c > 1 ? atoi(v[1]) : 20); return 0; }\n",
  });
});

afterAll(() => {
  if (fakeAppBinary)
    NodeFS.rmSync(NodePath.dirname(fakeAppBinary), { recursive: true, force: true });
});

beforeEach(() => {
  root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "amu-install-")));
  app = NodePath.join(root, "Amu.app");
  updates = NodePath.join(root, "updates");
  staging = NodePath.join(updates, "0.0.45/staging");
  stagedApp = NodePath.join(staging, "Amu.app");
  writeBundle(app, "old", "0.0.44");
  writeBundle(stagedApp, "new", "0.0.45");
  launchctl = NodePath.join(root, "launchctl.sh");
  NodeFS.writeFileSync(launchctl, `#!/bin/sh\necho "$*" >> "${root}/launchctl.log"\n`, {
    mode: 0o755,
  });
});

afterEach(() => {
  for (const pid of bundlePids()) process.kill(pid, "SIGKILL");
  NodeFS.rmSync(root, { recursive: true, force: true });
});

describe.skipIf(!isMac)("Amu update installer", () => {
  it("swaps the whole app, keeps the old one as a backup and leaves nothing behind", () => {
    const result = runInstaller({ AMU_OPEN: writeLauncher(), AMU_HEALTH_TIMEOUT: "10" });

    expect(result.status, read(NodePath.join(updates, "install.log"))).toBe(0);
    expect(buildAt(app)).toBe("new");
    expect(buildAt(NodePath.join(updates, "backup-0.0.44/Amu.app"))).toBe("old");
    expect(NodeFS.existsSync(staging)).toBe(false);
    expect(leftovers()).toEqual([]);
  });

  it("checks the copied app's signature with codesign before swapping", () => {
    const record = NodePath.join(root, "codesign.log");
    const codesign = NodePath.join(root, "codesign.sh");
    NodeFS.writeFileSync(codesign, `#!/bin/sh\necho "$*" >> "${record}"\n`, { mode: 0o755 });
    const result = runInstaller({
      AMU_OPEN: writeLauncher(),
      AMU_HEALTH_TIMEOUT: "10",
      AMU_CODESIGN: codesign,
    });

    expect(result.status).toBe(0);
    expect(read(record).trim()).toBe(
      `--verify --deep --strict ${NodePath.join(root, ".amu-new-Amu.app")}`,
    );
  });

  it("leaves the installed app alone when the new one's signature is not valid", () => {
    const opened = NodePath.join(root, "opened");
    const open = NodePath.join(root, "open.sh");
    NodeFS.writeFileSync(open, `#!/bin/sh\ntouch "${opened}"\n`, { mode: 0o755 });
    const result = runInstaller({ AMU_OPEN: open, AMU_CODESIGN: "/usr/bin/false" });

    expect(result.status).toBe(1);
    expect(buildAt(app)).toBe("old");
    expect(leftovers()).toEqual([]);
    expect(read(NodePath.join(updates, "install.log"))).toContain("signature is not valid");
    // The old Amu is opened again, and no swap was ever recorded.
    expect(NodeFS.existsSync(opened)).toBe(true);
    expect(NodeFS.existsSync(NodePath.join(updates, "install-journal"))).toBe(false);
    expect(launchctlCalls().some((call) => call.startsWith("bootstrap"))).toBe(false);
  });

  it("restores the old app when the new one does not start", () => {
    const result = runInstaller({ AMU_OPEN: "/usr/bin/true", AMU_HEALTH_TIMEOUT: "2" });

    expect(result.status).toBe(1);
    expect(buildAt(app)).toBe("old");
    expect(read(NodePath.join(updates, "last-failure.txt"))).toContain("did not start");
    expect(leftovers()).toEqual([]);
    expect(NodeFS.existsSync(NodePath.join(updates, "install-journal"))).toBe(false);
  });

  it("restores the old app when the new backend never reports its port", () => {
    const stateDir = NodePath.join(root, "state");
    NodeFS.mkdirSync(stateDir, { recursive: true });
    // A file from before the update does not count.
    NodeFS.writeFileSync(NodePath.join(stateDir, "server-runtime.json"), '{"port":5233}');
    const result = runInstaller({
      AMU_OPEN: writeLauncher(),
      AMU_HEALTH_TIMEOUT: "4",
      AMU_STATE_DIR: stateDir,
    });

    expect(result.status).toBe(1);
    expect(buildAt(app)).toBe("old");
    expect(read(NodePath.join(updates, "last-failure.txt"))).toContain("did not start");
  });

  it("leaves everything alone while another process holds Amu's port", async () => {
    const server = NodeNet.createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? String(address.port) : "0";
    try {
      // The installer waits up to 60 s for the port; give up early.
      const child = NodeChildProcess.spawn("/bin/bash", [writeScript()], {
        env: installerEnv({ AMU_OPEN: "/usr/bin/true" }, 999_999, port),
      });
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      child.kill("SIGKILL");
      expect(buildAt(app)).toBe("old");
      expect(leftovers()).toEqual([]);
    } finally {
      server.close();
    }
  });

  it("watches the swap with a launchd job and unloads it when done", () => {
    const result = runInstaller({ AMU_OPEN: writeLauncher(), AMU_HEALTH_TIMEOUT: "10" });

    expect(result.status, read(NodePath.join(updates, "install.log"))).toBe(0);
    const calls = launchctlCalls();
    expect(calls.some((call) => call.startsWith("bootstrap gui/"))).toBe(true);
    expect(calls.at(-1)).toMatch(
      /^bootout gui\/\d+\/com\.yuupapa\.amu\.update-watchdog\.[0-9a-f]{12}$/,
    );
    expect(NodeFS.existsSync(NodePath.join(updates, "install-journal"))).toBe(false);
    expect(NodeFS.existsSync(NodePath.join(updates, "update-watchdog.plist"))).toBe(false);
  });

  it("writes a watchdog job that runs this script in recovery mode", () => {
    // Stop at the health check, so the job file is still there to read.
    const scriptPath = writeScript();
    const child = NodeChildProcess.spawn("/bin/bash", [scriptPath], {
      env: installerEnv({ AMU_OPEN: "/usr/bin/true", AMU_HEALTH_TIMEOUT: "20" }, 999_999),
    });
    const plistPath = NodePath.join(updates, "update-watchdog.plist");
    const deadline = Date.now() + 10_000;
    while (!NodeFS.existsSync(plistPath) && Date.now() < deadline) {
      NodeChildProcess.spawnSync("/bin/sleep", ["0.2"]);
    }
    child.kill("SIGKILL");
    const lint = NodeChildProcess.spawnSync("/usr/bin/plutil", ["-lint", plistPath]);
    expect(lint.status, lint.stdout.toString()).toBe(0);
    const parsed = JSON.parse(
      NodeChildProcess.execFileSync("/usr/bin/plutil", [
        "-convert",
        "json",
        "-o",
        "-",
        plistPath,
      ]).toString(),
    );
    expect(parsed.ProgramArguments).toEqual(["/bin/bash", NodeFS.realpathSync(scriptPath)]);
    expect(parsed.EnvironmentVariables.AMU_MODE).toBe("recover");
    expect(parsed.EnvironmentVariables.AMU_APP).toBe(app);
    expect(parsed.EnvironmentVariables.AMU_STAGED_APP).toBe(stagedApp);
    // Run again at the next login if the Mac restarts during the swap.
    expect(parsed.RunAtLoad).toBe(true);
  });

  it("keeps the install's own files, then signs the new app again and checks it", () => {
    const resources = NodePath.join(app, "Contents/Resources");
    NodeFS.writeFileSync(NodePath.join(resources, "amu-local.json"), '{"T3CODE_PORT":"5233"}');
    NodeFS.mkdirSync(NodePath.join(resources, "tooling"));
    NodeFS.writeFileSync(NodePath.join(resources, "tooling/cli"), "cli");
    // A leftover of an old in-place update stays behind.
    NodeFS.writeFileSync(NodePath.join(resources, ".amu-old-app.asar"), "old");
    const record = NodePath.join(root, "codesign.log");
    const codesign = NodePath.join(root, "codesign.sh");
    NodeFS.writeFileSync(codesign, `#!/bin/sh\necho "$*" >> "${record}"\n`, { mode: 0o755 });
    const result = runInstaller({
      AMU_OPEN: writeLauncher(),
      AMU_HEALTH_TIMEOUT: "10",
      AMU_CODESIGN: codesign,
    });

    expect(result.status, read(NodePath.join(updates, "install.log"))).toBe(0);
    const newResources = NodePath.join(app, "Contents/Resources");
    expect(read(NodePath.join(newResources, "build.txt"))).toBe("new");
    expect(read(NodePath.join(newResources, "amu-local.json"))).toContain("5233");
    expect(read(NodePath.join(newResources, "tooling/cli"))).toBe("cli");
    expect(NodeFS.existsSync(NodePath.join(newResources, ".amu-old-app.asar"))).toBe(false);
    const target = NodePath.join(root, ".amu-new-Amu.app");
    expect(read(record).trim().split("\n")).toEqual([
      `--verify --deep --strict ${target}`,
      `--force --sign - --preserve-metadata=identifier,entitlements,flags,runtime ${target}`,
      `--verify --deep --strict ${target}`,
    ]);
  });

  it("leaves the installed app alone when its files cannot be listed", () => {
    const resources = NodePath.join(app, "Contents/Resources");
    NodeFS.chmodSync(resources, 0o300);
    try {
      const result = runInstaller({ AMU_OPEN: "/usr/bin/true" });
      expect(result.status).toBe(1);
      expect(read(NodePath.join(updates, "install.log"))).toContain("could not list");
    } finally {
      NodeFS.chmodSync(resources, 0o755);
    }
    expect(buildAt(app)).toBe("old");
    expect(leftovers()).toEqual([]);
  });

  it("restores the old app when the installer died between its two renames", () => {
    leaveHalfSwapped({ phase: "swap", pid: 999_999 });
    expect(NodeFS.existsSync(app)).toBe(false);
    const result = runInstaller({ AMU_MODE: "recover", AMU_OPEN: "/usr/bin/true" });

    expect(result.status).toBe(1);
    expect(buildAt(app)).toBe("old");
    expect(leftovers()).toEqual([]);
    expect(NodeFS.existsSync(NodePath.join(updates, "install-journal"))).toBe(false);
    expect(read(NodePath.join(updates, "install.log"))).toContain("stopped during the swap phase");
    expect(launchctlCalls().at(-1)).toMatch(/^bootout /);
  });

  it("does nothing while the installer that wrote the journal is still running", () => {
    const scriptPath = writeScript();
    // A live process whose command line names the script stands in for it.
    const stand = NodeChildProcess.spawn("/bin/sh", [
      "-c",
      "sleep 10; true",
      NodeFS.realpathSync(scriptPath),
    ]);
    try {
      leaveHalfSwapped({ phase: "swap", pid: stand.pid! });
      const result = NodeChildProcess.spawnSync("/bin/bash", [scriptPath], {
        env: installerEnv({ AMU_MODE: "recover", AMU_OPEN: "/usr/bin/true" }, 999_999),
      });

      expect(result.status).toBe(0);
      expect(buildAt(oldPath())).toBe("old");
      expect(NodeFS.existsSync(NodePath.join(updates, "install-journal"))).toBe(true);
      expect(launchctlCalls()).toEqual([]);
    } finally {
      stand.kill("SIGKILL");
    }
  });

  it("does not trust a journal from before a restart", () => {
    // The same pid may belong to anything after a restart.
    const stand = NodeChildProcess.spawn("/bin/sh", ["-c", "sleep 10; true", writeScript()]);
    try {
      leaveHalfSwapped({ phase: "swap", pid: stand.pid!, boot: "1" });
      const result = runInstaller({ AMU_MODE: "recover", AMU_OPEN: "/usr/bin/true" });

      expect(result.status).toBe(1);
      expect(buildAt(app)).toBe("old");
    } finally {
      stand.kill("SIGKILL");
    }
  });

  it("finishes the health check for an installer killed while waiting on it", async () => {
    const child = NodeChildProcess.spawn("/bin/bash", [writeScript()], {
      env: installerEnv({ AMU_OPEN: "/usr/bin/true", AMU_HEALTH_TIMEOUT: "60" }, 999_999),
    });
    await waitForVerifyPhase();
    child.kill("SIGKILL");
    await new Promise((resolve) => child.on("exit", resolve));
    expect(buildAt(app)).toBe("new");

    // The new Amu comes up when the watchdog opens it: the update stands.
    const result = runInstaller({
      AMU_MODE: "recover",
      AMU_OPEN: writeLauncher(),
      AMU_HEALTH_TIMEOUT: "10",
    });
    expect(result.status, read(NodePath.join(updates, "install.log"))).toBe(0);
    expect(buildAt(app)).toBe("new");
    expect(buildAt(NodePath.join(updates, "backup-0.0.44/Amu.app"))).toBe("old");
    expect(leftovers()).toEqual([]);
  }, 30_000);

  it("restores the old app when the killed installer's new Amu never comes up", async () => {
    const child = NodeChildProcess.spawn("/bin/bash", [writeScript()], {
      env: installerEnv({ AMU_OPEN: "/usr/bin/true", AMU_HEALTH_TIMEOUT: "60" }, 999_999),
    });
    await waitForVerifyPhase();
    child.kill("SIGKILL");
    await new Promise((resolve) => child.on("exit", resolve));

    const result = runInstaller({
      AMU_MODE: "recover",
      AMU_OPEN: "/usr/bin/true",
      AMU_HEALTH_TIMEOUT: "2",
    });
    expect(result.status).toBe(1);
    expect(buildAt(app)).toBe("old");
    expect(leftovers()).toEqual([]);
  }, 30_000);

  it("leaves without touching anything when there is no journal", () => {
    const result = runInstaller({ AMU_MODE: "recover", AMU_OPEN: "/usr/bin/true" });

    expect(result.status).toBe(0);
    expect(buildAt(app)).toBe("old");
    expect(launchctlCalls().at(-1)).toMatch(/^bootout /);
  });

  it("leaves an unfinished update to its watchdog instead of starting another", () => {
    leaveHalfSwapped({ phase: "swap", pid: 999_999 });
    // `launchctl print` succeeds: the earlier job is still loaded.
    const result = runInstaller({ AMU_OPEN: "/usr/bin/true" });

    expect(result.status).toBe(1);
    expect(buildAt(oldPath())).toBe("old");
    expect(read(NodePath.join(updates, "install.log"))).toContain("earlier update is unfinished");
  });

  it("refuses a staged app outside the staging folder", () => {
    const result = runInstaller({ AMU_STAGED_APP: NodePath.join(root, "Other.app") });
    expect(result.status).toBe(2);
    expect(buildAt(app)).toBe("old");
  });

  it("refuses a version the installer cannot read", () => {
    const result = runInstaller({ AMU_VERSION: "0.0.45; rm -rf /" });
    expect(result.status).toBe(2);
    expect(buildAt(app)).toBe("old");
  });

  it("resolves the default watchdog plist under HOME when AMU_WATCH_PLIST is unset", () => {
    const fakeHome = NodePath.join(root, "fake-home");
    NodeFS.mkdirSync(fakeHome, { recursive: true });
    const scriptPath = writeScript();
    const quitPid = NodeChildProcess.spawnSync("/usr/bin/true").pid ?? 999_999;
    const env = {
      ...amuInstallEnvironment({
        appPid: quitPid,
        appBundlePath: app,
        stagingDir: staging,
        stagedAppPath: stagedApp,
        updatesDir: updates,
        logPath: NodePath.join(updates, "install.log"),
        version: "0.0.45",
        oldVersion: "0.0.44",
        port: undefined,
        homeDir: fakeHome,
      }),
      AMU_LAUNCHCTL: launchctl,
      AMU_CODESIGN: "/usr/bin/true",
      AMU_OPEN: writeLauncher(),
      AMU_HEALTH_TIMEOUT: "10",
    };
    const result = NodeChildProcess.spawnSync("/bin/bash", [scriptPath], {
      env,
      timeout: 30_000,
    });

    expect(result.status).toBe(0);
    expect(buildAt(app)).toBe("new");
    expect(
      launchctlCalls().some((line) => line.includes(`${fakeHome}/Library/LaunchAgents/`)),
    ).toBe(true);
    expect(read(NodePath.join(updates, "install.log"))).toContain("Amu 0.0.45 is running");
  });
});

describe("appBundleFromExecutable", () => {
  it("finds the bundle that holds the executable", () => {
    expect(appBundleFromExecutable("/Users/me/Applications/Amu.app/Contents/MacOS/Amu")).toBe(
      "/Users/me/Applications/Amu.app",
    );
  });

  it("returns null outside a bundle", () => {
    expect(appBundleFromExecutable("/usr/local/bin/electron")).toBeNull();
  });
});
