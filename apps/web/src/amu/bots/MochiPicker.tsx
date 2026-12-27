import { BotAppearance } from "@t3tools/contracts";
import { Button } from "../../components/ui/button";
import { Mochi } from "./Mochi";
import { automaticAppearance, type MochiBot } from "./mochiAppearance";

const titles = { color: "色", face: "顔", prop: "小物" };
const labels: Record<BotAppearance[keyof BotAppearance], string> = {
  violet: "すみれ",
  mint: "ミント",
  coral: "さんご",
  sky: "空色",
  honey: "はちみつ",
  rose: "さくら",
  lime: "若草",
  sand: "きなこ",
  round: "ぱっちり",
  smile: "にっこり",
  calm: "おっとり",
  bold: "きりっと",
  fan: "軍配",
  lens: "虫眼鏡",
  clap: "カチンコ",
  pencil: "鉛筆",
  book: "本",
  star: "星",
  flag: "旗",
  flower: "花",
  brush: "絵筆",
  letter: "手紙",
  none: "なし",
};

export function MochiPicker({
  bot,
  onChange,
}: {
  bot: MochiBot;
  onChange: (next: BotAppearance | null) => void;
}) {
  const value = bot.appearance ?? automaticAppearance(bot);
  return (
    <fieldset className="min-w-0 space-y-2 rounded-lg border p-3">
      <legend className="px-1 text-sm font-medium">もちの見た目</legend>
      <div className="flex flex-wrap items-center gap-3">
        <Mochi bot={bot} />
        <div className="flex min-w-0 flex-1 flex-wrap gap-2">
          {(["color", "face", "prop"] as const).map((key) => (
            <label key={key} className="flex min-w-24 flex-1 flex-col gap-1 text-sm">
              {titles[key]}
              <select
                className="h-8 rounded-md border bg-background px-1 text-foreground"
                value={value[key]}
                onChange={(event) => onChange({ ...value, [key]: event.currentTarget.value })}
              >
                {BotAppearance.fields[key].literals.map((id) => (
                  <option key={id} value={id}>
                    {labels[id]}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      </div>
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span role="status">{bot.appearance ? "自分で選択中" : "おまかせ中"}</span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-pressed={!bot.appearance}
          onClick={() => onChange(null)}
        >
          おまかせ
        </Button>
      </div>
    </fieldset>
  );
}
