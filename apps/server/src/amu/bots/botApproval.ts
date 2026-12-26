import { OrchestratorMcpBotAskInput } from "@t3tools/contracts";
import type { McpProviderSessionConfig } from "@t3tools/provider-core/server/mcpSession";
import type { McpServerElicitationRequestParams } from "effect-codex-app-server/schema";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { CodexDynamicToolItem } from "../../orchestration-v2/Adapters/CodexAdapterV2.ts";

type ResolveTitle = McpProviderSessionConfig["resolveProjectTitle"];
const decodeAsk = Schema.decodeUnknownOption(
  Schema.Struct({
    botId: OrchestratorMcpBotAskInput.fields.botId,
    task: OrchestratorMcpBotAskInput.fields.task,
  }),
);
const decodeMeta = Schema.decodeUnknownOption(
  Schema.Struct({
    tool_name: Schema.optional(Schema.String),
    tool_call_id: Schema.optional(Schema.String),
    tool_params: Schema.optional(Schema.Unknown),
    arguments: Schema.optional(Schema.Unknown),
  }),
);

export const botAskApproval = Effect.fnUntraced(function* (args: unknown, resolve: ResolveTitle) {
  const ask = Option.getOrUndefined(decodeAsk(args));
  if (!ask)
    return "Bot への依頼先と内容を確認できません。依頼を拒否して、1件ずつ頼み直してください。";
  const name = resolve ? yield* resolve(ask.botId) : undefined;
  return name
    ? `「${name}」に次の仕事を頼みますか？\n${ask.task}`
    : `依頼先の Bot 名を確認できません。\n${ask.task}`;
});

// Codex may put the arguments on the tool's start event instead of the
// approval. Never show a different concurrent call's task for this decision.
export const codexBotAskApproval = Effect.fnUntraced(function* (
  request: McpServerElicitationRequestParams,
  running: Iterable<CodexDynamicToolItem> | undefined,
  resolve: ResolveTitle,
) {
  if (request.serverName !== "t3-code" || request.mode === "url") return;
  const meta = Option.getOrUndefined(decodeMeta(request._meta));
  const tool =
    meta?.tool_name ??
    request.message.match(/^Allow the t3-code MCP server to run tool "([^"]+)"\?$/)?.[1];
  if (tool !== "bot_ask") return;
  for (const input of [meta?.tool_params, meta?.arguments]) {
    if (Option.isSome(decodeAsk(input))) return yield* botAskApproval(input, resolve);
  }
  const calls = Array.from(running ?? []).filter(
    (item) =>
      item.type === "mcpToolCall" &&
      item.server === request.serverName &&
      item.tool === tool &&
      (meta?.tool_call_id === undefined || item.id === meta.tool_call_id),
  );
  return yield* botAskApproval(calls.length === 1 ? calls[0]?.arguments : undefined, resolve);
});
