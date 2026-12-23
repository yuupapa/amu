// Amu updates replace the whole app. Embed only the public client identifiers,
// leaving each computer's link preference and credentials in its runtime directory.
//
// scripts/amu-release.mjs imports this for the Mac build. The Windows workflow runs it:
//   node scripts/lib/amu-connect.mjs env                   prints KEY=value lines
//   node scripts/lib/amu-connect.mjs check <exe> <entry>   fails if the build lacks Connect
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeUtil from "node:util";

export function amuConnectConfig(example = new URL("../../.env.example", import.meta.url)) {
  const values = NodeUtil.parseEnv(NodeFS.readFileSync(example, "utf8"));
  const config = {};
  for (const name of [
    "T3CODE_CLERK_PUBLISHABLE_KEY",
    "T3CODE_CLERK_JWT_TEMPLATE",
    "T3CODE_CLERK_CLI_OAUTH_CLIENT_ID",
    "T3CODE_RELAY_URL",
  ]) {
    const value = values[name]?.trim();
    if (!value) throw new Error(`Amu release missing ${name} in .env.example`);
    config[name] = value;
  }
  if (
    !config.T3CODE_CLERK_PUBLISHABLE_KEY.startsWith("pk_live_") ||
    config.T3CODE_RELAY_URL !== "https://relay.t3.codes"
  ) {
    throw new Error("Expected production T3 Connect public configuration");
  }
  return config;
}

export function checkAmuConnect(executable, entry) {
  // A developer launching the build from Amu can inherit the very settings
  // missing from the artifact. Probe with no runtime overrides or user login.
  const help = NodeChildProcess.execFileSync(executable, [entry, "connect", "--help"], {
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      // Windows programs need these to start; Node skips them where they are unset.
      SystemRoot: process.env.SystemRoot,
      TEMP: process.env.TEMP,
      USERPROFILE: process.env.USERPROFILE,
      ELECTRON_RUN_AS_NODE: "1",
      NO_COLOR: "1",
    },
    encoding: "utf8",
    timeout: 30000,
  });
  if (!/^\s*link\s+/m.test(help) || !/^\s*status\s+/m.test(help)) {
    throw new Error("Amu update lacks built-in T3 Connect support");
  }
}

if (import.meta.main) {
  const [command, executable, entry] = process.argv.slice(2);
  if (command === "env") {
    for (const [name, value] of Object.entries(amuConnectConfig())) console.log(`${name}=${value}`);
  } else if (command === "check" && executable && entry) {
    checkAmuConnect(executable, entry);
    console.log("T3 Connect is built in.");
  } else {
    throw new Error("Usage: amu-connect.mjs env | check <executable> <server entry>");
  }
}
