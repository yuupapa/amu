import { useAtomValue } from "@effect/atom-react";
import { useCanGoBack, useNavigate, useRouter } from "@tanstack/react-router";
import { Mochi } from "./Mochi";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { Bot, EnvironmentId } from "@t3tools/contracts";
import { MessageCirclePlusIcon, SettingsIcon } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import type { MochiState } from "./mochiAppearance";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { Button } from "../../components/ui/button";
import { SidebarInset } from "../../components/ui/sidebar";
import { isElectron } from "../../env";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { BotBoard, BotChats } from "./BotBoard";
import { BotEditorDialog } from "./BotEditorDialog";
import { BotSuggestions } from "./BotSuggestions";
import { useBotEnvironments } from "./BotsSection";
import { botErrorMessage, botModelName } from "./botPresentation";

import { useDesk, hideDesk, showDesk } from "../phone/deskStore";
const Desk = lazy(async () => ({ default: (await import("../phone/PhonePage")).WorkDesk }));
export function BotHome({ environmentId, botId }: { environmentId: EnvironmentId; botId: string }) {
  const navigate = useNavigate();
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const environments = useBotEnvironments();
  const destination = environments.find((entry) => entry.environmentId === environmentId);
  const [lastBot, setLastBot] = useState<Bot | undefined>();
  const live = destination?.bots.find((item) => item.id === botId);
  const bot =
    live ?? (!destination || destination.loading || destination.failed ? lastBot : undefined);
  if (bot !== lastBot) setLastBot(bot);
  const [classic, chooseClassic] = useState(false);
  const chief = bot?.name === "参謀";
  const desk = chief && !classic;
  useEffect(() => {
    if (!desk) return;
    useDesk.setState({ home: environmentId, dock: null, filter: "全案件" });
    return () => useDesk.setState({ home: null });
  }, [desk, environmentId]);
  const [editing, setEditing] = useState<Bot | null>(null);
  const [savedSettings, setSavedSettings] = useState(false);
  const startHome = useAtomCommand(serverEnvironment.openBotHome, { reportFailure: false });
  const canStart = useAtomValue(serverEnvironment.openBotHome.permissionAtom(environmentId));
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState(false);
  async function openChiefChat() {
    if (!bot || opening || !canStart) return;
    setOpening(true);
    const result = await startHome({ environmentId, input: { botId: bot.id } });
    setOpening(false);
    if (result._tag === "Success") {
      if (window.innerWidth >= 1050) showDesk(environmentId);
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId: result.value },
      });
    } else setOpenError(true);
  }
  const leave = () => {
    if (canGoBack) router.history.back();
    else void navigate({ to: "/", replace: true });
  };
  const removed = () => {
    setEditing(null);
    void navigate({ to: "/", replace: true });
  };
  const create = botId === "new";
  // Keep the dialog mounted across reconnects. The command rechecks permissions on submit.
  const [started, setStarted] = useState(false);
  if (create && destination?.canCreate && !started) setStarted(true);
  const saved = (item: Bot) => {
    setEditing(null);
    setSavedSettings(!create);
    if (create)
      void navigate({
        to: "/bots/$environmentId/$botId",
        params: { environmentId, botId: item.id },
        replace: true,
      });
  };
  return (
    <SidebarInset>
      <WorkspacePageHeader electron={isElectron}>
        <span className="truncate text-sm font-medium">{desk ? "参謀" : "Bots"}</span>
        {chief && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              hideDesk();
              chooseClassic(!classic);
            }}
          >
            {desk ? "従来のBot画面" : "全案件の仕事"}
          </Button>
        )}
        {desk && bot && (
          <Button size="sm" disabled={!canStart || opening} onClick={() => void openChiefChat()}>
            参謀に相談
          </Button>
        )}
      </WorkspacePageHeader>
      {desk ? (
        <Suspense fallback={<p>全案件の仕事を読み込んでいます…</p>}>
          {openError && (
            <p role="alert">参謀のチャットを開けませんでした。接続と操作権限を確認してください。</p>
          )}
          <Desk key={environmentId} mode="home" environmentId={environmentId} />
        </Suspense>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 pt-6 pb-16 sm:px-8">
            {bot ? (
              <>
                <BotBoard
                  bot={bot}
                  environmentId={environmentId}
                  connected={Boolean(destination)}
                  renderOverview={(state) => (
                    <>
                      <BotOverview
                        state={state}
                        bot={bot}
                        environmentId={environmentId}
                        refresh={destination?.refresh}
                        sameName={Boolean(
                          destination?.bots.some(
                            (other) => other.id !== bot.id && other.name === bot.name,
                          ),
                        )}
                        onEdit={() => {
                          setSavedSettings(false);
                          setEditing(bot);
                        }}
                      />
                      {savedSettings && (
                        <p role="status" className="text-sm">
                          Bot の設定を保存しました。
                        </p>
                      )}
                    </>
                  )}
                />
                <BotSuggestions
                  bot={bot}
                  environmentId={environmentId}
                  connected={Boolean(destination)}
                />
              </>
            ) : started ? null : (
              <div className="space-y-4">
                <p role="status">
                  {!destination
                    ? "接続先を確認しています。表示されない場合は接続設定を確認してください。"
                    : destination.failed
                      ? "一覧を読み込めませんでした。接続を確認して再読み込みしてください。"
                      : destination.loading
                        ? "Bot を読み込んでいます。少しお待ちください。"
                        : create
                          ? "この接続先では Bot を作成できません。操作権限を確認してください。"
                          : "Bot が見つかりません。サイドバーで別の Bot を選んでください。"}
                </p>
                <div className="flex gap-2">
                  <Button variant="outline" onClick={leave}>
                    戻る
                  </Button>
                  {destination && <Button onClick={destination.refresh}>再読み込み</Button>}
                </div>
              </div>
            )}
            {(editing || started) && (
              <BotEditorDialog
                environmentId={environmentId}
                bot={editing}
                onClose={create ? leave : () => setEditing(null)}
                onSaved={saved}
                onRemoved={removed}
              />
            )}
          </div>
        </div>
      )}
    </SidebarInset>
  );
}

function BotOverview({
  state,
  bot,
  environmentId,
  onEdit,
  refresh,
  sameName,
}: {
  bot: Bot;
  environmentId: EnvironmentId;
  state: MochiState;
  onEdit: () => void;
  refresh: (() => void) | undefined;
  sameName: boolean;
}) {
  const navigate = useNavigate();

  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const provider = providers?.find((item) => item.instanceId === bot.modelSelection.instanceId);
  const canEdit = useAtomValue(serverEnvironment.updateBot.permissionAtom(environmentId));
  const canOpen = useAtomValue(serverEnvironment.openBotHome.permissionAtom(environmentId));
  const openHome = useAtomCommand(serverEnvironment.openBotHome, { reportFailure: false });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const botId = bot.id;
  const validateHome = useCallback(async () => {
    const result = await openHome({ environmentId, input: { botId } });
    if (result._tag === "Success") return { threadId: result.value };
    const cause = squashAtomCommandFailure(result);
    return {
      error: botErrorMessage(
        cause,
        "チャットを開けませんでした。接続を確認して、もう一度お試しください。",
      ),
    };
  }, [environmentId, botId, openHome]);
  useEffect(() => {
    if (!canOpen) return;
    let disposed = false;
    void validateHome().then((result) => {
      if (!disposed) setError(result.error ?? "");
    });
    return () => {
      disposed = true;
    };
  }, [validateHome, canOpen]);
  const chat = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const result = canOpen ? await validateHome() : { threadId: bot.homeThreadId };
      if ("error" in result && result.error) {
        setError(result.error);
        return;
      }
      if (result.threadId)
        await navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId, threadId: result.threadId },
        });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          <Mochi bot={bot} state={state} />
          <div className="min-w-0">
            <h1 translate="no" className="text-xl font-semibold [overflow-wrap:anywhere]">
              {bot.name}
            </h1>
            <p translate="no" className="truncate text-sm text-muted-foreground">
              {botModelName(bot.modelSelection.model, provider)}
            </p>
            {sameName && (
              <p translate="no" className="text-xs wrap-anywhere text-muted-foreground">
                {bot.workspaceRoot}
              </p>
            )}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => void chat()} disabled={busy || (!canOpen && !bot.homeThreadId)}>
            <MessageCirclePlusIcon />
            Open home chat
          </Button>
          <BotChats bot={bot} environmentId={environmentId} />
          <Button variant="outline" onClick={onEdit} disabled={!canEdit}>
            <SettingsIcon />
            Edit Bot
          </Button>
        </div>
      </div>
      {(error || bot.folderStatus !== "ok") && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          <p>
            {error ||
              (bot.folderStatus === "unreadable"
                ? "フォルダを読み取れません。"
                : "フォルダが見つかりません。")}{" "}
            フォルダの場所、アクセス権と接続を確認してください。
          </p>
          {refresh && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setError("");
                refresh();
              }}
            >
              再読み込み
            </Button>
          )}
        </div>
      )}
    </>
  );
}
