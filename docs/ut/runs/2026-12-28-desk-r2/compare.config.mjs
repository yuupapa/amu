import { readFileSync } from 'node:fs';
import {createServer} from 'node:http';
// Render only the six captured images. No browser credentials leave Amu.
// Numeric rows come from monosashi directly in the paired application, never from rasterized images.
const root=new URL('./',import.meta.url);
const source=file=>readFileSync(new URL(file,root));
const before=JSON.parse(source('round1-measure.json')), after=JSON.parse(source('measure.json'));
const specs=[
 ['desktop','PC　1280px','必須の件数と右欄の停止表示を比べます。','pc1280','final-desktop'],
 ['tablet','タブレット　768px','任意の質問がひとまとまりになりました。','tablet768','final-tablet'],
 ['mobile','スマホ　390px','必須の1問が先に読めます。','phone390','final-phone']
];
const images=new Map();
const server=createServer((req,res)=>{
 const img=images.get(req.url);
 if(!img){res.writeHead(404);res.end();return}
 res.writeHead(200,{'Content-Type':'text/html;charset=utf-8','Cache-Control':'no-store'});
 res.end('<!doctype html><meta charset=utf-8><style>*{margin:0}img{display:block}</style><img width="'+img.w+'" src="data:image/png;base64,'+img.png+'">');
});
await new Promise(done=>server.listen(0,'127.0.0.1',done));server.unref();
const make=(file,w)=>{const path='/'+images.size;images.set(path,{w,png:source(file+'.png').toString('base64')});return 'http://127.0.0.1:'+server.address().port+path};
function read(m){
 const get=re=>{const hit=m.detail.match(re);if(!hit)throw Error(String(re));return +hit[1]};
 return {midare:m.axes.midare,teiban:m.axes.teiban,soten:m.axes.soten,status:m.axes.sotsugyo.status,contrast:get(/破れ: コントラスト(\d+)/),tap:get(/・タップ(\d+)/),small:get(/・極小文字(\d+)/),unmeasured:get(/・未計測(\d+)/),radius:get(/角丸(\d+)種/),fonts:get(/文字(\d+)段/),strays:get(/似て非なる色(\d+)）/),clusters:get(/色クラスタ(\d+)/)};
}
export default {
 port:0,siteName:'Amu Bot 第2巡',responsive:false,measure:[],pinCats:[],
 pages:specs.map(([slug,title,note,b,a])=>({slug,title,note,clip:['img'],before:make('../2026-12-28-desk/'+b,before[slug].screen[0]),after:make(a,after[slug].screen[0])})),
 stats(rows){
  for(const [key,label] of specs)rows.push({label,b:read(before[key]),a:read(after[key])});
  const at=(i,k,label,suffix='')=>({label,before:rows[i].b[k],after:rows[i].a[k],suffix});
  return [at(0,'midare','PCの散らかり度'),at(1,'midare','タブレット'),at(2,'midare','スマホ'),at(0,'contrast','PCの低コントラスト','件'),at(1,'tap','タブレットの操作域不足','件'),at(0,'radius','PCの角丸','種')];
 },
 sohyo:'表紙の写真選びに返事が必要で、台本と字幕への回答は任意です。3画面とも、まず表紙の1問が見えるようになりました。PCは右に仕事を残し、狭い画面では一覧と試写を行き来できます。',
 sohyoMarke:'架空の制作案件を使った開発版の比較です。実際の利用時間や他製品との優劣は測っていません。',
 mitate:[
 {q:6,dai:'同じ台本の質問をまとめる',shiteki:'前回は2問それぞれに案件名と仕事名が繰り返されました。',shohou:'今回、任意の質問は仕事名をまとめ、回答欄と時刻を個別に残しました。'},
 {q:9,dai:'対象を探した後に試写を続ける',shiteki:'前回、狭い画面では結果が隠れ、試写位置も失われました。',shohou:'今回、左の選択で検索語を解除し、一覧を表示します。動画へ戻ると同じ版の停止位置から確認できます。'}
 ],
 copy:{eyebrow:'Amu Bot　／　試験環境の記録',h1:'今、返事が必要なのはどの仕事か。',lead:'同じ2案件を使い、1回目と修正後の見え方を比べました。Macの普段のAmuには反映していません。',sliderHeading:'同じ案件で見る修正前と修正後',sliderIntro:'境目を左右に動かして、上の件数と質問の並びを見比べてください。',sliderHint:'幅ごとの実画面の記録です。',numbersIntro:'認証済みの試験画面で実測しました。画像の比較には同時に保存した画面を使っています。',numbersHint:'ライト表示、CSS幅1280・768・390px、Amuプレビュー。PCとタブレットの各3か所は背景のため自動計測外で、画面を目視確認しました。',steps:[{n:'一',h:'数える',p:'試験DBで質問を区別しました。'},{n:'二',h:'修正する',p:'専用の開発版で表示と操作を直しました。'},{n:'三',h:'確かめる',p:'同じ条件で再計測し、主要操作をやり直しました。'}],footer:'2026年12月28日　Amu Bot 開発版の記録です。利用者テストは未実施です。'}
};

