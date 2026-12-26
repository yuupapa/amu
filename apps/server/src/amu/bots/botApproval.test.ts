import { expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { botAskApproval, codexBotAskApproval } from "./botApproval.ts";

const first = {
  botId: "project-one",
  task: "見出しを整理して\n本文も確認してください。",
  clientRequestId: "key-one",
};
const second = { botId: "project-two", task: "別件", clientRequestId: "key-two" };
const title = (id: ProjectId) => Effect.succeed(id === first.botId ? "企画担当" : "調査担当");
const request = {
  serverName: "t3-code",
  threadId: "native-thread",
  turnId: "turn",
  mode: "form",
  requestedSchema: { type: "object", properties: {} },
  message: 'Allow the t3-code MCP server to run tool "bot_ask"?',
} as const;
const call = (args: typeof first) => ({
  type: "mcpToolCall" as const,
  server: "t3-code",
  tool: "bot_ask",
  id: args.clientRequestId,
  status: "inProgress" as const,
  arguments: args,
});

it.effect("shows the actual destination and full task for both providers", () =>
  Effect.gen(function* () {
    const expected = "「企画担当」に次の仕事を頼みますか？\n" + first.task;
    expect(yield* botAskApproval(first, title)).toBe(expected);
    expect(yield* codexBotAskApproval(request, [call(first)], title)).toBe(expected);
    expect(
      yield* codexBotAskApproval(
        {
          ...request,
          _meta: { codex_approval_kind: "mcp_tool_call", tool_params: first },
        },
        [call(second), call(first)],
        title,
      ),
    ).toBe(expected);
  }),
);

it.effect("does not guess which of two requests to approve or expose unrelated input", () =>
  Effect.gen(function* () {
    const pending = [call(first), call(second)];
    expect(yield* codexBotAskApproval(request, pending, title)).toContain("確認できません");
    expect(
      yield* codexBotAskApproval(
        {
          ...request,
          _meta: { tool_call_id: "key-two" },
        },
        pending,
        title,
      ),
    ).toBe("「調査担当」に次の仕事を頼みますか？\n別件");
    expect(
      yield* codexBotAskApproval({ ...request, serverName: "other" }, pending, title),
    ).toBeUndefined();
    expect(
      yield* codexBotAskApproval(
        {
          ...request,
          message: 'Allow the t3-code MCP server to run tool "t3_thread_send"?',
        },
        [call(first)],
        title,
      ),
    ).toBeUndefined();
    expect(yield* botAskApproval(first, () => Effect.succeed(undefined))).toContain(first.task);
  }),
);
