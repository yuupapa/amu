# 元の案件と件数の照合

開発用DBに対して読み取り専用で次の問い合わせを実施しました。

```sql
SELECT thread_id, json_extract(payload_json,'$.responseCapability.type') AS mode, count(*) AS qty FROM orchestration_v2_projection_runtime_requests WHERE thread_id LIKE 'desk-qa-%' AND status='pending' GROUP BY 1,2;
SELECT thread_id, action FROM amu_phone_marks WHERE thread_id LIKE 'desk-qa-%';
```

- 町工場の物語の台本は2問、字幕は1問、いずれも message 形式です。整理Botの任意の通常文を加えて4件です。表紙の通常文は「指示待ち」で、回答が必要な1問です。
- 試験DBの保留は表紙で未設定 → later → 解除。保留を元に戻しても、元の質問は残ります。[表示とDBの記録](observations.json)
- サーバーと画面のテストは別の合成データです。サーバーでは一つのチャットで live 1件、message 2件、期限切れ・形式不明・形式なしの計3件を識別。画面では必須、任意、回答不可、秘密入力を混ぜ、1件2問、任意1件、回答不可1件になることを確認。秘密入力は元のチャットだけで扱います。
- 「指示待ち」の説明の後に任意の選択肢があるときは任意、逆順では必須になりました。マーカーのない回答欄は作りません。任意に回答した場合の実送信は未確認です。
