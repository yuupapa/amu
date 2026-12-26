# Appearance and themes

On web and desktop, open **Settings → Appearance** to choose a theme and follow the system
appearance or stay in light or dark mode. To use different themes for light and dark mode, select
the corresponding preview within each theme. Appearance preferences are saved separately on each
device or browser.

On web and desktop, use **Change theme** in the command palette to select a theme without leaving chat.
Press **Cmd+Option+A** on macOS or **Ctrl+Alt+A** on Windows/Linux to open the theme picker directly.
Use **Change appearance** in the command palette to choose System, Light, or Dark independently of
the theme. **Cmd+Option+Shift+A** on macOS or **Ctrl+Alt+Shift+A** on Windows/Linux cycles through
those modes. Customize these shortcuts under **Settings → Keybindings**.

The first five themes are Amu's own: **Basic** (the standard look), **Amu**, **Cyber**, **Simple**,
and **Luxe**. Besides colors, they change corner rounding, and Amu, Cyber, and Luxe also bring their
own typeface. While one of those three is selected it replaces the interface font chosen in
Appearance; the code font and all font sizes still follow your settings, and your font choice
returns when you switch to another theme. Cyber has only a dark appearance and Simple only a light one; choosing either from the command palette also switches to that appearance.
The typefaces ship with the app, so they also work offline. Mobile does not have these themes yet.

On mobile, open **Settings → Appearance**. Under **Published colors**, tap an environment
palette to use its colors for that appearance. Tap it again to return to the mobile theme.
Mobile keeps its own preferences and ignores desktop CSS, wallpapers and environment defaults.

On Android 12 or newer, choose the **Material You** theme in Appearance to use colors from
your wallpaper. Selecting another theme replaces those colors. Like other themes, Material You
can be selected separately for light and dark appearances.
Android uses **Material You Layout** by default unless you have turned it off in Appearance.
It changes shapes, spacing, and controls independently
of the selected theme.

## Recommended themes

Open **Settings → Appearance → Recommended** for ten light and ten dark themes.
On web and desktop, search Settings by theme name or author. Choose **Try on** to see a
theme without saving it. **Cancel** or leave Appearance to restore your previous selection.
**Apply** selects the theme and its light or dark mode. **Restore previous theme** returns
to the theme, mode and light/dark pair you used before the first recommendation, even after
a restart. Choosing a regular theme, changing either half or changing the mode clears that saved choice.
If it is unavailable, you return to Basic. **Restore Basic theme** and the recovery shortcut
always reset both selections to Basic.
You can also apply a recommendation from **Change theme** in the command palette.

Only the selection is saved. The original stays in the app, separate from your custom themes.
An older web or desktop client that doesn't recognize the selection shows Basic. Choose
**Credits** for the author's original name for the theme, source, MIT license and Amu's
readability adjustments. Some original names say “Animated”. The same motion limits apply
to every recommendation.

The app loads a theme when you try or use it. **Frutiger Horizon** includes a wallpaper.
Desktop can use it offline. Local and remote web sessions use the files supplied with their
web client, so an uncached file needs access to that client’s host. If a theme fails to load,
Basic appears temporarily. Reload the page after reconnecting if your selection hasn't returned.
If the wallpaper alone is unavailable, the colors and gradients remain. Connecting from app.t3.codes to an Amu
server does not add these themes to that client.

On mobile, tap a recommendation to preview its colors, then cancel or apply it to the
corresponding light or dark mode. Remove it to restore your previous palette.
**Source and MIT license** is available during preview. Mobile skips CSS and wallpapers.

## Composer context

Git-backed projects show branch and worktree controls below the composer while you create a thread.
The controls retreat as the composer docks after you send the first message.

Turn on **Composer context** to keep those controls visible after the thread starts. This preference
applies to the web and desktop clients.

## Motion

On web and desktop, turn on **Settings → Appearance → Stop motion** to disable theme animations,
transitions and interface motion. The system's reduced motion preference also stops them, even
when this switch is off. With motion enabled, theme animations play once for up to two seconds.

The main sidebar, right panel, and terminal drawer open and close immediately by default. Move the
**Panel animations** slider above 0 ms to add motion, up to 400 ms, unless reduced motion is enabled
in your operating system. Moving between threads always snaps to the selected thread's panel state
without replaying its transitions.

## Custom themes

On web and desktop, choose **Create theme** to adjust a palette, or import a T3 Code or VS Code
theme. The theme editor's color picker lets you select an area of the app to find the color to
change. Export your theme as JSON to share it.

Use the CSS editor to decorate a theme. Imports accept files up to 1 MiB and the optional
`css` field holds up to 100,000 characters. External files, including CSS imports, remote
fonts and URLs hidden in variables, are blocked. Inspect unfamiliar themes before applying
them. CSS can change or hide controls. Older versions can read the colors but may discard
the decoration if you save the theme again.

### Restore Basic

If a theme hides the interface, focus the web or desktop window and press
**Cmd+Option+Shift+0** on macOS or **Ctrl+Alt+Shift+0** on Windows or Linux.
Use the number row. This shortcut works while typing and requires no visible controls.
You can also choose **Restore Basic theme** in the command palette or in
**Settings → Appearance**. Recovery closes the editor, discards its unsaved draft and resets
both appearance selections. Saved themes remain available. If storage is unavailable, the
reset lasts for the current window.

## Environment themes

Environment themes and defaults come from the server serving your web app or the desktop app's
main local environment. app.t3.codes and additional connections do not use them.

Select a published theme in **Settings → Appearance** to follow its palette as the server updates
it. **Duplicate** makes an independent copy you can edit. A saved custom theme with the same ID
takes precedence. If the server stops publishing the selected theme, T3 Code falls back to its
standard theme.

Run this on the server to set a default and switch connected clients to it:

```bash
t3 theme set nightfall
```

Clients that are offline apply it when they reconnect. Each client applies the setting once;
choosing another theme afterward sticks until the next `t3 theme set`. Run the command again to
reapply it, even if the name is unchanged.

`t3 theme clear` removes the default without changing anyone's current theme. `t3 theme show` lists
the default and published themes.

### Publish a theme

Save a theme exported from T3 Code into `~/.t3/userdata/themes/` on the server, or the `themes`
directory under your custom state directory. The filename supplies the theme ID: `nightfall.json`
can be selected with `t3 theme set nightfall`. Keep the filename stable when updating its colors.
Do not use `system`, `light`, `dark`, or a built-in theme's ID.

For an integration that generates a palette, this shorter format also works:

```json
{
  "name": "Nightfall",
  "appearance": "dark",
  "canvas": "#1a1b26",
  "accent": "#7aa2f7",
  "colors": {
    "terminalSelection": "#292e42",
    "error": "#f7768e"
  }
}
```

Set `appearance` to `light` or `dark` and supply hex colors for `canvas` and `accent`. T3 Code
generates the rest. The optional `colors` overrides use the names in the theme editor's advanced
view.

For a wallpaper, put a static PNG, JPEG or WebP of up to 16 MiB beside the theme JSON,
using the same filename stem, such as `nightfall.webp`. Reference it in the theme's CSS.

```css
[data-workspace-area="conversation"] {
  background: var(--theme-background-image) center / cover no-repeat;
}
```

The image stays on the publishing server. A local duplicate or exported JSON does not include
the wallpaper. The server accepts up to 32 theme files, 616,384 bytes per JSON file and 2 MiB
of JSON in total. Agents can inspect the theme guide with `t3_theme_read` and publish a theme
with `t3_theme_set`.

Write updates to a temporary file and rename it into place so clients never read a partial theme.
Invalid files are not published.
