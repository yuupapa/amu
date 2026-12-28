import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useNavigate, useParams } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  botSidebarRows,
  excludeBotProjects,
  supportsBots,
} from "@t3tools/client-runtime/state/bots";
import {
  threadRuntimeIsActive,
  type EnvironmentProject,
} from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationReadScope, type EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { chooseDeskFilter, useDesk } from "../phone/deskStore";
import { ListChecks, PlusIcon } from "lucide-react";
import { useContext, useMemo, useState } from "react";

import { Mochi } from "./Mochi";
import { Button } from "../../components/ui/button";
import { CollapsibleSectionHeader } from "../../components/ui/collapsible-section-header";
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "../../components/ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { useThreadShellsForProjectRefs } from "../../state/entities";
import { useConnectedEnvironmentIds, useEnvironmentIdentities } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { botFolderHints } from "./botPresentation";

const botSupportAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) =>
    supportsBots(get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities),
  ),
);

// A server without the capability never receives a Bots request, even in a mixed catalog.
export function useBotEnvironments() {
  const registry = useContext(RegistryContext);
  const identities = useEnvironmentIdentities();
  const connected = useConnectedEnvironmentIds();
  const readable = useEnvironmentsWithScope(identities, AuthOrchestrationReadScope);
  const environments = useMemo(
    () =>
      Atom.make((get) =>
        identities.flatMap(({ environmentId, label }) => {
          if (
            !connected.includes(environmentId) ||
            !readable.has(environmentId) ||
            !get(botSupportAtom(environmentId))
          )
            return [];
          const atom = serverEnvironment.botsLive({ environmentId, input: {} });
          const result = get(atom);
          return [
            {
              environmentId,
              label,
              bots: Option.getOrElse(AsyncResult.value(result), () => []),
              loading: result._tag === "Initial",
              failed: result._tag === "Failure",
              canCreate: get(serverEnvironment.createBot.permissionAtom(environmentId)),
              refresh: () => registry.refresh(atom),
            },
          ];
        }),
      ),
    [connected, identities, readable, registry],
  );
  return useAtomValue(environments);
}

type BotEnvironment = ReturnType<typeof useBotEnvironments>[number];

export function useNonBotProjects(projects: readonly EnvironmentProject[]) {
  const environments = useBotEnvironments();
  return useMemo(() => excludeBotProjects(projects, environments), [projects, environments]);
}

function BotGroup({ environment, showLabel }: { environment: BotEnvironment; showLabel: boolean }) {
  const { environmentId, bots, label, loading, failed, canCreate, refresh } = environment;
  const { counts, home, dock, filter } = useDesk();
  const showFilters = home === environmentId || dock === environmentId;
  const folderHints = useMemo(() => botFolderHints(bots), [bots]);
  const [expanded, setExpanded] = useState(true);
  const { isMobile, setOpenMobile } = useSidebar();
  const navigate = useNavigate();
  const selectedBot = useParams({
    strict: false,
    select: (params) => (params.environmentId === environmentId ? params.botId : undefined),
  });
  const refs = useMemo(
    () => bots.map((bot) => scopeProjectRef(environmentId, bot.id)),
    [bots, environmentId],
  );
  const threads = useThreadShellsForProjectRefs(refs);
  const routing = useEnvironmentQuery(
    bots.length > 0 ? serverEnvironment.routingLive({ environmentId, input: {} }) : null,
  );
  const rows = useMemo(() => {
    const pending = new Set(
      routing.data?.decisions
        .filter((item) => item.status === "pending")
        .map((item) => item.threadId),
    );
    return botSidebarRows(
      bots,
      threads
        .filter((thread) => !thread.archivedAt && !thread.deletedAt)
        .map((thread) => ({
          projectId: thread.projectId,
          hasPendingApprovals: thread.hasPendingApprovals || pending.has(thread.id),
          hasPendingUserInput: thread.hasPendingUserInput,
          working: threadRuntimeIsActive(thread.runtime),
          failed: thread.latestRun?.status === "failed",
        })),
    );
  }, [bots, threads, routing.data]);
  const open = (botId: string) => {
    if (isMobile) setOpenMobile(false);
    void navigate({ to: "/bots/$environmentId/$botId", params: { environmentId, botId } });
  };
  return (
    <SidebarGroup>
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1">
          <CollapsibleSectionHeader
            expanded={expanded}
            tone="emphasized"
            onClick={() => setExpanded((current) => !current)}
            accessory={showLabel ? <span className="truncate">{label}</span> : null}
          >
            Bots
          </CollapsibleSectionHeader>
        </div>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                disabled={!canCreate}
                aria-label={showLabel ? `${label} に Bot を作成` : "Bot を作成"}
                onClick={() => open("new")}
              >
                <PlusIcon />
              </Button>
            }
          />
          <TooltipPopup>
            {canCreate ? "Bot を作成" : "この接続では Bot を作成できません"}
          </TooltipPopup>
        </Tooltip>
      </div>
      {expanded && loading ? (
        <p role="status" className="px-2 text-xs text-muted-foreground">
          読み込んでいます。少しお待ちください。
        </p>
      ) : null}
      {expanded && failed ? (
        <div className="flex flex-wrap items-center gap-1 px-2 text-xs">
          <span role="alert">一覧を読み込めませんでした</span>
          <Button variant="outline" size="xs" onClick={refresh}>
            再読み込み
          </Button>
        </div>
      ) : null}
      {expanded && !loading && !failed && rows.length === 0 && (
        <p className="px-2 py-1 text-xs text-muted-foreground">
          {canCreate
            ? "＋から名前を付けて、仕事を頼める Bot を作れます。"
            : "Bot はまだありません。作成するには接続先の操作権限を確認してください。"}
        </p>
      )}
      {expanded && rows.length > 0 ? (
        <SidebarMenu>
          {(["全案件", "返事待ち", "停止中"] as const).map(
            (state) =>
              (state === "全案件" || showFilters) && (
                <SidebarMenuItem key={state}>
                  <SidebarMenuButton
                    type="button"
                    isActive={showFilters && filter === state}
                    onClick={() => {
                      if (isMobile) setOpenMobile(false);
                      if (home && home !== environmentId) {
                        const target = bots.find((b) => b.name === "参謀") ?? bots[0];
                        if (target) open(target.id);
                      }
                      chooseDeskFilter(environmentId, state);
                    }}
                  >
                    <ListChecks size={16} />
                    <span className="flex-1">{state === "全案件" ? "全案件の仕事" : state}</span>
                    {counts?.id === environmentId && state !== "全案件" && (
                      <span>{state === "返事待ち" ? counts.waiting : counts.stopped}</span>
                    )}
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ),
          )}
          {rows.map(({ bot, status }) => (
            <SidebarMenuItem key={bot.id}>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <SidebarMenuButton
                      type="button"
                      size={folderHints.has(bot.id) ? "lg" : "default"}
                      isActive={selectedBot === bot.id}
                      onClick={() => open(bot.id)}
                    >
                      <Mochi bot={bot} mini />
                      <span translate="no" className="min-w-0 flex-1">
                        <span data-bot-name="" className="block truncate">
                          {bot.name}
                        </span>
                        {folderHints.has(bot.id) && (
                          <span dir="rtl" className="block truncate text-left text-xs">
                            <bdi dir="ltr">{folderHints.get(bot.id)}</bdi>
                          </span>
                        )}
                      </span>
                      {bot.folderStatus === "unreadable" ? (
                        <span className="shrink-0 text-xs text-destructive">読取不可</span>
                      ) : bot.folderStatus === "missing" ? (
                        <span className="shrink-0 text-xs text-destructive">フォルダなし</span>
                      ) : status === "needsYou" ? (
                        <span className="shrink-0 text-xs text-warning-foreground">
                          <span aria-hidden="true">◆ </span>要確認
                        </span>
                      ) : status === "working" ? (
                        <span className="shrink-0 text-xs text-info-foreground">
                          <span aria-hidden="true">● </span>作業中
                        </span>
                      ) : status === "failed" ? (
                        <span className="shrink-0 text-xs text-destructive">失敗</span>
                      ) : null}
                    </SidebarMenuButton>
                  }
                />
                <TooltipPopup side="right">
                  <span translate="no">{bot.name}</span>
                  {folderHints.has(bot.id) && (
                    <div translate="no" className="wrap-anywhere">
                      {bot.workspaceRoot}
                    </div>
                  )}
                  {bot.folderStatus === "unreadable" ? (
                    <div>フォルダのアクセス権を確認してください</div>
                  ) : bot.folderStatus === "missing" ? (
                    <div>フォルダが見つかりません</div>
                  ) : null}
                </TooltipPopup>
              </Tooltip>
            </SidebarMenuItem>
          ))}
        </SidebarMenu>
      ) : null}
    </SidebarGroup>
  );
}

export function BotsSection() {
  const environments = useBotEnvironments();
  const showLabel = useConnectedEnvironmentIds().length > 1;
  return environments.map((environment) => (
    <BotGroup key={environment.environmentId} environment={environment} showLabel={showLabel} />
  ));
}
