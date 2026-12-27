import { it, expect } from "vite-plus/test";
import { phonePairUrl, pairDestination } from "./pair";
it("only permits the local phone page after pairing", () => {
  expect(phonePairUrl("https://host.example:8081", "test")).toBe(
    "https://host.example:8081/pair?returnTo=%2Fm#token=test",
  );
  expect(pairDestination("/m")).toBe("/m");
  for (const value of [
    "https://example.org",
    "//example.org",
    "/m?next=evil",
    "/m/../",
    null,
    ["/m"],
  ])
    expect(pairDestination(value)).toBe("/");
});
