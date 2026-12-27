export type Note = { at: number; text: string };
export function timeLabel(time: number) {
  return Math.floor(time / 60) + ":" + String(Math.floor(time % 60)).padStart(2, "0");
}
export function commentText(name: string, notes: Note[]) {
  return [
    "動画の確認コメント: " + name,
    ...notes.map((n) => "- " + timeLabel(n.at) + " " + n.text.trim()),
  ].join("\n");
}
export function okText(name: string) {
  return "動画の確認: " + name + "\nこの動画はOKです。公開や書き出しの承認は含みません。";
}
