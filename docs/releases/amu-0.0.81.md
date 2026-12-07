- macOS で Antigravity CLI（1.5.22 以降）がログイン情報を OS キーチェーンに保存している場合でも、`agy usage --json` で使用量リミット（Gemini・Claude / GPT の5時間枠・週間枠）を取得できるよう修正しました。
- 分割ペインの縮小表示（CSS `zoom`）時にチャット行の高さ計測が縮尺分でズレてメッセージ同士が重なる不具合を修正しました（`LegendList` およびチャット画面の `getBoundingClientRect` 計測を `currentCSSZoom` で補正）。

Mac：Amu を終了し、Mac 用の ZIP（完全版）でアプリを置き換えてください。会話のデータと設定はアプリとは別に保存されています。Windows は自動で更新されます。
