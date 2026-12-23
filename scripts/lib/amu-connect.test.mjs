import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { afterEach, expect, it } from "vite-plus/test";
import { amuConnectConfig, checkAmuConnect } from "./amu-connect.mjs";

const dirs = [];
function fixture(text) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "amu-connect-"));
  dirs.push(dir);
  const file = NodePath.join(dir, "fixture.mjs");
  NodeFS.writeFileSync(file, text);
  return file;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});

it("restricts release settings to the four public Connect fields", () => {
  const config = amuConnectConfig();
  const fields = Object.entries(config).map(([key, value]) => key + "=" + value);
  expect(fields).toHaveLength(4);
  expect(amuConnectConfig(fixture([...fields, "CLERK_SECRET_KEY=test"].join("\n")))).toEqual(
    config,
  );
  expect(() => amuConnectConfig(fixture(fields.slice(1).join("\n")))).toThrow(/missing/);
});

it("rejects a bundle that depends on the build machine for Connect", () => {
  const entry = fixture(
    `console.log(process.env.T3CODE_RELAY_URL ? "  link   ok\\n  status   ok" : "unavailable")`,
  );
  const previous = process.env.T3CODE_RELAY_URL;
  try {
    process.env.T3CODE_RELAY_URL = "https://relay.t3.codes";
    expect(() => checkAmuConnect(process.execPath, entry)).toThrow(/lacks built-in/);
  } finally {
    if (previous === undefined) delete process.env.T3CODE_RELAY_URL;
    else process.env.T3CODE_RELAY_URL = previous;
  }
});

const script = NodePath.join(import.meta.dirname, "amu-connect.mjs");
const cli = (...args) =>
  NodeChildProcess.execFileSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    stdio: "pipe",
  });

it("prints the release settings for the Windows workflow", () => {
  expect(NodeUtil.parseEnv(cli("env"))).toEqual(amuConnectConfig());
});

it("fails the Windows workflow when the installer lacks Connect", () => {
  const built = fixture(`console.log("  link   ok\\n  status   ok")`);
  expect(cli("check", process.execPath, built)).toContain("built in");
  expect(() => cli("check", process.execPath, fixture(`console.log("unavailable")`))).toThrow();
  expect(() => cli("check", process.execPath)).toThrow();
});
