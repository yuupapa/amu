import { describe, expect, it } from "@effect/vitest";

import {
  codexNotifyInput,
  formatMailNudge,
  parseOrchArgs,
  readToolResult,
  stopHookActive,
} from "./orch.ts";

describe("t3 orch argument parsing", () => {
  it("maps each verb to its tool", () => {
    expect(
      parseOrchArgs(["start", "--task", "fix it", "--role", "reviewer", "--id", "r1"]),
    ).toEqual({
      _tag: "call",
      call: {
        tool: "worker_start",
        arguments: { task: "fix it", role: "reviewer", clientRequestId: "r1" },
      },
    });
    expect(parseOrchArgs(["ask", "--text=which file?", "--wait", "0"])).toEqual({
      _tag: "call",
      call: { tool: "agent_ask", arguments: { question: "which file?", waitSeconds: 0 } },
    });
    expect(parseOrchArgs(["reply", "--message", "mbx_1", "--text-file", "/tmp/a.txt"])).toEqual({
      _tag: "call",
      call: {
        tool: "agent_reply",
        arguments: { messageId: "mbx_1", text: { file: "/tmp/a.txt" } },
      },
    });
    expect(parseOrchArgs(["check"])).toEqual({
      _tag: "call",
      call: { tool: "mailbox_check", arguments: {} },
    });
    expect(
      parseOrchArgs(["done", "--outcome", "succeeded", "--summary", "ok", "--files", "a.ts, b.ts"]),
    ).toEqual({
      _tag: "call",
      call: {
        tool: "worker_done",
        arguments: { outcome: "succeeded", summary: "ok", filesModified: ["a.ts", "b.ts"] },
      },
    });
    expect(parseOrchArgs(["hook", "claude-stop"])).toEqual({ _tag: "hook", kind: "claude-stop" });
    expect(parseOrchArgs([])).toEqual({ _tag: "help" });
  });

  it("refuses unclear input instead of guessing", () => {
    const message = (argv: string[]) => {
      const parsed = parseOrchArgs(argv);
      return parsed._tag === "error" ? parsed.message : null;
    };
    expect(message(["send"])).toContain("--text");
    expect(message(["send", "--text", "a", "--text-file", "b"])).toContain("not both");
    expect(message(["ask", "--text", "q", "--wait", "5000"])).toContain("0 to 3600");
    expect(message(["done", "--outcome", "maybe", "--summary", "x"])).toContain(
      "succeeded or failed",
    );
    expect(message(["check", "--to", "t"])).toContain("does not apply");
    expect(message(["start", "--task", "a", "--task", "b"])).toContain("twice");
    expect(message(["frobnicate"])).toContain("Unknown command");
  });
});

describe("t3 orch output", () => {
  it("reads structured results and tool refusals", () => {
    expect(readToolResult({ structuredContent: { ok: 1 }, content: [] })).toEqual({
      ok: true,
      value: { ok: 1 },
    });
    expect(readToolResult({ content: [{ type: "text", text: '{"a":2}' }] })).toEqual({
      ok: true,
      value: { a: 2 },
    });
    expect(readToolResult({ isError: true, content: [{ type: "text", text: "nope" }] })).toEqual({
      ok: false,
      message: "nope",
    });
  });

  it("nudges Claude to read mail through the tool and stops nudging once it is continuing", () => {
    expect(formatMailNudge(2)).toContain("新着2件");
    expect(formatMailNudge(2)).toContain("mailbox_check");
    expect(stopHookActive('{"stop_hook_active":true}')).toBe(true);
    expect(stopHookActive('{"stop_hook_active":false}')).toBe(false);
    expect(stopHookActive("not json")).toBe(false);
    expect(parseOrchArgs(["hook", "codex-notify", '{"type":"agent-turn-complete"}'])).toEqual({
      _tag: "hook",
      kind: "codex-notify",
      payload: '{"type":"agent-turn-complete"}',
    });
  });

  it("reads the input a Codex turn answered from its notify payload", () => {
    expect(codexNotifyInput('{"type":"agent-turn-complete","input-messages":["a","b"]}')).toBe(
      "a\nb",
    );
    expect(codexNotifyInput('{"type":"agent-turn-complete"}')).toBeUndefined();
    expect(codexNotifyInput("not json")).toBeUndefined();
    expect(codexNotifyInput(undefined)).toBeUndefined();
  });
});
