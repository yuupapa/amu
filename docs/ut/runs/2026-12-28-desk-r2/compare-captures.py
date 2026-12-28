from pathlib import Path
import json,re
root=Path(__file__).resolve().parent
main=root/'compare.html'
detail=root/'compare-shosai.html'
s=main.read_text()
d=detail.read_text()
pairs=re.findall(r'<img src="(data:image/jpeg;base64,[^"]+)"[^>]*alt="([^"]+)"',s)
assert len(pairs)==6
s=re.sub(r'(<h2 data-kintsugi-sec="marke">).*?</h2>.*?<div class="sub">.*?</div>',r'\1制作中の操作を確認</h2><div class="sub"><p>GPT-6.3-Astraが同じ試験案件で確認しました。今回の変更に含まれる2点です。</p></div>',s,count=1,flags=re.S)
s=re.sub(r'<h2>あなたのAIへの指示</h2>.*?<pre id="aiprompt">.*?</pre>', '''<h2>実機での再確認用メモ</h2><div class="sub"><p>今回の比較は開発版の画面です。配布版と実機の確認は残っています。</p></div><div><button class="copybtn" type="button" data-copy="aiprompt">手順をコピー</button><pre id="aiprompt">Amu Bot の配布用の試験版で、必須1問と任意4件を照合する。動画を12秒で止め、コメントを入力する。左の「停止中」から該当の1件を開き、戻ったときに同じ版の12秒と下書きが残るか確認する。送信や採用は行わない。</pre>''',s,count=1,flags=re.S)
assert 'イケハヤAI' not in s
main.write_text(s)
if 'data-kintsugi-sec="responsive"' not in d:
 before=json.loads((root/'round1-measure.json').read_text())
 after=json.loads((root/'measure.json').read_text())
 section='<section><h2 data-kintsugi-sec="responsive">スマホ・タブレットでの見え方</h2><div class="sub"><p>同じ試験案件で、必須の1問と任意の4件を区別できるかを確認しました。画面幅ごとの操作と件数は実際のアプリで調べています。</p></div><div class="rvp">'
 for n,k in ((2,'tablet'),(4,'mobile')):
  b,a=before[k],after[k]
  msg='停止中の1件を選ぶと、仕事に移り該当の案件が出ます。' if n==2 else '必須の1問を先に表示し、任意の返信は開いたときに表示します。'
  section+=f'<div class="vp"><div class="vp-head">{a["screen"][0]}px　散らかり度 {b["axes"]["midare"]} → {a["axes"]["midare"]}</div><div class="vp-pair">'
  for i in (n+1,n):
   src,alt=pairs[i]
   section+=f'<figure><figcaption>{alt}</figcaption><img src="{src}" alt="{alt}"></figure>'
  section+='</div><p>'+msg+'</p></div>'
 section+='</div></section>'
 at=d.rindex('<section',0,d.index('data-kintsugi-sec="suuji"'))
 d=d[:at]+section+d[at:]
detail.write_text(d)
