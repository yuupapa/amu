import { useAtomValue } from "@effect/atom-react";
import {
  type EnvironmentId,
  type ModelSelection,
  type ProviderInstanceId,
  type RoutingDecision,
  type ThreadId,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { createModelSelection } from "@t3tools/shared/model";
import { RouteIcon } from "lucide-react";
import { useState } from "react";

import type { ProviderInstanceEntry } from "../../providerInstances";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { ComposerBanner } from "./ComposerBanner";
import { ProviderModelPicker } from "./ProviderModelPicker";
import type { ModelEsque } from "./providerIconUtils";

type Props = {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
};

/** "Claude Code · claude-opus" for a pick, by the environment's provider names. */
export function routingSelectionLabel(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  selection: ModelSelection,
): string {
  const entry = entries.find((candidate) => candidate.instanceId === selection.instanceId);
  const model = entry?.models.find((candidate) => candidate.slug === selection.model);
  return `${entry?.displayName ?? selection.instanceId} · ${model?.name ?? selection.model}`;
}

const sameSelection = (left: ModelSelection, right: ModelSelection) =>
  left.instanceId === right.instanceId && left.model === right.model;

/**
 * The routing notebook's cards above this thread's composer: approval cards
 * for workers waiting on a person, and a correction card for the newest
 * worker started without asking. Answers go through the authenticated client
 * RPCs, which an agent's MCP credential cannot call.
 */
export function RoutingDecisionCards(props: Props) {
  const canOperate = useAtomValue(
    serverEnvironment.respondRouting.permissionAtom(props.environmentId),
  );
  const routing = useEnvironmentQuery(
    serverEnvironment.routingLive({ environmentId: props.environmentId, input: {} }),
  );
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const decisions = (routing.data?.decisions ?? []).filter(
    (decision) => decision.threadId === props.threadId,
  );
  const pending = decisions.filter((decision) => decision.status === "pending");
  const latestAuto = decisions.find(
    (decision) =>
      decision.status === "auto" && decision.correctedAt === null && !dismissed.has(decision.id),
  );
  if (pending.length === 0 && latestAuto === undefined) return null;
  return (
    <>
      {pending.map((decision) => (
        <PendingCard key={decision.id} {...props} decision={decision} canOperate={canOperate} />
      ))}
      {latestAuto === undefined ? null : (
        <AutoCard
          key={latestAuto.id}
          {...props}
          decision={latestAuto}
          canOperate={canOperate}
          onDismiss={() => setDismissed((current) => new Set([...current, latestAuto.id]))}
        />
      )}
    </>
  );
}

type CardProps = Props & { readonly decision: RoutingDecision; readonly canOperate: boolean };

function useReportFailure() {
  return (title: string, failure: unknown) =>
    toastManager.add({ type: "error", title, description: String(failure) });
}

function SelectionPicker(props: {
  readonly selection: ModelSelection;
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  readonly disabled: boolean;
  readonly onChange: (selection: ModelSelection) => void;
}) {
  return (
    <ProviderModelPicker
      activeInstanceId={props.selection.instanceId}
      model={props.selection.model}
      lockedProvider={null}
      instanceEntries={props.instanceEntries}
      modelOptionsByInstance={props.modelOptionsByInstance}
      size="xs"
      disabled={props.disabled}
      triggerAriaLabel="Worker CLI"
      onInstanceModelChange={(instanceId, model) =>
        props.onChange(createModelSelection(instanceId, model))
      }
    />
  );
}

function PendingCard(props: CardProps) {
  const { decision } = props;
  const respond = useAtomCommand(serverEnvironment.respondRouting, { label: "routing respond" });
  const reportFailure = useReportFailure();
  const [choice, setChoice] = useState<ModelSelection>(decision.proposed);
  const [busy, setBusy] = useState(false);
  const changed = !sameSelection(choice, decision.proposed);

  const answer = async (action: "approve" | "change" | "decline") => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await respond({
        environmentId: props.environmentId,
        input: {
          decisionId: decision.id,
          action,
          ...(action === "change" ? { modelSelection: choice } : {}),
        },
      });
      if (result._tag !== "Success" && !isAtomCommandInterrupted(result)) {
        reportFailure("Could not answer the routing card", squashAtomCommandFailure(result));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root variant="warning" density="spacious" data-routing-card="pending">
        <ComposerBanner.Row layout="approval">
          <ComposerBanner.Icon>
            <RouteIcon />
          </ComposerBanner.Icon>
          <ComposerBanner.Content>
            <span className="flex min-w-0 flex-col gap-1">
              <span className="flex min-w-0 items-center gap-2 text-2xs text-muted-foreground">
                <span className="shrink-0 font-medium text-warning">Worker routing</span>
                <span className="min-w-0 truncate font-medium text-foreground">
                  {decision.categoryLabel}
                </span>
              </span>
              <span className="line-clamp-2 text-xs text-muted-foreground">
                {decision.title ?? decision.taskExcerpt}
              </span>
              <span className="flex min-w-0 flex-wrap items-center gap-1 text-xs">
                <span className="text-muted-foreground">Start with</span>
                <SelectionPicker
                  selection={choice}
                  instanceEntries={props.instanceEntries}
                  modelOptionsByInstance={props.modelOptionsByInstance}
                  disabled={!props.canOperate || busy}
                  onChange={setChoice}
                />
              </span>
            </span>
          </ComposerBanner.Content>
          <ComposerBanner.Actions>
            <Button
              size="xs"
              variant="ghost"
              disabled={!props.canOperate || busy}
              onClick={() => void answer("decline")}
            >
              Don't start
            </Button>
            <Button
              size="xs"
              disabled={!props.canOperate || busy}
              onClick={() => void answer(changed ? "change" : "approve")}
            >
              {changed ? "Start with this CLI" : "Approve"}
            </Button>
          </ComposerBanner.Actions>
        </ComposerBanner.Row>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}

function AutoCard(props: CardProps & { readonly onDismiss: () => void }) {
  const { decision } = props;
  const correct = useAtomCommand(serverEnvironment.correctRouting, { label: "routing correct" });
  const reportFailure = useReportFailure();
  const started = decision.final ?? decision.proposed;
  const [choice, setChoice] = useState<ModelSelection>(started);
  const [busy, setBusy] = useState(false);
  const changed = !sameSelection(choice, started);

  const run = async (action: "confirm-next-time" | "redo") => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await correct({
        environmentId: props.environmentId,
        input: {
          decisionId: decision.id,
          action,
          ...(action === "redo" ? { modelSelection: choice } : {}),
        },
      });
      if (result._tag !== "Success" && !isAtomCommandInterrupted(result)) {
        reportFailure("Could not correct the routing", squashAtomCommandFailure(result));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root variant="info" data-routing-card="auto">
        <ComposerBanner.Row layout="wrap-actions">
          <ComposerBanner.Icon>
            <RouteIcon />
          </ComposerBanner.Icon>
          <ComposerBanner.Content>
            <span className="flex min-w-0 flex-wrap items-center gap-1 text-xs">
              <span className="font-medium">{decision.categoryLabel}</span>
              <span className="text-muted-foreground">Started without asking:</span>
              <span>{routingSelectionLabel(props.instanceEntries, started)}</span>
              <span className="text-muted-foreground">Redo with</span>
              <SelectionPicker
                selection={choice}
                instanceEntries={props.instanceEntries}
                modelOptionsByInstance={props.modelOptionsByInstance}
                disabled={!props.canOperate || busy}
                onChange={setChoice}
              />
            </span>
          </ComposerBanner.Content>
          <ComposerBanner.Actions>
            <Button size="xs" variant="ghost" disabled={busy} onClick={props.onDismiss}>
              OK
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={!props.canOperate || busy}
              onClick={() => void run("confirm-next-time")}
            >
              Ask next time
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={!props.canOperate || busy || !changed || decision.childThreadId === null}
              onClick={() => void run("redo")}
            >
              Stop and redo
            </Button>
          </ComposerBanner.Actions>
        </ComposerBanner.Row>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}
