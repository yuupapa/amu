import { RECOMMENDED_THEMES } from "@t3tools/shared/recommendedThemes";
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, MoonIcon, SunIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  cancelRecommendedThemePreview,
  previewRecommendedTheme,
  useRecommendedThemePreviewId,
} from "../../hooks/useTheme";
import { cn } from "../../lib/utils";
import { recommendedTheme, type ThemeAppearance } from "../../themePalette";
import { restoreBasicTheme } from "../../themeRecovery";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsSearchTarget, useSettingsSearchTargetId } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";
import { useThemeEditorStore } from "./themeEditorStore";
import { recommendedPreviewColors, type RecommendedTheme } from "./ThemePreviewCircles";
import { ThemeWireframe } from "./ThemeWireframe";

type Credits = typeof import("@t3tools/shared/recommendedThemes/credits.json");

function ThemeCredits({ theme, onClose }: { theme: RecommendedTheme; onClose: () => void }) {
  const [credits, setCredits] = useState<Credits | null>();
  useEffect(() => {
    let closed = false;
    void import("@t3tools/shared/recommendedThemes/credits.json").then(
      (module) => {
        if (!closed) setCredits(module.default);
      },
      () => {
        if (!closed) setCredits(null);
      },
    );
    return () => {
      closed = true;
    };
  }, []);
  const entry = credits?.[theme.slug];
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-2xl overflow-hidden">
        <DialogHeader>
          <DialogTitle>{theme.name}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          {entry ? (
            <>
              <div className="space-y-1 text-sm">
                <p translate="no" className="wrap-anywhere font-medium">
                  {entry.originalName} · {entry.author}
                </p>
                <p translate="no">{entry.copyright}</p>
                <a
                  href={entry.sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="block wrap-anywhere underline underline-offset-2"
                >
                  {entry.sourceUrl}
                </a>
                <p translate="no" className="wrap-anywhere font-mono text-xs text-muted-foreground">
                  SHA-256 {entry.fileSHA256}
                </p>
                {"backgroundUrl" in entry ? (
                  <>
                    <p className="pt-2">Background image</p>
                    <a
                      href={entry.backgroundUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block wrap-anywhere underline underline-offset-2"
                    >
                      {entry.backgroundUrl}
                    </a>
                    <p
                      translate="no"
                      className="wrap-anywhere font-mono text-xs text-muted-foreground"
                    >
                      SHA-256 {entry.backgroundSHA256}
                    </p>
                  </>
                ) : null}
              </div>
              <div className="space-y-1 text-sm">
                <h4 className="font-medium">Changes in Amu</h4>
                <p>Amu limits animations and removes the “(Animated)” suffix from display names.</p>
                {![25, 29, 30].includes(theme.number) && (
                  <p>
                    Amu adjusts text colors such as input hints for readability. Original files
                    remain unchanged.
                  </p>
                )}
              </div>
              <div translate="no" className="space-y-2">
                <h4 className="text-sm font-medium">{entry.license} License</h4>
                <pre className="wrap-anywhere whitespace-pre-wrap rounded-lg bg-muted p-3 font-mono text-xs leading-relaxed">
                  {entry.licenseText}
                </pre>
              </div>
            </>
          ) : (
            <p role="status">
              {credits === undefined
                ? "Loading…"
                : "Couldn’t load theme credits. Close this dialog and try again."}
            </p>
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

export function RecommendedThemes({
  assigned,
  appearance,
  onApply,
  onSaveError,
}: {
  assigned: RecommendedTheme | undefined;
  appearance: ThemeAppearance;
  onApply: (id: string) => boolean;
  onSaveError: () => void;
}) {
  const preview = recommendedTheme(useRecommendedThemePreviewId() ?? "");
  const editing = useThemeEditorStore((store) => store.session !== null);
  const [credits, setCredits] = useState<RecommendedTheme | null>(null);
  const [expanded, setExpanded] = useState(false);
  const shelf = useRef<HTMLDivElement>(null);
  const targetId = useSettingsSearchTargetId();
  const setting = searchableSetting("recommended-themes");

  // A search jump must win over positioning the shelf at the current theme.
  // Adjust only the shelf, so opening Appearance never scrolls the whole page.
  const focused = preview ?? assigned;
  useLayoutEffect(() => {
    const row = shelf.current;
    if (
      !row ||
      expanded ||
      !focused ||
      targetId?.startsWith("recommended-") ||
      row.contains(document.activeElement)
    )
      return;
    const current = row.querySelector<HTMLElement>(`[data-recommended-theme="${focused.id}"]`);
    if (current) row.scrollLeft = current.offsetLeft - (row.clientWidth - current.offsetWidth) / 2;
  }, [expanded, focused, targetId]);

  useEffect(() => cancelRecommendedThemePreview, []);
  useEffect(() => {
    if (editing) cancelRecommendedThemePreview();
  }, [editing]);

  const move = (direction: number) => {
    const row = shelf.current;
    if (!row) return;
    const end = row.scrollWidth - row.clientWidth;
    if (direction > 0 && row.scrollLeft >= end - 1) row.scrollLeft = 0;
    else if (direction < 0 && row.scrollLeft <= 1) row.scrollLeft = end;
    else row.scrollLeft += direction * row.clientWidth;
  };

  const tryTheme = async (id: string) => {
    if (!(await previewRecommendedTheme(id))) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Couldn’t preview this theme",
          description: "Try again.",
        }),
      );
    }
  };

  return (
    <section aria-labelledby="recommended-heading" className="min-w-0 space-y-2 pt-2">
      <SettingsSearchTarget
        id={setting.id}
        className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h3 id="recommended-heading" className="text-sm font-medium">
            Recommended
          </h3>
          <span className="text-xs tabular-nums text-muted-foreground">
            {RECOMMENDED_THEMES.length}
          </span>
          <span role="status" className="text-xs text-muted-foreground">
            {preview ? (
              <>
                <span>Trying on</span> · {preview.name}
              </>
            ) : null}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <Button
            size="xs"
            variant="ghost"
            aria-expanded={expanded}
            aria-controls="recommended-shelf"
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "Show less" : "Show all themes"}
          </Button>
          {!expanded && (
            <>
              <Button
                size="icon-xs"
                variant="outline"
                onClick={() => move(-1)}
                aria-label="Previous themes"
              >
                <ChevronLeftIcon />
              </Button>
              <Button
                size="icon-xs"
                variant="outline"
                onClick={() => move(1)}
                aria-label="Next themes"
              >
                <ChevronRightIcon />
              </Button>
            </>
          )}
        </div>
      </SettingsSearchTarget>
      {editing && (
        <p className="px-3 text-xs text-muted-foreground sm:px-4">
          Close the theme editor to try or apply a recommended theme.
        </p>
      )}
      <div
        id="recommended-shelf"
        ref={shelf}
        className={cn(
          "relative grid min-w-0 gap-2 pb-1",
          expanded
            ? "grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))]"
            : "snap-x snap-mandatory auto-cols-[min(100%,17rem)] grid-flow-col overflow-x-auto",
        )}
      >
        {RECOMMENDED_THEMES.map((item) => {
          const { id, name, slug, appearance: mode, author } = item;
          const selected = assigned?.id === id;
          const active = selected && appearance === mode;
          const trying = preview?.id === id;
          return (
            <SettingsSearchTarget
              id={`recommended-${slug}`}
              data-recommended-theme={id}
              key={id}
              role="group"
              aria-label={name}
              className={cn(
                "flex min-w-0 snap-start flex-col gap-2 rounded-xl border border-border/70 bg-card/60 p-2.5",
                (trying || selected) && "border-ring ring-1 ring-inset ring-ring",
              )}
            >
              <ThemeWireframe
                className="h-20"
                panes={[{ colors: recommendedPreviewColors(item) }]}
              />
              <div className="grow space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <h4 className="wrap-anywhere text-sm font-medium" translate="no">
                    {name}
                  </h4>
                  <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                    {mode === "light" ? (
                      <SunIcon className="size-3.5" />
                    ) : (
                      <MoonIcon className="size-3.5" />
                    )}
                    {mode === "light" ? "Light" : "Dark"}
                  </span>
                </div>
                <p translate="no" className="wrap-anywhere text-xs text-muted-foreground">
                  {author}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {selected ? (
                  <>
                    {active ? (
                      <span className="inline-flex items-center gap-1 text-xs font-medium">
                        <CheckIcon className="size-3.5" />
                        Current
                      </span>
                    ) : (
                      <Button
                        size="xs"
                        data-theme-action="apply"
                        disabled={editing}
                        onClick={() => onApply(id)}
                      >
                        {mode === "light" ? "Switch to light" : "Switch to dark"}
                      </Button>
                    )}
                    <Button
                      size="xs"
                      variant="outline"
                      data-theme-action="remove"
                      disabled={editing}
                      onClick={() => {
                        if (!restoreBasicTheme()) onSaveError();
                      }}
                    >
                      Use Basic
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      size="xs"
                      variant="outline"
                      data-theme-action={trying ? "cancel" : "preview"}
                      disabled={editing}
                      onClick={() => (trying ? cancelRecommendedThemePreview() : void tryTheme(id))}
                    >
                      {trying ? "Cancel" : "Try on"}
                    </Button>
                    <Button
                      size="xs"
                      variant={trying ? "default" : "secondary"}
                      data-theme-action="apply"
                      disabled={editing}
                      onClick={() => onApply(id)}
                    >
                      Apply
                    </Button>
                  </>
                )}
                <div className="ms-auto">
                  <Button
                    size="xs"
                    variant="ghost"
                    data-theme-action="credits"
                    onClick={() => setCredits(item)}
                  >
                    Credits
                  </Button>
                </div>
              </div>
            </SettingsSearchTarget>
          );
        })}
      </div>
      {credits && <ThemeCredits theme={credits} onClose={() => setCredits(null)} />}
    </section>
  );
}
