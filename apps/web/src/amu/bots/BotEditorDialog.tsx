import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  type Bot,
  type BotAppearance,
  type EnvironmentId,
  type ModelSelection,
  type RuntimeMode,
} from "@t3tools/contracts";
import { useBlocker } from "@tanstack/react-router";
import { createModelSelection, modelSelectionsEqual } from "@t3tools/shared/model";
import { useMemo, useRef, useState } from "react";

import { ProviderModelPicker } from "~/components/chat/ProviderModelPicker";
import { TraitsPicker } from "~/components/chat/TraitsPicker";
import { withImplicitFastModeDefault } from "~/components/chat/composerProviderState";
import { runtimeModeOptions } from "~/components/chat/runtimeModeConfig";
import { scheduledTaskDefaultModel } from "~/components/settings/scheduledTasksSettings.logic";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";
import { requestConfirmDialog } from "~/confirmDialog";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { randomUUID } from "~/lib/utils";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
  sortProviderInstanceEntries,
} from "~/providerInstances";
import { getProviderModelCapabilities } from "~/providerModels";
import { useRemoteOpenResolution } from "~/remoteOpen";
import { useEnvironment } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { shellEnvironment } from "~/state/shell";
import { useAtomCommand } from "~/state/use-atom-command";
import { MochiPicker } from "./MochiPicker";
import { sameAppearance } from "./mochiAppearance";
import { lookAroundChange } from "./botLookAround";
import { botErrorMessage, chooseBotModel, isBotError } from "./botPresentation";
import { rebaseProfileDraft, type ProfileDraft } from "./botProfileDraft";

const permissions: Record<RuntimeMode, string> = {
  "approval-required": "操作や変更の前に確認",
  "auto-accept-edits": "ファイルの編集だけ自動で許可",
  auto: "日常的な操作を自動で許可",
  "full-access": "確認なしですべて許可",
};

const removeNote =
  "見回りを停止し、通常のプロジェクトに戻します。フォルダ、記憶、会話、ほかの定期実行は残ります。同じフォルダを選べば、また Bot にできます。";
const confirmDiscard = async (message: string) =>
  (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);

export function BotEditorDialog({
  environmentId,
  bot: initialBot,
  onClose,
  onSaved,
  onRemoved,
}: {
  environmentId: EnvironmentId;
  bot: Bot | null;
  onClose: () => void;
  onSaved: (bot: Bot) => void;
  onRemoved: () => void;
}) {
  // Keep each successful step as the baseline if a later part of the save fails.
  const [bot, setBot] = useState(initialBot);
  const environment = useEnvironment(environmentId);
  const connected = environment?.connection.phase === "connected";
  const remote = useRemoteOpenResolution(environmentId);
  const local = remote.isResolved && remote.state.mode === "local-exec";
  const pickFolder =
    local && environment?.entry.target._tag === "PrimaryConnectionTarget"
      ? window.desktopBridge?.pickFolder
      : undefined;
  const openFolder = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const canCreate = useAtomValue(serverEnvironment.createBot.permissionAtom(environmentId));
  const canUpdate = useAtomValue(serverEnvironment.updateBot.permissionAtom(environmentId));
  const canReadFiles = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canReadProfile =
    useEnvironmentScope(environmentId, AuthOrchestrationReadScope) && canReadFiles;
  const canWrite = useAtomValue(serverEnvironment.writeBotProfile.permissionAtom(environmentId));
  const canRemove = useAtomValue(serverEnvironment.removeBot.permissionAtom(environmentId));
  const canSetLookAround = useAtomValue(
    serverEnvironment.setBotLookAround.permissionAtom(environmentId),
  );
  const editable = bot ? canUpdate : canCreate;
  const create = useAtomCommand(serverEnvironment.createBot, { reportFailure: false });
  const update = useAtomCommand(serverEnvironment.updateBot, { reportFailure: false });
  const write = useAtomCommand(serverEnvironment.writeBotProfile, { reportFailure: false });
  const remove = useAtomCommand(serverEnvironment.removeBot, { reportFailure: false });
  const saveLookAround = useAtomCommand(serverEnvironment.setBotLookAround, {
    reportFailure: false,
  });
  const profileQuery = useEnvironmentQuery(
    bot && connected && canReadProfile && bot.folderStatus === "ok"
      ? serverEnvironment.botProfile({ environmentId, input: { botId: bot.id } })
      : null,
  );

  const [clientRequestId] = useState(randomUUID);
  const [appearance, setAppearance] = useState<BotAppearance | null>(bot?.appearance ?? null);
  const [name, setName] = useState(bot?.name ?? "");
  const [newSoul, setNewSoul] = useState("");
  const [draft, setDraft] = useState<ProfileDraft | null>(null);
  const [model, setModel] = useState<ModelSelection | null>(null);
  const modelDrafts = useRef(new Map<string, ModelSelection>());
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [mode, setMode] = useState<RuntimeMode>(bot?.runtimeMode ?? "approval-required");
  const [lookAround, setLookAround] = useState(bot?.lookAround.enabled ?? false);
  const [adopt, setAdopt] = useState(false);
  const [path, setPath] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const finished = useRef(false);

  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const entries = useMemo(
    () =>
      sortProviderInstanceEntries(
        applyProviderInstanceSettings(deriveProviderInstanceEntries(providers), settings),
      ),
    [providers, settings],
  );
  const savedModel = bot?.modelSelection ?? scheduledTaskDefaultModel(settings, null, entries);
  const selection = model ?? savedModel;
  const selectModel = (next: ModelSelection) =>
    setModel(savedModel && modelSelectionsEqual(next, savedModel) ? null : next);
  const activeEntry = entries.find((entry) => entry.instanceId === selection?.instanceId);
  const modelOptions = useMemo(
    () =>
      getCustomModelOptionsByInstance(settings, providers, selection?.instanceId, selection?.model),
    [settings, providers, selection?.instanceId, selection?.model],
  );
  const profile = profileQuery.data;
  const text = canReadProfile
    ? (draft ?? (profile && { base: profile, soul: profile.soul, memory: profile.memory }))
    : null;
  const changedText =
    draft && (draft.soul !== draft.base.soul || draft.memory !== draft.base.memory);
  const blockedDraft = changedText && (!canReadProfile || !canWrite);
  const conflict = changedText && profile && draft.base.revision !== profile.revision;
  const changedAppearance = !sameAppearance(appearance, bot?.appearance ?? null);
  const changedName = name.trim() !== (bot?.name ?? "");
  const changedMode = mode !== (bot?.runtimeMode ?? "approval-required");
  const lookAroundSettings = {
    wasEnabled: bot?.lookAround.enabled ?? false,
    enabled: lookAround,
    changedModel: Boolean(model),
    driver: activeEntry?.driverKind,
    folderStatus: bot?.folderStatus ?? "ok",
    canEdit: canSetLookAround,
  };
  const change = lookAroundChange(lookAroundSettings);
  const availability = lookAroundChange({
    ...lookAroundSettings,
    wasEnabled: false,
    enabled: true,
  });
  const dirty = Boolean(
    changedAppearance ||
    changedName ||
    changedMode ||
    model ||
    changedText ||
    newSoul ||
    path ||
    change !== "unchanged",
  );
  const skillsPath = bot && bot.workspaceRoot + "/.agents/skills";

  async function canClose() {
    if (finished.current) return true;
    if (pending.current) return false;
    return !dirty || confirmDiscard("保存していない変更を破棄して閉じますか？");
  }
  async function close() {
    if (!(await canClose())) return;
    finished.current = true;
    onClose();
  }
  useBlocker({
    shouldBlockFn: async () => {
      if (!(await canClose())) return true;
      // Creation owns its own route. Calling onClose would navigate back a second time.
      if (!finished.current && bot) onClose();
      return false;
    },
    enableBeforeUnload: () => !finished.current && (dirty || pending.current),
  });

  function failed(cause: unknown, hint?: string) {
    pending.current = false;
    setSaving(false);
    if (isBotError(cause) && cause.reason === "conflict") profileQuery.refresh();
    setError(
      hint ??
        botErrorMessage(
          cause,
          "操作を完了できませんでした。接続を確認して、もう一度お試しください。",
        ),
    );
  }

  async function save() {
    if (pending.current || !connected || !editable || blockedDraft || conflict) return;
    if (!name.trim()) return setError("Bot の名前を入力してください。");
    if (!selection) return setError("設定で AI を接続し、モデルを選んでください。");
    if (adopt && !path.trim()) return setError("既存フォルダの場所を入力してください。");
    if (change === "unsupported")
      return setError("見回りをオフにするか、Codex または Claude を選んでください。");
    if (change === "missing")
      return setError("見回りを始めるには、Bot のフォルダの場所を確認してください。");
    if (change === "forbidden")
      return setError("見回りの設定を変更できません。接続先の操作権限を確認してください。");
    pending.current = true;
    setSaving(true);
    setError("");
    let saved: Bot;
    if (!bot) {
      const result = await create({
        environmentId,
        input: {
          clientRequestId,
          name: name.trim(),
          soul: newSoul,
          modelSelection: selection,
          runtimeMode: mode,
          ...(adopt ? { workspaceRoot: path.trim() } : {}),
        },
      });
      if (result._tag === "Failure") return failed(squashAtomCommandFailure(result));
      saved = result.value;
    } else {
      saved = bot;
      if (text && changedText) {
        const result = await write({
          environmentId,
          input: {
            botId: bot.id,
            revision: text.base.revision,
            ...(text.soul !== text.base.soul ? { soul: text.soul } : {}),
            ...(text.memory !== text.base.memory ? { memory: text.memory } : {}),
          },
        });
        if (result._tag === "Failure") return failed(squashAtomCommandFailure(result));
        const { soul, memory } = result.value;
        setDraft({ base: result.value, soul, memory });
        profileQuery.refresh();
      }
      // Stop before switching to an unsupported model. Start only after the new model is saved.
      if (change === "disable") {
        const result = await saveLookAround({
          environmentId,
          input: { botId: bot.id, enabled: false },
        });
        if (result._tag === "Failure")
          return failed(
            squashAtomCommandFailure(result),
            "見回りの停止を確認できませんでした。接続を確認し、もう一度保存してください。",
          );
        saved = result.value;
        setBot(saved);
      }
      if (changedAppearance || changedName || model || changedMode) {
        const result = await update({
          environmentId,
          input: {
            botId: bot.id,
            ...(changedAppearance ? { appearance } : {}),
            ...(changedName ? { name: name.trim() } : {}),
            ...(model ? { modelSelection: model } : {}),
            ...(changedMode ? { runtimeMode: mode } : {}),
          },
        });
        if (result._tag === "Failure") return failed(squashAtomCommandFailure(result));
        saved = result.value;
        setBot(saved);
        setModel(null);
      }
      if (change === "enable") {
        const result = await saveLookAround({
          environmentId,
          input: { botId: bot.id, enabled: true },
        });
        if (result._tag === "Failure")
          return failed(
            squashAtomCommandFailure(result),
            "見回りの開始を確認できませんでした。モデルと接続を確認し、もう一度保存してください。",
          );
        saved = result.value;
      }
    }
    finished.current = true;
    onSaved(saved);
  }

  async function detach() {
    if (!bot || !canRemove || pending.current || !connected) return;
    setConfirmRemove(false);
    pending.current = true;
    setSaving(true);
    const result = await remove({ environmentId, input: { botId: bot.id } });
    if (result._tag === "Failure") return failed(squashAtomCommandFailure(result));
    finished.current = true;
    onRemoved();
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) void close();
      }}
    >
      <DialogPopup showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>{bot ? "Edit Bot" : "Create Bot"}</DialogTitle>
          <DialogDescription>
            {bot
              ? "役割や記憶を確認し、変更できます。"
              : "名前だけで始められます。役割やモデルは後から変更できます。"}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id="bot-editor"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <fieldset disabled={saving || !editable} className="min-w-0 space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="bot-name">名前（必須）</Label>
                <Input
                  id="bot-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="例　調査担当"
                />
              </div>
              {bot && bot.appearance !== undefined && (
                <MochiPicker
                  bot={{ id: bot.id, name: name.trim(), appearance }}
                  onChange={setAppearance}
                />
              )}
              {bot && !canReadProfile ? (
                <p role="status">この接続では役割と記憶を表示・編集できません。</p>
              ) : bot && !text ? (
                <div className="space-y-2 text-sm text-muted-foreground">
                  {bot.folderStatus === "unreadable"
                    ? "フォルダを読み取れません。アクセス権を確認してください。"
                    : bot.folderStatus === "missing"
                      ? "フォルダが見つかりません。接続先や保存場所を確認してください。"
                      : profileQuery.error
                        ? botErrorMessage(
                            profileQuery.failure,
                            "役割と記憶を読み込めませんでした。フォルダの場所や権限を確認してください。",
                          )
                        : "役割と記憶を読み込んでいます。少しお待ちください。"}
                  {profileQuery.error && (
                    <Button size="sm" variant="outline" onClick={profileQuery.refresh}>
                      再読み込み
                    </Button>
                  )}
                </div>
              ) : (
                <div className="space-y-1.5">
                  <Label htmlFor="bot-soul">役割</Label>
                  <Textarea
                    id="bot-soul"
                    readOnly={Boolean(bot) && !canWrite}
                    value={text?.soul ?? newSoul}
                    placeholder="例　毎週のニュースから動画の題材を探してください。"
                    onChange={(event) =>
                      text
                        ? setDraft({ ...text, soul: event.target.value })
                        : setNewSoul(event.target.value)
                    }
                  />
                </div>
              )}
              {text && !canWrite && (
                <p role="status">この接続では役割と記憶を閲覧できますが、編集はできません。</p>
              )}
              {text && (
                <div className="space-y-1.5">
                  <Label htmlFor="bot-memory">記憶</Label>
                  <Textarea
                    id="bot-memory"
                    readOnly={!canWrite}
                    value={text.memory}
                    placeholder="覚えておいてほしいこと"
                    onChange={(event) => setDraft({ ...text, memory: event.target.value })}
                  />
                </div>
              )}
              {conflict && text && profile && (
                <div role="alert" className="space-y-2 rounded-lg border p-3 text-sm">
                  <p>
                    編集中に内容が変わりました。入力した文は上の欄に残っています。保存する内容を選んでください。
                  </p>
                  <div className="max-h-44 overflow-auto whitespace-pre-wrap wrap-anywhere text-muted-foreground">
                    <p>最新の役割</p>
                    <p translate="no">{profile.soul || "（空欄）"}</p>
                    <p>最新の記憶</p>
                    <p translate="no">{profile.memory || "（空欄）"}</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setDraft(rebaseProfileDraft(text, profile));
                        setError("");
                      }}
                    >
                      編集した欄は入力を残す
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setDraft(null);
                        setError("");
                      }}
                    >
                      最新の内容を使う
                    </Button>
                  </div>
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label>AI モデル</Label>
                {selection ? (
                  <div className="flex min-w-0 flex-wrap items-center gap-1">
                    <ProviderModelPicker
                      isComposerOwned={false}
                      triggerAriaLabel="AI モデルを選ぶ"
                      disabled={saving || !editable}
                      activeInstanceId={selection.instanceId}
                      model={selection.model}
                      lockedProvider={null}
                      instanceEntries={entries}
                      modelOptionsByInstance={modelOptions}
                      onInstanceModelChange={(instanceId, nextModel) => {
                        const target = entries.find((item) => item.instanceId === instanceId);
                        if (!target) return;
                        const caps = getProviderModelCapabilities(
                          target.models,
                          nextModel,
                          target.driverKind,
                          settings.planModeEnabled,
                        );
                        selectModel(
                          chooseBotModel(
                            selection,
                            instanceId,
                            nextModel,
                            caps,
                            modelDrafts.current,
                          ),
                        );
                      }}
                    />
                    {activeEntry && (
                      <TraitsPicker
                        disabled={saving || !editable}
                        provider={activeEntry.driverKind}
                        instanceId={activeEntry.instanceId}
                        models={activeEntry.models}
                        model={selection.model}
                        modelOptions={withImplicitFastModeDefault(
                          getProviderModelCapabilities(
                            activeEntry.models,
                            selection.model,
                            activeEntry.driverKind,
                            settings.planModeEnabled,
                          ),
                          selection.options,
                        )}
                        planModeEnabled={settings.planModeEnabled}
                        prompt=""
                        onPromptChange={() => {}}
                        allowPromptInjectedEffort={false}
                        onModelOptionsChange={(options) =>
                          selectModel(
                            createModelSelection(selection.instanceId, selection.model, options),
                          )
                        }
                      />
                    )}
                  </div>
                ) : (
                  <span className="text-sm text-muted-foreground">
                    設定で AI を接続してください。
                  </span>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="bot-mode">権限</Label>
                <Select
                  value={mode}
                  onValueChange={(value) => {
                    if (value) setMode(value);
                  }}
                >
                  <SelectTrigger id="bot-mode">
                    <SelectValue>{permissions[mode]}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {runtimeModeOptions.map((value) => (
                      <SelectItem key={value} value={value}>
                        {permissions[value]}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              {bot && (
                <div className="space-y-1.5">
                  <Label>
                    <Switch
                      checked={lookAround}
                      onCheckedChange={setLookAround}
                      disabled={
                        saving || !canSetLookAround || (!lookAround && availability !== "enable")
                      }
                      aria-describedby="bot-look-around-info"
                    />
                    見回り
                  </Label>
                  <div
                    id="bot-look-around-info"
                    className="space-y-1 text-xs text-muted-foreground"
                  >
                    <p>
                      初期設定では平日の午前9時に次の仕事を探します。「頼む」を押すまで、提案した仕事は始めません。
                    </p>
                    <p>見回りは Mac と Amu の起動中だけ動き、AI の利用枠を使います。</p>
                    <p>
                      {availability === "forbidden"
                        ? "設定を変更するには、接続先の操作権限を確認してください。"
                        : availability === "missing"
                          ? "見回りを始めるには、Bot のフォルダの場所を確認してください。"
                          : availability === "unsupported"
                            ? "見回りを使うには Codex または Claude を選んでください。"
                            : "Codex と Claude で使えます。"}
                    </p>
                  </div>
                </div>
              )}
              {!bot ? (
                <div className="space-y-2">
                  <Label>
                    <Switch checked={adopt} onCheckedChange={setAdopt} />
                    既存フォルダを使う
                  </Label>
                  {adopt && (
                    <>
                      <div className="flex items-center gap-2">
                        <Input
                          aria-label="既存フォルダの場所"
                          font="mono"
                          value={path}
                          placeholder="フォルダの絶対パス"
                          onChange={(event) => setPath(event.target.value)}
                        />
                        {pickFolder && (
                          <Button
                            variant="outline"
                            onClick={async () => {
                              try {
                                const selected = await pickFolder();
                                if (selected) setPath(selected);
                              } catch {
                                setError(
                                  "フォルダを選べませんでした。場所を直接入力してください。",
                                );
                              }
                            }}
                          >
                            選ぶ
                          </Button>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        役割や記憶のファイルがあれば、そちらを使います。既存のファイルは上書きしません。
                      </p>
                      <p className="text-sm">
                        登録済みのプロジェクトを選ぶと、表示名と既定のモデルが Bot
                        の設定に変わり、一覧の「Bots」に移ります。これまでの会話は Bot
                        ホームの「すべてのチャット」から開けます。
                      </p>
                    </>
                  )}
                </div>
              ) : (
                <details className="space-y-2 text-sm">
                  <summary className="cursor-pointer font-medium">保存先とスキル</summary>
                  <p className="wrap-anywhere text-muted-foreground">{bot.workspaceRoot}</p>
                  <p className="text-xs text-muted-foreground">
                    保存先を変えるには、いったん Bot
                    から外して、新しいフォルダで作り直してください。会話と記憶は元のプロジェクトに残ります。
                  </p>
                  {skillsPath && profile && (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span>スキル</span>
                        {local ? (
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={!connected}
                            onClick={async () => {
                              const result = await openFolder({
                                environmentId,
                                input: { cwd: skillsPath, editor: "file-manager" },
                              });
                              if (result._tag === "Failure")
                                setError(
                                  "スキルフォルダを開けませんでした。保存先の .agents/skills を確認してください。",
                                );
                            }}
                          >
                            フォルダを開く
                          </Button>
                        ) : (
                          <p className="wrap-anywhere text-muted-foreground">{skillsPath}</p>
                        )}
                      </div>
                      {profile.claudeSkillsWarning && (
                        <p role="status">{profile.claudeSkillsWarning}</p>
                      )}
                      {profile.skills.length ? (
                        <ul className="space-y-1 wrap-anywhere">
                          {profile.skills.map(({ name, description }) => (
                            <li key={name + ":" + description}>
                              {name} <span className="text-muted-foreground">{description}</span>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-xs text-muted-foreground">
                          スキルはまだありません。スキル用のフォルダに追加できます。
                        </p>
                      )}
                    </>
                  )}
                </details>
              )}
            </fieldset>
          </form>
          {bot && canRemove && (
            <div className="space-y-2 border-t pt-3">
              <Button
                variant="destructive-outline"
                size="sm"
                disabled={saving || !connected}
                onClick={() => setConfirmRemove(true)}
              >
                Remove Bot
              </Button>
              <AlertDialog open={confirmRemove} onOpenChange={setConfirmRemove}>
                <AlertDialogPopup>
                  <AlertDialogHeader>
                    <AlertDialogTitle>
                      「<span translate="no">{bot.name}</span>」を Bot から外しますか？
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                      {removeNote}
                      {dirty && " 保存していない変更は破棄されます。"}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <Button variant="outline" onClick={() => setConfirmRemove(false)}>
                      キャンセル
                    </Button>
                    <Button variant="destructive" disabled={saving || !connected} onClick={detach}>
                      Bot から外す
                    </Button>
                  </AlertDialogFooter>
                </AlertDialogPopup>
              </AlertDialog>
            </div>
          )}
        </DialogPanel>
        {(!connected || !editable || error) && (
          <p role="alert" className="px-6 pb-3 text-sm text-destructive">
            {!connected
              ? "接続が切れました。入力した内容はこの画面に残っています。再接続後に保存してください。"
              : !editable
                ? "この接続では Bot の設定を変更できません。"
                : error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={close}>
            キャンセル
          </Button>
          <Button
            type="submit"
            form="bot-editor"
            disabled={!editable || !connected || saving || Boolean(blockedDraft || conflict)}
          >
            {saving ? "保存中…" : bot ? "保存" : "作成"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
