import { ProjectId } from "@t3tools/contracts";
import type { Bot, PhoneCard, ThreadId, EnvironmentId } from "@t3tools/contracts";
import {
  lazy,
  Suspense,
  useEffect,
  useState,
  useRef,
  useLayoutEffect,
  type ReactNode,
} from "react";
import { Inbox, ListChecks, Film, MessagesSquare, X, Search, RefreshCw } from "lucide-react";
import { Mochi } from "../bots/Mochi";
import { replyChoices, singleFlight } from "./inbox";
import styles from "./phone.module.css";

import {
  cardKey,
  safeInline,
  summarize,
  states,
  type Action,
  type Job,
  type Filter,
  type Chat,
} from "./work";
import { useDesk, hideDesk } from "./deskStore";
export type { Chat } from "./work";
const BotDetails = lazy(async () => ({ default: (await import("./BotDetails")).BotDetails }));
export type Tab = "返事待ち" | "仕事" | "動画" | "Bot";
const tabs = [
  ["返事待ち", Inbox],
  ["仕事", ListChecks],
  ["動画", Film],
  ["Bot", MessagesSquare],
] as const;
export function stamp(at: string) {
  return new Date(at).toLocaleString("ja-JP", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
function Heading({ chat, at }: { chat: Chat; at: string }) {
  return (
    <>
      <div className={styles["ph-meta"]}>
        <span>
          {chat.project}
          {chat.source && chat.project !== chat.source ? " · " + chat.source : ""}
        </span>
        <time>
          {chat.start === at ? "開始 " : ""}
          {stamp(at)}
        </time>
      </div>
      <h2>{chat.title}</h2>
      {chat.parent && <small>親チャット　{chat.parent}</small>}
    </>
  );
}
type Props = {
  canOpenHome: boolean;
  label?: string | undefined;
  picker?: ReactNode;
  mode: "phone" | "home" | "panel";
  environmentId: EnvironmentId;
  change: (id: ThreadId, action: Action) => Promise<void>;
  botsError: boolean;
  tab: Tab;
  select: (tab: Tab) => void;
  bots: readonly Bot[];
  consult: (bot: Bot) => void;
  connected: boolean;
  canSend: boolean;
  loading: boolean;
  error: string;
  refresh: () => void;
  chats: Map<ThreadId, Chat>;
  cards: readonly PhoneCard[];
  open: (id: ThreadId) => void;
  answer: (card: PhoneCard, value: string) => Promise<boolean>;
  video: ReactNode;
};
function QuestionBody({ text }: { text: string }) {
  const [expanded, toggle] = useState(false);
  // Render only plain text. Never load embedded files or follow links from the inbox.
  const body = text
    .replace(/!?\[([^\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*|\x60/g, "")
    .trim();
  const tail = Array.from(body.split("\n").slice(-5).join("\n")).slice(-120).join("");
  const long = tail.length < body.length;
  return (
    <>
      <p>{long && !expanded ? "…" + tail : body}</p>
      {long && (
        <button
          className={styles["ph-link"]}
          aria-expanded={expanded}
          onClick={() => toggle(!expanded)}
        >
          {expanded ? "折りたたむ" : "続きを読む"}
        </button>
      )}
    </>
  );
}
function Card({
  card,
  chat,
  actions,
  grouped = false,
}: {
  card: PhoneCard;
  chat: Chat;
  actions: Props;
  grouped?: boolean;
}) {
  const [draft, set] = useState("");
  const [state, status] = useState<"idle" | "busy" | "sent" | "failed">("idle");
  const [run] = useState(singleFlight);
  const send = (value: string) =>
    void run(async () => {
      status("busy");
      try {
        status((await actions.answer(card, value)) ? "sent" : "failed");
      } catch {
        status("failed");
      }
    });
  const parsed = card.kind === "reply" ? replyChoices(card.text) : null;
  const custom = parsed || card.custom;
  const missingOperation = card.kind === "approval" && !card.operation?.value.trim();
  const chatOnly = !safeInline(card);
  return (
    <article>
      {grouped ? (
        <small>
          <time>{stamp(card.at)}</time>
        </small>
      ) : (
        <Heading chat={chat} at={card.at} />
      )}
      {card.kind === "reply" || card.kind === "question" ? (
        <QuestionBody text={parsed?.body ?? card.text} />
      ) : (
        <p>{missingOperation ? "チャットで確認してください" : card.text}</p>
      )}
      {card.operation && (
        <>
          <strong>
            {card.operation.kind === "command"
              ? "実行する命令"
              : chatOnly
                ? "変更対象の一部"
                : "変更するファイル"}
          </strong>
          <pre dir="ltr">{card.operation.value}</pre>
        </>
      )}
      {card.unavailable ? (
        <small>回答できません。元のチャットで状況を確認してください。</small>
      ) : chatOnly ? (
        <small>この内容は元のチャットで回答してください。</small>
      ) : state === "sent" ? (
        <strong role="status">送信済み</strong>
      ) : (
        <fieldset disabled={!actions.canSend || state === "busy"}>
          {card.kind === "approval" && !missingOperation && (
            <div className={styles["ph-row"]}>
              <button className={styles["ph-primary"]} onClick={() => send("accept")}>
                今回だけ許可
              </button>
              <button onClick={() => send("decline")}>拒否</button>
            </div>
          )}
          {card.options?.map((o) => (
            <button key={o.value ?? o.label} onClick={() => send(o.value ?? o.label)}>
              {o.label}
              <small>{o.description}</small>
            </button>
          ))}
          {parsed?.options.slice(0, -1).map((o) => (
            <button key={o} onClick={() => send(o)}>
              {o}
            </button>
          ))}
          {custom && (
            <div className={styles["ph-row"]}>
              <input
                value={draft}
                aria-label="自由入力"
                placeholder="自由入力"
                onChange={(e) => set(e.target.value)}
              />
              <button
                disabled={!draft.trim()}
                className={styles["ph-primary"]}
                onClick={() => send(draft)}
              >
                送信
              </button>
            </div>
          )}
        </fieldset>
      )}
      {state === "failed" && (
        <p role="alert">
          受付を確認できません。別の端末で回答済みの可能性があります。更新してください。
        </p>
      )}
      <button
        className={styles["ph-link"]}
        disabled={!actions.connected}
        onClick={() => actions.open(chat.id)}
      >
        {chatOnly ? "チャットを開く" : "全文を読む"}
      </button>
    </article>
  );
}
type Summary = ReturnType<typeof summarize>;
function JobRow({ job, actions }: { job: Job; actions: Props }) {
  const { chat, state, questions, required } = job;
  const [expanded, toggle] = useState(false);
  const [confirming, ask] = useState(false);
  const change = (action: Action) => {
    ask(false);
    void actions.change(chat.id, action);
  };
  return (
    <section className={styles.job} data-state={state}>
      <button
        className={styles.jobTitle}
        aria-expanded={expanded}
        onClick={() => toggle(!expanded)}
      >
        <small>
          {chat.project}
          {chat.source !== chat.project && chat.source ? " · " + chat.source : ""}
        </small>
        <strong>{chat.title}</strong>
        <span>
          {state}
          {questions > 0 ? " · " + questions + "問" : ""}
        </span>
        {chat.updated && <time>{stamp(chat.updated)}</time>}
      </button>
      {expanded && (
        <div className={styles.jobBody}>
          {chat.parent && <small>親チャット　{chat.parent}</small>}
          {chat.snoozed && (
            <p>
              {stamp(chat.snoozed)}まで保留中です。
              {questions > 0 ? "未回答の質問は残っています。" : ""}
            </p>
          )}
          {state === "停止中" && <p>{chat.stop}</p>}
          {state === "作業中" && chat.start && <p>開始　{stamp(chat.start)}</p>}
          {state === "開始・再開待ち" && <p>受付済みです。作業開始の記録を待っています。</p>}
          {Array.from(new Set(chat.tasks)).map((task) => (
            <p key={task}>{task}</p>
          ))}
          {state === "結果を確認中" && (
            <p>
              AIの実行は終了しました。依頼した成果物や確認結果を元のチャットで確認してください。
            </p>
          )}
          {state === "完了" && chat.confirmed && <p>完了の記録　{stamp(chat.confirmed)}</p>}
          {state === "返事待ち" &&
            required.map((c) => <Card key={cardKey(c)} card={c} chat={chat} actions={actions} />)}
          <div className={styles.tools}>
            {state !== "返事待ち" && (
              <button onClick={() => actions.open(chat.id)}>元のチャット</button>
            )}
            {state === "返事待ち" && (
              <button disabled={!actions.canSend} onClick={() => change("later")}>
                あとで（1時間）
              </button>
            )}
            {state === "あとで" && (
              <button disabled={!actions.canSend} onClick={() => change("restore")}>
                今すぐ戻す
              </button>
            )}
            {state === "完了" && (
              <button disabled={!actions.canSend} onClick={() => change("undo")}>
                完了を取り消す
              </button>
            )}
            {state === "結果を確認中" && !confirming && (
              <button disabled={!actions.canSend || !chat.runId} onClick={() => ask(true)}>
                完了にする
              </button>
            )}
            {state === "結果を確認中" && confirming && (
              <>
                <p>
                  依頼の条件と成果を確認しましたか？
                  この実行の結果を確認済みにします。採用や公開は行いません。
                </p>
                <button disabled={!actions.canSend} onClick={() => change("confirm")}>
                  確認して完了
                </button>
                <button onClick={() => ask(false)}>戻る</button>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
function Notice({ actions: p }: { actions: Props }) {
  if (!p.connected)
    return <p role="alert">接続が切れました。前回の内容を表示しています。送信はできません。</p>;
  if (p.error) return <p role="alert">{p.error}</p>;
  if (p.loading) return <small role="status">確認中です…</small>;
  if (!p.canSend) return <small>閲覧のみの接続です。</small>;
  return null;
}
function ReplyGroup({ name, rows, actions }: { name: string; rows: PhoneCard[]; actions: Props }) {
  // Mount inputs on first expansion. Keep local drafts when folded again.
  const [visited, visit] = useState(false);
  const byChat = new Map<ThreadId, PhoneCard[]>();
  if (visited) {
    for (const card of rows) {
      const list = byChat.get(card.threadId);
      if (list) list.push(card);
      else byChat.set(card.threadId, [card]);
    }
  }
  return (
    <details
      className={styles.replies}
      onToggle={(e) => {
        if (e.currentTarget.open) visit(true);
      }}
    >
      <summary>
        {name}　{rows.reduce((sum, c) => sum + (c.questionCount ?? 1), 0)}件
      </summary>
      {Array.from(byChat, ([id, cards]) => {
        const chat = actions.chats.get(id)!;
        const grouped = cards.length > 1;
        return (
          <section key={id}>
            {grouped && (
              <>
                <small>
                  {chat.project}
                  {chat.source && chat.project !== chat.source ? " · " + chat.source : ""}
                </small>
                <h2>{chat.title}</h2>
                {chat.parent && <small>親チャット　{chat.parent}</small>}
              </>
            )}
            {cards.map((card) => (
              <Card
                key={cardKey(card)}
                chat={chat}
                card={card}
                actions={actions}
                grouped={grouped}
              />
            ))}
          </section>
        );
      })}
    </details>
  );
}
function OtherReplies({
  actions,
  data,
  query = "",
}: {
  actions: Props;
  data: Summary;
  query?: string;
}) {
  const groups = [
    ["任意の返信", data.optional],
    ["回答できません", data.unavailable],
  ] as const;
  return groups.map(([name, cards]) => {
    const rows = cards.filter((c) => {
      const chat = actions.chats.get(c.threadId);
      return (
        chat &&
        [chat.project, chat.title, chat.parent, chat.source, c.text].some((x) =>
          x?.toLocaleLowerCase().includes(query),
        )
      );
    });
    if (!rows.length) return null;
    return <ReplyGroup key={name} name={name} rows={rows} actions={actions} />;
  });
}
function WorkList({
  actions: p,
  data,
  close = false,
}: {
  actions: Props;
  data: Summary;
  close?: boolean;
}) {
  const [text, search] = useState("");
  const [local, setLocal] = useState<Filter>("全案件");
  const desktop = useDesk((s) => s.filter);
  const filter = p.mode === "phone" ? local : desktop;
  const query = text.trim().toLocaleLowerCase();
  const [limit, more] = useState(36);
  const searchInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (p.mode === "phone") return;
    return useDesk.subscribe(({ sidebarSelection }, previous) => {
      if (
        sidebarSelection === previous.sidebarSelection ||
        sidebarSelection?.id !== p.environmentId
      )
        return;
      search("");
      more(36);
      const list = searchInput.current?.closest("main, aside");
      if (list) list.scrollTop = 0;
    });
  }, [p.mode, p.environmentId]);
  const jobs = data.jobs.filter(
    (j) =>
      (filter === "全案件" || j.state === filter) &&
      [
        j.chat.project,
        j.chat.title,
        j.chat.parent,
        j.chat.source,
        ...j.required.map((c) => c.text),
      ].some((x) => x?.toLocaleLowerCase().includes(query)),
  );
  const ready = p.connected && !p.loading && !p.error;
  return (
    <>
      {p.mode !== "phone" && (
        <>
          <div className={styles.tools}>
            <h2>仕事一覧{p.label && <small>{p.label}</small>}</h2>
            <button aria-label={p.connected ? "一覧を更新" : "再接続"} onClick={p.refresh}>
              <RefreshCw size={16} />
            </button>
            {close && (
              <button onClick={hideDesk} aria-label="仕事一覧を閉じる">
                <X size={17} />
              </button>
            )}
          </div>
          <Notice actions={p} />
        </>
      )}
      {ready && (
        <div role="status" className={styles.count}>
          返事待ち {data.waiting}件 · 質問 {data.questions}件　あとで {data.later}件
        </div>
      )}
      <label className={styles.search}>
        <Search size={16} />
        <input
          ref={searchInput}
          type="search"
          aria-label="仕事を検索"
          placeholder="案件・仕事・担当で検索"
          value={text}
          onChange={(e) => {
            search(e.target.value);
            more(36);
          }}
        />
      </label>
      <div className={styles.filters}>
        {(["全案件", ...states] as const).map((x) => (
          <button
            key={x}
            aria-pressed={filter === x}
            onClick={() => {
              more(36);
              if (p.mode === "phone") setLocal(x);
              else useDesk.setState({ filter: x });
            }}
          >
            {x}
          </button>
        ))}
      </div>
      {jobs.slice(0, limit).map((job) => (
        <JobRow key={JSON.stringify([job.chat.id, job.chat.runId])} actions={p} job={job} />
      ))}
      {jobs.length > limit && <button onClick={() => more(limit + 36)}>さらに表示</button>}
      {ready && !jobs.length && <p>該当する仕事はありません。</p>}
      {filter === "全案件" && <OtherReplies data={data} actions={p} query={query} />}
      <small>停止・実行結果は直近14日分です。</small>
    </>
  );
}
function BotPicker({ actions: p, data }: { actions: Props; data: Summary }) {
  const [id, pick] = useState<string>();
  const selected = p.bots.find((b) => b.id === id);
  if (p.botsError) return <p role="alert">Botの一覧を読み込めません。更新してください。</p>;
  return (
    <>
      <h2>相談するBotを選ぶ</h2>
      {!p.bots.length && <p>{p.loading ? "読み込み中です…" : "Botがありません。"}</p>}
      <div className={styles.botGrid}>
        {p.bots.map((b) => (
          <button key={b.id} aria-pressed={id === b.id} onClick={() => pick(b.id)}>
            <Mochi bot={b} mini /> {b.name}
            {p.bots.filter((x) => x.name === b.name).length > 1 && <small>{b.workspaceRoot}</small>}
          </button>
        ))}
      </div>
      {selected && (
        <article key={selected.id}>
          <h2>{selected.name}</h2>
          <button
            className={styles["ph-primary"]}
            disabled={!p.connected || (!p.canOpenHome && !selected.homeThreadId)}
            onClick={() => p.consult(selected)}
          >
            {selected.name}に相談する
          </button>
          <details>
            <summary>このBotの仕事</summary>
            {data.jobs
              .filter((j) => j.chat.botIds?.includes(selected.id))
              .map((j) => (
                <JobRow key={JSON.stringify([j.chat.id, j.chat.runId])} job={j} actions={p} />
              ))}
            {!p.loading &&
              !p.error &&
              p.connected &&
              !data.jobs.some((j) => j.chat.botIds?.includes(selected.id)) && (
                <small>表示できる仕事はありません。</small>
              )}
          </details>
          {p.connected && (
            <Suspense fallback={<p>予定を読み込んでいます…</p>}>
              <BotDetails environmentId={p.environmentId} bot={selected} />
            </Suspense>
          )}
        </article>
      )}
    </>
  );
}
export function PhoneView(props: Props) {
  const {
    tab,
    select,
    bots,
    connected,
    loading,
    error,
    refresh,
    chats,
    cards,
    mode,
    environmentId,
  } = props;
  const [hasVideo, keepVideo] = useState(tab === "動画");
  if (tab === "動画" && !hasVideo) keepVideo(true);
  const content = useRef<HTMLElement>(null);
  const previousTab = useRef(tab);
  useLayoutEffect(() => {
    if (previousTab.current !== tab && content.current) content.current.scrollTop = 0;
    previousTab.current = tab;
  }, [tab]);
  useEffect(() => {
    if (mode !== "home") return;
    useDesk.setState({ list: { id: environmentId, open: () => select("仕事") } });
    return () => useDesk.setState({ list: null });
  }, [mode, environmentId, select]);
  const main = bots.find((b) => b.name === "参謀");
  const data = summarize(chats, cards);
  const ready = connected && !loading && !error;
  const stopped = data.jobs.filter((j) => j.state === "停止中").length;
  useEffect(() => {
    if (mode === "phone") return;
    useDesk.setState({
      counts: ready ? { id: environmentId, waiting: data.waiting, stopped } : null,
    });
    return () => useDesk.setState({ counts: null });
  }, [mode, environmentId, ready, data.waiting, stopped]);
  const render = (card: PhoneCard) => (
    <Card key={cardKey(card)} chat={chats.get(card.threadId)!} card={card} actions={props} />
  );
  const rail = (
    <aside aria-label="全案件の仕事" className={styles.rail}>
      <WorkList actions={props} data={data} close={mode === "panel"} />
    </aside>
  );
  if (mode === "panel") return <div className={[styles.ph, styles.dock].join(" ")}>{rail}</div>;
  const nav = (
    <nav aria-label="参謀のメニュー">
      {tabs.map(([label, Icon]) => (
        <button
          key={label}
          aria-current={tab === label ? "page" : undefined}
          onClick={() => select(label)}
        >
          <Icon size={19} />
          <span>
            {label}
            {label === "返事待ち" && ready ? " " + data.waiting : ""}
          </span>
        </button>
      ))}
    </nav>
  );
  return (
    <div className={[styles.ph, mode === "home" ? styles.desk : ""].join(" ")}>
      <div className={styles.center}>
        {mode === "home" && nav}
        <main ref={content}>
          {props.picker}
          <header>
            <Mochi
              bot={main ?? { id: ProjectId.make("amu"), name: "参謀" }}
              state={data.waiting ? "needsYou" : "idle"}
            />
            <div>
              <small>参謀　／　全案件{props.label ? " · " + props.label : ""}</small>
              <h1>
                {tab}{" "}
                {tab === "返事待ち" && ready && (
                  <span>
                    {data.waiting}件 · 質問 {data.questions}件
                  </span>
                )}
              </h1>
            </div>
            {(tab !== "動画" || !connected) && (
              <button onClick={refresh}>{connected ? "更新" : "再接続"}</button>
            )}
          </header>
          <Notice actions={props} />
          {tab === "返事待ち" && (
            <>
              {data.jobs
                .filter((j) => j.state === "返事待ち")
                .map((j) => (
                  <section key={j.chat.id}>
                    {j.required.map(render)}
                    <button
                      disabled={!props.canSend}
                      className={styles["ph-link"]}
                      onClick={() => void props.change(j.chat.id, "later")}
                    >
                      この仕事はあとで（1時間）
                    </button>
                  </section>
                ))}
              {ready && !data.waiting && <article>返事待ちはありません。</article>}
              {data.later > 0 && (
                <button onClick={() => select("仕事")}>あとで　{data.later}件を確認</button>
              )}
              <OtherReplies data={data} actions={props} />
            </>
          )}
          {tab === "仕事" && <WorkList data={data} actions={props} />}
          {hasVideo && <div hidden={tab !== "動画"}>{props.video}</div>}
          {tab === "Bot" && <BotPicker actions={props} data={data} />}
        </main>
        {mode === "phone" && nav}
      </div>
      {mode === "home" && tab !== "仕事" && rail}
    </div>
  );
}
