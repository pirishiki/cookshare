# 画面のテストの約束（1-2）

作成：2026-11-10。画面（Vue）のテストを、実装より先に書くための約束。テストは [screen-design.md](screen-design.md) と [scenarios-minimum.md](scenarios-minimum.md)（F1〜F41）・[scenarios-edit-delete.md](scenarios-edit-delete.md) 3.3 節だけから書く。API の形は [api-design-minimum.md](api-design-minimum.md)。

## 1. 画面の入口（実装がそろえるもの）

`src/createCookShare.ts` が、次の形で画面を作って返す。

```ts
export type Deps = {
  fetch: typeof fetch            // API の呼び出し。テストでは偽のサーバーに差しかえる
  localStorage: Storage          // リフレッシュトークン（画面設計書 2.4 節）
  sessionStorage: Storage        // ログイン画面へ移るときの入力の預かりと、結果が分からない失敗のあとの預かり（キーは別。scenarios-uncertain-failure.md）
  history: RouterHistory         // テストでは createMemoryHistory()
  randomId: () => string         // 投稿の Idempotency-Key を作る
  now?: () => number             // いまの時刻（ミリ秒）。預かりの期限（6 日）の判定用。省略すると Date.now。テストでは差しかえる（2026-11-13・scenarios-uncertain-failure.md）
}
export function createCookShare(deps: Deps): { app: App; router: Router }
```

- `src/main.ts` は、本物の `fetch`・`localStorage`・`sessionStorage`・`createWebHistory()`・番号札を作る関数（`crypto.randomUUID`。HTTPS・localhost 以外では `crypto.getRandomValues` で作る＝`src/randomId.ts`）を渡すだけ。画面の部品は、`localStorage` などを直接さわらず、すべて `deps` を通す（例外は、`window.matchMedia` と `beforeunload` の待ち受けだけ。4 節）。
- URL は screen-design.md 1 節のとおり（`/`・`/recipes/:id`・`/recipes/new`・`/recipes/:id/edit`・`/register`・`/login`）。

## 2. テストの置き方

- `src/**/*.test.ts`。Vitest（jsdom）と Vue Test Utils。`npm test` で動く。
- `src/testing/fakeApi.ts`：api-design-minimum.md の道を、メモリ上で再現する偽のサーバー（`fetch` として渡す）。呼び出しの記録（道・ヘッダー・本文）を取り出せる。遅延・失敗（通信切れ・500・429・401）を、テストごとに仕込める。
- `src/testing/harness.ts`：`mountAt(url, options)`。`createCookShare` を作り、`router.push(url)` して、`document.body` に取り付け、描画を待つ。
- 要素は、**見える文言・ラベル・役割（role）**で探す（`getByRole` 相当）。`data-testid` は、文言で探せないときだけ。文言は設計書のとおり。**設計書に文言がなくて探せないものは、勝手に決めず、報告に書く**（設計書に文言を足してから使うため）。

## 3. テストで確かめられないこと

- ドラッグ（⋮⋮）の動きは、jsdom では確かめられない。「↑ ↓」ボタンの動きと、ドラッグ用の「⋮⋮」がパソコン幅で出てスマホ幅で出ないことだけをテストにし、ドラッグそのものはブラウザで動かして確かめる。ただし「落としたら並びを保つ・落とさずに終わったら（Esc など）戻す」の判定は、ふつうの Event に `dataTransfer` を付けて dragstart・dragover・drop・dragend を送るテストで確かめる（form-review.test.ts ⑫。本物のブラウザ、とくに Safari での動きは、ブラウザで確かめる）。入力の印（フォーカス）は `document.activeElement` で確かめる（focus.test.ts）。待っている間のクリックは、body への mousedown と blur で作る。
- 結果が分からない失敗の場面は、偽のサーバーの返事を差しかえて作る：2xx なのに読めない返事（HTML）・別の JSON の返事（`{}`）・4xx で `code` のない返事（HTML、`{ detail }` だけ）は、どれも「確かめられませんでした」になる（本物のサーバーの 4xx は必ず `code` を持つので、偽のサーバーの `errorResponse` も必ず `code` を入れる）。
- 見た目（360px で横スクロールが出ない・44px・16px）は、jsdom では計算されない。通しのテスト（4-2、Playwright）で確かめる。F16 は、ここでは「スマホ幅の条件でドラッグの「⋮⋮」が出ない」ところまで。

## 4. 画面の幅の判定

「パソコン幅（ドラッグの「⋮⋮」を出す）」は、`window.matchMedia('(min-width: 481px) and (pointer: fine)')` が真のとき。画面はこの 1 つの問い合わせだけで判定し、テストは `window.matchMedia` を差しかえて、パソコン幅とスマホ幅を作る。

## 5. jsdom にないもの

`Element.prototype.scrollIntoView` は jsdom にない。`src/testing/harness.ts` が、何もしない既定のものを入れる（チップを画面の中に動かすテストだけが、spy に差しかえる）。実装は `?.` を使わず、普通に呼んでよい。

`BeforeUnloadEvent` は、HTML の決まりどおり `new` で作れない（jsdom 31 は「Illegal constructor」）。`fireBeforeUnload()` は `document.createEvent('BeforeUnloadEvent')` で作る。`returnValue` は jsdom の版によって真偽値か文字なので、どちらでも「止めた」を数える。

## 6. 時間切れ

`settle()` は `setTimeout(0)` を 4 回待つ。Windows ではタイマーの細かさが約 15ms なので、1 回の `press()` に約 50ms かかる。ボタンを 100 回ほど押すテスト（材料 30 行・手順 20 個の上限）は、画面の作りによらず既定の 5 秒を超えるので、そのテストだけ時間切れを 30 秒にする。

## 7. 第 2 段階・読む画面（PR⑫）の約束（2026-11-17）

テストは [screen-design-arrange.md](screen-design-arrange.md)（1・2・4・5・8.1 節）と [scenarios-arrange.md](scenarios-arrange.md) の FA1・FA10〜FA15 だけから書く。API の形は [api-design-arrange.md](api-design-arrange.md)（4・5・6 節）。

- **URL を足す**：`/recipes/:id/diff`・`/recipes/:id/family`（どちらもログイン不要）。`createCookShare` の引数は変えない（`deps` はそのまま）。
- **偽のサーバー（`src/testing/fakeApi.ts`）に足す**：
  - 詳細（`GET /api/recipes/:id`）の返事の `recipe.arrange`（4 節の 9 欄。**元のレシピも `rootRecipeId` は自分の id**）。今ある第 1 段階のテストが通ったまま、`arrange` を持たない仕込み（`arrange` なし＝今までの形）も作れること。
  - `GET /api/recipes/:id/diff`（5 節）と `GET /api/recipes/:id/family`（6 節）を、**テストごとに返事の中身を仕込める**形で（計算はしない。画面が計算せず出すだけのことを確かめるため）。404・500・通信切れ・読めない返事（HTML）・遅延（古い返事の場面）を仕込める。呼び出しの記録（道）を取り出せる。
  - 削除（`DELETE /api/recipes/:id`）の確認の枠に使う `childCount` は、詳細の `arrange.childCount` から。
- **確かめること**：画面が差分を**自分で計算していない**こと（仕込んだ `rows`・`counts` をそのまま出す。仕込みが「事実とずれた数」でも、そのとおり出る）。家系図の木は、仕込んだ `nodes` の `parentId` から組む（ふつうの並び・場所取り・切れた枝・輪のように壊れた並びでも固まらない）。
- **jsdom では確かめない**：360px で横スクロールが出ない・44px・色（橙・緑・赤・黄が見分けられるか）・ダーク表示。ブラウザで確かめ、PR の説明文の「実機の確認」に書く。記号（＋ − ～）と「🌱 アレンジ」の文字は、見える文字として jsdom で確かめる。

## 8. 第 2 段階・アレンジして作る画面（PR⑬）の約束（2026-11-18）

テストは [screen-design-arrange.md](screen-design-arrange.md)（1・3・8・8.2 節）と [scenarios-arrange.md](scenarios-arrange.md) の FA1〜FA9・FA5b・FA6b・FA6c・FA7b・FA8b・FA8c・FA8d・FA8e・FA8f（FA8d〜FA8f は 2026-11-18 にレビューの直しで足した）、預かりの決まり（[screen-design.md](screen-design.md) 2.4 節・[scenarios-uncertain-failure.md](scenarios-uncertain-failure.md)）だけから書く。API の形は [api-design-arrange.md](api-design-arrange.md)（3 節。3.2 の表・3.4 節）。

- **URL**：`/recipes/new?parent=<番号>`（ログイン必要）。`/recipes/new`（`parent` なし）は今までの投稿画面のまま。`createCookShare` の引数（`deps`）は変えない。今ある「準備中です」のテスト（`review-fixes.test.ts` の「指摘 1」の「つなぎ」の分。2026-11-18 に、前に書いていたファイル名 `arrange-entry.test.ts` を直した）は、本物の画面に置きかえたので**書きかえた**（消していない。同じ場面を本物の動きで確かめる。2026-11-18）。
- **偽のサーバー（`src/testing/fakeApi.ts`）に足す**：
  - `POST /api/recipes` に、`parentRecipeId`・`parentVersion`・`parentCopy` を受ける。呼び出しの記録から**送った本文を取り出せる**（`Idempotency-Key` も）。**返事は、テストごとに仕込める**：201（`recipe.arrange` つき。`parentDeleted` の真偽も）・200（同じ番号札の再送）・409（`parent`＝親のいまの詳細）・404（`fields.parentRecipeId`）・400（`fields.parentCopy`／`fields.parentVersion`／`fields.parentRecipeId`）・400（世代の上限。サーバーの文言）・通信切れ・500・読めない返事（HTML）・遅延。**サーバーの計算（世代・版の比べ・親の有無）は偽のサーバーにしない**。仕込んだとおりに返し、画面が自分で計算していないことを確かめる。
  - 親の詳細（`GET /api/recipes/:id`）を、遅延・404・500・通信切れ・版（`version`）の違いを仕込んで返せる（第 1 段階の編集の `version` と同じ形）。
- **確かめること（画面が送るもの）**：「投稿する」の本文は、`parentRecipeId`（親の番号）・`parentVersion`（読んだときの親の `version`）・`parentCopy`（読んだときの親の `ingredients`・`steps`。**いつも送る**。親が生きていても）。**世代・元の番号・`baseSnapshot` は送らない**。タイトル・材料・手順は、入力欄の今の値。**入力を変えても `parentCopy` は読んだときのまま**（入力欄の写しにならない）。
- **番号札（`Idempotency-Key`）**：画面を開いたとき 1 つ。2 回押しても、通信切れのあと押し直しても同じ札。「新しいレシピとして投稿する」を押したときだけ**新しい札**に変わる（親の情報を外した本文は、前の本文と中身がちがうため）。
- **預かり**：結果が分からない失敗のあと、預かりに `parentRecipeId`・`parentVersion`・`parentCopy`・`parentTitle`・番号札・入力を入れる。再読み込みのあと、**親の詳細を読まず**（偽のサーバーの親の詳細への呼び出しが 0 回）、預かりの値で画面を開く。親がもう削除されていても、開けて、同じ番号札で送れる。預かりに親の写しがない・読めない・形が古いときは、入力は消さず親を読む（読めなければ 404 の画面）。**捨てるときは必ず一言**。「新しいレシピとして投稿する」のあとの預かりは、親の欄を入れず `arrangeOf`（URL の親の番号）と `detached: true` を入れ、同じ URL のアレンジ画面と親なしの `/recipes/new` で、親を読まずに親なしの投稿として戻す（2026-11-18 に足した。scenarios-arrange.md の FA8d・screen-design-arrange.md 8.2 節の組み合わせ表）。テストは `arrange-form-review.test.ts`・`arrange-form-review2.test.ts`・`draft-displace.test.ts`（FA8d〜FA8f）。
- **jsdom では確かめない**：色（橙・赤）・360px で横スクロールが出ない・44px・折りたたみの見た目・暗い色。ブラウザで確かめ、PR の説明文の「実機の確認」に書く。文字の印（「🌱」）・role・ラベル・`aria-disabled`・`document.activeElement` は jsdom で確かめる。
- **待つ間に変わる場面**（[checklist-details.md](checklist-details.md) の「待っている間に変わる（画面）」の行）：親の読み込み中に別の親へ変える・別の人がログインする・画面を離れる、親の読み込みの返事が遅れて 2 つ届く、投稿の返事が離れたあとに届く、「元を読み込み直す」の返事が遅れる。どれも、**古い返事で入力・`parentVersion`・`parentCopy` を書きかえない・移動しない・帯を出さない**。

## 9. 第 2 段階・一覧の「アレンジが多い順」と印（2-7。2026-11-19）

テストは [screen-design-arrange.md](screen-design-arrange.md)（9 節。LS1〜LS56 と状態の組み合わせ表 K1〜K18。LS13〜LS56 は 2026-11-19 に足した。LS33〜LS56 は新しい順・更新順もふくむ、3 つの並びの帯と合図の場面。LS51〜LS56 は画面の PR のレビューで足した）と [screen-design.md](screen-design.md)（3 節の一覧）だけから書く。API の形は [api-design-arrange.md](api-design-arrange.md)（9 節）。決まりの本体は設計書の 1 か所で、ここには**偽のサーバーが守る約束**だけを書く（決まりを写さない）。テストは `src/arrange-sort.test.ts`（LS1〜LS12）・`src/arrange-sort-band.test.ts`（LS13〜LS23・LS30・LS33〜LS40）・`src/arrange-sort-signal.test.ts`（LS41〜LS50）・`src/arrange-sort-edge.test.ts`（LS24〜LS29・LS31・LS32）・`src/arrange-sort-review.test.ts`（LS51〜LS56。画面の PR のレビューの直し）・`src/listSignal.test.ts`（合図の番号の積み方・読み方の単体）と、場面の道具 `src/testing/listScenes.ts`、偽のサーバー自身の確かめ `src/testing/fakeApi-arranged.test.ts`。

- **偽のサーバー（`src/testing/fakeApi.ts`）に足す**：
  - 一覧（`GET /api/recipes`）の 1 件に `childCount`（整数。仕込まなければ 0）と `isArrangement`（真偽。仕込まなければ偽）を入れる。**仕込める**：レシピを作るときに値を渡す。今ある第 1・第 2 段階のテストは、2 欄を持たない仕込みのまま通ること（2 欄がなければ 0・偽の返事を返す）。
  - `sort=arranged` を受ける。並び・続きの目印（`nextBefore` を含む）・400（`fields.sort`・`fields.before`）は、api-design-arrange.md 9 節のとおり。**偽のサーバーが並べるのは、仕込んだ `childCount` の値だけから**（レシピや親子の関係から数え直さない。画面が数えていないことを確かめるため）。
  - **読むたびに返事を変えられる**：同じ道の 2 回目以降の返事を差しかえられる（LS6・LS7・LS12 の「続きを読む間に、先頭の並びや `childCount` が変わった」を作る）。先頭の取り直しだけを失敗（通信切れ・500・読めない返事〈HTML〉）にもできる（LS9）。**LS28 のために、時間切れ（30 秒。偽の時計で進める）と、JSON でも `code` もない 403（HTML）も足す**。遅延も仕込める（LS5 の古い返事が後から届く）。**待たせた返事の中身を、届ける前に差しかえられる**（LS24 の A→B→A）。**1 件の `childCount`・`isArrangement` に、整数・真偽以外のどんな JSON の値も（欄を欠くことも）入れて返せる**（LS25。偽のサーバーはその値を並びに使わず、仕込んだ順に返す）。**LS41〜LS50 の合図の番号は、本物の道（アレンジの投稿・削除を送っている間に一覧へ移る）で起こす**。偽のサーバーは子の数を数え直さないので、テストが返事を届ける前に `setChildCount` で仕込む（偽のサーバーに数え直しを足さない）。呼び出しの記録から、**送った `sort` と `before` を取り出せる**（LS3・LS4・LS6）。
- **確かめること**：画面が `childCount` を**自分で数え直していない**こと（仕込んだ値をそのまま出す。仕込みが事実とずれた数でも、そのとおり出る）。同じ `id` が続きにも出たとき、画面が 1 つにまとめる（残す値と位置は設計書の決まりのとおり）。並びを変えたら、古い返事（「さらに読み込む」の返事も）を使わない。
- **jsdom では確かめない**：色（橙・暗い色での文字のコントラスト 4.5）・360px で横スクロールが出ない・チップの行の中だけの横スクロール・文字 200% で折り返して読める。ブラウザ（`cd e2e && npm run e2e`。足す場面は screen-design-arrange.md 9 節の「通しの確認に足した場面」E1〜E6）で確かめ、PR の説明文の「実機の確認」に書く。印の**文字**（「アレンジ 3 件」「アレンジ版」）・`aria-pressed`・`role="status"`・絵文字の `aria-hidden`・URL の `?sort=` は jsdom で確かめる。
- **待つ間に変わる場面**（[checklist-details.md](checklist-details.md) の「待っている間に変わる（画面）」の行）：チップを続けて切りかえる、「さらに読み込む」を 2 回押す、続きの返事が並びを変えたあとに届く、先頭の取り直しの返事が遅れて届く。どれも、**古い返事で一覧・目印・帯を書きかえない**。

## 10. 第 3 段階・作ってみた（3-1 の画面。2026-11-20）

テストは [screen-design-stage3.md](screen-design-stage3.md)（2 節の 2・4・7、3 節、6 節の SC1〜SC7・SC10・SC13・SC14）と [api-design-stage3.md](api-design-stage3.md)（3 節・4 節）だけから書く。**実装が守る名前（文言・`data-testid`・role）の一覧の本体は `src/testing/cooksScenes.ts` の先頭のコメント**（設計書に名前がなく、テストが決めたものに「（決め）」と付けてある。ここには書き写さない）。テストは `src/cooks-good.test.ts`（SC1・SC2・SC6）・`src/cooks-leave.test.ts`（SC3・A→B→A・閉じて開き直す）・`src/cooks-fail.test.ts`（SC4・SC5・SC14・預かり）・`src/cooks-tip.test.ts`（SC7）・`src/cooks-detail.test.ts`（SC10・SC13・cookers・前回の一言）・`src/cooks-pending.test.ts`（実装の PR でユーザーが決めた F2〜F6 の場面 SC21〜SC26：開き直しても同じ番号札・中身がちがう一言・別のレシピ／別の人／期限・前の数・前回の一言の文・離れたあとの確かな失敗で預ける。実装のあとに書いたので、落ちるのは見ておらず、実装をわざと壊す変異で落ちることを確かめた）・`src/cooks-unsent.test.ts`（送る前に離れたときの書きかけ。ユーザーが B に決定した場面 SC27〜SC30。実装の前に書き、落ちるのを見てから実装した）・`src/cooks-review.test.ts`（PR 前の最初のレビューの指摘と、ユーザーが決めた Q1〜Q3 の場面 SC31〜SC38。実装を直す前に書き、落ちるのを見てから直した）・`src/cooks-review2.test.ts`（差分の再レビューの指摘の場面 SC39〜SC43。実装を直す前に書き、落ちるのを見てから直した）・`src/cooks-review3.test.ts`（差分の再レビュー 2 回目の指摘の場面 SC44〜SC46。実装を直す前に書き、落ちるのを見てから直した）・`src/cooks-pagehide.test.ts`（預かりを書く所を `src/cookPlan.ts` の 1 か所にまとめたあとの守り SC47 と、送っている間の再読み込み・タブを閉じるときの決まり A の場面 SC48〜SC51。A は実装の前に書き、落ちるのを見てから作った）・`src/cooks-review4.test.ts`（その差分の再レビューの指摘とユーザーが決めた A1・B1 の場面 SC52〜SC57。実装を直す前に書き、落ちるのを見てから直した）・`src/cooks-review5.test.ts`（その次の再レビューの指摘と 2026-11-21 の決定の場面 SC58〜SC62。実装を直す前に書いた。SC60 と SC62 の画面のテストは直す前の実装でも通った＝もとからあった動きを守るテスト。そのため SC62 は planTip の純粋なテストに書き直し、画面のテストは動きの固定として残した。2026-11-21 の Opus のレビュー指摘 6）・`src/cooks-review6.test.ts`（Opus のレビュー〔cookPlan.ts 全体の整合〕の指摘と 2026-11-21 の決定 α・β の場面 SC63〜SC71。実装を直す前に書き、落ちるのを見てから直した。SC68・SC69・SC70 の対は直す前から通ったので、変異で落ちることを確かめた。SC71 は全組み合わせの表で見つけ、直しを戻して落ちるのを見た。SC63 の「ほかの記録のコツは預かりに残す」の期待は、α の残りの決定で SC72 に合わせて直した）・`src/cooks-review7.test.ts`（2026-11-21 にユーザーが決めた α の残りの A の場面 SC72〜SC74：いまの記録でない記録のコツは文を添えた一言を出して外す。実装の前に書き、SC72 が落ちるのを見てから作った。SC73・SC74 は前から通ったので、変異で落ちることを確かめた）・`src/cooks-review8.test.ts`（その再レビューの指摘 1〜5 と 2026-11-21 の決定〔指摘 3 の A〕の場面 SC75〜SC79。実装を直す前に書き、落ちるのを見てから直した。SC78〔壊れた tips・一言の回数・文の中身〕と SC77 の対は前から通ったので、変異で落ちることを確かめた。SC76 の見た目は e2e の「ほかの記録のコツの一言」でも測る）・`src/cooks-matrix.test.ts`（planCook・planTip の「出来事 × 結果 × 状況 × 人 × 対象 × 前の sent」の全組み合わせ。マスごとの期待の表と、screen-design-stage3.md の 3 節の状態の組み合わせ表のマスとの 1 対 1 を確かめる。2026-11-21 にユーザーが決定）。
- **実装の PR でテストを直したもの（2 か所。テストの誤り）**：`cooks-leave.test.ts` の「返事の前にログアウト→別の人がログイン」は、`hold` が release の時点で処理するため、ログアウトで無効になった札の 401 になり「押した人の記録が 1 件残る」と食いちがっていた（返事だけを遅らせる形に直し、401 の場合は `cooks-pending.test.ts` に分けた）。`cooks-tip.test.ts` の「失敗の記録のあとは、コツ欄を出さない」は、移動の直後に待たずに押していた（`settle` を足した）。

- **偽のサーバー（`src/testing/fakeApi.ts`）に足した**：`POST /api/recipes/:id/cooks`（番号札・400 の欄・`cookers`・`firstTime` を、記録からそのつど数える）、`PUT /api/cooks/:id/tip`（204）、詳細の最上段の `cookers`・`failReasons`（作者だけ）・`myLast`（本人だけ）。**札が付いているのに正しくない詳細は 401**（札なしは 200）。呼び出しの記録は `cookCalls()`・`tipCalls()`、前の記録は `seedCook()`。偽のサーバー自身の確かめは `src/testing/fakeApi-cooks.test.ts`。
- **偽のサーバーの `PUT /api/cooks/:id/tip` は、本物（backend/cooks.go の `putCookTip`）と同じ判定の順**（api-design-stage3.md の 4 節の「あとからのコツ」の決まりのとおり。上限〔429〕だけは数えない。画面のテストは `replyError` で作る）。
- **jsdom では確かめない**（SC20）：360px で横スクロールが出ない・44px・色（暗い色のコントラスト 4.5）・文字 150%／200%・押したボタンが消えたときの印の行き先（C3）。`e2e/scenarios.mjs` の C（作ってみた）で確かめる（3-1 の画面の PR で足した）。マイ記録の 4 タブは `e2e/mine-scenarios.mjs`（SC105・SC113 と、第 3 段階の画面の 1 周 S17。4-2 で足した）、ユーザーの画面は `e2e/scenarios.mjs` の SC127 で確かめる。
