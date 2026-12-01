// 第 3 段階 3-1「作ってみた」の画面のテストの道具（cooks-*.test.ts が使う）。
//
// ======================================================================================================
// 実装が守る名前の一覧（実装担当は、まずここを読む。テストは、ここにある名前だけで画面を探す）
// ======================================================================================================
// 出どころ：docs/screen-design-stage3.md の 2 節の 2・4・7・3 節・6 節の SC、docs/api-design-stage3.md の 3 節・4 節・8 節。
// 設計書に文言・名前がなく、既存の画面の流儀に合わせて**テストが決めたもの**には「（決め）」と付けた。
// 実装が別の名前にしたいときは、このファイルの CK（文言）と testid の 2 か所を直せば、全部のテストが追いつく。
//
// ■ どこに置くか
//   DetailView.vue（/recipes/:id）の本文（材料・手順・「🌱 アレンジして作る」の並び）の下に、「作ってみた」の箇所を置く。
//   部品に切り出してよい（CookSection.vue など。名前は問わない）。props は問わない（DetailView が recipe・viewer を渡す）。
//
// ■ 詳細の読み込み（DetailView の GET /api/recipes/:id）
//   ログイン中は札を付けて読む（call の auth: true。札がなければ Authorization を付けない＝今までどおり）。
//   札が切れていれば 401 → session が取り直して 1 回やり直す（既存の仕組み）。返事の最上段（recipe と並び）に
//   cookers（整数）・failReasons（作者本人だけ）・myLast（本人の直近の記録）が付く。形が外れた値（整数でない cookers など）は、
//   arrange の validArrange と同じく「なし」として扱い、画面を壊さない。
//
// ■ 要素の名前
//   見出し（h2）          「作ってみた」
//   data-testid="cook-count"   作った人の数の 1 行（決め）：「{n} 人が作りました」。cookers が整数のときだけ（0 のときも「0 人が作りました」）。
//                              記録が成功したら、その返事の cookers に合わせて書きかわる。
//   ボタン（<button>）    「😋 おいしかった」「😅 ちょっと失敗」 … 送っている間は両方 aria-disabled="true"（disabled にしない）。
//                              ログインしていなくても出す（押すと札切れと同じ道＝ログイン画面へ。戻り先は詳細）。
//   data-testid="cook-last"    「前回の一言」（決め）：myLast.result が fail で reasons が 1 つ以上あるときだけ、
//                              「前回は{理由の名前を「・」でつなぐ}が気になりました」の 1 行。静かに（role・バナーの class を付けない）。
//                              理由の名前は下の理由ボタンと同じ（味・水分・火加減・その他）。知らないコードは出さない。
//   data-testid="cook-note"    メモ（本人にだけ）：myLast.note があるときだけの <details>（閉じたまま）。<summary> は「自分のメモ」。
//                              本人でない・ログインしていないときは、メモの文字を DOM のどこにも置かない。
//   data-testid="cook-fail-reasons"（決め）  元の投稿者にだけ。見出し「届いたこと」と、failReasons の理由ごとの行。
//   data-testid="fail-reason-{code}"       行（code＝taste／moisture／heat／other）。理由の名前と人数を含む（実装の文：「水分が気になった人 2 人」。screen-design-stage3.md 2 節の 7）。
//                              人数が 0 の理由は行を出さない。人の名前・一言は出さない。failReasons がない（作者以外の返事）なら全体を出さない。
//
// ■ 😋 を押す（SC1・SC2）
//   確認の質問なしで POST /api/recipes/{id}/cooks 本文 { "result": "good" }（reasons・note・tip は付けない）。ヘッダー Idempotency-Key＝
//   randomId() が作る札。札は「押す操作ごとに 1 つ」。結果が分からない失敗のあとの押し直しは同じ札。成功したあとの次の押下は新しい札。
//   送っている間（この画面でも、別のレシピへ行って戻ってきた同じレシピでも）は 2 回目を送らない、または送っても同じ札。
//   data-testid="cook-result"  成功の画面（role="status"。記録の下にそのまま開く。別の画面へ飛ばさない）。data-result="good"|"fail"。
//     good のとき中身：「{作者の表示名}さんに届きました」／初めての成功（返事の firstTime が true）なら「{前の数} → {返事の cookers}」
//       を添える（前の数は、詳細を読んだときの cookers。2026-11-20 にユーザーが決定＝F4。読んだあとに数が動いた場面は cooks-pending.test.ts の SC24）／
//       2 回目以降（firstTime が false）は「→」を出さず「もう一度作ったことを記録しました」／
//       コツ欄：ラベル「うまくいったコツ」の入力欄（任意）・「公開されます」の一言・ボタン「コツを送る」／
//       リンク「🌱 次は変えてみる」（/recipes/new?parent={id}＝アレンジの画面）。
//       「⭐ 定番にする」は 3-3 の ②-1 から出る（成功の画面の中。名前・動きは mineScenes.ts の先頭のコメント）。「📸 写真を足す」は 3-1 では出さない（写真は 3-5）。
//     fail のとき中身：「記録しました」だけ（リベンジへの誘導・リンクを出さない。「次は変えてみる」も出さない）。
//   エラーの帯（role="alert"）：
//     結果が分からない失敗（通信切れ・時間切れ・5xx・2xx なのに読めない・JSON でも code もない 4xx）：「記録できたか分かりません。」で始める。
//       「記録できませんでした」とは言わない。ボタンは押せる。fail のときは「入力は残してあります。」を続ける。
//     確かな失敗（code のある 4xx）：「記録できませんでした。」で始める。fail のときは「入力は残してあります。」を続ける。
//     上限の 429（write_rate・storage_full など）：サーバーの detail をそのまま帯に出す（「分かりません」を付けない）。
//     fields に対応する欄がないもの（idempotencyKey・result など）：捨てず、帯にまとめる。
//     404（レシピが消えた・番号札の記録が消された。SC10・SC38）：「このレシピか、前の記録は削除されています」。入力は消さない。ボタンは押せるまま（押せば同じ一言がまた出る）。
//
// ■ 😅 を押す（SC4・SC5）
//   data-testid="cook-fail-form"（role="group"・aria-label「失敗の記録」）が開く。まだ送らない。
//     理由ボタン（<button aria-pressed>）：「味」「水分」「火加減」「その他」（コード taste・moisture・heat・other）。複数選べる・もう一度押すと外れる。
//     メモ：ラベル「自分だけのメモ」の textarea（任意）。近くに「自分だけに見えます」の一言。
//     ボタン「記録する」：押すと POST { result:"fail", reasons:[選んだコード], note:"メモ" }（理由なし・メモなしでも送れる。
//       メモが空白・見えない字だけなら note を付けない〔validate.ts の cleanText で整える〕）。送っている間は aria-disabled。
//   400 の fields.note・fields.reasons は、それぞれの欄の下に出す。メモは cleanText のあと、500 字まで（絵文字は 1 字。validate.ts の cpLen）、
//   使えない字（U+0000 など）は断る。画面が先に止める場合も、サーバーと同じ文言（fakeApi.ts の MSG.cookNoteLong・MSG.badChars）。
//   成功したら、フォームを閉じて cook-result（fail）を出し、メモ・理由の預かりを消す（本人だけのメモを、次の人に見せない）。
//
// ■ コツ（SC7）
//   「コツを送る」：PUT /api/cooks/{cookId}/tip 本文 { "body": "コツ" }（cookId は、いまの成功の画面の記録の番号）。
//   成功（2xx。返事の本文は使わない）：「コツを公開しました」。入力欄の文字は残す（もう一度送ると置きかえ）。送っている間は aria-disabled。
//   空・空白だけ：送らず、欄の下に「コツを入れてください」。200 字まで・使えない字は、欄の下に MSG.cookTipLong・MSG.badChars の文言（400 の fields.body も同じ欄の下）。
//   結果が分からない失敗：「コツを保存できたか分かりません。入力は残してあります。」＋ボタンは押せる（同じ本文を同じ記録へ送り直す）。
//   確かな失敗（code のある 4xx）：「コツを保存できませんでした。入力は残してあります。」。上限の 429 は detail。
//   404：欄の文字を残し、「削除」を含む一言（レシピか記録が消えている）。
//
// ■ 離れる・人が変わる（SC3）
//   返事が来たとき、まだこの画面（同じ詳細の画面）でなければ、成功の画面・数の書きかえをせず、いまの画面に一言だけ出す（flash.show）：
//     成功      「「{題}」の記録を保存しました」
//     分からない 「「{題}」の記録は保存できたか確かめられませんでした」
//     確かな失敗 「「{題}」の記録は保存できませんでした」（429 のときは、続けて detail）
//   人が変わっていたとき（返事の前にログアウト→別の人でログイン）も、預かり（sessionStorage）に触らず、一言だけ。
//
// ■ 預かり（SC7・C1・C5。置き場の名前は問わない。ログインが通ったとき、受付の settleLogin〔createCookShare が session の onLogin で呼ぶ〕が別の人のものを捨てる）
//   ログインの期限切れ（札を取り直せない）で goLogin するとき、書きかけ（メモ・選んだ理由／コツ・その記録の番号）を預ける。
//   同じ人がログインして詳細へ戻ったら、フォーム（失敗の記録）・成功の画面のコツ欄を開き直して入力を戻す。**自動では送らない**。
//   別の人がログインしたら戻さず捨て、一言「前に書いていた内容は別のアカウントのものなので、戻しませんでした」（draft.ts の DRAFT_MISMATCH）。
//   預かりに入れたメモ・コツは、別の人に捨てたあと sessionStorage・localStorage のどこにも残らない。
//
// ■ 実装の PR でユーザーが決めた分かれ道（F2〜F6・送る前に離れたときの B・レビューのあとの Q1〜Q3。決まりの本体は docs/screen-design-stage3.md の 3 節
//   「作ってみたの預かりと送り直し」、場面は 6 節の SC21〜SC81、テストは cooks-pending.test.ts〔SC21〜SC26〕・cooks-unsent.test.ts〔SC27〜SC30〕・
//   cooks-review.test.ts〔SC31〜SC38〕・cooks-review2.test.ts〔SC39〜SC43〕・cooks-review3.test.ts〔SC44〜SC46〕・cooks-pagehide.test.ts〔SC47〜SC51〕・cooks-review4.test.ts〔SC52〜SC57〕・cooks-review5.test.ts〔SC58〜SC62〕・cooks-review6.test.ts〔SC63〜SC71〕・cooks-review7.test.ts〔SC72〜SC74〕・cooks-review8.test.ts〔SC75〜SC79〕・cooks-visibility.test.ts〔SC80・SC81〕。全組み合わせは cooks-matrix.test.ts。預かりを書く所は src/cookPlan.ts の 1 か所）で足した名前：COOK_REPLAYED（Q1）・DETAIL_MINE_UNSURE・tipMovedAside も src/cookText.ts。
//   一言の文言は src/cookText.ts の COOK_DIFFERENT（F2）・COOK_PENDING_EXPIRED（F3 の期限切れ）、戻したときは draft.ts の PENDING_RESTORED。
// ======================================================================================================
import { expect } from 'vitest'
import { squash, type Ctx } from './harness'
import { createFakeApi, type FakeApi, type FakeRecipe, type FakeUser } from './fakeApi'

export const CK = {
  SECTION: '作ってみた',
  GOOD: '😋 おいしかった',
  FAIL: '😅 ちょっと失敗',
  REASONS: { taste: '味', moisture: '水分', heat: '火加減', other: 'その他' } as Record<string, string>,
  MEMO_LABEL: '自分だけのメモ',
  MEMO_PRIVATE: '自分だけに見えます',
  RECORD: '記録する',
  TIP_LABEL: 'うまくいったコツ',
  TIP_PUBLIC: '公開されます',
  TIP_SEND: 'コツを送る',
  NEXT: '🌱 次は変えてみる',
  RECORDED: '記録しました',
  AGAIN: 'もう一度作ったことを記録しました',
  UNSURE: '記録できたか分かりません',
  CERTAIN: '記録できませんでした',
  KEPT: '入力は残してあります',
  // レシピが消えた・番号札の記録が消された（どちらか画面には分からない）。レビュー指摘 7 で「このレシピは削除されました」から直した
  GONE: 'このレシピか、前の記録は削除されています',
  TIP_OK: 'コツを公開しました',
  TIP_FAIL: 'コツを保存できませんでした',
  TIP_UNSURE: 'コツを保存できたか分かりません',
  TIP_EMPTY: 'コツを入れてください',
  MISMATCH: '前に書いていた内容は別のアカウントのものなので、戻しませんでした',
  leftOk: (title: string) => `「${title}」の記録を保存しました`,
  leftUnsure: (title: string) => `「${title}」の記録は保存できたか確かめられませんでした`,
  leftFail: (title: string) => `「${title}」の記録は保存できませんでした`,
  reached: (name: string) => `${name}さんに届きました`,
  count: (n: number) => `${n} 人が作りました`,
}

export const byTestId = (ctx: Ctx, id: string) => ctx.container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
export const panel = (ctx: Ctx) => byTestId(ctx, 'cook-result')
export const panelText = (ctx: Ctx) => squash(panel(ctx)?.textContent ?? '')
export const failForm = (ctx: Ctx) => byTestId(ctx, 'cook-fail-form')
export const countText = (ctx: Ctx) => squash(byTestId(ctx, 'cook-count')?.textContent ?? '')
/** 画面のどこかに（閉じた details の中も含めて）この文字があるか。メモが他人に見えていないかを調べるときに使う */
export const domHas = (ctx: Ctx, text: string) => squash(ctx.container.textContent ?? '').includes(squash(text))
/** role="alert" の帯の文字をつないだもの */
export const alertText = (ctx: Ctx) =>
  squash(Array.from(ctx.container.querySelectorAll('[role="alert"]')).map((e) => e.textContent ?? '').join(' '))
export const isOn = (el: Element | null) => el?.getAttribute('aria-pressed') === 'true'

/** 作者 O（みどり）・利用者 me・別の人 other。レシピ R1（肉じゃが）・R2（卵焼き） */
export function world() {
  const api = createFakeApi()
  const owner = api.seedUser() // みどり
  const me = api.seedUser()
  const other = api.seedUser()
  const r1 = api.seedRecipe({ author: owner, title: '肉じゃが' })
  const r2 = api.seedRecipe({ author: owner, title: '卵焼き' })
  return { api, owner, me, other, r1, r2 }
}
export const urlOf = (r: FakeRecipe) => `/recipes/${r.id}`
/** そのレシピに、別の人が n 人ぶん成功を記録した状態を作る */
export function seedCookers(api: FakeApi, recipe: FakeRecipe, n: number): FakeUser[] {
  const users: FakeUser[] = []
  for (let i = 0; i < n; i++) {
    const u = api.seedUser()
    api.seedCook({ user: u, recipe, result: 'good' })
    users.push(u)
  }
  return users
}

/** ログアウトして、別の人（または同じ人）でログインし、同じ詳細へ戻る */
export async function switchUser(ctx: Ctx, to: FakeUser, backTo: string) {
  await ctx.openMenu()
  await ctx.press('ログアウト')
  await ctx.router.push(`/login?redirect=${encodeURIComponent(backTo)}`)
  await ctx.logIn(to)
  expect(ctx.pathname()).toBe(backTo)
}

/** 結果が分からない失敗の作り方（SC2。偽のサーバーの道具の名前つき）。saved＝サーバーには記録が残るか */
export type Match = (r: import('./fakeApi').FakeRequest) => boolean
export const UNCERTAIN_KINDS: { name: string; saved: boolean; arm: (api: FakeApi, m: Match) => unknown }[] = [
  { name: '通信切れ（届いていない）', saved: false, arm: (api, m) => api.networkDown(m) },
  { name: '返事だけ消えた（サーバーには保存済み）', saved: true, arm: (api, m) => api.lostReply(m) },
  { name: '500', saved: false, arm: (api, m) => api.replyError(m, 500, 'internal', '調子が悪いようです') },
  { name: '2xx なのに読めない返事（HTML）', saved: false, arm: (api, m) => api.replyHtml(m, 200) },
  { name: 'JSON でも code もない 4xx（HTML の 403）', saved: false, arm: (api, m) => api.replyHtml(m, 403) },
  { name: 'code のない JSON の 4xx（detail だけ）', saved: false, arm: (api, m) => api.replyRaw(m, 404, '{"detail":"x"}') },
]
