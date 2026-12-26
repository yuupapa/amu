import type { HookCallback, Options } from "@anthropic-ai/claude-agent-sdk";
import type { McpProviderSessionConfig } from "@t3tools/provider-core/server/mcpSession";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import { isLookAroundThread, lookAroundPrompt } from "./lookAround.ts";

const claudeReadTools = ["Read", "Glob", "Grep"];
const suggestionTool = "mcp__t3-code__bot_suggest";
const denial = "見回り中は資料の読み取りと提案だけができます。";

export class LookAroundUnavailable extends Data.TaggedError("LookAroundUnavailable") {
  override get message() {
    return "見回り用の接続を確認できませんでした。安全のため、今回の見回りを中止しました。";
  }
}

export function checkLookAroundSession(
  threadId: string,
  session: Pick<McpProviderSessionConfig, "threadId"> | undefined,
) {
  return isLookAroundThread(threadId) && session?.threadId !== threadId
    ? Effect.fail(new LookAroundUnavailable())
    : Effect.void;
}

export function claudeLookAroundConnectionFailed(
  servers: ReadonlyArray<{ name: string; status: string; source?: string | undefined }>,
) {
  const t3 = servers.find((server) => server.name === "t3-code");
  return (
    !t3 ||
    (t3.source !== undefined && t3.source !== "dynamic") ||
    ["failed", "needs-auth", "disabled"].includes(t3.status)
  );
}

// Claude may skip canUseTool for a tool that is already approved.
const checkClaudeTool: HookCallback = async (input) => {
  if (input.hook_event_name === "PreToolUse") {
    const server = input.mcp_server;
    if (!server && claudeReadTools.includes(input.tool_name)) return {};
    if (
      input.tool_name === suggestionTool &&
      (!server || (server.source === "dynamic" && server.name === "t3-code"))
    )
      return {};
  }
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: denial,
    },
  };
};

export function claudeLookAroundOptions(servers: Options["mcpServers"]) {
  const t3 = servers?.["t3-code"];
  return {
    tools: [...claudeReadTools],
    allowedTools: [...claudeReadTools, suggestionTool],
    // Plan mode tells Claude it cannot save a suggestion. Deny every tool
    // outside the explicit allowlist without requesting an approval.
    permissionMode: "dontAsk",
    allowDangerouslySkipPermissions: false,
    strictMcpConfig: true,
    mcpServers: t3 ? { "t3-code": t3 } : {},
    settingSources: [],
    skills: [],
    extraArgs: {},
    hooks: { PreToolUse: [{ hooks: [checkClaudeTool] }] },
    canUseTool: async () => ({ behavior: "deny", message: denial }),
    systemPrompt: { type: "preset", preset: "claude_code", append: lookAroundPrompt },
  } satisfies Options;
}

export const codexLookAroundPolicy = {
  runtimeMode: "approval-required",
  interactionMode: "plan",
  approvalPolicy: "never",
  sandboxPolicy: { type: "readOnly", networkAccess: false },
} as const;

// Codex merges thread overrides with user and project tables. Disable entries
// by name without copying credentials or changing the user's config files.
function disabledEntries(value: Schema.Json | undefined) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.keys(value).map((name) => [name, { enabled: false }]));
}

export function codexLookAroundParams(
  session: McpProviderSessionConfig | undefined,
  config: Readonly<Record<string, Schema.Json>> | undefined,
) {
  return {
    sandbox: "read-only",
    approvalPolicy: "never",
    config: {
      web_search: "disabled",
      "features.apps": false,
      "features.hooks": false,
      "features.multi_agent": false,
      "features.request_permissions_tool": false,
      "features.remote_plugin": false,
      "features.skill_mcp_dependency_install": false,
      "features.memories": false,
      "features.standalone_web_search": false,
      plugins: disabledEntries(config?.plugins),
      mcp_servers: {
        ...disabledEntries(config?.mcp_servers),
        ...(session
          ? {
              "t3-code": {
                url: session.endpoint,
                http_headers: { Authorization: session.authorizationHeader },
                enabled: true,
                enabled_tools: ["bot_suggest"],
                // Exposure alone still requires confirmation, which the
                // unattended read-only turn cannot ask for.
                tools: { bot_suggest: { approval_mode: "approve" } },
              },
            }
          : {}),
      },
    },
  } as const;
}

interface ServerPage {
  readonly data: ReadonlyArray<{
    readonly name: string;
    readonly runtimeStatus?: string | null;
    readonly pluginId?: string | null;
    readonly httpOrigin?: string | null;
    readonly toolsError?: string | null;
    readonly tools?: Readonly<Record<string, { readonly name: string }>>;
  }>;
  readonly nextCursor?: string | null;
}

// A managed plugin may still contribute a server after the overrides above.
export function checkLookAroundServers<E>(
  list: (cursor: string | null) => Effect.Effect<ServerPage, E>,
  endpoint: string,
) {
  return Effect.gen(function* () {
    const origin = URL.parse(endpoint)?.origin;
    let found = false;
    let cursor: string | null = null;
    do {
      const page: ServerPage = yield* list(cursor).pipe(
        Effect.mapError(() => new LookAroundUnavailable()),
      );
      for (const server of page.data) {
        if (server.runtimeStatus === "disabled") continue;
        if (
          found ||
          server.name !== "t3-code" ||
          server.pluginId != null ||
          !origin ||
          (server.httpOrigin !== undefined && server.httpOrigin !== origin) ||
          (server.runtimeStatus != null && server.runtimeStatus !== "connected") ||
          server.toolsError != null ||
          !Object.values(server.tools ?? {}).some((tool) => tool.name === "bot_suggest")
        ) {
          return yield* new LookAroundUnavailable();
        }
        found = true;
      }
      cursor = page.nextCursor ?? null;
    } while (cursor !== null);
    if (!found) return yield* new LookAroundUnavailable();
  });
}
