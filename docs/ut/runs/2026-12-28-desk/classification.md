# 何を返事待ちに数えたか

専用の試験DBのみで確認しました。既存の分類は `apps/server/src/orchestration-v2/ProjectionStore.ts` 1433〜1449行と `apps/web/src/components/Sidebar.logic.ts` 638〜645行です。秘密入力を除く user_input のうち、message は「返信は任意」、live は「指示待ち」です。

| 試験用のチャット | 試験DBの入力形式 | 既存の扱い | 仕事一覧の必須件数 |
|---|---|---|---|
| 町工場の物語の台本 | message 2問 | 任意 | 2問 |
| 字幕の仕上げ | message 1問 | 任意 | 1問 |
| 表紙の写真選び | 通常文の「指示待ち」 | 必須 | 1問 |
| 整理Botのホーム | 通常文の「返信は任意」 | 任意 | 0問 |

構造化された3問について、試験DBの読み取り専用クエリで確認しました。

```sql
SELECT thread_id, json_extract(payload_json,'$.responseCapability.type') AS mode, count(*) AS qty
FROM orchestration_v2_projection_runtime_requests
WHERE thread_id LIKE 'desk-qa-%' AND status='pending'
GROUP BY 1,2
```

- desk-qa-captions　message 1
- desk-qa-opening　message 2

`apps/server/src/amu/phone/Phone.ts` の pendingCards は回答可能性を調べますが、構造化質問の任意区分をカードに渡していません。通常文には optional を渡しています。`apps/web/src/amu/phone/work.ts` は optional がない質問を必須に数えます。通知を見た人が不要な回答を急ぐ可能性があります。過去の27問をすべて必須とする根拠にもなりません。

## 操作先の照合

試験DBの amu_bots で整理Botの home_thread_id は desk-qa-sort-home でした。幅390pxで「整理Botに相談する」を押した後のルート末尾も desk-qa-sort-home でした。メッセージを送る前に確認を終えました。

試写を12秒で止め、PCから台本を保留にした時点で、amu_phone_marks の action は later、元の台本の pending は2件でした。別タブから解除して表示が戻ることも確認しました。
