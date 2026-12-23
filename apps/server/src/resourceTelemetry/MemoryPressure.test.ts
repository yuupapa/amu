import { assert, it } from "@effect/vitest";

import { parseDarwinPressure } from "./MemoryPressure.ts";

it.each([
  ["1\n", "normal"],
  ["2\n", "warning"],
  ["4\n", "critical"],
  ["", "unknown"],
  ["abc", "unknown"],
  ["3", "unknown"],
] as const)("reads the macOS pressure level %j as %s", (output, level) => {
  assert.equal(parseDarwinPressure(output), level);
});
