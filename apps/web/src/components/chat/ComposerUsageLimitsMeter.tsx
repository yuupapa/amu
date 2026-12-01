import type {
  ServerProvider,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import { useNavigate } from "@tanstack/react-router";
import { GaugeIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { compactUsageWindowLabel, LimitWindows } from "../usage/UsageLimits";
import { composerFloatingLayerProps } from "./composerEventScope";

const LOW_REMAINING_PERCENT = 25;
const CRITICAL_REMAINING_PERCENT = 10;
const CLOCK_INTERVAL_MS = 60_000;

/**
 * The windows worth a glance: the session window and the account-wide weekly
 * one. Providers that report neither show their first window.
 */
function glanceWindows(
  windows: ReadonlyArray<ServerProviderUsageWindow>,
): ReadonlyArray<ServerProviderUsageWindow> {
  const picked = [
    windows.find((window) => window.kind === "session"),
    windows.find((window) => window.kind === "weekly"),
  ].filter((window) => window !== undefined);
  if (picked.length > 0) return picked;
  const [first] = windows;
  return first ? [first] : [];
}

function remainingColor(remaining: number): string | undefined {
  if (remaining <= CRITICAL_REMAINING_PERCENT) return "var(--color-error)";
  if (remaining <= LOW_REMAINING_PERCENT) return "var(--color-warning)";
  return undefined;
}

/**
 * Remaining subscription quota for the composer's provider, always in view.
 * The popup lists every window with its reset time, as Usage → Limits does.
 */
export function ComposerUsageLimitsMeter(props: {
  driver: ServerProvider["driver"];
  limits: ServerProviderUsageLimits;
}) {
  const navigate = useNavigate();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_INTERVAL_MS);
    return () => clearInterval(timer);
  }, []);

  const glance =
    props.driver === "antigravity" ? props.limits.windows : glanceWindows(props.limits.windows);
  if (glance.length === 0) return null;
  const lowestRemaining = Math.min(...glance.map(remainingPercent));
  const windows = props.limits.windows;
  const groups =
    props.driver === "antigravity"
      ? [
          { label: "Gemini", windows: windows.filter((window) => window.id.startsWith("gemini-")) },
          {
            label: "Claude / GPT",
            windows: windows.filter((window) => window.id.startsWith("3p-")),
          },
          { label: "", windows: windows.filter((window) => !/^(gemini|3p)-/.test(window.id)) },
        ].filter((group) => group.windows.length > 0)
      : [{ label: "", windows }];

  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        delay={150}
        closeDelay={150}
        render={
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label={`Usage limits: ${groups
              .map((group) => {
                const rows = group.windows
                  .filter((window) => glance.includes(window))
                  .map(
                    (window) => `${compactUsageWindowLabel(window)} ${remainingPercent(window)}%`,
                  )
                  .join(", ");
                return group.label ? `${group.label}: ${rows}` : rows;
              })
              .join(", ")}`}
          >
            <GaugeIcon aria-hidden="true" style={{ color: remainingColor(lowestRemaining) }} />
          </Button>
        }
      />
      <PopoverPopup
        {...composerFloatingLayerProps}
        tooltipStyle
        side="top"
        align="end"
        padding="none"
        width="md"
        className="text-left whitespace-normal"
      >
        <div className="flex min-w-0 flex-col gap-2 p-(--floating-content-inset)">
          <div className="font-medium text-muted-foreground text-xs">Usage limits</div>
          {groups.map((group) => (
            <div key={group.label} className="flex min-w-0 flex-col gap-1">
              {group.label ? (
                <div className="text-xs font-medium text-foreground">{group.label}</div>
              ) : null}
              <LimitWindows compact driver={props.driver} windows={group.windows} now={now} />
            </div>
          ))}
          <Button
            size="compact"
            variant="link"
            className="self-start"
            onClick={() => void navigate({ to: "/usage" })}
          >
            Open Usage
          </Button>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
