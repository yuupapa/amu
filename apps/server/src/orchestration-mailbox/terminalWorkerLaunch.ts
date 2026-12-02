/**
 * How a worker CLI starts inside an Amu terminal (Settings → Orchestration →
 * "In a terminal"). Pure: it returns the files to write, the environment, and
 * the one shell line to type, and the caller does the I/O.
 *
 * Rules this keeps:
 * - Nothing is written to the CLI's own global config (~/.claude, ~/.codex).
 *   The MCP endpoint and idle hook ride on per-launch flags and files that
 *   live in Amu's own state folder.
 * - The credential travels only in the environment. Config files refer to it
 *   by variable name, and the typed command line never contains it.
 */

export type TerminalWorkerCli = "claude" | "codex" | "other";

export interface TerminalWorkerLaunchInput {
  readonly cli: TerminalWorkerCli;
  /** The CLI's model slug, when one was chosen. */
  readonly model: string | null;
  readonly worktreePath: string;
  /** Folder Amu owns for this worker's launch files. */
  readonly launchDirectory: string;
  /** The worker's whole first prompt (preamble + task). Written to a file, never typed. */
  readonly prompt: string;
  readonly mcpEndpoint: string;
  /** The bare token, without "Bearer ". */
  readonly mcpToken: string;
  /** Absolute command that runs `t3` (the hook and `t3 orch` call it). */
  readonly t3Command: ReadonlyArray<string>;
  /** Binary to start for "other" CLIs, e.g. "gemini". */
  readonly otherBinary?: string;
  /**
   * A CLI ran in this worker's terminal before (its session was closed).
   * Claude Code continues its latest conversation in the worktree.
   */
  readonly resume?: boolean;
}

export interface TerminalWorkerLaunch {
  readonly files: ReadonlyArray<{ readonly path: string; readonly content: string }>;
  readonly env: Readonly<Record<string, string>>;
  /** Typed into the terminal's shell, followed by Enter. */
  readonly commandLine: string;
  /** Whether the CLI tells Amu itself when its turn ends; otherwise Amu falls back to output quiet. */
  readonly idleSignal: "hook" | "output-quiet";
}

export const TERMINAL_WORKER_ENV = {
  endpoint: "T3_ACP_MCP_ENDPOINT",
  authorization: "T3_ACP_MCP_AUTHORIZATION",
  token: "T3_ACP_MCP_TOKEN",
} as const;

/** POSIX single-quote quoting: safe for any byte string in zsh, bash and sh. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

const join = (directory: string, name: string) =>
  directory.endsWith("/") ? `${directory}${name}` : `${directory}/${name}`;

/** TOML basic string, for values passed through Codex's `-c key=value`. */
function tomlString(value: string): string {
  return JSON.stringify(value);
}

export function buildTerminalWorkerLaunch(input: TerminalWorkerLaunchInput): TerminalWorkerLaunch {
  const promptPath = join(input.launchDirectory, "prompt.md");
  const env = {
    [TERMINAL_WORKER_ENV.endpoint]: input.mcpEndpoint,
    [TERMINAL_WORKER_ENV.authorization]: `Bearer ${input.mcpToken}`,
    [TERMINAL_WORKER_ENV.token]: input.mcpToken,
  };
  // `"$(cat …)"` hands the CLI its first prompt as one argument without the
  // prompt ever appearing in the typed line or the shell history.
  const promptArgument = `"$(cat ${shellQuote(promptPath)})"`;
  const t3 = input.t3Command.map(shellQuote).join(" ");
  // `exec` replaces the shell, so the terminal ends when the CLI quits and
  // Amu can tell a finished CLI from one waiting at its prompt.
  const cd = `cd ${shellQuote(input.worktreePath)} && exec `;
  const files: Array<{ path: string; content: string }> = [
    { path: promptPath, content: input.prompt },
  ];

  switch (input.cli) {
    case "claude": {
      const mcpConfigPath = join(input.launchDirectory, "mcp.json");
      const settingsPath = join(input.launchDirectory, "settings.json");
      // Claude Code expands ${VAR} in MCP config, so the file holds names only.
      files.push({
        path: mcpConfigPath,
        content: `${JSON.stringify(
          {
            mcpServers: {
              "t3-code": {
                type: "http",
                url: `\${${TERMINAL_WORKER_ENV.endpoint}}`,
                headers: { Authorization: `\${${TERMINAL_WORKER_ENV.authorization}}` },
              },
            },
          },
          null,
          2,
        )}\n`,
      });
      files.push({
        path: settingsPath,
        content: `${JSON.stringify(
          {
            // Amu's own mailbox tools run without a prompt; every other tool
            // keeps the CLI's normal permission prompts in the visible terminal.
            permissions: { allow: ["mcp__t3-code"] },
            hooks: {
              Stop: [{ hooks: [{ type: "command", command: `${t3} orch hook claude-stop` }] }],
            },
          },
          null,
          2,
        )}\n`,
      });
      const model = input.model === null ? "" : ` --model ${shellQuote(input.model)}`;
      const resume = input.resume === true ? " --continue" : "";
      return {
        files,
        env,
        commandLine: `${cd}claude${model}${resume} --mcp-config ${shellQuote(mcpConfigPath)} --settings ${shellQuote(settingsPath)} ${promptArgument}`,
        idleSignal: "hook",
      };
    }
    case "codex": {
      // A JSON array of strings is also a valid TOML array.
      const notify = JSON.stringify([...input.t3Command, "orch", "hook", "codex-notify"]);
      const configs = [
        `mcp_servers.t3-code.url=${tomlString(input.mcpEndpoint)}`,
        `mcp_servers.t3-code.bearer_token_env_var=${tomlString(TERMINAL_WORKER_ENV.token)}`,
        "mcp_servers.t3-code.tool_timeout_sec=3900",
        `notify=${notify}`,
        // The update prompt selects "Update now" by default, so an Enter Amu
        // presses to send a message would run a global npm install.
        "check_for_update_on_startup=false",
      ];
      const model = input.model === null ? "" : ` -m ${shellQuote(input.model)}`;
      return {
        files,
        env,
        commandLine: `${cd}codex${model} -C ${shellQuote(input.worktreePath)}${configs
          .map((config) => ` -c ${shellQuote(config)}`)
          .join("")} ${promptArgument}`,
        idleSignal: "hook",
      };
    }
    case "other": {
      const binary = input.otherBinary ?? "gemini";
      return {
        files,
        env,
        commandLine: `${cd}${shellQuote(binary)} ${promptArgument}`,
        idleSignal: "output-quiet",
      };
    }
  }
}

/** The one line Amu types when mail is waiting for a terminal worker. */
export function terminalWakeLine(unread: number): string {
  return `新着${unread}件。mailbox_check（または t3 orch check）で読んでください。`;
}

export const TERMINAL_TYPING_GUARD_MS = 3_000;
export const TERMINAL_ENTER_DELAY_MS = 500;

/**
 * Amu types only into a CLI that is idle and that nobody is typing into.
 * Returns how long to wait before trying again, or 0 to type now.
 */
export function terminalWakeDelay(input: {
  readonly now: number;
  readonly lastHumanInputAt: number | null;
  readonly idle: boolean;
}): number | "not-idle" {
  if (!input.idle) return "not-idle";
  if (input.lastHumanInputAt === null) return 0;
  const since = input.now - input.lastHumanInputAt;
  return since >= TERMINAL_TYPING_GUARD_MS ? 0 : TERMINAL_TYPING_GUARD_MS - since;
}

const ANSI_PATTERN =
  /\u001b\[[0-9;?]*[ -\/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[()][0-9A-B]/g;

/**
 * Terminal output reduced to comparable text: escape sequences and all
 * whitespace removed (TUIs often draw spaces as cursor moves), lower case.
 */
export function squashTerminalText(data: string): string {
  return data.replace(ANSI_PATTERN, "").replace(/\s+/g, "").toLowerCase();
}

/**
 * The next key that moves a CLI's folder-trust prompt towards "trust", given
 * the squashed output since Amu last pressed a key, or null to keep waiting.
 * Amu only launches workers in the coordinator's project or in a worktree it
 * made from it, a folder the coordinator already works in, so the worker gets
 * the same trust instead of stalling where nobody looks. It reads the screen
 * before each key because the prompt can redraw and reset its cursor.
 */
export function trustPromptStep(
  cli: TerminalWorkerCli,
  squashedOutput: string,
): "down" | "enter" | null {
  if (cli !== "claude") return null;
  // Claude Code: "❯ No, exit / Yes, I trust this folder"; the cursor starts on "No".
  const yes = squashedOutput.lastIndexOf("❯yes,itrustthisfolder");
  const no = squashedOutput.lastIndexOf("❯no,exit");
  if (yes !== -1 && yes > no) return "enter";
  if (no !== -1 || squashedOutput.includes("yes,itrustthisfolder")) return "down";
  return null;
}

export const TRUST_PROMPT_KEYS = { down: "\u001b[B", enter: "\r" } as const;

/** Binaries for drivers whose CLI has no idle hook; Amu watches their output instead. */
const OTHER_TERMINAL_BINARIES: Readonly<Record<string, string>> = {
  opencode: "opencode",
  cursor: "cursor-agent",
  grok: "grok",
  pi: "pi",
};

/**
 * Which CLI a provider driver maps to in a terminal, or null when Amu has no
 * terminal launch for it (that worker keeps the app runtime).
 */
export function terminalWorkerCliForDriver(
  driver: string,
): { readonly cli: TerminalWorkerCli; readonly otherBinary?: string } | null {
  if (driver === "claudeAgent" || driver === "claude") return { cli: "claude" };
  if (driver === "codex") return { cli: "codex" };
  const binary = OTHER_TERMINAL_BINARIES[driver];
  return binary === undefined ? null : { cli: "other", otherBinary: binary };
}
