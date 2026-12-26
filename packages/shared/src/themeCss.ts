import { tokenize, TokenType } from "@csstools/css-tokenizer";
import { THEME_COLOR_ROLES } from "./themePalettes.ts";

export const THEME_IMPORT_MAX_BYTES = 1024 * 1024;

// Only static embedded images and references inside the current document are
// useful to a theme. A nested animation has its own timeline, beyond the reach
// of the document's reduced-motion settings.
function isLocalImage(address: string): boolean {
  if (address.startsWith("#")) return true;
  const comma = address.indexOf(",");
  if (comma < 0) return false;
  const mime = address.slice(0, comma).toLowerCase();
  if (!/^data:image\/(?:png|jpeg|webp|svg\+xml)(?:;charset=utf-8)?(?:;base64)?$/.test(mime))
    return false;
  try {
    const payload = address.slice(comma + 1);
    const bytes = mime.endsWith(";base64") ? atob(payload) : decodeURIComponent(payload);
    if (mime.startsWith("data:image/svg+xml")) {
      // Keep literal SVG gradients, including url(#id), but not scripts,
      // stylesheets or nested images. No XML entities or CSS escapes.
      const svg = bytes.replace(/<!--[\s\S]*?-->/g, "");
      return !/<(?:[^>\s:]+:)?(?:animate\w*|set|discard|style|script|image|feImage|foreignObject|use)\b|\bhref\s*=\s*["\x27](?!#)|<!ENTITY|<\?|&#|\\|\b(?:animation|transition)\b|@import|url\(\s*["']?(?!["'#\s])/i.test(
        svg,
      );
    }
    if (mime.startsWith("data:image/jpeg")) return bytes.startsWith("\xff\xd8\xff");
    if (mime.startsWith("data:image/webp")) {
      return bytes.startsWith("RIFF") && bytes.slice(8, 12) === "WEBP" && !bytes.includes("ANIM");
    }
    return bytes.startsWith("\x89PNG\r\n\x1a\n") && !bytes.includes("acTL");
  } catch {
    return false;
  }
}

/**
 * Shared admission check. Inspect the original token stream, before CSSOM
 * hides overridden shorthand values. CSS escapes are decoded by the tokenizer,
 * and nested functions (including var() fallbacks) are visited unconditionally.
 */
export function themeCssLoadsRemoteFiles(css: string): boolean {
  const tokens = tokenize({ css });
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    switch (token[0]) {
      case TokenType.BadURL:
      case TokenType.BadString:
        return true;
      case TokenType.AtKeyword:
        if (/^(?:import|font-face|document|-moz-document)$/i.test(token[4].value)) return true;
        break;
      case TokenType.URL:
        if (!isLocalImage(token[4].value)) return true;
        break;
      case TokenType.Function: {
        const name = token[4].value.toLowerCase();
        if (/^(?:-webkit-)?(?:image-set|image|src|paint)$/.test(name)) return true;
        if (name !== "url") break;
        // A quoted URL is a function followed by a string. Accept no dynamic
        // address, modifiers or unexpected trailing tokens.
        const next = () => {
          let part = tokens[++index];
          while (part?.[0] === TokenType.Whitespace || part?.[0] === TokenType.Comment) {
            part = tokens[++index];
          }
          return part;
        };
        const address = next();
        if (
          address?.[0] !== TokenType.String ||
          !isLocalImage(address[4].value) ||
          next()?.[0] !== TokenType.CloseParen
        )
          return true;
        break;
      }
    }
  }
  return false;
}

/**
 * Selectors that theme CSS may rely on. Other class names are Tailwind utilities and change
 * between releases. themeCssHooks.test.ts in apps/web fails when one of these leaves the source.
 */
export const THEME_CSS_HOOKS = [
  { selector: '[data-slot="sidebar"]', styles: "app sidebar" },
  { selector: '[data-slot="sidebar-inner"]', styles: "sidebar surface" },
  { selector: "[data-thread-item]", styles: "sidebar thread row" },
  {
    selector: '[data-slot="project-monogram"]',
    styles: "project icon with letters; its svg holds the tile",
  },
  { selector: "[data-chat-header]", styles: "chat header" },
  { selector: '[data-workspace-area="conversation"]', styles: "chat area, behind the messages" },
  { selector: ".messages-timeline-scroll", styles: "chat scroller" },
  { selector: "[data-timeline-row-kind]", styles: 'chat row, such as ="message" or ="work"' },
  { selector: '[data-message-role="user"]', styles: "user message row" },
  { selector: "[data-user-message-bubble]", styles: "user message bubble" },
  { selector: '[data-message-role="assistant"]', styles: "assistant message row" },
  { selector: ".chat-markdown", styles: "assistant text" },
  { selector: ".chat-markdown-codeblock", styles: "code block" },
  { selector: "[data-chat-composer-form]", styles: "composer" },
  { selector: '[data-slot="composer-host"]', styles: "composer card" },
  { selector: ".composer-tiptap", styles: "composer text" },
  { selector: "[data-thread-details-card]", styles: "thread details card" },
  { selector: "[data-thread-terminal-drawer]", styles: "terminal drawer" },
  { selector: "[data-settings-page-scroll]", styles: "settings page" },
  { selector: '[data-slot="button"]', styles: "button" },
  { selector: '[data-slot="input"]', styles: "text input" },
  { selector: '[data-slot="switch"]', styles: "switch" },
  { selector: '[data-slot="select-trigger"]', styles: "select" },
  { selector: '[data-slot="dialog-popup"]', styles: "dialog" },
  { selector: '[data-slot="popover-popup"]', styles: "popover" },
  { selector: '[data-slot="menu-popup"]', styles: "menu" },
  { selector: '[data-slot="tooltip-popup"]', styles: "tooltip" },
  { selector: '[data-slot="scroll-area-scrollbar"]', styles: "overlay scrollbar" },
  { selector: '[data-slot="scroll-area-thumb"]', styles: "overlay scrollbar thumb" },
] as const;

/** What an agent needs to restyle the app. `t3_theme_read` returns it. */
export const THEME_GUIDE = [
  "Themes restyle T3 Code on web and desktop. Mobile can use the published colors only.",
  "",
  "Colors: `canvas` and `accent` (hex) derive a full palette. `colors` overrides single roles, and `variants.light` or `variants.dark` does that for the other appearance. Prefer colors over CSS.",
  `Roles: ${THEME_COLOR_ROLES.join(", ")}.`,
  "",
  "CSS: `css` applies after the app's styles. Use `.dark` or `:root:not(.dark)` for one appearance.",
  "It cannot load files: no @import, no image-set(), and url() only with static inline images or #id. Animations play once for up to two seconds unless motion is disabled.",
  'For a background image, copy a static JPEG, PNG, or WebP file of up to 16 MiB to `<themesDir>/<themeId>.jpg` (or .png, .webp), beside the theme file. CSS shows it with `var(--theme-background-image)`, such as `[data-workspace-area="conversation"] { background: var(--theme-background-image) center / cover no-repeat; }`. Delete the file to remove it. Do not embed images in `css`: it holds 100,000 characters.',
  "The app's own rules can be more specific. If a rule has no effect, add !important.",
  "It cannot reach the terminal text, the file tree, or diff internals. Use color roles for those.",
  "Native scrollbars take `::-webkit-scrollbar` and `::-webkit-scrollbar-thumb`.",
  "Icons are `svg.lucide`. stroke-width, stroke-linecap, and stroke-linejoin restyle them.",
  "",
  "Stable selectors (other class names change between releases, so do not use them):",
  ...THEME_CSS_HOOKS.map((hook) => `- ${hook.selector}: ${hook.styles}`),
  "",
  "You cannot see the result. Make small changes, then ask the user how it looks.",
  "To undo locally, choose Restore Basic theme. An empty `current` means no environment default.",
].join("\n");
