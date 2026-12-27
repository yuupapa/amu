export { replyChoices } from "@t3tools/shared/replyChoices";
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

export function threadActivity(
  activeRunId: string | null | undefined,
  backgroundCount: number,
  age: number,
) {
  const working = !!activeRunId || backgroundCount > 0;
  return { working, checkReply: !activeRunId && age <= 14 * 86400000 };
}
