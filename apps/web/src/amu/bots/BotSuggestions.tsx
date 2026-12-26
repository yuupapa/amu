import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useRouter } from "@tanstack/react-router";
import type { Bot, BotSuggestion, EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";
import { Button } from "../../components/ui/button";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { botErrorMessage } from "./botPresentation";
import { createSuggestionGuard } from "./botLookAround";

type Decision = "accept" | "dismiss";

export function BotSuggestions({
  environmentId,
  bot,
  connected,
}: {
  environmentId: EnvironmentId;
  bot: Bot;
  connected: boolean;
}) {
  const router = useRouter();
  const suggestions = useEnvironmentQuery(
    connected
      ? serverEnvironment.botSuggestions({ environmentId, input: { botId: bot.id } })
      : null,
  );
  const canAccept = useAtomValue(
    serverEnvironment.acceptBotSuggestion.permissionAtom(environmentId),
  );
  const canDismiss = useAtomValue(
    serverEnvironment.dismissBotSuggestion.permissionAtom(environmentId),
  );
  const canRestore = useAtomValue(
    serverEnvironment.restoreBotSuggestion.permissionAtom(environmentId),
  );
  const accept = useAtomCommand(serverEnvironment.acceptBotSuggestion, { reportFailure: false });
  const dismiss = useAtomCommand(serverEnvironment.dismissBotSuggestion, { reportFailure: false });
  const restore = useAtomCommand(serverEnvironment.restoreBotSuggestion, { reportFailure: false });
  const [dismissed, setDismissed] = useState<readonly BotSuggestion[]>([]);

  async function decide(item: BotSuggestion, decision: Decision) {
    const input = { environmentId, input: { id: item.id } };
    const location = router.state.location;
    const result = decision === "accept" ? await accept(input) : await dismiss(input);
    if (result._tag === "Failure") {
      suggestions.refresh();
      return botErrorMessage(
        squashAtomCommandFailure(result),
        "操作を完了できませんでした。接続を確認し、もう一度お試しください。",
      );
    }
    if (decision === "dismiss") {
      setDismissed((items) => [item, ...items]);
    }
    if (result.value && router.state.location === location) {
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId: result.value },
      });
    }
    return undefined;
  }
  async function undo(id: string) {
    const result = await restore({ environmentId, input: { id } });
    if (result._tag === "Failure") {
      suggestions.refresh();
      return false;
    }
    setDismissed((items) => items.filter((item) => item.id !== id));
    return true;
  }
  const open = suggestions.data?.filter((item) => !dismissed.some((d) => d.id === item.id));
  if (!bot.lookAround.enabled && !suggestions.error && open?.length === 0 && !dismissed.length) {
    return null;
  }
  return (
    <section className="space-y-2 text-sm">
      <h2 className="text-base font-semibold">提案</h2>
      {!connected ? (
        <p role="status">再接続後に提案を確認してください。</p>
      ) : suggestions.error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          <p>提案を取得できませんでした。接続を確認して再読み込みしてください。</p>
          <Button variant="outline" size="sm" onClick={suggestions.refresh}>
            再読み込み
          </Button>
        </div>
      ) : !open ? (
        <p role="status">提案を読み込んでいます。少しお待ちください。</p>
      ) : open.length === 0 ? (
        dismissed.length === 0 && <p className="text-muted-foreground">今は提案がありません。</p>
      ) : (
        <>
          <p className="text-muted-foreground">
            「頼む」を押すと、依頼文をホームチャットに送ります。見送りはこの画面を離れるまで取り消せます。
          </p>
          {(!canAccept || !canDismiss) && (
            <p>使えないボタンがある場合は、接続先の操作権限を確認してください。</p>
          )}
          {bot.folderStatus === "unreadable" && (
            <p>依頼するにはフォルダの読み取り権限を確認してください。</p>
          )}
          {bot.folderStatus === "missing" && (
            <p>依頼するには Bot のフォルダを元の場所に戻してください。</p>
          )}
          <ul className="divide-y rounded-lg border">
            {open.map((item) => (
              <SuggestionRow
                key={item.id}
                item={item}
                canAccept={canAccept && bot.folderStatus === "ok"}
                canDismiss={canDismiss}
                decide={decide}
              />
            ))}
          </ul>
        </>
      )}
      {dismissed.map((item) => (
        <DismissedSuggestion
          key={item.id}
          item={item}
          canRestore={connected && canRestore}
          undo={undo}
        />
      ))}
    </section>
  );
}

function DismissedSuggestion({
  item,
  canRestore,
  undo,
}: {
  item: BotSuggestion;
  canRestore: boolean;
  undo: (id: string) => Promise<boolean>;
}) {
  const [state, setState] = useState<"ready" | "restoring" | "failed">("ready");
  return (
    <div className="flex flex-wrap items-center gap-2 wrap-anywhere">
      <p role="status">
        「<span translate="no">{item.title}</span>」を見送りました。
      </p>
      <Button
        variant="outline"
        size="sm"
        disabled={!canRestore || state === "restoring"}
        onClick={async () => {
          setState("restoring");
          if (!(await undo(item.id))) setState("failed");
        }}
      >
        {state === "restoring" ? "取り消し中…" : "見送りを取り消す"}
      </Button>
      {state === "failed" && (
        <p role="alert">取り消せませんでした。提案の状態と接続を確認してください。</p>
      )}
    </div>
  );
}

function SuggestionRow({
  item,
  canAccept,
  canDismiss,
  decide,
}: {
  item: BotSuggestion;
  canAccept: boolean;
  canDismiss: boolean;
  decide: (item: BotSuggestion, decision: Decision) => Promise<string | undefined>;
}) {
  const [submit] = useState(createSuggestionGuard);
  const [state, setState] = useState<Decision | "ready" | "done" | { error: string }>("ready");
  const busy = state === "accept" || state === "dismiss";
  function choose(decision: Decision) {
    void submit(async () => {
      setState(decision);
      const error = await decide(item, decision);
      setState(error === undefined ? "done" : { error });
      return error === undefined;
    });
  }
  if (state === "done") return null;
  return (
    <li className="space-y-2 p-3 wrap-anywhere">
      <h3 translate="no" className="font-medium">
        {item.title}
      </h3>
      <p translate="no" className="whitespace-pre-wrap text-muted-foreground">
        {item.reason}
      </p>
      <div className="space-y-1 rounded-md bg-muted p-2">
        <p className="text-xs text-muted-foreground">依頼文</p>
        <p translate="no" className="whitespace-pre-wrap">
          {item.prompt}
        </p>
      </div>
      {typeof state === "object" && (
        <p role="alert" className="text-destructive">
          {state.error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={!canAccept || busy} onClick={() => choose("accept")}>
          {state === "accept" ? "依頼中…" : "頼む"}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={!canDismiss || busy}
          onClick={() => choose("dismiss")}
        >
          {state === "dismiss" ? "見送り中…" : "見送る"}
        </Button>
      </div>
    </li>
  );
}
