// Only an explicit, consecutive closing list with a free-response option is interactive.
export function parseReplyChoices(text: string) {
  const lines = text.trimEnd().split(/\r?\n/);
  const options: string[] = [];
  while (lines.length && options.length < 5) {
    const line = lines.at(-1)!.trim();
    if (!line) {
      lines.pop();
      continue;
    }
    const match = /^(?:[-*+]\s+)?([A-E])[.．、)）:]\s*(.{1,180})$/u.exec(line.replaceAll("**", ""));
    if (!match) break;
    options.unshift(match[1] + ". " + match[2]!.trim());
    lines.pop();
  }
  if (
    options.length < 3 ||
    !options.every((option, i) => option.startsWith(String.fromCharCode(65 + i) + ". ")) ||
    !/^[C-E]\. その他\s*[（(]自由入力[）)]$/u.test(options.at(-1)!)
  )
    return null;
  const body = lines.join("\n").trimEnd();
  if ((body.match(/^\s*(?:```|~~~)/gm)?.length ?? 0) % 2) return null;
  return { body, options };
}

export function replyChoices(text: string) {
  const parsed = parseReplyChoices(text);
  if (!parsed) return null;
  // Earlier prose can mention either marker. Only the last one describes the closing list.
  const required = parsed.body.lastIndexOf("指示待ち");
  const optional = parsed.body.lastIndexOf("返信は任意");
  if (required < 0 && optional < 0) return null;
  return { ...parsed, optional: optional > required };
}
