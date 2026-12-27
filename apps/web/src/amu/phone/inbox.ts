import { parseReplyChoices } from "../../components/chat/replyChoices";
export function replyChoices(text: string) {
  const parsed = parseReplyChoices(text);
  if (!parsed) return null;
  const optional = parsed.body.includes("返信は任意");
  return optional || parsed.body.includes("指示待ち") ? { ...parsed, optional } : null;
}
export function unseenFailure(now: number, at: number, visited: number | null, child: boolean) {
  return !child && now - at <= 7 * 86400000 && (visited === null || visited < at);
}
export function singleFlight() {
  let busy = false;
  return async (run: () => Promise<void>) => {
    if (busy) return;
    busy = true;
    try {
      await run();
    } finally {
      busy = false;
    }
  };
}
