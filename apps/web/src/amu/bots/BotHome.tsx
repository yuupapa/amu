import { useAtomValue } from "@effect/atom-react";
import { useCanGoBack, useNavigate, useRouter } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { BotError, type Bot, type EnvironmentId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { BotIcon, MessageCirclePlusIcon, SettingsIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { Button } from "../../components/ui/button";
import { SidebarInset, SidebarTrigger } from "../../components/ui/sidebar";
import { isElectron } from "../../env";
import { useProject } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { BotBoard } from "./BotBoard";
import { BotEditorDialog } from "./BotEditorDialog";
import { BotSuggestions } from "./BotSuggestions";
import { useBotEnvironments } from "./BotsSection";

const isBotError = Schema.is(BotError);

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
  const [editing, setEditing] = useState<Bot | null>(null);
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
        <SidebarTrigger />
        <span className="truncate text-sm font-medium">Bots</span>
      </WorkspacePageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 pt-6 pb-16 sm:px-8">
          {bot ? (
            <>
              <BotOverview
                bot={bot}
                environmentId={environmentId}
                refresh={destination?.refresh}
                onEdit={() => {
                  setEditing(bot);
                }}
              />
              <BotBoard bot={bot} environmentId={environmentId} connected={Boolean(destination)} />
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
    </SidebarInset>
  );
}

function BotOverview({
  bot,
  environmentId,
  onEdit,
  refresh,
}: {
  bot: Bot;
  environmentId: EnvironmentId;
  onEdit: () => void;
  refresh: (() => void) | undefined;
}) {
  const navigate = useNavigate();
  const project = useProject(scopeProjectRef(environmentId, bot.id));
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
      error: isBotError(cause)
        ? cause.message
        : "チャットを開けませんでした。接続を確認して、もう一度お試しください。",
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
          {project ? (
            <ProjectFavicon project={project} fallbackIcon={BotIcon} className="size-8 shrink-0" />
          ) : (
            <BotIcon className="size-8 shrink-0" />
          )}
          <div className="min-w-0">
            <h1 translate="no" className="text-xl font-semibold [overflow-wrap:anywhere]">
              {bot.name}
            </h1>
            <p translate="no" className="truncate text-sm text-muted-foreground">
              {bot.modelSelection.model}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => void chat()} disabled={busy || (!canOpen && !bot.homeThreadId)}>
            <MessageCirclePlusIcon />
            Open home chat
          </Button>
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
