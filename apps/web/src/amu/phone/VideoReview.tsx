import { randomUUID } from "../../lib/utils";
import type { PhoneVideo, ThreadId } from "@t3tools/contracts";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { singleFlight } from "./inbox";
import {
  commentText,
  okText,
  timeLabel,
  versionLabel,
  type Note,
  type ReviewStatus,
} from "./video";
import styles from "./phone.module.css";

export type Delivery = {
  connected: boolean;
  canSend: boolean;
  queued: boolean;
  send: (threadId: ThreadId, text: string) => Promise<boolean>;
};
type ReviewProps = Delivery & {
  active?: boolean;
  clip: PhoneVideo;
  destination: string;
  verify: () => Promise<ReviewStatus>;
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
// Keep the position local to this browser tab. It must neither overwrite a
// comment draft nor become a shared playback cursor in another window.
function savedPosition(key: string | null) {
  if (!key) return 0;
  try {
    const time = Number(sessionStorage.getItem(key));
    return Number.isFinite(time) && time > 0 ? time : 0;
  } catch {
    return 0;
  }
}

export function VideoReview({
  active = true,
  connected,
  clip,
  destination,
  verify,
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
  const [failure, fail] = useState<"load" | "format" | null>(null);
  const [storageError, setStorageError] = useState(false);
  const [checked, setChecked] = useState<ReviewStatus | null>(null);
  const mounted = useRef(false);
  const canDeliver = useRef(false);
  const validation = useRef(0);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      validation.current++;
    };
  }, []);
  useLayoutEffect(() => {
    canDeliver.current = active && connected && canSend;
  }, [active, connected, canSend]);
  const [speed, rate] = useState(1);
  const [sending, busy] = useState(false);
  const [status, report] = useState("");
  const [run] = useState(singleFlight);
  const [source, setSource] = useState<{ url: string; expires: number; attempt: number } | null>(
    null,
  );
  const positionKey = clip.revision ? "amu-playhead:" + storageKey : null;
  const [initialTime] = useState(() => savedPosition(positionKey));
  const resume = useRef({ time: initialTime, play: false });
  const loaded = useRef<HTMLVideoElement | null>(null);
  const savePosition = useCallback(() => {
    const video = ref.current;
    // Before metadata arrives the browser reports zero even for a resumed clip.
    if (!positionKey || !video || loaded.current !== video || video.error) return;
    try {
      sessionStorage.setItem(positionKey, String(video.currentTime));
    } catch {
      // Storage can be disabled. A mounted player still retains its position.
    }
  }, [positionKey]);
  const renewing = useRef(false);
  const retried = useRef(false);
  const playing = useRef(false);
  // A background URL refresh must not reset a playing video.
  if (!source && url) setSource({ url, expires: expiresAt, attempt: 0 });
  const problem = failure ?? (!source && sourceFailed ? "load" : null);
  async function checkRevision() {
    setChecked(null);
    const attempt = ++validation.current;
    let result: ReviewStatus;
    try {
      result = clip.revision ? await verify() : "unverified";
    } catch {
      result = "unverified";
    }
    if (!mounted.current || validation.current !== attempt) return false;
    setChecked(result);
    if (result === "changed") ref.current?.pause();
    return result === "current";
  }
  const recheck = useEffectEvent(() => {
    if (ref.current && loaded.current === ref.current) void checkRevision();
  });
  useLayoutEffect(() => {
    window.addEventListener("pagehide", savePosition);
    return () => {
      window.removeEventListener("pagehide", savePosition);
      savePosition();
    };
  }, [savePosition]);
  useLayoutEffect(() => {
    if (active) {
      recheck();
      return;
    }
    validation.current++;
    playing.current = false;
    resume.current.play = false;
    ref.current?.pause();
    savePosition();
  }, [active, savePosition]);

  function remember(play: boolean) {
    const video = ref.current;
    if (!video) return;
    if (video.currentTime > 0 || !resume.current.time)
      resume.current = { time: video.currentTime, play: active && play };
    savePosition();
    video.pause();
  }
  async function renew() {
    if (renewing.current) return;
    renewing.current = true;
    retried.current = true;
    try {
      const next = await refresh();
      if (!next) {
        fail("load");
        return;
      }
      setChecked(null);
      const expires = Date.now() + 55 * 60000;
      setSource((prev) => ({ url: next, expires, attempt: (prev?.attempt ?? 0) + 1 }));
      fail(null);
    } catch {
      fail("load");
    } finally {
      renewing.current = false;
    }
  }
  const disconnect = useEffectEvent(() => {
    if (problem || !ref.current) return;
    validation.current++;
    remember(playing.current || !ref.current.paused);
    fail("load");
  });
  const reconnect = useEffectEvent(() => {
    if (connected && navigator.onLine && problem === "load") void renew();
  });
  const wasConnected = useRef(connected);
  useEffect(() => {
    if (!connected) disconnect();
    else if (!wasConnected.current) reconnect();
    wasConnected.current = connected;
    const offline = () => disconnect();
    const online = () => reconnect();
    window.addEventListener("offline", offline);
    window.addEventListener("online", online);
    return () => {
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", online);
    };
  }, [connected]);
  async function mediaError(video: HTMLVideoElement) {
    const code = video.error?.code;
    remember(playing.current || !video.paused);
    if (!connected || !navigator.onLine) {
      fail("load");
      return;
    }
    if (!retried.current) {
      await renew();
      return;
    }
    // Browsers also report code 4 for an expired URL or an HTTP error.
    if (code === 3 || code === 4) {
      try {
        const result = await fetch(video.src, {
          headers: { Range: "bytes=0-0" },
          signal: AbortSignal.timeout(8000),
        });
        void result.body?.cancel();
        if (video !== ref.current) return;
        if (result.ok && navigator.onLine) {
          fail("format");
          return;
        }
      } catch {
        /* An unreachable resource is retryable. */
      }
    }
    if (video === ref.current) fail("load");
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
  function currentDraft() {
    return storageError ? draft : saved(storageKey);
  }
  const { notes, sent } = draft;
  const target = clip.name + "　" + versionLabel(clip);
  const subject = clip.name + "　" + versionLabel(clip, true);
  const ready =
    active && connected && canSend && !sending && checked === "current" && !!source && !problem;
  const adopted = sent.some((item) => item.text === okText(subject));
  function deliver(kind: "adopt" | "revise" | "light") {
    if (!active || !connected || !canSend || sending || (kind !== "light" && !ready)) return;
    void run(async () => {
      if (
        kind === "adopt" &&
        (notes.length ||
          adopted ||
          !window.confirm(
            target +
              " を採用しますか？\n送信先　" +
              destination +
              "\n公開・書き出し・外部送信は含みません。",
          ))
      )
        return;
      busy(true);
      report("版を確認しています…");
      try {
        if (
          !(await checkRevision()) ||
          !canDeliver.current ||
          !mounted.current ||
          !navigator.onLine
        ) {
          report("送信していません。");
          return;
        }
        // Another tab can edit this edition while the confirmation or network request is open.
        const latest = currentDraft();
        if (JSON.stringify(latest) !== JSON.stringify(draft)) {
          setDraft(latest);
          report("下書きか送信履歴が更新されたため、送信していません。内容を確認してください。");
          return;
        }
        const text =
          kind === "adopt"
            ? okText(subject)
            : kind === "revise"
              ? commentText(subject, notes)
              : subject + " の軽い版をお願いします。";
        report("送信しています…");
        if (await send(clip.threadId, text)) {
          const after = currentDraft();
          const clear = kind === "revise" && JSON.stringify(after.notes) === JSON.stringify(notes);
          update({
            notes: clear ? [] : after.notes,
            sent: [{ id: randomUUID(), text }, ...after.sent],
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
  return (
    <>
      {checked === "changed" && (
        <p role="alert">
          動画が差し替えられたか、対象が見つかりません。動画一覧に戻って最新版を確認してください。
        </p>
      )}
      {checked === "older" && (
        <p role="alert">同じ動画に新しい版があります。旧版への修正依頼と採用はできません。</p>
      )}
      {checked === "unverified" && (
        <p role="alert">版を確認できません。動画一覧に戻って更新してください。</p>
      )}
      {checked === "changed" ? null : problem === "load" ? (
        <>
          <p role="alert">動画を読み込めませんでした。</p>
          <button disabled={!connected} onClick={() => void renew()}>
            もう一度読み込む
          </button>
        </>
      ) : problem === "format" ? (
        <>
          <p role="alert">この形式の動画は再生できません。</p>
          <button
            disabled={!connected || !canSend || sending || checked === "older"}
            onClick={() => deliver("light")}
          >
            軽い版を頼む
          </button>
        </>
      ) : source ? (
        <>
          <video
            key={source.attempt}
            ref={ref}
            src={source.url}
            controls
            playsInline
            preload="metadata"
            onLoadedMetadata={(e) => {
              const video = e.currentTarget;
              loaded.current = video;
              if (active) void checkRevision();
              video.playbackRate = speed;
              if (resume.current.time > 0) video.currentTime = resume.current.time;
              if (active && resume.current.play)
                void video.play().catch(() => report("再生を押してください。"));
              resume.current = { time: 0, play: false };
            }}
            onPlay={(e) => {
              if (!active) {
                e.currentTarget.pause();
                return;
              }
              playing.current = true;
              if (Date.now() >= source.expires - 30000) {
                remember(true);
                void renew();
              } else if (!sending) void checkRevision();
            }}
            onSeeked={savePosition}
            onPause={(e) => {
              if (!e.currentTarget.error) playing.current = false;
              savePosition();
            }}
            onError={(e) => void mediaError(e.currentTarget)}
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
            disabled={!ready}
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
        <div key={note.id} className={styles["ph-note"]}>
          <div className={styles["ph-row"]}>
            <button
              disabled={!!problem || !source || checked === "changed"}
              onClick={() => {
                const video = ref.current;
                if (!video) return;
                video.pause();
                video.currentTime = note.at;
              }}
            >
              {timeLabel(note.at)}
            </button>
            <button
              disabled={sending}
              onClick={() => update({ ...draft, notes: notes.filter((n) => n.id !== note.id) })}
            >
              消す
            </button>
          </div>
          <textarea
            id={note.id}
            aria-label={timeLabel(note.at) + "の修正点"}
            placeholder="例　字幕を少し大きく"
            disabled={sending || !canSend || checked === "changed" || checked === "older"}
            value={note.text}
            onChange={(e) =>
              update({
                ...draft,
                notes: notes.map((n, j) => (i === j ? { ...n, text: e.target.value } : n)),
              })
            }
          />
        </div>
      ))}
      {storageError && <p role="alert">端末に保存できません。画面を閉じると消えます。</p>}
      <small>送信先　{destination}</small>
      <small>対象　{target}</small>
      {checked === null && !sending && !problem && source && <small>版を確認しています…</small>}
      {notes.length ? (
        <>
          <small>未送信の修正が{notes.length}件あります。採用は保留中です。</small>
          <button
            className={styles["ph-primary"]}
            disabled={!ready || notes.some((n) => !n.text.trim())}
            onClick={() => deliver("revise")}
          >
            直しを依頼
          </button>
        </>
      ) : adopted ? (
        <p>この版の採用を送信済みです。</p>
      ) : (
        <button className={styles["ph-primary"]} disabled={!ready} onClick={() => deliver("adopt")}>
          この版を採用
        </button>
      )}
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
