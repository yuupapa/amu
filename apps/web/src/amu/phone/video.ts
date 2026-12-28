import type { PhoneVideo } from "@t3tools/contracts";

export type Note = { at: number; text: string };
export type ReviewStatus = "current" | "changed" | "older" | "unverified";

export function reviewKey(environmentId: string, clip: PhoneVideo) {
  return JSON.stringify(["amu-review", environmentId, clip.threadId, clip.path, clip.revision]);
}

// An ordinal is meaningful only when the author actually included one in the name.
// Never infer the order of unrelated clips from their positions in the thread.
function edition(clip: PhoneVideo) {
  const match = /(?:^|[\s._-])v(\d{1,6})(?=[\s._-])|第(\d{1,6})版/iu.exec(clip.name);
  if (!match) return null;
  const index = clip.path.length - clip.name.length + match.index;
  const series = clip.path.slice(0, index) + clip.path.slice(index + match[0].length);
  return { series, number: Number(match[1] ?? match[2]) };
}

export function versionLabel(clip: PhoneVideo, full = false) {
  const version = edition(clip);
  return (
    (version ? "第" + version.number + "版　" : "") +
    (clip.revision ? "版ID " + (full ? clip.revision : clip.revision.slice(0, 10)) : "版IDなし")
  );
}

export function reviewStatus(clip: PhoneVideo, clips: readonly PhoneVideo[]): ReviewStatus {
  if (!clip.revision) return "unverified";
  const same = clips.find((c) => c.threadId === clip.threadId && c.path === clip.path);
  if (same?.revision !== clip.revision) return "changed";
  const version = edition(clip);
  if (
    version &&
    clips.some((c) => {
      if (c.threadId !== clip.threadId) return false;
      const other = edition(c);
      return other?.series === version.series && other.number > version.number;
    })
  )
    return "older";
  return "current";
}

export function timeLabel(time: number) {
  return Math.floor(time / 60) + ":" + String(Math.floor(time % 60)).padStart(2, "0");
}
export function commentText(name: string, notes: Note[]) {
  return [
    "動画の修正依頼　" + name,
    ...notes.map((n) => "- " + timeLabel(n.at) + " " + n.text.trim()),
  ].join("\n");
}
export function okText(name: string) {
  return (
    "動画の採用　" +
    name +
    "\nこの版だけを採用します。公開や書き出しの承認は含みません。外部送信も別途確認してください。"
  );
}
