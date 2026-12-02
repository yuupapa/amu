import { describe, expect, it } from "@effect/vitest";

import {
  buildTerminalWorkerLaunch,
  shellQuote,
  terminalWakeDelay,
  terminalWorkerCliForDriver,
  trustPromptStep,
  squashTerminalText,
} from "./terminalWorkerLaunch.ts";

const base = {
  model: "opus",
  worktreePath: "/wt/amu worker's",
  launchDirectory: "/state/worker-terminals/thread-1",
  prompt: "TASK: do it",
  mcpEndpoint: "http://127.0.0.1:4100/mcp",
  mcpToken: "secret-token",
  t3Command: ["/usr/local/bin/t3"],
} as const;

describe("terminal worker launch", () => {
  it("never puts the token on the typed command line or in files", () => {
    for (const cli of ["claude", "codex", "other"] as const) {
      const launch = buildTerminalWorkerLaunch({ ...base, cli });
      expect(launch.commandLine).not.toContain("secret-token");
      for (const file of launch.files) expect(file.content).not.toContain("secret-token");
      expect(launch.env.T3_ACP_MCP_AUTHORIZATION).toBe("Bearer secret-token");
      // The prompt is read from a file, not typed.
      expect(launch.commandLine).not.toContain("TASK: do it");
    }
  });

  it("gives Claude its MCP endpoint and Stop hook through per-launch files", () => {
    const launch = buildTerminalWorkerLaunch({ ...base, cli: "claude" });
    expect(launch.idleSignal).toBe("hook");
    expect(launch.commandLine).toContain(
      "--mcp-config '/state/worker-terminals/thread-1/mcp.json'",
    );
    expect(launch.commandLine).toContain(
      "--settings '/state/worker-terminals/thread-1/settings.json'",
    );
    expect(
      launch.commandLine.startsWith(`cd '/wt/amu worker'\\''s' && exec claude --model 'opus'`),
    ).toBe(true);
    const settings = JSON.parse(
      launch.files.find((f) => f.path.endsWith("settings.json"))!.content,
    );
    expect(settings.hooks.Stop[0].hooks[0].command).toBe(
      "'/usr/local/bin/t3' orch hook claude-stop",
    );
    expect(settings.permissions).toEqual({ allow: ["mcp__t3-code"] });
    const mcp = JSON.parse(launch.files.find((f) => f.path.endsWith("mcp.json"))!.content);
    expect(mcp.mcpServers["t3-code"].headers.Authorization).toBe("${T3_ACP_MCP_AUTHORIZATION}");
  });

  it("gives Codex its endpoint, token variable and notify hook through -c flags", () => {
    const launch = buildTerminalWorkerLaunch({ ...base, cli: "codex" });
    expect(launch.commandLine).toContain(
      `-c 'mcp_servers.t3-code.bearer_token_env_var="T3_ACP_MCP_TOKEN"'`,
    );
    expect(launch.commandLine).toContain(
      `-c 'notify=["/usr/local/bin/t3","orch","hook","codex-notify"]'`,
    );
    expect(launch.commandLine).toContain(`-c 'check_for_update_on_startup=false'`);
  });

  it("falls back to output quiet for other CLIs", () => {
    const launch = buildTerminalWorkerLaunch({ ...base, cli: "other", otherBinary: "gemini" });
    expect(launch.idleSignal).toBe("output-quiet");
    expect(launch.commandLine).toContain("'gemini' \"$(cat ");
  });

  it("quotes single quotes for the shell", () => {
    expect(shellQuote("a'b")).toBe(`'a'\\''b'`);
  });

  it("maps drivers to CLIs", () => {
    expect(terminalWorkerCliForDriver("claudeAgent")).toEqual({ cli: "claude" });
    expect(terminalWorkerCliForDriver("codex")).toEqual({ cli: "codex" });
    expect(terminalWorkerCliForDriver("cursor")).toEqual({
      cli: "other",
      otherBinary: "cursor-agent",
    });
    expect(terminalWorkerCliForDriver("acpRegistry")).toBeNull();
  });
});

describe("terminal wake typing guard", () => {
  it("waits while the person typed in the last 3 seconds and never types into a busy CLI", () => {
    expect(terminalWakeDelay({ now: 10_000, lastHumanInputAt: null, idle: true })).toBe(0);
    expect(terminalWakeDelay({ now: 10_000, lastHumanInputAt: 9_000, idle: true })).toBe(2_000);
    expect(terminalWakeDelay({ now: 10_000, lastHumanInputAt: 6_000, idle: true })).toBe(0);
    expect(terminalWakeDelay({ now: 10_000, lastHumanInputAt: null, idle: false })).toBe(
      "not-idle",
    );
  });

  it("steps Claude's folder-trust prompt to Yes before pressing Enter", () => {
    const first = squashTerminalText(
      "\u001b[1m❯ No, exit\u001b[0m\r\n  Yes, I\u001b[1Ctrust this folder",
    );
    expect(trustPromptStep("claude", first)).toBe("down");
    expect(
      trustPromptStep("claude", squashTerminalText("  No, exit\r\n❯ Yes, I trust this folder")),
    ).toBe("enter");
    // A redraw that reset the cursor asks for another step down.
    expect(
      trustPromptStep(
        "claude",
        squashTerminalText("❯ Yes, I trust this folder ❯ No, exit  Yes, I trust this folder"),
      ),
    ).toBe("down");
    expect(trustPromptStep("claude", squashTerminalText("Welcome to Claude Code"))).toBeNull();
    expect(trustPromptStep("other", first)).toBeNull();
  });
});
