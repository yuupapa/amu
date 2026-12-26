import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import { BotLookAroundInput } from "./bots.ts";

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
