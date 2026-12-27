import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import { Bot, BotLookAroundInput, BotUpdateInput } from "./bots.ts";

describe("Bot look-around schedules", () => {
  it("accepts defaults, fixed times and valid intervals, never webhooks", () => {
    const decode = Schema.decodeUnknownSync(BotLookAroundInput);
    const settings = { botId: "bot", enabled: true };
    expect(decode(settings)).toEqual(settings);
    for (const schedule of [
      { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] },
      { type: "interval", everyMs: 60_000 },
    ]) {
      expect(decode({ ...settings, schedule }).schedule).toEqual(schedule);
    }
    for (const schedule of [
      { type: "webhook" },
      { type: "interval", everyMs: 59_999 },
      { type: "fixed_time", timeOfDay: "25:00" },
    ]) {
      expect(() => decode({ ...settings, schedule })).toThrow();
    }
  });
});

it("reads old and new Bot lists and tolerates future or malformed appearances", () => {
  const { appearance: _field, ...oldFields } = Bot.fields;
  const old = Schema.Array(Schema.Struct(oldFields));
  const current = Schema.Array(Bot);
  const bot = {
    id: "bot",
    name: "参謀",
    workspaceRoot: "/bot",
    homeThreadId: null,
    modelSelection: { instanceId: "codex", model: "test" },
    runtimeMode: "auto",
    folderStatus: "ok",
    lookAround: { enabled: false, taskId: null },
    createdAt: "2026-12-27T00:00:00.000Z",
  };
  const appearance = { color: "mint", face: "round", prop: "fan" };
  expect(Schema.decodeUnknownSync(current)([bot])).toEqual([bot]);
  const payload = Schema.decodeUnknownSync(current)([{ ...bot, appearance }]);
  expect(payload[0]?.appearance).toEqual(appearance);
  expect(Schema.decodeUnknownSync(old)(Schema.encodeSync(current)(payload))).toEqual([bot]);
  for (const bad of ["broken", { ...appearance, prop: "future" }])
    expect(
      Schema.decodeUnknownSync(current)([{ ...bot, appearance: bad }])[0]?.appearance,
    ).toBeNull();
  const update = Schema.decodeUnknownSync(BotUpdateInput);
  expect(update({ botId: "bot" })).not.toHaveProperty("appearance");
  expect(update({ botId: "bot", appearance: null }).appearance).toBeNull();
});
