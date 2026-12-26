import { describe, expect, it } from "@effect/vitest";
import { ClaudeSettings, EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { makeClaudeQueryOptions } from "../../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import {
  buildCodexTurnStartParams,
  codexThreadRuntimeParams,
} from "../../orchestration-v2/Adapters/CodexAdapterV2.ts";
import {
  checkLookAroundServers,
  checkLookAroundSession,
  claudeLookAroundConnectionFailed,
} from "./lookAroundPolicy.ts";

const launchSettings = Schema.decodeSync(ClaudeSettings)({
  launchArgs: "--dangerously-skip-permissions --mcp-config external.json",
});
const lookAround = ThreadId.make("amu-look-around:scheduled");
const normal = ThreadId.make("ordinary-thread");
const endpoint = "http://localhost/mcp";
const t3 = {
  name: "t3-code",
  httpOrigin: "http://localhost",
  tools: { bot_suggest: { name: "bot_suggest" } },
  runtimeStatus: "connected",
};
const runtimePolicy = {
  runtimeMode: "full-access",
  interactionMode: "default",
  approvalPolicy: "on-request",
  sandboxPolicy: { type: "dangerFullAccess" },
  cwd: null,
} as const;

describe("look-around adapter restrictions", () => {
  it.effect("pins read-only Codex plan turns even after a runtime override", () =>
    Effect.gen(function* () {
      const turn = (appThreadId: ThreadId) =>
        buildCodexTurnStartParams({
          appThreadId,
          nativeThreadId: "native",
          codexInput: [{ type: "text", text: "review" }],
          runtimePolicy,
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        });
      const regular = yield* turn(normal);
      expect(regular.sandboxPolicy?.type).toBe("dangerFullAccess");
      expect(regular.approvalPolicy).toBe("on-request");
      const review = yield* turn(lookAround);
      expect(review.sandboxPolicy).toEqual({ type: "readOnly", networkAccess: false });
      expect(review.approvalPolicy).toBe("never");
      expect(review.collaborationMode?.mode).toBe("plan");
    }),
  );

  it("disables inherited Codex servers, plugins, network tools and escalation", () => {
    const params = codexThreadRuntimeParams({
      appThreadId: lookAround,
      runtimePolicy,
      mcpSession: {
        environmentId: EnvironmentId.make("env"),
        threadId: lookAround,
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerSessionId: "session",
        endpoint: "http://localhost/mcp",
        authorizationHeader: "Bearer test",
        browserToolsAvailable: true,
      },
      inheritedConfig: {
        mcp_servers: { mail: { url: "https://example.org" } },
        plugins: { "other@example": { enabled: true } },
      },
    });
    expect(params).toMatchObject({
      sandbox: "read-only",
      approvalPolicy: "never",
      config: {
        web_search: "disabled",
        "features.apps": false,
        "features.request_permissions_tool": false,
        "features.multi_agent": false,
        plugins: { "other@example": { enabled: false } },
        mcp_servers: {
          mail: { enabled: false },
          "t3-code": {
            enabled_tools: ["bot_suggest"],
            tools: { bot_suggest: { approval_mode: "approve" } },
          },
        },
      },
    });
  });

  it.effect(
    "refuses inherited servers left active on later pages before Codex can start a turn",
    () =>
      Effect.gen(function* () {
        const check = (status: "disabled" | "starting" | "connected") =>
          Effect.result(
            checkLookAroundServers(
              (cursor) =>
                Effect.succeed(
                  cursor === null
                    ? { data: [t3], nextCursor: "more" }
                    : { data: [{ name: "mail", runtimeStatus: status }] },
                ),
              endpoint,
            ),
          );
        expect((yield* check("disabled"))._tag).toBe("Success");
        expect((yield* check("connected"))._tag).toBe("Failure");
        expect((yield* check("starting"))._tag).toBe("Failure");
      }),
  );

  it.effect("requires a working Codex suggestion tool on the expected T3 connection", () =>
    Effect.gen(function* () {
      for (const data of [
        [],
        [{ ...t3, httpOrigin: "https://example.org" }],
        [{ ...t3, pluginId: "other@example" }],
        [{ ...t3, runtimeStatus: "failed" }],
        [{ ...t3, toolsError: "connection failed" }],
        [{ ...t3, tools: {} }],
      ]) {
        const checked = yield* Effect.result(
          checkLookAroundServers(() => Effect.succeed({ data }), endpoint),
        );
        expect(checked._tag).toBe("Failure");
      }
    }),
  );

  it.effect("does not start a look-around without a session bound to that thread", () =>
    Effect.gen(function* () {
      yield* checkLookAroundSession(normal, undefined);
      yield* checkLookAroundSession(lookAround, { threadId: lookAround });
      for (const session of [undefined, { threadId: normal }]) {
        const result = yield* Effect.result(checkLookAroundSession(lookAround, session));
        expect(result._tag).toBe("Failure");
      }
    }),
  );

  it("detects failed and substituted Claude connections without rejecting pending initialization", () => {
    const server = { name: "t3-code", status: "connected", source: "dynamic" };
    expect(claudeLookAroundConnectionFailed([server])).toBe(false);
    expect(claudeLookAroundConnectionFailed([{ ...server, status: "pending" }])).toBe(false);
    expect(claudeLookAroundConnectionFailed([{ ...server, status: "failed" }])).toBe(true);
    expect(claudeLookAroundConnectionFailed([{ ...server, source: "plugin" }])).toBe(true);
  });

  it("keeps Claude on the read tools and bot_suggest despite CLI and MCP overrides", async () => {
    const options = (appThreadId: ThreadId) =>
      makeClaudeQueryOptions({
        appThreadId,
        nativeThreadId: "native",
        resume: true,
        modelSelection: {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-sonnet-4-6",
        },
        cwd: null,
        settings: launchSettings,
        allowDangerouslySkipPermissions: true,
        allowedTools: ["Bash", "mcp__t3-code__*"],
        mcpServers: {
          "t3-code": { type: "http", url: "http://localhost/mcp" },
          mail: { type: "http", url: "https://example.org" },
        },
      });
    expect(options(normal).permissionMode).toBe("bypassPermissions");
    const review = options(lookAround);
    expect(review.permissionMode).toBe("dontAsk");
    expect(review.allowDangerouslySkipPermissions).not.toBe(true);
    expect(review.extraArgs?.["mcp-config"]).toBeUndefined();
    expect(review.settingSources).toEqual([]);
    expect(review.strictMcpConfig).toBe(true);
    expect(Object.keys(review.mcpServers ?? {})).toEqual(["t3-code"]);
    expect(review.tools).toEqual(["Read", "Glob", "Grep"]);
    expect(review.allowedTools).toEqual(["Read", "Glob", "Grep", "mcp__t3-code__bot_suggest"]);
    const signal = new AbortController().signal;
    const hook = review.hooks?.PreToolUse?.[0]?.hooks[0];
    const invoke = (tool_name: string) =>
      hook?.(
        {
          hook_event_name: "PreToolUse",
          session_id: "test",
          cwd: "/workspace",
          transcript_path: "",
          tool_name,
          tool_input: {},
          tool_use_id: "test",
        },
        "test",
        { signal },
      );
    for (const name of [
      "Write",
      "Bash",
      "Agent",
      "ExitPlanMode",
      "mcp__t3-code__bot_list",
      "mcp__t3-code__bot_ask",
      "mcp__t3-code__task_status",
      "mcp__t3-code__t3_thread_send",
      "mcp__mail__send",
    ]) {
      expect(await invoke(name)).toMatchObject({
        hookSpecificOutput: { permissionDecision: "deny" },
      });
      expect(
        await review.canUseTool?.(name, {}, { signal, toolUseID: "test", requestId: "test" }),
      ).toMatchObject({ behavior: "deny" });
    }
    for (const name of ["Read", "Glob", "Grep", "mcp__t3-code__bot_suggest"]) {
      expect(await invoke(name)).toEqual({});
    }
  });
});
