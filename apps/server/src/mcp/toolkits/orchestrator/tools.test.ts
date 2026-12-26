import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts";
import { Tool } from "effect/ai";
import * as Schema from "effect/Schema";

import {
  CreateThreadsTool,
  DelegateTaskTool,
  OrchestratorToolkit,
  ScheduleTaskTool,
  ThreadUpdateTool,
} from "./tools.ts";

describe("orchestrator MCP tool guidance", () => {
  it("accepts an empty report or up to five Bot suggestions and leaves the destination to the caller's scope", () => {
    const decode = Schema.decodeUnknownSync(OrchestratorToolkit.tools.bot_suggest.parametersSchema);
    const item = { title: "確認", reason: "資料が更新された", prompt: "資料を確認する" };
    const items = Array.from({ length: 5 }, () => item);
    assert.deepEqual(decode({ botId: "other", items }), { items });
    assert.deepEqual(decode({ items: [item] }), { items: [item] });
    assert.deepEqual(decode({ items: [] }), { items: [] });
    assert.throws(() => decode({ items: [...items, item] }));
    assert.throws(() => decode({ items: [{ ...item, prompt: " " }] }));
  });

  it("exposes Bot roles and availability without leaking the profile", () => {
    const decode = Schema.decodeUnknownSync(OrchestratorToolkit.tools.bot_list.successSchema);
    const summary = { botId: ProjectId.make("bot-1"), name: "調査", role: "調べる", busy: true };
    assert.deepEqual(decode({ bots: [{ ...summary, memory: "private" }] }), { bots: [summary] });
  });

  it("requires a Bot, a task and a stable retry key without accepting permission overrides", () => {
    const ask = OrchestratorToolkit.tools.bot_ask;
    const decode = Schema.decodeUnknownSync(ask.parametersSchema);
    const request = { botId: "bot-1", task: "資料を調べる", clientRequestId: "attempt-1" };
    assert.deepEqual(decode({ ...request, runtimeMode: "full-access", target: {} }), request);
    assert.throws(() => decode({ botId: "bot-1", task: request.task }));
    assert.throws(() => decode({ ...request, clientRequestId: " " }));
    assert.throws(() => decode({ ...request, task: " " }));
    assert.throws(() => decode({ ...request, botId: " " }));
    assert.deepEqual(
      Tool.getJsonSchemaFromSchema(ask.successSchema),
      Tool.getJsonSchemaFromSchema(OrchestratorToolkit.tools.task_status.successSchema),
    );
  });

  it("directs subagent requests to delegation instead of ordinary threads", () => {
    assert.include(DelegateTaskTool.description ?? "", "child agent/subagent");
    assert.include(DelegateTaskTool.description ?? "", "cross-provider");
    assert.include(CreateThreadsTool.description ?? "", "not delegation");
    assert.include(CreateThreadsTool.description ?? "", "call delegate_task");
    assert.include(DelegateTaskTool.description ?? "", "waitTimedOut");
    assert.include(DelegateTaskTool.description ?? "", "does not cancel the child");
    assert.include(DelegateTaskTool.description ?? "", "keep that taskId");
    assert.include(DelegateTaskTool.description ?? "", "call delegate_task again");
    assert.include(DelegateTaskTool.description ?? "", "childThreadId is backing storage");
    assert.include(
      OrchestratorToolkit.tools.t3_thread_send.description ?? "",
      "a requested follow-up creates a fresh task",
    );
    assert.include(
      OrchestratorToolkit.tools.task_cancel.description ?? "",
      "This includes later child-thread runs, even after the task is terminal",
    );
  });

  it("documents wait timeout as a parent budget, not a child failure", () => {
    const schema = Tool.getJsonSchema(DelegateTaskTool) as {
      readonly properties?: Readonly<
        Record<
          string,
          {
            readonly description?: unknown;
            readonly anyOf?: ReadonlyArray<{ readonly description?: unknown }>;
          }
        >
      >;
    };
    const mode = schema.properties?.mode;
    const timeoutMs = schema.properties?.timeoutMs;
    const modeText = [mode?.description, ...(mode?.anyOf ?? []).map((entry) => entry.description)]
      .filter((value) => typeof value === "string")
      .join(" ");
    const timeoutText = [
      timeoutMs?.description,
      ...(timeoutMs?.anyOf ?? []).map((entry) => entry.description),
    ]
      .filter((value) => typeof value === "string")
      .join(" ");
    assert.include(modeText, "Defaults to async");
    assert.include(timeoutText, "does not cancel the child");
  });

  it("publishes an actionable schedule schema and compatibility string branch", () => {
    const schema = Tool.getJsonSchema(ScheduleTaskTool) as {
      readonly type?: unknown;
      readonly properties?: Readonly<
        Record<string, { readonly description?: unknown; readonly anyOf?: ReadonlyArray<unknown> }>
      >;
    };

    assert.equal(schema.type, "object");
    assert.isString(schema.properties?.schedule?.description);
    assert.isAtLeast(schema.properties?.schedule?.anyOf?.length ?? 0, 2);
    assert.include(ScheduleTaskTool.description ?? "", "STRUCTURED OBJECT");
    assert.include(ScheduleTaskTool.description ?? "", "nextRunAt");
  });

  it("publishes thread metadata actions from an object-root schema", () => {
    const schema = Tool.getJsonSchema(ThreadUpdateTool) as {
      readonly type?: unknown;
      readonly properties?: Readonly<Record<string, unknown>>;
    };

    assert.equal(schema.type, "object");
    assert.hasAllKeys(schema.properties ?? {}, [
      "threadId",
      "action",
      "title",
      "pullRequest",
      "clientRequestId",
    ]);
    assert.include(ThreadUpdateTool.description ?? "", "Workspace and branch changes");
  });
});
