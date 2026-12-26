import { useLayoutEffect } from "react";
import { themeCssLoadsRemoteFiles } from "@t3tools/shared/themeCss";
import { shouldReduceMotion } from "./themeMotion";
import { THEME_CSS_MAX_LENGTH } from "@t3tools/contracts";

// Validate the complete source before parsing. CSSOM can hide a var() shorthand
// after just one of its longhands is overridden. Never attach a partially
// inspected sheet, even for a live editor preview.
let themeSheet: CSSStyleSheet | undefined;
let appliedCss = "";
let stopped = false;
let decisions = 0;
const bundled = new Set<string>();

// Only the lazy loader of packaged assets registers exact sheet contents.
// A theme name or id from an import is never proof of origin.
export function registerBundledCss(css: string) {
  bundled.add(css);
}

function syncThemeSheet() {
  if (!themeSheet) return;
  const show = decisions === 0 || bundled.has(appliedCss);
  const sheets = document.adoptedStyleSheets;
  if (show !== sheets.includes(themeSheet)) {
    document.adoptedStyleSheets = show
      ? [...sheets, themeSheet]
      : sheets.filter((sheet) => sheet !== themeSheet);
  }
}

// Detach untrusted rules before paint. Sampling rects or hit testing misses
// pseudo-elements, delayed rules and obscured ancestors.
export function protectDecision() {
  decisions++;
  syncThemeSheet();
  return () => {
    decisions--;
    syncThemeSheet();
  };
}

export function useDecisionProtection(active = true) {
  useLayoutEffect(() => (active ? protectDecision() : undefined), [active]);
}

type RuleParent = Pick<CSSStyleSheet, "cssRules" | "deleteRule">;

function limitMotion(style: CSSStyleDeclaration, reduce: boolean) {
  // item() also works for Chromium's CSSPositionTryDescriptors.
  const properties = Array.from({ length: style.length }, (_, index) => style.item(index));
  for (const property of properties) {
    // Tailwind consumes these values as full animation shorthands.
    if (property.startsWith("--animate-")) {
      style.removeProperty(property);
      continue;
    }
    if (!/^(?:-webkit-)?(?:animation|transition)(?:-|$)/.test(property)) continue;
    if (reduce) {
      style.removeProperty(property);
    } else if (property === "animation" || property === "transition") {
      // Some CSSOM implementations enumerate the shorthand, not its longhands.
      style.setProperty(property + "-duration", "200ms", "important");
      if (property === "animation")
        style.setProperty("animation-iteration-count", "1", "important");
    } else if (property.endsWith("iteration-count")) {
      style.setProperty(property, "1", "important");
    } else if (property.endsWith("-duration")) {
      // A pending var() shorthand exposes no duration. Give it a short,
      // finite duration rather than allowing an unbounded animation.
      const duration = style
        .getPropertyValue(property)
        .split(",")
        .map((value) => {
          const match = /^([\d.]+)(ms|s)$/.exec(value.trim());
          if (!match) return "200ms";
          const ms = Number(match[1]) * (match[2] === "s" ? 1000 : 1);
          return String(Math.min(ms, 2000)) + "ms";
        });
      style.setProperty(property, duration.join(", "), "important");
    }
  }
}

function checkRules(parent: RuleParent, reduce: boolean): void {
  for (let index = parent.cssRules.length - 1; index >= 0; index--) {
    const rule = parent.cssRules[index]!;
    if (rule instanceof CSSKeyframesRule) {
      // Never replace the keyframes used by repeating app indicators.
      if (
        reduce ||
        /^(?:spin|ping|pulse|bounce|skeleton|status-pulse|status-ping|live-tool-shine|live-activity-focus(?:-counter)?)$/.test(
          rule.name,
        )
      )
        parent.deleteRule(index);
      else
        for (const frame of rule.cssRules)
          if (frame instanceof CSSKeyframeRule) limitMotion(frame.style, reduce);
      continue;
    }
    const style = "style" in rule && rule.style instanceof CSSStyleDeclaration ? rule.style : null;
    if (style) limitMotion(style, reduce);
    if (
      "cssRules" in rule &&
      "deleteRule" in rule &&
      typeof rule.deleteRule === "function" &&
      rule.cssRules instanceof CSSRuleList
    ) {
      checkRules(rule as CSSGroupingRule, reduce);
    } else if (
      !style &&
      !["CSSPropertyRule", "CSSLayerStatementRule", "CSSNamespaceRule"].includes(
        rule.constructor.name,
      )
    ) {
      parent.deleteRule(index);
    }
  }
}

export function applyThemeCss(css: string | undefined): void {
  if (
    typeof document === "undefined" ||
    typeof CSSStyleSheet === "undefined" ||
    typeof CSSStyleSheet.prototype.replaceSync !== "function"
  )
    return;
  const next = css ?? "";
  const reduce = shouldReduceMotion();
  if (next === appliedCss && reduce === stopped) return;
  let sheet: CSSStyleSheet | undefined;
  if (next && next.length <= THEME_CSS_MAX_LENGTH && !themeCssLoadsRemoteFiles(next)) {
    try {
      sheet = new CSSStyleSheet();
      sheet.replaceSync(next);
      checkRules(sheet, reduce);
    } catch {
      // A malformed rule or an unsupported CSSOM shape must not break startup.
      sheet = undefined;
    }
  }
  if (themeSheet)
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((item) => item !== themeSheet);
  themeSheet = sheet;
  appliedCss = sheet ? next : "";
  stopped = reduce;
  syncThemeSheet();
}

export function refreshThemeMotion(): void {
  applyThemeCss(appliedCss);
}
