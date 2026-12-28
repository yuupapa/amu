import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationReadScope, type Bot, type EnvironmentId } from "@t3tools/contracts";
import { lazy, Suspense, useState } from "react";

import { Button } from "~/components/ui/button";
import { useEnvironment } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { automationForBot } from "./BotAutomationState";
import { BotLookAround, BotSchedules } from "./BotSchedules";

const Editor = lazy(async () => ({ default: (await import("./BotEditorDialog")).BotEditorDialog }));

type Props = { bot: Bot; environmentId: EnvironmentId };

export function BotAutomation({ bot, environmentId }: Props) {
  return (
    <AutomationPanel
      key={JSON.stringify([environmentId, bot.id])}
      bot={bot}
      environmentId={environmentId}
    />
  );
}

function AutomationPanel({ bot, environmentId }: Props) {
  const connected = useEnvironment(environmentId)?.connection.phase === "connected";
  const readable = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canEdit = useAtomValue(serverEnvironment.updateBot.permissionAtom(environmentId));
  const canSetPatrol = useAtomValue(
    serverEnvironment.setBotLookAround.permissionAtom(environmentId),
  );
  const [editing, setEditing] = useState(false);
  const query = useEnvironmentQuery(
    connected && readable
      ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} })
      : null,
  );
  const { schedules, patrol } = automationForBot(bot, query.data?.tasks ?? []);
  const ready = connected && readable && query.isSuccess;
  if (!readable && connected) return <p role="status">予定を表示するには閲覧権限が必要です。</p>;
  return (
    <div className="min-w-0 space-y-5 text-sm">
      {!connected ? (
        <p role="status">接続が切れています。再接続後に予定を確認してください。</p>
      ) : query.error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          定期実行を取得できませんでした。
          <Button variant="outline" size="sm" onClick={query.refresh}>
            再読み込み
          </Button>
        </div>
      ) : !ready ? (
        <p role="status">定期実行を確認中です…</p>
      ) : null}
      <BotSchedules
        bot={bot}
        environmentId={environmentId}
        tasks={ready ? schedules : []}
        ready={ready}
      />
      {connected && (
        <BotLookAround
          bot={bot}
          environmentId={environmentId}
          task={ready ? patrol : undefined}
          refresh={query.refresh}
          ready={ready}
          onEdit={canEdit && canSetPatrol ? () => setEditing(true) : null}
        />
      )}
      {editing && (
        <Suspense fallback={<p role="status">Bot の設定を開いています…</p>}>
          <Editor
            bot={bot}
            environmentId={environmentId}
            onSaved={() => setEditing(false)}
            onClose={() => setEditing(false)}
            onRemoved={() => setEditing(false)}
          />
        </Suspense>
      )}
    </div>
  );
}
