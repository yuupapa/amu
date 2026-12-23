import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import {
  ROUTING_AUTO_STREAK,
  type EnvironmentId,
  type RoutingCategory,
  type RoutingDraft,
  type RoutingRule,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useEnvironmentQuery } from "../../state/query";
import type {
  ModelSelection,
  ProviderInstanceId,
  WorkerLaunchMode,
  WorkerRoleModelSelection,
} from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { createModelSelection } from "@t3tools/shared/model";

import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";
import { useScopedModelDisabledReason } from "./useScopedModelAvailability";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
  sortProviderInstanceEntries,
} from "../../providerInstances";
import {
  getCustomModelOptionsByInstance,
  resolveAppModelSelectionState,
} from "../../modelSelection";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";

const LAUNCH_MODE_OPTIONS: Record<WorkerLaunchMode, { label: string; description: string }> = {
  app: {
    label: "In Amu chat",
    description: "Each worker runs as its own Amu thread. You read and steer it like any chat.",
  },
  terminal: {
    label: "In a terminal",
    description:
      "Each worker runs the real CLI in its thread's terminal. Amu pastes new messages into it and waits while you are typing. A CLI without a terminal launch keeps running in the app.",
  },
};

const WORKER_LIMIT_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8] as const;
const DELEGATED_RUN_LIMIT_OPTIONS = Array.from({ length: 16 }, (_, index) => index + 1);

type PickerProps = {
  readonly selection: ModelSelection;
  readonly ariaLabel: string;
  readonly onChange: (selection: ModelSelection) => void;
};

function useWorkerProviders() {
  const settings = useScopedSettings();
  const { environment } = useSettingsScope();
  const providers = environment?.serverConfig?.providers ?? EMPTY_SERVER_PROVIDERS;
  const instanceEntries = sortProviderInstanceEntries(
    applyProviderInstanceSettings(deriveProviderInstanceEntries(providers), settings),
  );
  return {
    settings,
    environmentId: environment?.environmentId ?? null,
    providers,
    instanceEntries,
    fallback: resolveAppModelSelectionState(settings, providers),
    canPick: instanceEntries.some((entry) => entry.enabled && entry.isAvailable),
  };
}

/** A model picker bound to the environment's providers, shared by the default and role rows. */
function WorkerModelPicker({ selection, ariaLabel, onChange }: PickerProps) {
  const navigate = useNavigate();
  const { settings, environmentId, providers, instanceEntries } = useWorkerProviders();
  const disabledReason = useScopedModelDisabledReason(settings, instanceEntries);
  return (
    <ProviderModelPicker
      activeInstanceId={selection.instanceId}
      model={selection.model}
      lockedProvider={null}
      instanceEntries={instanceEntries}
      modelOptionsByInstance={getCustomModelOptionsByInstance(
        settings,
        providers,
        selection.instanceId,
        selection.model,
      )}
      triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
      triggerAriaLabel={ariaLabel}
      {...(environmentId
        ? {
            onOpenProviderSetup: (instanceId: ProviderInstanceId) => {
              void navigate({
                to: "/settings/providers",
                search: { environmentId, instanceId },
              });
            },
          }
        : {})}
      getModelDisabledReason={disabledReason}
      onInstanceModelChange={(instanceId, model) => {
        const reason = disabledReason(instanceId, model);
        if (reason) {
          toastManager.add({ type: "error", title: "Worker CLI not saved", description: reason });
          return;
        }
        onChange(createModelSelection(instanceId, model));
      }}
    />
  );
}

function RoleModelRows() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { fallback, canPick } = useWorkerProviders();
  const [newRole, setNewRole] = useState("");
  const roles = settings.orchestration.workerRoleModelSelections;
  const save = (next: ReadonlyArray<WorkerRoleModelSelection>) =>
    updateSettings({ orchestration: { workerRoleModelSelections: [...next] } });
  const trimmed = newRole.trim();
  const duplicate = roles.some((entry) => entry.role.toLowerCase() === trimmed.toLowerCase());
  const add = () => {
    if (trimmed.length === 0 || duplicate || !canPick) return;
    save([
      ...roles,
      {
        role: trimmed,
        modelSelection:
          settings.orchestration.workerModelSelection ??
          createModelSelection(fallback.instanceId, fallback.model, fallback.options),
      },
    ]);
    setNewRole("");
  };

  return (
    <SettingsRow
      serverScoped
      settingKeys={["orchestration"]}
      {...searchableSetting("orchestration-role-models")}
      description="A worker started with this role uses this CLI. Roles match without regard to case. A role not listed uses the default worker CLI."
    >
      <div className="mt-3 max-w-2xl space-y-2 pb-3.5">
        {roles.map((entry, index) => (
          <div key={entry.role} className="flex flex-wrap items-center gap-2">
            <span className="min-w-28 text-sm font-medium">{entry.role}</span>
            <WorkerModelPicker
              selection={entry.modelSelection}
              ariaLabel={`CLI for the ${entry.role} role`}
              onChange={(modelSelection) =>
                save(roles.map((item, at) => (at === index ? { ...item, modelSelection } : item)))
              }
            />
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Remove the ${entry.role} role`}
              onClick={() => save(roles.filter((_, at) => at !== index))}
            >
              Remove
            </Button>
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-2">
          <Input
            className="w-48"
            size="sm"
            value={newRole}
            placeholder="reviewer"
            aria-label="New role name"
            onChange={(event) => setNewRole(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") add();
            }}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={trimmed.length === 0 || duplicate || !canPick}
            onClick={add}
          >
            Add role
          </Button>
          {duplicate ? (
            <span className="text-xs text-muted-foreground">That role is already listed.</span>
          ) : !canPick ? (
            <span className="text-xs text-muted-foreground">
              Set up a provider to choose a CLI for a role.
            </span>
          ) : null}
        </div>
      </div>
    </SettingsRow>
  );
}

function InstallSkillRow() {
  const { connectedEnvironments } = useSettingsScope();
  const install = useAtomCommand(serverEnvironment.installOrchestrationSkill);
  const [pending, setPending] = useState(false);
  const [installedPaths, setInstalledPaths] = useState<ReadonlyArray<string>>([]);
  const run = async () => {
    if (pending) return;
    setPending(true);
    try {
      const paths: string[] = [];
      for (const environment of connectedEnvironments) {
        const result = await install({ environmentId: environment.environmentId, input: {} });
        if (result._tag === "Success") {
          paths.push(...result.value.paths);
        } else if (!isAtomCommandInterrupted(result)) {
          toastManager.add({
            type: "error",
            title: `Could not install the skill on ${environment.label}`,
            description: String(squashAtomCommandFailure(result)),
          });
        }
      }
      setInstalledPaths(paths);
      if (paths.length > 0) {
        toastManager.add({ type: "success", title: "Orchestration skill installed" });
      }
    } finally {
      setPending(false);
    }
  };
  return (
    <SettingsRow
      {...searchableSetting("orchestration-install-skill")}
      description="Writes SKILL.md into ~/.agents/skills and ~/.claude/skills on the selected machines, so Claude Code, Codex and other CLIs know how to start workers and use the mailbox. A skill of the same name that Amu did not write is left unchanged."
      control={
        <Button
          size="sm"
          variant="outline"
          disabled={pending || connectedEnvironments.length === 0}
          onClick={() => void run()}
        >
          {pending ? "Installing…" : "Install skill"}
        </Button>
      }
    >
      {installedPaths.length > 0 ? (
        <ul className="mt-2 max-w-2xl space-y-0.5 pb-3 text-xs text-muted-foreground">
          {installedPaths.map((path) => (
            <li key={path} className="font-mono break-all">
              {path}
            </li>
          ))}
        </ul>
      ) : null}
    </SettingsRow>
  );
}

function RoutingRuleRow(props: {
  readonly rule: RoutingRule;
  readonly category: RoutingCategory | undefined;
  readonly disabled: boolean;
  readonly onUpdate: (patch: {
    readonly modelSelection?: ModelSelection;
    readonly stage?: RoutingRule["stage"];
  }) => void;
  readonly onDelete: () => void;
}) {
  const { rule } = props;
  const label = props.category?.label ?? rule.categoryId;
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-border/60 py-2 first:border-t-0">
      <span className="min-w-28 text-sm font-medium">{label}</span>
      <WorkerModelPicker
        selection={rule.modelSelection}
        ariaLabel={`CLI for ${label}`}
        onChange={(modelSelection) => props.onUpdate({ modelSelection })}
      />
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Switch
          checked={rule.stage === "auto"}
          disabled={props.disabled}
          onCheckedChange={(checked) => props.onUpdate({ stage: checked ? "auto" : "confirm" })}
          aria-label={`Start ${label} workers without asking`}
        />
        <span>{rule.stage === "auto" ? "Without asking" : "Ask first"}</span>
      </span>
      <span className="flex items-center gap-1 whitespace-nowrap text-xs text-muted-foreground">
        {rule.stage === "auto" ? (
          <>
            <span>Approved</span>
            <span className="tabular-nums">{rule.approvals}</span>
          </>
        ) : (
          <>
            <span>Approvals in a row</span>
            <span className="tabular-nums">{`${Math.min(rule.streak, ROUTING_AUTO_STREAK)}/${ROUTING_AUTO_STREAK}`}</span>
          </>
        )}
        <span aria-hidden>·</span>
        <span>Corrected</span>
        <span className="tabular-nums">{rule.corrections}</span>
      </span>
      <Button size="sm" variant="ghost" disabled={props.disabled} onClick={props.onDelete}>
        Remove
      </Button>
    </div>
  );
}

/**
 * A one-time draft of rules from past Amu requests. Excerpts of the requests
 * go to the AI picked here; nothing is used until adopted, and adopted rules
 * still ask first.
 */
function RoutingDraftRow(props: {
  readonly environmentId: EnvironmentId;
  readonly draft: RoutingDraft | null;
  readonly canOperate: boolean;
  readonly report: (title: string, result: { readonly _tag: string }) => void;
}) {
  const { fallback, instanceEntries } = useWorkerProviders();
  const selectionLabel = (selection: ModelSelection) => {
    const entry = instanceEntries.find(
      (candidate) => candidate.instanceId === selection.instanceId,
    );
    const model = entry?.models.find((candidate) => candidate.slug === selection.model);
    return `${entry?.displayName ?? selection.instanceId} · ${model?.name ?? selection.model}`;
  };
  const [sorter, setSorter] = useState<ModelSelection | null>(null);
  const sorterSelection = sorter ?? fallback;
  const [chosen, setChosen] = useState<ReadonlySet<string> | null>(null);
  const build = useAtomCommand(serverEnvironment.buildRoutingDraft, {
    label: "routing draft build",
  });
  const adopt = useAtomCommand(serverEnvironment.adoptRoutingDraft, {
    label: "routing draft adopt",
  });
  const dismiss = useAtomCommand(serverEnvironment.dismissRoutingDraft, {
    label: "routing draft dismiss",
  });
  const { draft } = props;
  const building = draft?.status === "building";
  const open = (draft?.items ?? []).filter((item) => !item.hasRule);
  // Every kind without a rule is ticked until the person changes the ticks.
  const ticked = chosen ?? new Set(open.map((item) => item.id));
  const toggle = (id: string, on: boolean) => {
    const next = new Set(ticked);
    if (on) next.add(id);
    else next.delete(id);
    setChosen(next);
  };
  return (
    <SettingsRow
      serverScoped
      settingKeys={["orchestration"]}
      {...searchableSetting("orchestration-routing-draft")}
      description="Reads the requests you and your coordinators gave in Amu, and which CLI handled them, then asks the AI picked here to sort them into kinds of work. The first 300 characters of up to 300 requests go to that AI. Adopted rules still ask you first."
      control={
        <span className="flex flex-wrap items-center gap-2">
          <WorkerModelPicker
            selection={sorterSelection}
            ariaLabel="AI that sorts past requests"
            onChange={setSorter}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={!props.canOperate || building}
            onClick={() => {
              setChosen(null);
              void build({
                environmentId: props.environmentId,
                input: { modelSelection: sorterSelection },
              }).then((result) => props.report("Could not build the draft", result));
            }}
          >
            {building ? "Sorting past requests…" : "Draft from history"}
          </Button>
        </span>
      }
    >
      {draft === null ? null : (
        <div className="mt-2 max-w-3xl pb-3.5" data-routing-draft={draft.status}>
          {draft.status === "failed" ? (
            <p className="text-xs text-destructive">
              {draft.error ?? "Building the draft failed."}
            </p>
          ) : draft.status === "building" ? (
            <p className="flex gap-1 text-xs text-muted-foreground">
              <span>Sorting past requests. This can take a few minutes.</span>
              {draft.requestCount > 0 ? (
                <span className="tabular-nums">{`(${draft.requestCount})`}</span>
              ) : null}
            </p>
          ) : draft.items.length === 0 ? (
            <p className="flex gap-1 text-xs text-muted-foreground">
              <span>No kind of work came up twice or more in past requests.</span>
              <span className="tabular-nums">{`(${draft.requestCount})`}</span>
            </p>
          ) : (
            <>
              <p className="mb-1 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                <span className="whitespace-nowrap">
                  <span>Past requests read:</span>{" "}
                  <span className="tabular-nums">{draft.requestCount}</span>
                </span>
                <span>
                  {open.length === 0
                    ? "Every kind of work found already has a rule."
                    : "Tick the kinds of work to adopt."}
                </span>
              </p>
              {draft.items.map((item) => (
                <label
                  key={item.id}
                  className="flex items-start gap-2 border-t border-border/60 py-2 first-of-type:border-t-0"
                >
                  <input
                    type="checkbox"
                    className="mt-1"
                    disabled={item.hasRule || !props.canOperate}
                    checked={!item.hasRule && ticked.has(item.id)}
                    onChange={(event) => toggle(item.id, event.target.checked)}
                  />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-medium">{item.categoryLabel}</span>
                      <span className="text-muted-foreground">→</span>
                      <span>{selectionLabel(item.modelSelection)}</span>
                      <span className="flex items-center gap-1 whitespace-nowrap text-xs text-muted-foreground">
                        <span>Handled by this AI</span>
                        <span className="tabular-nums">{`${item.matching}/${item.total}`}</span>
                      </span>
                      {item.hasRule ? (
                        <span className="text-xs text-muted-foreground">Already has a rule</span>
                      ) : null}
                    </span>
                    <span className="line-clamp-2 text-xs text-muted-foreground">
                      {item.examples.join(" / ")}
                    </span>
                  </span>
                </label>
              ))}
              <div className="mt-2 flex gap-2">
                {open.length === 0 ? null : (
                  <Button
                    size="sm"
                    disabled={!props.canOperate || open.every((item) => !ticked.has(item.id))}
                    onClick={() =>
                      void adopt({
                        environmentId: props.environmentId,
                        input: {
                          itemIds: open
                            .filter((item) => ticked.has(item.id))
                            .map((item) => item.id),
                        },
                      }).then((result) => props.report("Could not adopt the draft", result))
                    }
                  >
                    Adopt ticked
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!props.canOperate}
                  onClick={() =>
                    void dismiss({ environmentId: props.environmentId, input: {} }).then((result) =>
                      props.report("Could not close the draft", result),
                    )
                  }
                >
                  Close draft
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </SettingsRow>
  );
}

/** Settings → Orchestration → Routing notebook: the learned rules for one environment. */
function RoutingNotebookRows(props: { readonly environmentId: EnvironmentId }) {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const canOperate = useAtomValue(
    serverEnvironment.updateRoutingRule.permissionAtom(props.environmentId),
  );
  const routing = useEnvironmentQuery(
    serverEnvironment.routingLive({ environmentId: props.environmentId, input: {} }),
  );
  const updateRule = useAtomCommand(serverEnvironment.updateRoutingRule, {
    label: "routing rule update",
  });
  const deleteRule = useAtomCommand(serverEnvironment.deleteRoutingRule, {
    label: "routing rule delete",
  });
  const reset = useAtomCommand(serverEnvironment.resetRouting, { label: "routing reset" });
  const report = (title: string, result: { readonly _tag: string }) => {
    if (result._tag === "Success" || isAtomCommandInterrupted(result as never)) return;
    toastManager.add({
      type: "error",
      title,
      description: String(squashAtomCommandFailure(result as never)),
    });
  };
  const rules = routing.data?.rules ?? [];
  const categories = routing.data?.categories ?? [];
  return (
    <>
      <SettingsRow
        serverScoped
        settingKeys={["orchestration"]}
        {...searchableSetting("orchestration-routing-learning")}
        description="worker_start picks the CLI from the rules below and asks you in the chat first. After 5 approvals in a row, a rule starts workers without asking; any correction sends it back. Off uses the order above."
        control={
          <Switch
            checked={settings.orchestration.routingLearning}
            onCheckedChange={(checked) =>
              updateSettings({ orchestration: { routingLearning: Boolean(checked) } })
            }
            aria-label="Learn worker routing"
          />
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["orchestration"]}
        {...searchableSetting("orchestration-routing-rules")}
        description="Approvals count only when pressed in Amu, not when an agent says so. If you let an agent operate the browser or desktop, Amu cannot tell its clicks from yours."
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={!canOperate || rules.length === 0}
            onClick={() =>
              void reset({ environmentId: props.environmentId, input: {} }).then((result) =>
                report("Could not reset the routing notebook", result),
              )
            }
          >
            Ask first for all
          </Button>
        }
      >
        <div className="mt-2 max-w-3xl pb-3.5">
          {rules.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No rules yet. A rule is added the first time you approve a worker's CLI.
            </p>
          ) : (
            rules.map((rule) => (
              <RoutingRuleRow
                key={rule.id}
                rule={rule}
                category={categories.find((category) => category.id === rule.categoryId)}
                disabled={!canOperate}
                onUpdate={(patch) =>
                  void updateRule({
                    environmentId: props.environmentId,
                    input: { ruleId: rule.id, ...patch },
                  }).then((result) => report("Could not update the routing rule", result))
                }
                onDelete={() =>
                  void deleteRule({
                    environmentId: props.environmentId,
                    input: { ruleId: rule.id },
                  }).then((result) => report("Could not remove the routing rule", result))
                }
              />
            ))
          )}
        </div>
      </SettingsRow>
      <RoutingDraftRow
        environmentId={props.environmentId}
        draft={routing.data?.draft ?? null}
        canOperate={canOperate}
        report={report}
      />
    </>
  );
}

export function OrchestrationSettingsPanel() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { connectedEnvironments } = useSettingsScope();
  const { fallback, canPick } = useWorkerProviders();
  const orchestration = settings.orchestration;
  const defaults = DEFAULT_UNIFIED_SETTINGS.orchestration;
  const usesDedicatedModel = orchestration.workerModelSelection !== null;
  const hasServerTargets = connectedEnvironments.length > 0;

  return (
    <SettingsPageContainer serverSettings>
      <SettingsSection id="orchestration-workers" title="Workers">
        <SettingsRow
          serverScoped
          settingKeys={["orchestration"]}
          {...searchableSetting("orchestration-worker-model")}
          description="The CLI and model a worker runs when the coordinator does not name one. Off uses the coordinator's own CLI."
          control={
            !hasServerTargets ? (
              <span className="text-sm text-muted-foreground">
                Connect an environment to choose its worker CLI.
              </span>
            ) : (
              <div className="flex flex-wrap items-center justify-end gap-2">
                {orchestration.workerModelSelection !== null ? (
                  <WorkerModelPicker
                    selection={orchestration.workerModelSelection}
                    ariaLabel="Default worker CLI"
                    onChange={(workerModelSelection) =>
                      updateSettings({ orchestration: { workerModelSelection } })
                    }
                  />
                ) : null}
                <Switch
                  checked={usesDedicatedModel}
                  disabled={!usesDedicatedModel && !canPick}
                  onCheckedChange={(checked) =>
                    updateSettings({
                      orchestration: {
                        workerModelSelection: checked
                          ? createModelSelection(
                              fallback.instanceId,
                              fallback.model,
                              fallback.options,
                            )
                          : null,
                      },
                    })
                  }
                  aria-label="Use a separate worker CLI"
                />
              </div>
            )
          }
        />

        {hasServerTargets ? <RoleModelRows /> : null}

        <SettingsRow
          serverScoped
          settingKeys={["orchestration"]}
          {...searchableSetting("orchestration-launch-mode")}
          description={LAUNCH_MODE_OPTIONS[orchestration.workerLaunchMode].description}
          resetAction={
            orchestration.workerLaunchMode !== defaults.workerLaunchMode ? (
              <SettingResetButton
                label="worker launch mode"
                onClick={() =>
                  updateSettings({ orchestration: { workerLaunchMode: defaults.workerLaunchMode } })
                }
              />
            ) : null
          }
          control={
            <Select
              value={orchestration.workerLaunchMode}
              onValueChange={(value) =>
                updateSettings({ orchestration: { workerLaunchMode: value as WorkerLaunchMode } })
              }
            >
              <SelectTrigger size="sm" className="w-full sm:w-48" aria-label="Worker launch mode">
                <SelectValue>
                  {(value: WorkerLaunchMode) => LAUNCH_MODE_OPTIONS[value].label}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {(Object.keys(LAUNCH_MODE_OPTIONS) as WorkerLaunchMode[]).map((mode) => (
                  <SelectItem key={mode} hideIndicator value={mode}>
                    {LAUNCH_MODE_OPTIONS[mode].label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["orchestration"]}
          {...searchableSetting("orchestration-max-workers")}
          description="How many workers one coordinator can run at the same time. More start only after one finishes."
          resetAction={
            orchestration.maxConcurrentWorkers !== defaults.maxConcurrentWorkers ? (
              <SettingResetButton
                label="workers at once"
                onClick={() =>
                  updateSettings({
                    orchestration: { maxConcurrentWorkers: defaults.maxConcurrentWorkers },
                  })
                }
              />
            ) : null
          }
          control={
            <Select
              value={String(orchestration.maxConcurrentWorkers)}
              onValueChange={(value) =>
                updateSettings({ orchestration: { maxConcurrentWorkers: Number(value) } })
              }
            >
              <SelectTrigger size="sm" className="w-full sm:w-24" aria-label="Workers at once">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {WORKER_LIMIT_OPTIONS.map((limit) => (
                  <SelectItem key={limit} hideIndicator value={String(limit)}>
                    {String(limit)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["orchestration"]}
          {...searchableSetting("orchestration-max-delegated-runs")}
          description="The limit across every chat together. Work above it waits its turn and starts by itself."
          resetAction={
            orchestration.maxConcurrentDelegatedRuns !== defaults.maxConcurrentDelegatedRuns ? (
              <SettingResetButton
                label="delegated work at once"
                onClick={() =>
                  updateSettings({
                    orchestration: {
                      maxConcurrentDelegatedRuns: defaults.maxConcurrentDelegatedRuns,
                    },
                  })
                }
              />
            ) : null
          }
          control={
            <Select
              value={String(orchestration.maxConcurrentDelegatedRuns)}
              onValueChange={(value) =>
                updateSettings({ orchestration: { maxConcurrentDelegatedRuns: Number(value) } })
              }
            >
              <SelectTrigger
                size="sm"
                className="w-full sm:w-24"
                aria-label="Delegated work at once on this computer"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {DELEGATED_RUN_LIMIT_OPTIONS.map((limit) => (
                  <SelectItem key={limit} hideIndicator value={String(limit)}>
                    {String(limit)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["orchestration"]}
          {...searchableSetting("orchestration-memory-hold")}
          description="Running work is never stopped. When memory frees up, waiting work starts a little at a time. macOS only."
          control={
            <Switch
              checked={orchestration.holdStartsOnMemoryPressure}
              onCheckedChange={(checked) =>
                updateSettings({
                  orchestration: { holdStartsOnMemoryPressure: Boolean(checked) },
                })
              }
              aria-label="Wait to start work when memory is low"
            />
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["orchestration"]}
          {...searchableSetting("orchestration-nested-workers")}
          description="Off keeps workers from starting their own workers. Turn on only for tasks that need another layer."
          control={
            <Switch
              checked={orchestration.allowWorkersToStartWorkers}
              onCheckedChange={(checked) =>
                updateSettings({
                  orchestration: { allowWorkersToStartWorkers: Boolean(checked) },
                })
              }
              aria-label="Workers may start workers"
            />
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["orchestration"]}
          {...searchableSetting("orchestration-close-terminals")}
          description="In terminal mode, close a worker's terminal after it reports. Its thread and worktree stay."
          control={
            <Switch
              checked={orchestration.closeFinishedWorkerTerminals}
              onCheckedChange={(checked) =>
                updateSettings({
                  orchestration: { closeFinishedWorkerTerminals: Boolean(checked) },
                })
              }
              aria-label="Close finished worker terminals"
            />
          }
        />
      </SettingsSection>

      {connectedEnvironments[0] === undefined ? null : (
        <SettingsSection id="orchestration-routing" title="Routing notebook">
          <RoutingNotebookRows environmentId={connectedEnvironments[0].environmentId} />
        </SettingsSection>
      )}

      <SettingsSection id="orchestration-skill" title="Skill">
        <InstallSkillRow />
      </SettingsSection>
    </SettingsPageContainer>
  );
}
