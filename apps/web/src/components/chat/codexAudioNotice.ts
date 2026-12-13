type AudioFile = { name: string; mimeType: string; sizeBytes: number };
type Target = { model: string; supported: boolean };

export function codexAudioNotice(files: readonly AudioFile[], targets: readonly Target[]) {
  if (!targets.length) return null;
  const audio = files.filter(
    (file) =>
      !file.mimeType.startsWith("video/") &&
      (file.mimeType.startsWith("audio/") || /\.(wav|mp3|m4a|ogg|webm)$/i.test(file.name)),
  );
  if (!audio.length) return null;
  const candidates = audio.filter((file) => /\.(wav|mp3|m4a|ogg|webm)$/i.test(file.name));
  const warnings: string[] = [];
  if (candidates.length !== audio.length)
    warnings.push("直接送れる音声形式は WAV、MP3、M4A、OGG、WebM です。");
  const unsupported = targets.filter((t) => !t.supported);
  if (unsupported.length)
    warnings.push(
      unsupported.map((t) => t.model).join("、") +
        " では音声対応を確認できません。音声対応モデルを選んでください。",
    );
  if (candidates.reduce((sum, f) => sum + f.sizeBytes, 0) > 50 * 1024 * 1024)
    warnings.push("音声の合計が50 MiBを超えています。ファイルを分けて送ってください。");
  return warnings.length
    ? "このままでは音声を直接渡せない場合があります。" + warnings.join(" ")
    : null;
}
