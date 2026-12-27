import { ProjectId } from "@t3tools/contracts";
import type { Bot, PhoneCard, ThreadId } from "@t3tools/contracts";
import { useState, type ReactNode } from "react";
import { Inbox, Activity, Film, MessagesSquare } from "lucide-react";
import { Mochi } from "../bots/Mochi";
import { replyChoices, singleFlight } from "./inbox";
import styles from "./phone.module.css";

export type Chat = {
  id: ThreadId;
  project: string;
  title: string;
  parent?: string | undefined;
  start?: string | undefined;
  tasks: string[];
};
export type Tab = "返事待ち" | "進行中" | "動画" | "相談";
const tabs = [
  ["返事待ち", Inbox],
  ["進行中", Activity],
  ["動画", Film],
  ["相談", MessagesSquare],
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
        <span>{chat.project}</span>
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
function Card({ card, chat, actions }: { card: PhoneCard; chat: Chat; actions: Props }) {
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
  const chatOnly = card.kind === "secret" || card.kind === "chat" || missingOperation;
  return (
    <article>
      <Heading chat={chat} at={card.at} />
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
      {state === "sent" ? (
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
          送れませんでした。別の端末で回答済みか、接続が切れています。更新してください。
        </p>
      )}
      <button className={styles["ph-link"]} onClick={() => actions.open(chat.id)}>
        {chatOnly ? "チャットを開く" : "全文を読む"}
      </button>
    </article>
  );
}
export function PhoneView(props: Props) {
  const { tab, select, bots, connected, canSend, loading, error, refresh, chats, cards, open } =
    props;
  const main = bots.find((b) => b.name === "参謀");
  const required: ReactNode[] = [],
    optional: ReactNode[] = [];
  for (const card of cards) {
    const chat = chats.get(card.threadId);
    if (!chat) continue;
    const parsed = card.kind === "reply" ? replyChoices(card.text) : null;
    if (card.kind === "reply" && !parsed) continue;
    ((parsed?.optional ?? card.optional) ? optional : required).push(
      <Card
        key={JSON.stringify([chat.id, card.requestId, card.messageId, card.at])}
        chat={chat}
        card={card}
        actions={props}
      />,
    );
  }
  const work = [...chats.values()].filter((c) => c.start);
  return (
    <div className={styles["ph"]}>
      <main key={tab}>
        <header>
          <Mochi
            bot={main ?? { id: ProjectId.make("amu"), name: "参謀" }}
            state={required.length ? "needsYou" : "idle"}
          />
          <div>
            <small>参謀</small>
            <h1>
              {tab}{" "}
              {tab === "返事待ち" && !loading && !error && connected && (
                <span>{required.length}件</span>
              )}
            </h1>
          </div>
          {(tab !== "動画" || !connected) && (
            <button onClick={refresh}>{connected ? "更新" : "再接続"}</button>
          )}
        </header>
        {!connected ? (
          <p role="alert">接続が切れました。Wi-Fi や Tailscale を確認してください。</p>
        ) : error ? (
          <p role="alert">{error}</p>
        ) : !canSend ? (
          <p>閲覧のみの接続です。</p>
        ) : null}
        {tab === "返事待ち" && (
          <>
            {loading && connected && <p>確認中です…</p>}
            {required}
            {!loading && !error && connected && !required.length && (
              <article>返事待ちはありません。</article>
            )}
            {optional.length > 0 && (
              <details>
                <summary>任意の返信　{optional.length}件</summary>
                {optional}
              </details>
            )}
          </>
        )}
        {tab === "進行中" &&
          (work.length
            ? work.map((c) => (
                <article key={c.id}>
                  <Heading chat={c} at={c.start!} />

                  {c.tasks.map((t) => (
                    <p key={t}>{t}</p>
                  ))}
                  <button onClick={() => open(c.id)}>チャットを開く</button>
                </article>
              ))
            : connected && <article>進行中の仕事はありません。</article>)}
        {tab === "動画" && props.video}
        {tab === "相談" && (
          <article>
            <h2>相談するBotを選ぶ</h2>
            {bots.length === 0 && <p>Bot がいません。</p>}
            {bots.map((b) => (
              <button
                key={b.id}
                disabled={!connected || (!canSend && !b.homeThreadId)}
                onClick={() => props.consult(b)}
              >
                <Mochi bot={b} mini /> {b.name}
                {bots.filter((x) => x.name === b.name).length > 1 && (
                  <small>{b.workspaceRoot}</small>
                )}
              </button>
            ))}
          </article>
        )}
      </main>
      <nav>
        {tabs.map(([label, Icon]) => (
          <button
            key={label}
            aria-current={tab === label ? "page" : undefined}
            onClick={() => select(label)}
          >
            <Icon size={21} />
            {label}
          </button>
        ))}
      </nav>
    </div>
  );
}
