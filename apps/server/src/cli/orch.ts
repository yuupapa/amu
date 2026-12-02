/**
 * `t3 orch` — the orchestration tools as short shell commands, for CLIs that
 * run in an Amu terminal and for agents without MCP. Each verb is one call to
 * the t3-code MCP endpoint named by T3_ACP_MCP_ENDPOINT and
 * T3_ACP_MCP_AUTHORIZATION, which Amu puts in the worker's environment (the
 * credential never appears on the command line).
 *
 * Long text goes through `--text-file` / `--task-file` so agents never need
 * heredocs. Dispatched from the bin.ts fast path: keep imports light.
 */
// @effect-diagnostics-next-line nodeBuiltinImport:off -- a fast-path CLI reading one text file; the Effect platform layer would add startup time.
import * as NodeFs from "node:fs/promises";

import * as Effect from "effect/Effect";

import { callAcpMcpTool } from "../mcp/AcpMcpStdioBridge.ts";

export const ORCH_USAGE = `Usage: t3 orch <command> [options]

Coordinator:
  start  --task <text> | --task-file <path> [--title <t>] [--role <r>]
         [--workspace new|current] [--id <request-id>]
  send   --to <thread-id> --text <text> | --text-file <path> [--id <request-id>]
  reply  --message <question-id> --text <text> | --text-file <path> [--id <request-id>]

Worker:
  ask    --text <question> | --text-file <path> [--wait <seconds>] [--id <request-id>]
  send   --text <text> | --text-file <path>            (to your coordinator)
  done   --outcome succeeded|failed --summary <text> | --summary-file <path>
         [--files a,b] [--commits sha1,sha2] [--report <path>] [--id <request-id>]

Both:
  check  [--id <request-id>]    read new mail once; never poll, Amu wakes you
  hook claude-stop              Claude Code Stop hook (Amu terminal workers)
  hook codex-notify <json>      Codex notify hook (Amu terminal workers)

Output is JSON on stdout. A failed call prints the reason on stderr and exits 1.
`;

export interface OrchCall {
  readonly tool: string;
  readonly arguments: Record<string, unknown>;
}

export type OrchParse =
  | { readonly _tag: "call"; readonly call: OrchCall }
  | { readonly _tag: "hook"; readonly kind: "claude-stop" }
  | { readonly _tag: "hook"; readonly kind: "codex-notify"; readonly payload?: string }
  | { readonly _tag: "help" }
  | { readonly _tag: "error"; readonly message: string };

const VALUE_FLAGS = new Set([
  "task",
  "task-file",
  "title",
  "role",
  "workspace",
  "id",
  "to",
  "text",
  "text-file",
  "message",
  "wait",
  "outcome",
  "summary",
  "summary-file",
  "files",
  "commits",
  "report",
]);

type Flags = Map<string, string>;

function parseFlags(args: ReadonlyArray<string>): Flags | string {
  const flags: Flags = new Map();
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (!arg.startsWith("--")) return `Unexpected argument: ${arg}`;
    const eq = arg.indexOf("=");
    const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    if (!VALUE_FLAGS.has(name)) return `Unknown option: --${name}`;
    const value = eq === -1 ? args[index + 1] : arg.slice(eq + 1);
    if (value === undefined) return `--${name} needs a value`;
    if (eq === -1) index += 1;
    if (flags.has(name)) return `--${name} was given twice`;
    flags.set(name, value);
  }
  return flags;
}

const list = (value: string | undefined) =>
  value === undefined
    ? undefined
    : value
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item.length > 0);

function withOptional(
  base: Record<string, unknown>,
  optional: Record<string, unknown>,
): Record<string, unknown> {
  const out = { ...base };
  for (const [key, value] of Object.entries(optional)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/**
 * Turns argv (after `orch`) into one tool call. File flags are returned as
 * `{ file }` markers that {@link resolveOrchFiles} reads, so parsing stays pure.
 */
export function parseOrchArgs(argv: ReadonlyArray<string>): OrchParse {
  const [verb, ...rest] = argv;
  if (verb === undefined || verb === "help" || verb === "--help" || verb === "-h") {
    return { _tag: "help" };
  }
  if (verb === "hook") {
    if (rest[0] === "claude-stop" && rest.length === 1)
      return { _tag: "hook", kind: "claude-stop" };
    // Codex appends one JSON argument describing the finished turn.
    if (rest[0] === "codex-notify" && rest.length <= 2) {
      return rest[1] === undefined
        ? { _tag: "hook", kind: "codex-notify" }
        : { _tag: "hook", kind: "codex-notify", payload: rest[1] };
    }
    return { _tag: "error", message: "Usage: t3 orch hook claude-stop | codex-notify [json]" };
  }
  const flags = parseFlags(rest);
  if (typeof flags === "string") return { _tag: "error", message: flags };
  const text = (name: string): string | { file: string } | undefined => {
    const inline = flags.get(name);
    const file = flags.get(`${name}-file`);
    if (inline !== undefined && file !== undefined) return undefined;
    return file !== undefined ? { file } : inline;
  };
  const both = (name: string) => flags.has(name) && flags.has(`${name}-file`);
  const requireText = (name: string) => {
    if (both(name)) return `Give --${name} or --${name}-file, not both`;
    if (text(name) === undefined) return `--${name} or --${name}-file is required`;
    return null;
  };
  const id = flags.get("id");
  const allowed = (names: ReadonlyArray<string>) => {
    for (const name of flags.keys()) {
      if (!names.includes(name)) return `--${name} does not apply to "${verb}"`;
    }
    return null;
  };
  const call = (tool: string, args: Record<string, unknown>, names: ReadonlyArray<string>) => {
    const problem = allowed(names);
    return problem === null
      ? ({ _tag: "call", call: { tool, arguments: args } } as const)
      : ({ _tag: "error", message: problem } as const);
  };

  switch (verb) {
    case "start": {
      const missing = requireText("task");
      if (missing) return { _tag: "error", message: missing };
      const workspace = flags.get("workspace");
      if (workspace !== undefined && workspace !== "new" && workspace !== "current") {
        return { _tag: "error", message: "--workspace must be new or current" };
      }
      return call(
        "worker_start",
        withOptional(
          { task: text("task") },
          {
            title: flags.get("title"),
            role: flags.get("role"),
            workspace,
            clientRequestId: id,
          },
        ),
        ["task", "task-file", "title", "role", "workspace", "id"],
      );
    }
    case "send": {
      const missing = requireText("text");
      if (missing) return { _tag: "error", message: missing };
      return call(
        "agent_send",
        withOptional({ text: text("text") }, { to: flags.get("to"), clientRequestId: id }),
        ["to", "text", "text-file", "id"],
      );
    }
    case "ask": {
      const missing = requireText("text");
      if (missing) return { _tag: "error", message: missing };
      const wait = flags.get("wait");
      const waitSeconds = wait === undefined ? undefined : Number(wait);
      if (
        waitSeconds !== undefined &&
        (!Number.isInteger(waitSeconds) || waitSeconds < 0 || waitSeconds > 3_600)
      ) {
        return { _tag: "error", message: "--wait must be a whole number from 0 to 3600" };
      }
      return call(
        "agent_ask",
        withOptional(
          { question: text("text") },
          { to: flags.get("to"), waitSeconds, clientRequestId: id },
        ),
        ["to", "text", "text-file", "wait", "id"],
      );
    }
    case "reply": {
      const missing = requireText("text");
      if (missing) return { _tag: "error", message: missing };
      const messageId = flags.get("message");
      if (messageId === undefined) return { _tag: "error", message: "--message is required" };
      return call(
        "agent_reply",
        withOptional({ messageId, text: text("text") }, { clientRequestId: id }),
        ["message", "text", "text-file", "id"],
      );
    }
    case "check":
      return call("mailbox_check", withOptional({}, { clientRequestId: id }), ["id"]);
    case "done": {
      const outcome = flags.get("outcome");
      if (outcome !== "succeeded" && outcome !== "failed") {
        return { _tag: "error", message: "--outcome must be succeeded or failed" };
      }
      const missing = requireText("summary");
      if (missing) return { _tag: "error", message: missing };
      return call(
        "worker_done",
        withOptional(
          { outcome, summary: text("summary") },
          {
            filesModified: list(flags.get("files")),
            commits: list(flags.get("commits")),
            reportPath: flags.get("report"),
            clientRequestId: id,
          },
        ),
        ["outcome", "summary", "summary-file", "files", "commits", "report", "id"],
      );
    }
    default:
      return { _tag: "error", message: `Unknown command: ${verb}` };
  }
}

/** Replaces `{ file }` markers with the file's text. */
export async function resolveOrchFiles(call: OrchCall): Promise<OrchCall> {
  const resolved: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(call.arguments)) {
    if (typeof value === "object" && value !== null && "file" in value) {
      resolved[key] = await NodeFs.readFile(String((value as { file: string }).file), "utf8");
    } else {
      resolved[key] = value;
    }
  }
  return { tool: call.tool, arguments: resolved };
}

interface ToolResultShape {
  readonly isError?: boolean;
  readonly structuredContent?: unknown;
  readonly content?: ReadonlyArray<{ readonly type?: string; readonly text?: string }>;
}

/** The tool's JSON payload, or the error text when the tool refused. */
export function readToolResult(
  result: unknown,
):
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly message: string } {
  const shaped = (result ?? {}) as ToolResultShape;
  const text = (shaped.content ?? [])
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text!)
    .join("\n");
  if (shaped.isError === true) return { ok: false, message: text || "The tool call failed." };
  if (shaped.structuredContent !== undefined) return { ok: true, value: shaped.structuredContent };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: true, value: text };
  }
}

/**
 * The reason Claude's Stop hook gives for continuing. It names the count and
 * how to read, instead of carrying the mail itself: reading through the tool
 * marks mail read only once it is in Claude's context, so nothing is lost if
 * the hook dies after the server answers.
 */
export function formatMailNudge(unread: number): string {
  return `Amu: 新着${unread}件。mailbox_check（または t3 orch check）で読んでから続けてください。`;
}

/** Whether Claude's Stop hook input says it is already continuing because of a Stop hook. */
/** The user input a Codex `agent-turn-complete` notification answered, if it says. */
export function codexNotifyInput(payload: string | undefined): string | undefined {
  if (payload === undefined) return undefined;
  try {
    const parsed = JSON.parse(payload) as { readonly "input-messages"?: unknown };
    const messages = parsed["input-messages"];
    if (!Array.isArray(messages)) return undefined;
    const text = messages
      .filter((message): message is string => typeof message === "string")
      .join("\n");
    return text.trim() === "" ? undefined : text.slice(0, 20_000);
  } catch {
    return undefined;
  }
}

export function stopHookActive(stdinText: string): boolean {
  try {
    const parsed = JSON.parse(stdinText) as { stop_hook_active?: unknown };
    return parsed.stop_hook_active === true;
  } catch {
    return false;
  }
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function callTool(endpoint: string, authorization: string, call: OrchCall) {
  const result = await Effect.runPromise(
    callAcpMcpTool({ endpoint, authorization, tool: call.tool, arguments: call.arguments }),
  );
  return readToolResult(result);
}

export async function runOrchCli(argv: ReadonlyArray<string>): Promise<void> {
  const parsed = parseOrchArgs(argv);
  if (parsed._tag === "help") {
    process.stdout.write(ORCH_USAGE);
    return;
  }
  if (parsed._tag === "error") {
    process.stderr.write(`${parsed.message}\n\n${ORCH_USAGE}`);
    process.exitCode = 2;
    return;
  }
  const endpoint = process.env.T3_ACP_MCP_ENDPOINT;
  const authorization = process.env.T3_ACP_MCP_AUTHORIZATION;
  if (endpoint === undefined || authorization === undefined) {
    if (parsed._tag === "hook") return; // Not an Amu worker terminal: let the CLI stop.
    process.stderr.write(
      "t3 orch runs inside an Amu worker or coordinator; T3_ACP_MCP_ENDPOINT and T3_ACP_MCP_AUTHORIZATION are not set.\n",
    );
    process.exitCode = 2;
    return;
  }
  try {
    if (parsed._tag === "hook") {
      // A hook failure must never trap the CLI, so every path ends quietly.
      if (parsed.kind === "claude-stop") {
        const continuing = stopHookActive(await readStdin());
        const peek = await callTool(endpoint, authorization, {
          tool: "mailbox_check",
          arguments: { peek: true },
        });
        const unread = peek.ok ? Number((peek.value as { unread?: unknown }).unread ?? 0) : 0;
        // One nudge per stop: if Claude stops again without reading, let it
        // stop; Amu's own wake brings the mail back on the next turn.
        if (unread > 0 && !continuing) {
          process.stdout.write(
            `${JSON.stringify({ decision: "block", reason: formatMailNudge(unread) })}\n`,
          );
          return;
        }
      }
      // The turn really ended: tell Amu this terminal worker is idle. Codex
      // names the input it answered, so Amu can ignore a late signal from an
      // interrupted turn.
      const inputText =
        parsed.kind === "codex-notify" ? codexNotifyInput(parsed.payload) : undefined;
      await callTool(endpoint, authorization, {
        tool: "worker_idle",
        arguments: inputText === undefined ? {} : { inputText },
      });
      return;
    }
    const call = await resolveOrchFiles(parsed.call);
    const result = await callTool(endpoint, authorization, call);
    if (!result.ok) {
      process.stderr.write(`${result.message}\n`);
      process.exitCode = 1;
      return;
    }
    process.stdout.write(`${JSON.stringify(result.value)}\n`);
  } catch (error) {
    if (parsed._tag === "hook") return;
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
