// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";

import { EnvironmentThemeFile, environmentThemeFileHasColors } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { THEME_IMPORT_MAX_BYTES, themeCssLoadsRemoteFiles } from "../themeCss.ts";
import credits from "./credits.json" with { type: "json" };
import { RECOMMENDED_THEMES } from "./index.ts";

const decode = Schema.decodeUnknownSync(Schema.fromJsonString(EnvironmentThemeFile));
const themes = new URL("./themes/", import.meta.url);
const sha256 = (data: Uint8Array | string) =>
  NodeCrypto.createHash("sha256").update(data).digest("hex");

describe("recommended theme distribution", () => {
  it("ships only the selected files, with the reviewed licenses in candidate order", () => {
    expect(RECOMMENDED_THEMES.map((entry) => entry.number)).toEqual([
      1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 17, 19, 20, 21, 23, 25, 27, 28, 29, 30,
    ]);
    const slugs = RECOMMENDED_THEMES.map((entry) => entry.slug);
    expect(Object.keys(credits).sort()).toEqual(slugs.toSorted());
    expect(NodeFS.readdirSync(themes).sort()).toEqual(slugs.map((slug) => slug + ".json").sort());
    // Concatenated upstream LICENSE bytes, including the copyright and line endings.
    expect(sha256(slugs.map((slug) => credits[slug].licenseText).join(""))).toBe(
      "e61bbf54e7a7bf3d0e98c53e98b5cfc71c92c1229936790b5b183b4e964afb60",
    );
  });

  it.each(RECOMMENDED_THEMES)("verifies the original, attribution and CSS for $slug", (entry) => {
    const credit = credits[entry.slug];
    const bytes = NodeFS.readFileSync(new URL(entry.slug + ".json", themes));
    expect(sha256(bytes)).toBe(credit.fileSHA256);
    expect(bytes.length).toBeLessThanOrEqual(THEME_IMPORT_MAX_BYTES);
    const original = decode(bytes.toString("utf8"));
    expect(environmentThemeFileHasColors(original)).toBe(true);
    expect(themeCssLoadsRemoteFiles(original.css ?? "")).toBe(false);
    expect(entry.id).toBe(`amu-recommended:${entry.slug}`);
    expect(original.name).toBe(credit.originalName);
    expect(entry.name).toBe(original.name.replace(/ \(Animated\)$/, ""));
    expect(entry.author).toBe(credit.author);
    expect(entry.appearance).toBe(original.appearance);
    expect(entry.canvas).toBe((original.canvas ?? original.colors?.canvas)?.toLowerCase());
    expect(entry.accent).toBe((original.accent ?? original.colors?.accent)?.toLowerCase());
    expect(credit.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(credit.sourceUrl).toContain(`/blob/${credit.commit}/`);
    expect(credit.license).toBe("MIT");
    expect(credit.licenseText).toContain(credit.copyright);
  });

  it("preserves the single Frutiger Horizon wallpaper from the credited commit", () => {
    const entry = credits["frutiger-horizon"];
    expect(Object.values(credits).filter((item) => "backgroundUrl" in item)).toEqual([entry]);
    const wallpaper = new URL(
      "../../../../apps/web/src/recommendedThemes/frutiger-horizon.webp",
      import.meta.url,
    );
    expect(entry.backgroundUrl).toContain(`/blob/${entry.commit}/`);
    expect(sha256(NodeFS.readFileSync(wallpaper))).toBe(entry.backgroundSHA256);
  });
});
