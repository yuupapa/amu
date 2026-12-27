import type { BotAppearance } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { automaticAppearance, type MochiBot, type MochiState } from "./mochiAppearance";
import "./mochi.css";

const colors = {
  violet: "#8b7cf0",
  mint: "#4fb9a4",
  coral: "#f58f6c",
  sky: "#77bcee",
  honey: "#f4c456",
  rose: "#ee94b1",
  lime: "#a2cc68",
  sand: "#d5ae87",
};
// Keep illustration pigments independent of the surrounding UI theme.
const paint = {
  wood: "#8a5a33",
  purple: "#4a3b8f",
  gold: "#f7c948",
  walnut: "#6b4a32",
  glass: "#d9f1ff",
  steel: "#55616e",
  white: "#fff",
  slate: "#4a5162",
  silver: "#c3cad6",
  yellow: "#ffb331",
  cedar: "#ffe0af",
  graphite: "#433548",
  gloss: "#fff2ab",
  leather: "#a54446",
  pages: "#ffeacc",
  paper: "white",
  handle: "#86542e",
  sun: "#ffda56",
  amber: "#d98526",
  pole: "#635267",
  red: "#ed545b",
  leaf: "#59b558",
  stem: "#388553",
  petals: "#ff8db3",
  pollen: "#ffde6b",
  brush: "#974632",
  ferrule: "#d4dbe5",
  paint: "#436dcf",
  envelope: "#fff8df",
  edge: "#ac794e",
  seal: "#ce4d52",
  blush: "#ff8f8f",
  spark: "#f7b52c",
  sky: "#a9d8f7",
};
const props: Record<BotAppearance["prop"], ReactNode> = {
  fan: (
    <>
      <path d="M100 94V24" stroke={paint.wood} strokeWidth="4.5" strokeLinecap="round" />
      <path
        d="M100 22c13 0 18 6 17 13-1 5-5 6-5 9s5 4 6 10c1 8-6 12-18 12s-19-4-18-12c1-6 6-7 6-10s-4-4-5-9c-1-7 4-13 17-13z"
        fill={paint.purple}
        stroke={paint.gold}
        strokeWidth="2.5"
      />
      <circle cx="100" cy="44" r="8" fill={paint.gold} />
    </>
  ),
  lens: (
    <>
      <path d="M98 86l3-22" stroke={paint.walnut} strokeWidth="5.5" strokeLinecap="round" />
      <circle
        cx="103"
        cy="49"
        r="14"
        fill={paint.glass}
        fillOpacity=".85"
        stroke={paint.steel}
        strokeWidth="4"
      />
      <path
        d="M95 47q2-6 8-7"
        stroke={paint.white}
        strokeWidth="3"
        fill="none"
        strokeLinecap="round"
      />
    </>
  ),
  clap: (
    <>
      <rect x="83" y="58" width="32" height="22" rx="3" fill={paint.slate} />
      <g transform="rotate(-14 84 56)">
        <rect x="83" y="48" width="33" height="8" rx="2" fill={paint.slate} />
        <path d="M88 48l5 8M97 48l5 8M106 48l5 8" stroke={paint.white} strokeWidth="3.5" />
      </g>
      <path d="M89 67h20M89 73h13" stroke={paint.silver} strokeWidth="2" />
    </>
  ),

  pencil: (
    <g transform="rotate(15 98 78)">
      <rect x="92" y="39" width="12" height="43" rx="2" fill={paint.yellow} />
      <path d="M92 39l6-14 6 14" fill={paint.cedar} />
      <path d="M95 32l3-7 3 7" fill={paint.graphite} />
      <path d="M98 43v30" stroke={paint.gloss} strokeWidth="3" />
    </g>
  ),
  book: (
    <>
      <rect x="84" y="42" width="32" height="39" rx="4" fill={paint.leather} />
      <path d="M89 46v30h24" fill="none" stroke={paint.pages} strokeWidth="4" />
      <path d="M95 54h15" stroke={paint.paper} strokeWidth="3" />
    </>
  ),
  star: (
    <>
      <path d="M99 82V48" stroke={paint.handle} strokeWidth="4" />
      <path
        d="M99 24l6 13 14 2-10 10 2 14-12-7-13 7 3-14-10-10 14-2z"
        fill={paint.sun}
        stroke={paint.amber}
        strokeWidth="2"
      />
    </>
  ),
  flag: (
    <>
      <path d="M93 86V26" stroke={paint.pole} strokeWidth="4" />
      <path d="M95 28h26l-8 11 8 11H95z" fill={paint.red} />
    </>
  ),
  flower: (
    <>
      <path
        d="M99 83V44m0 27q16 0 15-12-14 1-15 12"
        fill={paint.leaf}
        stroke={paint.stem}
        strokeWidth="3"
      />
      {[0, 72, 144, 216, 288].map((a) => (
        <circle
          key={a}
          transform={`rotate(${a} 99 44)`}
          cx="99"
          cy="33"
          r="8"
          fill={paint.petals}
        />
      ))}
      <circle cx="99" cy="44" r="8" fill={paint.pollen} />
    </>
  ),
  brush: (
    <>
      <path d="M96 86l6-38" stroke={paint.brush} strokeWidth="8" strokeLinecap="round" />
      <path d="M102 55l1-10" stroke={paint.ferrule} strokeWidth="10" />
      <path d="M98 46Q89 33 110 21Q105 28 112 36Q114 44 107 47Z" fill={paint.paint} />
    </>
  ),
  letter: (
    <>
      <rect
        x="82"
        y="49"
        width="37"
        height="27"
        rx="3"
        fill={paint.envelope}
        stroke={paint.edge}
        strokeWidth="2"
      />
      <path d="M83 51l17 14 18-14" fill="none" stroke={paint.edge} strokeWidth="2" />
      <circle cx="100" cy="64" r="4" fill={paint.seal} />
    </>
  ),
  none: null,
};
const labels = { idle: "待機中", working: "作業中", needsYou: "確認待ち", done: "完了" };
const ink = "#3b302c";
export function Mochi({
  bot,
  state = "idle",
  mini = false,
}: {
  bot: MochiBot;
  state?: MochiState;
  mini?: boolean;
}) {
  const { color, face, prop } = bot.appearance ?? automaticAppearance(bot);
  const fill = colors[color];
  const done = state === "done",
    wait = state === "needsYou";
  const hand = { fill, stroke: ink, strokeOpacity: 0.26, strokeWidth: 1.5 };
  return (
    <svg
      viewBox={mini ? "16 20 88 88" : "-4 -2 128 116"}
      width={mini ? 22 : 104}
      className={mini ? "size-[22px] shrink-0" : "shrink-0 overflow-visible"}
      data-mochi={mini ? undefined : state}
      role={mini ? undefined : "img"}
      aria-hidden={mini || undefined}
      aria-label={mini ? undefined : labels[state]}
    >
      {!mini && <ellipse cx="60" cy="107" rx="34" ry="4" fill="currentColor" opacity=".12" />}
      <g data-mochi-part="all">
        <g data-mochi-part="body" fill={fill}>
          <path d="M42 34c-5-13-15-13-15-3 0 6 3 11 8 14zM78 34c5-13 15-13 15-3 0 6-3 11-8 14z" />
          <path d="M60 28c28 0 40 20 40 44 0 23-14 32-40 32S20 95 20 72c0-24 12-44 40-44z" />
          <ellipse cx="60" cy="86" rx="24" ry="15" fill={paint.white} opacity=".3" />
          <g fill="none" stroke={ink} strokeLinecap="round" strokeWidth={mini ? 5 : 3.6}>
            {done || face === "smile" ? (
              <path d="M42 64q6-8 12 0M66 64q6-8 12 0" />
            ) : face === "calm" ? (
              <path d="M42 61q6 6 12 0M66 61q6 6 12 0" />
            ) : (
              <>
                {face === "bold" && <path d="M40 49l12 4m16 0 12-4" />}
                {[48, 72].map((x) => (
                  <g key={x} data-mochi-part="eye" stroke="none">
                    <ellipse cx={x} cy="62" rx={mini ? 6.5 : 4.8} ry={mini ? 8 : 6.2} fill={ink} />
                    <circle cx={x + 1.6} cy="59.7" r="1.7" fill={paint.paper} />
                  </g>
                ))}
              </>
            )}
            {wait ? (
              <ellipse cx="60" cy="72" rx="3" ry="3.6" fill={ink} stroke="none" />
            ) : (
              <path
                d={done ? "M54 70q6 9 12 0" : "M54 70q6 6 12 0"}
                fill={done ? "#d9534a" : "none"}
                strokeWidth={mini ? 4 : 2.8}
              />
            )}
          </g>
          {!mini &&
            [38, 82].map((x) => (
              <ellipse key={x} cx={x} cy="71" rx="5.5" ry="3.4" fill={paint.blush} opacity=".6" />
            ))}
        </g>
        {!mini &&
          (wait ? (
            <g data-mochi-part="wave">
              <path d="M28 80L13 56" stroke={fill} strokeWidth="12" strokeLinecap="round" />
              <circle cx="13" cy="55" r="8" {...hand} />
            </g>
          ) : (
            <>
              <ellipse cx="23" cy="80" rx="8" ry="9" {...hand} />
              <g data-mochi-part="prop">
                {props[prop]}
                <circle cx="97" cy="81" r="8" {...hand} />
              </g>
            </>
          ))}
      </g>
      {state === "working" && !mini && (
        <>
          <rect x="1" y="9" width="34" height="19" rx="9.5" fill={paint.sky} />
          {[10, 18, 26].map((x) => (
            <circle key={x} cx={x} cy="18.5" r="2.6" fill={ink} />
          ))}
        </>
      )}
      {wait && (
        <>
          <circle cx="104" cy="22" r="13" fill={paint.spark} />
          <text x="104" y="28" textAnchor="middle" fontSize="18" fontWeight="700" fill={ink}>
            ?
          </text>
        </>
      )}
      {done && (
        <path
          fill={paint.spark}
          d="M14 22l3 7 7 3-7 3-3 7-3-7-7-3 7-3zM60 2l2 5 5 2-5 2-2 5-2-5-5-2 5-2z"
        />
      )}
    </svg>
  );
}
