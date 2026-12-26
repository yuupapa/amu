import { useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import type { Bot, BotSuggestion, EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";
import { Button } from "../../components/ui/button";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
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
  const accept = useAtomCommand(serverEnvironment.acceptBotSuggestion, { reportFailure: false });
  const dismiss = useAtomCommand(serverEnvironment.dismissBotSuggestion, { reportFailure: false });

  async function decide(id: string, decision: Decision) {
    const input = { environmentId, input: { id } };
    const location = router.state.location;
    const result = decision === "accept" ? await accept(input) : await dismiss(input);
    if (result._tag === "Failure") {
      suggestions.refresh();
      return false;
    }
    if (result.value && router.state.location === location) {
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId: result.value },
      });
    }
    return true;
  }
  return (
    <section className="space-y-2 text-sm">
      <h2 className="text-base font-semibold">Bot suggestions</h2>
      {!connected ? (
        <p role="status">再接続後に提案を確認してください。</p>
      ) : suggestions.error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          <p>提案を取得できませんでした。接続を確認して再読み込みしてください。</p>
          <Button variant="outline" size="sm" onClick={suggestions.refresh}>
            再読み込み
          </Button>
        </div>
      ) : !suggestions.data ? (
        <p role="status">提案を読み込んでいます。少しお待ちください。</p>
      ) : suggestions.data.length === 0 ? (
        <p className="text-muted-foreground">
          {bot.lookAround.enabled
            ? "今は提案がありません。次の見回りの後に確認してください。"
            : "「Bot を編集」で見回りをオンにすると、ここで次の仕事の提案を確認できます。"}
        </p>
      ) : (
        <>
          <p className="text-muted-foreground">
            「頼む」を押すと、依頼文をホームチャットに送ります。「見送る」と、この提案は一覧から消えます。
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
            {suggestions.data.map((item) => (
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
    </section>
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
  decide: (id: string, decision: Decision) => Promise<boolean>;
}) {
  const [submit] = useState(createSuggestionGuard);
  const [state, setState] = useState<Decision | "ready" | "failed" | "done">("ready");
  const busy = state === "accept" || state === "dismiss";
  function choose(decision: Decision) {
    void submit(async () => {
      setState(decision);
      const success = await decide(item.id, decision);
      setState(success ? "done" : "failed");
      return success;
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
      {state === "failed" && (
        <p role="alert" className="text-destructive">
          操作を完了できませんでした。接続を確認し、もう一度お試しください。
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
