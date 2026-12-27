import { randomUUID } from "../../lib/utils";
import type { PhoneVideo, ThreadId } from "@t3tools/contracts";
import { useRef, useState } from "react";
import { singleFlight } from "./inbox";
import { commentText, okText, timeLabel, type Note } from "./video";
import styles from "./phone.module.css";

export type Delivery = {
  canSend: boolean;
  queued: boolean;
  send: (threadId: ThreadId, text: string) => Promise<boolean>;
};
type ReviewProps = Delivery & {
  clip: PhoneVideo;
  storageKey: string;
  url: string | null;
  expiresAt: number;
  sourceFailed: boolean;
  refresh: () => Promise<string | null>;
};
type Draft = { notes: (Note & { id: string })[]; sent: { id: string; text: string }[] };
function saved(key: string): Draft {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? "null");
    if (Array.isArray(data?.notes) && Array.isArray(data?.sent)) return data;
  } catch {
    return { notes: [], sent: [] };
  }
  return { notes: [], sent: [] };
}
export function VideoReview({
  clip,
  storageKey,
  url,
  expiresAt,
  sourceFailed,
  refresh,
  send,
  canSend,
  queued,
}: ReviewProps) {
  const ref = useRef<HTMLVideoElement>(null);
  const [draft, setDraft] = useState(() => saved(storageKey));
  const [failed, fail] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const [speed, rate] = useState(1);
  const [sending, busy] = useState(false);
  const [status, report] = useState("");
  const [run] = useState(singleFlight);
  const [source, setSource] = useState<{ url: string; expires: number } | null>(null);
  const resume = useRef({ time: 0, play: false });
  const renewing = useRef(false);
  const retried = useRef(false);
  // Keep the current resource stable as the asset cache renews in the background.
  if (!source && url) setSource({ url, expires: expiresAt });
  async function renew(play: boolean) {
    const video = ref.current;
    if (!video || renewing.current) return;
    renewing.current = true;
    resume.current = { time: video.currentTime, play };
    video.pause();
    try {
      const next = await refresh();
      if (!next) {
        fail(true);
        return;
      }
      setSource({ url: next, expires: Date.now() + 55 * 60000 });
      if (next === video.src) video.load();
    } catch {
      fail(true);
    } finally {
      renewing.current = false;
    }
  }
  function update(next: Draft) {
    setDraft(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      setStorageError(false);
    } catch {
      setStorageError(true);
    }
  }
  function deliver(text: string, clear = false) {
    if (!canSend || sending) return;
    void run(async () => {
      busy(true);
      report("");
      try {
        if (await send(clip.threadId, text)) {
          update({
            notes: clear ? [] : draft.notes,
            sent: [{ id: randomUUID(), text }, ...draft.sent],
          });
          report(queued ? "送信済み。今の作業のあとに届きます" : "送信済み");
        } else report("送れませんでした。接続とチャットを確認してください。");
      } catch {
        report("送信結果を確認できません。チャットを確認してください。");
      } finally {
        busy(false);
      }
    });
  }
  const { notes, sent } = draft;
  const unavailable = failed || sourceFailed;
  return (
    <>
      {unavailable ? (
        <>
          <p role="alert">この形式の動画は再生できません。</p>
          <button
            disabled={!canSend || sending}
            onClick={() => deliver(clip.name + " の軽い版をお願いします。")}
          >
            軽い版を頼む
          </button>
        </>
      ) : source ? (
        <>
          <video
            ref={ref}
            src={source.url}
            controls
            playsInline
            preload="metadata"
            onLoadedMetadata={(e) => {
              const video = e.currentTarget;
              video.playbackRate = speed;
              if (resume.current.time > 0) video.currentTime = resume.current.time;
              if (resume.current.play)
                void video.play().catch(() => report("再生を押してください。"));
              resume.current = { time: 0, play: false };
            }}
            onPlay={() => {
              if (Date.now() >= source.expires - 30000) void renew(true);
            }}
            onPlaying={() => {
              retried.current = false;
            }}
            onError={() => {
              if (retried.current) fail(true);
              else {
                retried.current = true;
                void renew(resume.current.play || !ref.current?.paused);
              }
            }}
          />
          <div className={styles["ph-row"]}>
            <button
              onClick={() => {
                const v = ref.current;
                if (v) v.currentTime = Math.max(0, v.currentTime - 10);
              }}
            >
              10秒戻る
            </button>
            <button
              onClick={() => {
                const next = speed === 1 ? 1.5 : 1;
                rate(next);
                if (ref.current) ref.current.playbackRate = next;
              }}
            >
              {speed === 1 ? "1.5倍" : "1倍"}にする
            </button>
            <button
              onClick={() =>
                void ref.current?.requestFullscreen().catch(() => report("全画面にできません。"))
              }
            >
              全画面
            </button>
          </div>
          <button
            disabled={sending || !canSend}
            onClick={() => {
              const v = ref.current;
              if (!v) return;
              v.pause();
              update({
                ...draft,
                notes: [...notes, { id: randomUUID(), at: v.currentTime, text: "" }],
              });
            }}
          >
            この時刻にコメント
          </button>
        </>
      ) : (
        <p>動画を準備しています…</p>
      )}
      {notes.map((note, i) => (
        <label key={note.id}>
          {timeLabel(note.at)}
          <textarea
            disabled={sending || !canSend}
            value={note.text}
            onChange={(e) =>
              update({
                ...draft,
                notes: notes.map((n, j) => (i === j ? { ...n, text: e.target.value } : n)),
              })
            }
          />
        </label>
      ))}
      {storageError && <p role="alert">端末に保存できません。画面を閉じると消えます。</p>}
      <button
        className={styles["ph-primary"]}
        disabled={!canSend || sending || !notes.some((n) => n.text.trim())}
        onClick={() =>
          deliver(
            commentText(
              clip.name,
              notes.filter((n) => n.text.trim()),
            ),
            true,
          )
        }
      >
        直しを依頼
      </button>
      <button
        disabled={!canSend || sending || unavailable || !source}
        onClick={() => {
          if (window.confirm(clip.name + " をOKにしますか？\n公開や書き出しの承認は含みません。"))
            deliver(okText(clip.name));
        }}
      >
        OKにする
      </button>
      <p role="status">{status}</p>
      {sent.length > 0 && (
        <details>
          <summary>送信済み　{sent.length}件</summary>
          {sent.map(({ text, id }) => (
            <p key={id}>{text}</p>
          ))}
        </details>
      )}
    </>
  );
}
