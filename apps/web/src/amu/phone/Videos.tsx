import {
  AuthFilesystemReadScope,
  type EnvironmentId,
  type PhoneVideo,
  type ThreadId,
} from "@t3tools/contracts";
import { useEffect, useState, useEffectEvent } from "react";
import { useAssetUrlRefresh, useAssetUrlState } from "../../assets/assetUrls";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { VideoReview, type Delivery } from "./VideoReview";
import { stamp, type Chat } from "./PhoneView";
import { reviewKey, reviewStatus, versionLabel, type ReviewStatus } from "./video";
import styles from "./phone.module.css";

function Player({
  clip,
  environmentId,
  ...delivery
}: Delivery & {
  active: boolean;
  clip: PhoneVideo;
  environmentId: EnvironmentId;
  destination: string;
  verify: () => Promise<ReviewStatus>;
}) {
  const resource = { _tag: "media-file" as const, threadId: clip.threadId, path: clip.path };
  const asset = useAssetUrlState(environmentId, resource);
  const refresh = useAssetUrlRefresh(environmentId, resource);
  return (
    <VideoReview
      {...delivery}
      clip={clip}
      storageKey={reviewKey(environmentId, clip)}
      url={asset._tag === "Success" ? asset.url : null}
      expiresAt={asset._tag === "Success" ? asset.expiresAt : 0}
      sourceFailed={asset._tag === "Failure"}
      refresh={refresh}
    />
  );
}
type VideosProps = {
  active?: boolean;
  environmentId: EnvironmentId;
  ids: ThreadId[];
  chats: Map<ThreadId, Chat>;
} & Omit<Delivery, "queued">;

export function Videos(props: VideosProps) {
  return <VideoBrowser key={props.environmentId} {...props} />;
}

function VideoBrowser({
  active = true,
  environmentId,
  connected,
  ids,
  chats,
  canSend,
  send,
}: VideosProps) {
  const access = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const query = useAtomQueryRunner(serverEnvironment.phoneVideos, {
    reportFailure: false,
    refresh: true,
  });
  const [groups, set] = useState<PhoneVideo[][]>([]);
  const [selected, select] = useState<PhoneVideo | null>(null);
  const [revision, bump] = useState(0);
  const [status, show] = useState("動画を探しています…");
  const currentIds = useEffectEvent(() => ids);
  const ready = ids.length > 0;
  // Opening the player invalidates any list refresh already in flight. It must
  // never swap out the video while there is an unsent comment.
  const request = active && ready && connected && !selected ? revision : null;
  useEffect(() => {
    if (!access || request === null) return;
    let cancelled = false;
    const threads = currentIds().map((threadId) => ({ threadId }));
    void (async () => {
      show("動画を探しています…");
      const clips: PhoneVideo[] = [];
      for (let i = 0; i < threads.length; i += 64) {
        const result = await query({ environmentId, input: { threads: threads.slice(i, i + 64) } });
        if (cancelled) return;
        if (result._tag !== "Success") {
          show("取得できませんでした。更新してください。");
          return;
        }
        clips.push(...result.value);
      }
      clips.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
      const grouped = new Map<ThreadId, PhoneVideo[]>();
      for (const clip of clips) {
        const group = grouped.get(clip.threadId) ?? [];
        group.push(clip);
        grouped.set(clip.threadId, group);
      }
      set([...grouped.values()]);
      show(clips.length ? "" : "過去14日の動画はありません。");
    })();
    return () => {
      cancelled = true;
    };
  }, [environmentId, access, query, request]);
  if (!access && (connected || !selected))
    return <p>動画を見るにはファイルの読み取り権限が必要です。</p>;
  const list = groups.find((g) => g[0]?.threadId === selected?.threadId);
  const index =
    list && selected
      ? list.findIndex((clip) => clip.path === selected.path && clip.revision === selected.revision)
      : -1;
  if (selected && list && index >= 0) {
    const chat = chats.get(selected.threadId);
    return (
      <article>
        <button onClick={() => select(null)}>動画一覧に戻る</button>
        <small>
          {chat?.project}　{chat?.title}　{versionLabel(selected)}
        </small>
        <h2>{selected.name}</h2>
        <div className={styles["ph-row"]}>
          <button disabled={index === list.length - 1} onClick={() => select(list[index + 1]!)}>
            前へ
          </button>
          {list.length}本中{list.length - index}本目
          <button disabled={!index} onClick={() => select(list[index - 1]!)}>
            次へ
          </button>
        </div>
        <Player
          active={active}
          key={reviewKey(environmentId, selected)}
          destination={chat ? chat.project + "　" + chat.title : "元のチャットを確認できません"}
          verify={async () => {
            const result = await query({
              environmentId,
              input: { threads: [{ threadId: selected.threadId }] },
            });
            return result._tag === "Success" ? reviewStatus(selected, result.value) : "unverified";
          }}
          environmentId={environmentId}
          connected={connected}
          clip={selected}
          send={send}
          canSend={canSend && !!chat && ids.includes(selected.threadId)}
          queued={!!chat?.start}
        />
      </article>
    );
  }
  return (
    <>
      <button onClick={() => bump((n) => n + 1)}>動画を更新</button>
      <p>{!ready ? "過去14日の動画はありません。" : status}</p>
      {groups.map((group) => {
        const id = group[0]!.threadId;
        const chat = chats.get(id);
        return (
          <article key={id}>
            <small>{chat?.project}</small>
            <h2>{chat?.title}</h2>
            {group.map((clip) => (
              <button key={clip.path} onClick={() => select(clip)}>
                {clip.name}
                <small>
                  {versionLabel(clip)}
                  {reviewStatus(clip, group) === "older" ? "　旧版" : ""}　{stamp(clip.at)}
                  {" · "}
                  {Math.ceil(clip.bytes / 1000000)} MB
                </small>
              </button>
            ))}
          </article>
        );
      })}
    </>
  );
}
