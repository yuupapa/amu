import { describe, expect, it } from "vite-plus/test";

import { rebaseProfileDraft } from "./botProfileDraft";

describe("rebaseProfileDraft", () => {
  const base = { soul: "調査", memory: "月曜", revision: "a" };
  const latest = { soul: "整理", memory: "火曜", revision: "b" };

  it("preserves the edited role and picks up the Bot's new memory when retrying", () => {
    expect(rebaseProfileDraft({ base, soul: "翻訳", memory: "月曜" }, latest)).toEqual({
      base: latest,
      soul: "翻訳",
      memory: "火曜",
    });
  });

  it("preserves an intentional empty field and leaves an unrelated role edit alone", () => {
    expect(rebaseProfileDraft({ base, soul: "調査", memory: "" }, latest)).toEqual({
      base: latest,
      soul: "整理",
      memory: "",
    });
  });
});
