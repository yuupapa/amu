import { AuthFilesystemReadScope, type Bot, type EnvironmentId } from "@t3tools/contracts";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { BotAutomation } from "../bots/BotAutomation";

export function BotDetails({ bot, environmentId }: { bot: Bot; environmentId: EnvironmentId }) {
  const allowed = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const profile = useEnvironmentQuery(
    allowed && bot.folderStatus === "ok"
      ? serverEnvironment.botProfile({ environmentId, input: { botId: bot.id } })
      : null,
  );
  const role = profile.data?.soul
    .split("\n")
    .find((line) => line.trim() && !line.trim().startsWith("#"));
  return (
    <>
      <p>
        {role?.slice(0, 180) ||
          (!allowed
            ? "役割の表示にはファイルの閲覧権限が必要です。"
            : profile.isPending && bot.folderStatus === "ok"
              ? "役割を読み込んでいます…"
              : "役割を確認できません。")}
      </p>
      <BotAutomation bot={bot} environmentId={environmentId} />
    </>
  );
}
