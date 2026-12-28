import { describe, expect, it } from "vite-plus/test";

import { isNarrowSplitPane, SPLIT_PANE_NARROW_WIDTH_PX } from "./ChatPaneContext";

describe("isNarrowSplitPane", () => {
  it("is narrow only below the width in a split view", () => {
    expect(isNarrowSplitPane({ isSplit: true, widthPx: SPLIT_PANE_NARROW_WIDTH_PX - 1 })).toBe(
      true,
    );
    expect(isNarrowSplitPane({ isSplit: true, widthPx: SPLIT_PANE_NARROW_WIDTH_PX })).toBe(false);
    expect(isNarrowSplitPane({ isSplit: true, widthPx: null })).toBe(false);
    expect(isNarrowSplitPane({ isSplit: false, widthPx: 200 })).toBe(false);
  });
});
