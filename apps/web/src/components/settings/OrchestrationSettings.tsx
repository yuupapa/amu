import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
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

      <SettingsSection id="orchestration-skill" title="Skill">
        <InstallSkillRow />
      </SettingsSection>
    </SettingsPageContainer>
  );
}
