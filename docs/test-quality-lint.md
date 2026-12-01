# テスト品質の lint（決まりの本体）

「機械の仕組み」の 3 つ目（要件定義書の 6 節「後回し」の項目③）。**この文書が、止める形と許し方の本体**（ほかの文書は名前で参照する。形の一覧を書き写さない）。主にテストの品質を守るが、本体（アプリのコード）にも 1 つだけ規則をかける：変える道が台帳を通るか（下の「止める形」の表の最後の行。決まりの本体は change-ledger.md の 8 節。2026-11-30 に足した）。

## 目的

テストが「通った」ように見えて、実は何も確かめていない形を、機械で止める。まれでも起きると困る（偽の合格＝確かめていないのに緑）。

## 作りの方針

呼び方を 1 つずつ止めると、別の書き方で回避される（PR のレビューで、`setTimeout` は 10 通り以上すり抜けた）。そこで、**呼び方でなく「参照そのもの」**（`setTimeout` という名前・`skip` という名前の取り出し・待つ道具の取り込み）を止める。

## 止める形（画面のテストと、本体の 1 行）

設定は `frontend/eslint.config.js`。CI の `frontend` job の `npm run lint`、手元では `cd frontend && npm run lint`。

| 形 | 規則 | かける場所 |
| --- | --- | --- |
| `it.skip`・`describe.skip`・`xit` | `vitest/no-disabled-tests` | テストのファイル（`src/**/*.{test,spec}.{ts,tsx}`）とテストの部品（`src/testing/`） |
| `it.only`・`describe.only` | `vitest/no-focused-tests` | 同上 |
| `skip`・`skipIf`・`runIf`・`fails`・`only` の名前の取り出し（`ctx.skip()`・`ctx['skip']`・`` ctx[`skip`] ``・`it['only']`・`const s = it.skip`・分割代入・テスト宣言〔`it`・`test`・`describe`。`.each`・`.concurrent` つきも〕の options `it('x', { skip: true }, fn)`。ふつうの関数に渡す `{ skip: 0 }` は止めない） | `no-restricted-syntax` | 同上 |
| `expect` が 1 つもないテスト | `vitest/expect-expect` | テストのファイルだけ |
| `expect(x)` に matcher がない | `vitest/valid-expect` | テストのファイルだけ |
| `setTimeout`・`setInterval` の参照（直接呼び・`.call`・別名・引数渡し・分割代入・`globalThis.`・`window.`・添え字）と、入れ物（`globalThis`・`window`・`self`・`global`）を別名に入れる・変数や足し算した名前で読む（型の断言 `as` が付く形も）。入れ物が何であっても、`.setTimeout`・`.setInterval` の参照そのものを止める（`(globalThis as any).setTimeout`・二重の型断言の別名も） | `no-restricted-globals`・`no-restricted-properties`・`no-restricted-syntax` | テストのファイルだけ（部品の `fakeApi.ts`・`harness.ts` は意図して使う） |
| 待つ道具の取り込み（`node:timers/promises` など。静的な `import` も動的な `import()` も） | `no-restricted-imports`・`no-restricted-syntax` | テストのファイルだけ |
| ソースを読む見張り（`src/source-readers.test.ts`）が数えられない読み方：`fs` の名前空間・既定の import、`readFileSync` の別名、`fs/promises`、Vite の `?raw`・`?inline`・`?url` の取り込み、`import.meta.glob`、`require`（2026-11-28、再レビュー 5 回目の推奨 1。ファイルは `readFileSync` を名前のまま import して読む。ソースを読むなら `testing/sourceAst.ts` を通す） | `no-restricted-syntax` | テストのファイルと部品の両方 |
| 使われていない disable コメント | `reportUnusedDisableDirectives` | 全部 |
| 変える道が台帳（`write`）を通らない形：session を、許した名前（一覧は change-ledger.md の 8 節）が後ろに続く形以外で使う・添え字（`session[x]`）で読む・`session.call` を呼ばずに取り出す・文字の `'GET'` 以外で呼ぶ・`fetch`・`sendBeacon`・`XMLHttpRequest`・`write` の展開（2026-11-30、C-F3・F4 の再レビュー 1 回目の R3・2 回目の推奨 4。許す形の一覧の本体は change-ledger.md の 8 節） | `no-restricted-syntax`（`ledgerSelectors`） | 本体の .ts・.vue（テスト・部品・session.ts・changeLedger.ts・createCookShare.ts・main.ts を除く。.vue は vue-eslint-parser で読む） |

## 許し方

- **確かめを補助関数の中に置くとき**：その関数の名前を `assert〜` か `expect〜` で始める（`check〜` などは許さない）。
- **偽の時計（`vi.useFakeTimers`）の上で「サーバーの遅れ」を作るときだけ** `setTimeout` を許す。その行の直前に、次の形のコメントを書く（形は 1 つだけ）：規則を名指しした直後の 1 行の disable コメントで、末尾に「`-- 理由：`」と 8 字以上の理由。いま 1 か所：`form-review.test.ts`。
- **disable コメントは、理由つき・決まった件数だけ**。lint は「使われていない disable」しか見ないので、ファイルの先頭に全部の規則を止める disable を 1 行書かれると、何も止まらない。そこで `frontend/src/testing/lint-rules.test.ts` が `src/` の全ファイルを読み、許す形でないもの・一覧（ファイルごとの件数）にないものを落とす。`.ts`・`.tsx` は**構文木（パーサーが返すコメント）**で読むので、行末のコメントも、例の文字列を持つこのファイル自身も、同じ方法で見られる（`.vue`・`.js`・`.mjs` は行ごとに見る）。足すときは、その一覧を直し、理由を見る。
- `it.todo` は「後回し」の記録なので止めない（`standardScenes.ts` が、理由が「後回し」で始まる場面に使う）。
- `expect(値, '説明')` の第 2 引数は正しい使い方（`maxArgs: 2`）。

## lint では見えない限界（人が見る）

- 名前だけで通る補助関数（中身のない `assertNothing()`）・`expect(true).toBe(true)`・空の表の `it.each([])`・`try`／`catch` の中だけにある `expect`・`if (false)` の中の `expect`。
- `vitest/no-conditional-expect` は入れていない（今のテストに 27 件当たる。ほとんどが「表の引数（画面幅・並び）による分岐」で、確かめるものが分岐ごとに別にある）。見つけた値があるときだけ確かめる形（`if (見つけた) expect(…)` で、`else` がない）は、レビューで探す。
- **故意の回避は止めない**（2026-11-21 にユーザーが決定＝再レビューの必須 2 の B：うっかり書きそうな形を構造で塞ぎ、故意の回避は限界に書く。回避を 1 つずつ追うと、いたちごっこになる）。例：`Reflect.get(globalThis, 'setTimeout')`、`setImmediate`・`requestAnimationFrame`・`Atomics.wait`（時間の待ちに近いが、今の規則に入れていない）。レビューで見る。引用符つきのキー（`it('x', { 'skip': true }, fn)`）も止めない。
- 入れ物が何でも `.setTimeout` の参照を止めるので、画面のテストに Node の別物（`srv.setTimeout(5)` など）が要るときは、理由つきの disable コメントで許す。
- Go の「確かめが 1 つもないテスト」・`if 条件 { return }` で黙って通る形・`testing.Short()` による早期の終わりの検査は、まだない（今の該当は 0 件。後回し）。

## 規則が効いているかの確認

`frontend/src/testing/lint-rules.test.ts` が、ESLint を本物で動かし、**悪い例は止まる・良い例は止まらない（「ある」の対）**ことを確かめる（`.spec.ts`・`src/testing/` の対象の確認も含む）。規則を設定から消す・効かない書き方に変えると、ここが落ちる。**止める形を足すときは、この確認にも悪い例と良い例を足す。**

## Go のテスト

`backend/test_quality_test.go` が、`t.Skip`・`t.Skipf`・`t.SkipNow` の**参照**（呼ばずに別名へ取り出す形も）を、`backend/` の下の全部の `.go` で数え、**理由つきの一覧（`allowedSkips`）にあるものだけ**に止める（件数が一覧とちがっても、一覧にあるのに無くなっていても落ちる）。足すときは、「飛ばしたまま緑になっても困らない」理由を書く。

## 後回し（要件定義書の 6 節にも書いた）

- Go の `time.Sleep`（10 か所。多くは「遅れたサーバー」や「止める合図のあとも処理中」を作る用途で、時間まかせの待ちと言い切れない）の一覧化・合図への置きかえ。
- Go の「`t.` の確かめが 1 つもないテスト」の検査（画面側の `expect-expect` に当たるもの）。
- 画面の「確かめたふり」の通り道（上の「限界」）を機械で止める仕組み。
