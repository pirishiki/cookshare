// 第 3 段階 3-3 の ②-1（画面）：「📌 作りたい」「⭐ 定番にする」の付ける・外すのテストの道具（mine-*.test.ts が使う）。
//
// ======================================================================================================
// 実装が守る名前の一覧（実装担当は、まずここを読む。テストは、ここにある名前だけで画面を探す）
// ======================================================================================================
// 出どころ：docs/screen-design-stage3.md の 1 節・2 節の 1・2.2 節（付ける・外す）・3 節の 2（成功の画面）・6 節の SC94〜SC97、
//          docs/api-design-stage3.md の 5 節「定番・作りたいの決まり」・8 節の `collection_limit`。
// 設計書に名前がなく、cooksScenes.ts・tipsScenes.ts の流儀に合わせて**テストが決めたもの**には「（決め）」と付けた。
// 実装が別の名前にしたいときは、このファイルのボタンの探し方（mineButtons・stapleBtn）と src/mineText.ts の 2 か所を直せば、全部のテストが追いつく。
//
// ■ 文言（src/mineText.ts。実装担当が最初に作る。cookText.ts・tipText.ts と同じ作りの純粋な関数・定数。名前・型・値は src/mineText.test.ts が決める）
//   export type MineKind = 'want' | 'staple'                       … 作りたい＝want・定番＝staple（偽のサーバー fakeApi.ts の MineKind と同じ形）
//   export const MINE_WANT = '📌 作りたい'                           … ボタンの名前（設計書 2 節の 1・2.2 節）
//   export const MINE_STAPLE = '⭐ 定番にする'                        … ボタンの名前（設計書 2.2 節）
//   export function mineButtonName(kind: MineKind): string          … 種類からボタンの名前を引く（want→MINE_WANT・staple→MINE_STAPLE）
//   export const MINE_RECIPE_GONE = 'このレシピは削除されました'        … 404（付ける・外す・戻す）の一言
//   export function mineUnsure(kind: MineKind, putting: boolean): string
//                                                                   … 結果が分からないときの一言 4 つ（設計書 2.2 節の表の上の 4 行。putting＝付ける側か）
//   export function mineLeftMessage(reason: 'unsure' | 'gone', kind: MineKind, title: string): string
//                                                                   … 送っている間に別のレシピへ移ったあと、移った先に出す一言（表の「離れた先」。
//                                                                     'gone' は kind によらず同じ文。429 は文言を持たず、サーバーの detail をそのまま出す）
//   後続の `/me` 画面（別の担当）の文言（「外しました」「戻す」など）は、同じファイルに MINE_ で始めて足す。ここでは付ける・外す側の分だけを決める。
//   出す場所は、この関数・定数が返す文だけを使い、文言を画面の中に書かない。
//
// ■ ボタンの探し方（名前と role。data-testid は使わない）
//   「📌 作りたい」  <button type="button">。名前＝MINE_WANT（textContent の空白を無視して一致。絵文字は aria-hidden の span でもよい）。
//                    詳細の「上の段」＝本文（見出し「材料」）より上に置く。ページ全体に**ちょうど 1 つ**。作ってみたの欄（見出し「作ってみた」の区画）の中には置かない。
//                    状態は aria-pressed="true"／"false"（**属性はいつも置く**。押していないとき "false"。名前は付いていても変えない）。
//                    送っている間は aria-disabled="true"（disabled にしない。押しても何もしない）。ログインなしでも出す。
//   「⭐ 定番にする」 <button type="button">。名前＝MINE_STAPLE。**成功（good）の画面（data-testid="cook-result"、data-result="good"）の中にだけ**ちょうど 1 つ。
//                    失敗（fail）の画面・記録する前・😅 のフォームには出さない。aria-pressed・aria-disabled は「📌 作りたい」と同じ。
//   最初の状態：詳細の返事（GET /api/recipes/{id}）の最上段の myWant・myStaple が**ちょうど true**のときだけ「押している」。
//                false・null・文字・数・配列・キーなしは「押していない」。詳細を読んだ人がいまもログインしている人のときだけ使う（isCookViewer と同じ守り）。
//   部品の切り出しは問わない（DetailView の上の段・CookSection の成功の画面に置く。共通の部品 MineToggle.vue などにしてよい）。
// ■ 押したときの動き（SC94〜SC97。決まりの本体は設計書 2.2 節）
//   押した瞬間に aria-pressed が切りかわり、送っている間は aria-disabled="true"。2 回押しは 1 回目だけ送る（PUT／DELETE /api/recipes/{id}/want・/staple。本文なし・番号札なし）。
//   204 で確定。失敗は role="alert" の帯（ページのどこに置いてもよい。テストは role="alert" の文字を集めて見る）：
//     結果が分からない（通信切れ・時間切れ・読めない返事・code なしの 4xx）→ 押す前の状態に戻し、帯に mineUnsure(kind, putting)。押し直せる。
//     429 collection_limit → 押す前の状態に戻し、帯に detail をそのまま（「分かりません」を付けない）。
//     404 → aria-pressed を "false"（付いていない）にし、帯に MINE_RECIPE_GONE。
//     401 → 札を取り直して 1 回だけやり直す。取り直せなければログイン画面（/login?redirect=/recipes/{id}）へ。ログイン後に自動では付けない。
//   送っている間に別のレシピへ移った（離れた）：成功（204）は一言なし。結果が分からない・429・404 だけ、移った先に一言（flash。role="alert" でなくてもよい）：
//     分からない＝mineLeftMessage('unsure', kind, 題)・404＝mineLeftMessage('gone', kind, 題)・429＝detail をそのまま。
//   送っている間に人が変わった（ログアウト・別の人のログイン）：いまの画面に何も混ぜず、一言も出さず、新しい人の札で送り直さない（要求は 1 回だけ）。
//   人が変わった直後（新しい人の詳細の返事が届くまで）、前の人の押した状態・⭐ を画面に出さない。
// ■ 設計書にない・曖昧で、テストが決めたもの（報告の「設計の分かれ道」に一覧）：
//   上の段の位置の確かめ方（材料の見出しより前）・離れた画面での 401（取り直せない）の扱い（移動しない・要求 1 回・サーバーは変わらない、だけを確かめる）・
//   404 のあとにボタンが押せるか（確かめない）・帯の置き場所（確かめない）・ログインなしで押したとき要求を送るか（確かめない）・addedAt の形（UTC の ISO。偽のサーバー）。
// ======================================================================================================
import { expect } from 'vitest'
import { mountAt, settle, click, controls, isHidden, visibleText, squash, localDate, type Ctx, type MountOptions } from './harness'
import {
  createFakeApi, isDetailGet, json, MINE_LIMIT_DETAIL, MINE_KINDS, isMineChange, isMineGet, type FakeApi, type FakeRecipe, type FakeRequest, type FakeUser, type MineKind,
} from './fakeApi'
import { alertText, byTestId, urlOf, CK, switchUser } from './cooksScenes'
import { COOKSHARE, type CookShare } from '../context'
import {
  MINE_RECIPE_GONE, mineButtonName, mineUnsure, mineLeftMessage, MINE_REMOVE, MINE_RESTORE, MINE_MORE, MINE_MORE_FAIL, MINE_RELOAD, MINE_RETRY, MINE_RESTORE_UNSURE,
  MINE_HEADER_LINK, mineTabName, mineAddedOn, tabOfKind, kindOfTab, type MineTab,
} from '../mineText'

export { alertText, byTestId, urlOf, switchUser, MINE_KINDS, isMineChange }
export type { MineKind }

/** 作者 owner（みどり）・見る人 me・別の人 other。レシピ R1（肉じゃが）・R2（卵焼き） */
export function mineWorld() {
  const api = createFakeApi()
  const owner = api.seedUser()
  const me = api.seedUser()
  const other = api.seedUser()
  const r1 = api.seedRecipe({ author: owner, title: '肉じゃが' })
  const r2 = api.seedRecipe({ author: owner, title: '卵焼き' })
  return { api, owner, me, other, r1, r2 }
}
export type MineWorld = ReturnType<typeof mineWorld>
export const TITLE_R1 = '肉じゃが'
export const TITLE_R2 = '卵焼き'

/** 詳細の返事に入れる myWant・myStaple のキー */
export const myKey = (kind: MineKind) => (kind === 'want' ? 'myWant' : 'myStaple')
export const kindName = (kind: MineKind) => (kind === 'want' ? '作りたい' : '定番')

// ---------------------------------------------------------------- ボタンの探し方
/** ページにある、その名前のボタン（見えているものだけ）。<button> でないもの（リンクなど）は数えない */
export const mineButtons = (ctx: Ctx, kind: MineKind): HTMLElement[] => controls(ctx.container, mineButtonName(kind)).filter((e) => e.tagName === 'BUTTON')
/** ちょうど 1 つあればそれ・なければ null。2 つ以上は、実装の誤りとして例外 */
export function mineBtn(ctx: Ctx, kind: MineKind): HTMLElement | null {
  const found = mineButtons(ctx, kind)
  if (found.length > 1) throw new Error(`「${mineButtonName(kind)}」のボタンが ${found.length} 個ある（ちょうど 1 つのはず）`)
  return found[0] ?? null
}
export function needMineBtn(ctx: Ctx, kind: MineKind): HTMLElement {
  const el = mineBtn(ctx, kind)
  if (!el) throw new Error(`「${mineButtonName(kind)}」のボタンが出ていない。画面の文字：${ctx.text().replace(/\s+/g, ' ').slice(0, 200)}`)
  return el
}
/** aria-pressed の状態。"true"／"false" のどちらでもなければ（属性がない・ほかの値）例外（切りかえボタンになっていない） */
export function pressedState(el: HTMLElement): boolean {
  const v = el.getAttribute('aria-pressed')
  if (v !== 'true' && v !== 'false') throw new Error(`aria-pressed が "true"／"false" でない：${String(v)}（押していないときも "false" を置く）`)
  return v === 'true'
}
export const isMinePressed = (ctx: Ctx, kind: MineKind) => pressedState(needMineBtn(ctx, kind))
/** 成功の画面（data-testid="cook-result"） */
export const cookResult = (ctx: Ctx) => byTestId(ctx, 'cook-result')

/**
 * 「⭐ 定番にする」が、成功（good）の画面の中の、ちょうど 1 つであること（実装を縛る一覧の「⭐」の決め）。
 * ページのどこにもなければ null。成功の画面の外にあれば例外
 */
export function stapleBtn(ctx: Ctx): HTMLElement | null {
  const el = mineBtn(ctx, 'staple')
  if (!el) return null
  const panel = cookResult(ctx)
  if (!panel || !panel.contains(el)) throw new Error('「⭐ 定番にする」が成功の画面（data-testid="cook-result"）の外にある')
  if (panel.getAttribute('data-result') !== 'good') throw new Error('「⭐ 定番にする」が成功（good）でない画面に出ている')
  return el
}

// ---------------------------------------------------------------- 開く・成功の画面にする
/** 詳細の返事（最上段）の myWant・myStaple を、返事を返すときに差しかえる（値が undefined のキーは取りのぞく＝キーなし）。最初の 1 回の GET だけ */
export function armDetailRaw(api: FakeApi, recipe: FakeRecipe, patch: Partial<Record<'myWant' | 'myStaple', unknown>>) {
  return api.intercept(
    isDetailGet(recipe.id),
    async (_req, next) => {
      const body = await (await next()).clone().json()
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) delete body[k]
        else body[k] = v
      }
      return json(200, body)
    },
    { times: 1 },
  )
}
/** 😋 を押して、成功（good）の画面にする（「⭐ 定番にする」はここに出る） */
export async function goodScreen(ctx: Ctx) {
  click(ctx.get(CK.GOOD))
  await settle(8)
  expect(cookResult(ctx)?.getAttribute('data-result'), '前提：成功（good）の画面が開いている').toBe('good')
}

/** 最初の状態：off＝押していない（サーバーも付いていない）・on＝押している（サーバーも付いている）・bad＝形が外れた値・nokey＝キーなし（サーバーは付いていない） */
export type Init = 'off' | 'on' | 'bad' | 'nokey'
/** 形が外れた値：null・文字・数・配列（設計書 2.2 節の表の最初の状態）。null 以外は、ゆるい真偽（truthy）で読むと「押している」になるもの */
export const BAD_VALUES: readonly unknown[] = [null, 'true', 1, [true]]

export type OpenOpts = {
  kind: MineKind
  init: Init
  /** init が bad のときの値 */
  bad?: unknown
  /** もう一方の種類も、見ている人は付けている状態にする（巻き込まれないことの確認。既定は付ける） */
  otherOn?: boolean
  /** 作者（別の人に変わる先）にも、その種類が付いている状態にする（前の人の返事が新しい人の状態を書きかえないことの確認） */
  ownerHas?: boolean
}
/** 見ている人 me でログインして R1 の詳細を開く。定番のときは 😋 を押して成功の画面にする */
export async function openMine(o: OpenOpts) {
  const w = mineWorld()
  const other: MineKind = o.kind === 'want' ? 'staple' : 'want'
  if (o.init === 'on') w.api.seedMine(o.kind, w.me, w.r1)
  if (o.otherOn ?? true) w.api.seedMine(other, w.me, w.r1)
  if (o.ownerHas) w.api.seedMine(o.kind, w.owner, w.r1)
  if (o.init === 'bad') armDetailRaw(w.api, w.r1, { [myKey(o.kind)]: o.bad })
  if (o.init === 'nokey') armDetailRaw(w.api, w.r1, { [myKey(o.kind)]: undefined })
  const ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me })
  if (o.kind === 'staple') await goodScreen(ctx)
  return { ...w, ctx, kind: o.kind }
}
export type OpenedMine = Awaited<ReturnType<typeof openMine>>

// ---------------------------------------------------------------- 見るもの
/** 画面のどこかに（一言として）出ている、付ける・外すの一言（全部の種類・向き。題は R1・R2 の両方）と、上限の detail */
export function mineMessages(): string[] {
  const out: string[] = [MINE_RECIPE_GONE, MINE_LIMIT_DETAIL.want, MINE_LIMIT_DETAIL.staple]
  for (const kind of MINE_KINDS) {
    out.push(mineUnsure(kind, true), mineUnsure(kind, false))
    for (const t of [TITLE_R1, TITLE_R2]) out.push(mineLeftMessage('unsure', kind, t), mineLeftMessage('gone', kind, t))
  }
  return [...new Set(out)]
}
/** 画面に出ている付ける・外すの一言の一覧（空＝何も出ていない） */
export const shownMineMessages = (ctx: Ctx): string[] => mineMessages().filter((m) => ctx.has(m))
/** 付ける・外す・どちらでもない要求も含む、サーバーへ送った付け外しの要求の数（kind を渡すとその種類だけ） */
export const mineRequests = (api: FakeApi, kind?: MineKind) => api.mineCalls(kind).length
/** 結果が分からない失敗でないとき（429 など）に、帯に出してはいけない言葉 */
export const UNSURE_WORD = '分かりません'

// ======================================================================================================
// 実装が守る名前の一覧（`/me` 側：マイ記録の「自分の定番」「作りたい」。第 3 段階 3-3 の ②-1。SC98〜SC105）
// ======================================================================================================
// 出どころ：docs/screen-design-stage3.md の 2.2 節「マイ記録の『自分の定番』『作りたい』（`/me`）」・4 節・6 節の SC98〜SC105・2.1 節「読み進め」
//          「人が変わったとき」「読み直しの返事と、なるほど・消すの成功の順番」、docs/api-design-stage3.md の 5 節（`GET /api/me/staples`・`/wants`・
//          `before=<秒>-<番号>`・`addedAt`）・8 節。（決め）＝設計書に名前・置き場がなく、テストが決めたもの（報告の「設計の分かれ道」に一覧）。
// 実装が別の名前にしたいときは、このファイルの探し方（testid・role）と src/mineText.ts の 2 か所を直せば、全部のテストが追いつく。
//
// ■ 文言（src/mineText.ts に足す。名前・型・値は src/mineText.test.ts が決める。出す場所は、この関数・定数が返す文だけを使い、画面の中に文言を書かない）
//   export type MineTab = 'staples' | 'wants'                      … URL の ?tab= の値（定番＝staples・作りたい＝wants）
//   export const MINE_TABS: readonly MineTab[]                      … タブの並び：['staples', 'wants']（左から）
//   export const MINE_DEFAULT_TAB: MineTab                          … 'staples'（②-2 で 4 タブにするとき「リベンジ待ち」に替える）
//   export function mineTabOf(raw: unknown): MineTab                … ?tab= の値を読む純粋な関数。ちょうど 'staples'・'wants' だけ通し、空・配列・大文字・知らない値・文字でないものは既定
//   export function tabOfKind(kind: MineKind): MineTab              … want→wants・staple→staples
//   export function kindOfTab(tab: MineTab): MineKind               … 上の逆
//   export function mineTabName(tab: MineTab): string               … タブの名前：staples→「自分の定番」・wants→「作りたい」
//   export function mineEmpty(tab: MineTab): string                 … 0 件：「まだ定番はありません」「まだ作りたいレシピはありません」
//   export function mineLoadFail(tab: MineTab): string              … 読めない：「定番を読み込めませんでした」「作りたいを読み込めませんでした」
//   export const MINE_RETRY = 'もう一度読む'                          … 読めないとき・続きの失敗のときのボタンの名前
//   export const MINE_MORE = 'もっと見る'                            … 続きを読むボタンの名前
//   export const MINE_MORE_FAIL = 'つづきを読み込めませんでした'        … 続きの失敗の一言（すでに出した行は残す）
//   export const MINE_RELOAD = '先頭から読み直す'                     … 一覧の下に、読めているときはいつでも置くボタンの名前
//   export const MINE_REMOVE = '外す'                                … 行のボタンの名前
//   export const MINE_RESTORE = '戻す'                               … 外したあとの一言の中のボタンの名前
//   export function mineAddedOn(date: string): string               … `${date} に入れました`（date は YYYY-MM-DD。間の空白は 1 つ）
//   export function mineRemoved(kind: MineKind, title: string): string … 「{題}」を作りたいから外しました／「{題}」を定番から外しました（外側の「」ごと文の一部）
//   export const MINE_RESTORE_UNSURE = '戻せたか分かりません（もう一度押せます）'  … 戻すの結果が分からないとき（一言の中に出す）
//   export const MINE_HEADER_LINK = 'マイ記録'                        … ヘッダーのリンクの名前
//   export const MINE_NOTE_MS = 8000                                 … 外したあとの一言を出す長さ（設計書の「8 秒」。テストは数字 8000 を直接使う）
//   404（外す・戻す）の一言は、付ける・外す側と同じ MINE_RECIPE_GONE。429 は文言を持たず、サーバーの detail をそのまま。外すの結果が分からない一言は mineUnsure(kind, false)。
//
// ■ ルート・タブ（SC98）
//   `/me`（createCookShare.ts に足す。meta.requiresAuth。部品の名前は問わない）。ログインなしは /login?redirect=<同じ fullPath>（/me?tab=wants など）。
//   `?tab=` は mineTabOf で読む（なし・空・配列・大文字・知らない値は「自分の定番」）。タブは <div role="tablist"> の中の <button role="tab"> が 2 つ（左から「自分の定番」「作りたい」）。
//   各タブは aria-selected="true"／"false"（**属性はいつも置く**。ちょうど 1 つが "true"）。中身は role="tabpanel"：**見えているタブパネルはちょうど 1 つ**
//   （見えない＝hidden 属性・display:none。v-if でも v-show でもよい）。タブを押すと router.replace で `?tab=` を置きかえる（（決め）選んだタブが既定でも `?tab=staples` を置く）。
//   **開いたとき読むのは、見えているタブの一覧だけ**（（決め）もう一方のタブは、そのタブを初めて見せたときに読む）。タブごとに一覧の状態（行・続き・失敗・一言）を別に持ち、
//   タブを替えても捨てない（ほかのタブの返事が、見えているタブに混ざらない／見えていないタブへ届いた返事は、そのタブの状態にだけ入る）。状態は部品の中に持つ（画面を離れたら捨てる。人が変わったら前の人のものを出さない）。
// ■ 一覧の読み込み（SC99・SC100）
//   GET /api/me/staples・/api/me/wants（札を付ける。401 は session が 1 回だけ取り直す）。続きは nextBefore をそのまま `?before=` に付ける。
//   最初の読み込み・失敗：パネルの中に mineLoadFail(tab) と、名前が MINE_RETRY のボタンがちょうど 1 つ（0 件の一言は出さない）。0 件：mineEmpty(tab)。
//   行は <li>（など）data-testid="mine-row-{staples|wants}-{レシピ番号}"（（決め）タブ名はタブの値）。サーバーの並びのまま・同じ番号は 1 つ。1 行の中身：
//     data-testid="mine-title-{tab}-{番号}"  題（共通の部品 UserText＝white-space: pre-wrap・overflow-wrap: anywhere）。<a href="/recipes/{番号}"> の中にある
//     data-testid="mine-author-{tab}-{番号}" 作者の表示名（UserText）
//     日付：mineAddedOn(YYYY-MM-DD) の文字（addedAt を、harness の localDate と同じ端末の日付にする（決め）。時刻・「前」の言い方は出さない）
//     <button type="button"> 名前 MINE_REMOVE。送っている間は aria-disabled="true"（disabled にしない）。
//   続き：<button> 名前 MINE_MORE（nextBefore が null なら出さない）。続きを読んでいる間・先頭から読み直している間は aria-disabled="true"。続きの失敗：すでに出した行を残し、
//     パネルの中に MINE_MORE_FAIL と名前 MINE_RETRY のボタンがちょうど 1 つ（押すと同じ目印で読み直す）。
//   一覧の下：<button> 名前 MINE_RELOAD（読めているときはいつでも。0 件でも。読んでいる間は aria-disabled="true"。押すと先頭から読み直し、読み進めた分は閉じる）。
//   遅れた返事の確かめは src/tipsLoadGuard.ts（takeLoadTicket・judgeReply）だけ。札切れ（取り直しもだめな 401）は、読み方によらずログイン画面へ（戻る先はその時の fullPath）で、読み直しを繰り返さない。
//   離れたあとの返事は、離れた先の画面に何も混ぜず、ログイン画面へも動かさない。
// ■ 外す・戻す（SC101〜SC103）
//   「外す」＝DELETE /api/recipes/{番号}/staple|want（本文・番号札なし）。204 まで行は残す（送っている間は押せない・2 回押しは 1 回だけ送る）。204 で行を外し、一言を出す。
//   一言：data-testid="mine-note-{tab}-{番号}"（レシピごとに 1 つ。そのタブのパネルの中。外した行が続けば並んで出る）。中身は
//     外した直後：mineRemoved(kind, 題) の文と、<button type="button"> 名前 MINE_RESTORE。**8 秒たつと一言ごと消える**（7.9 秒は残る・8 秒で消える。レシピごとに別の時計）。
//     戻すが分からない：MINE_RESTORE_UNSURE を含み、MINE_RESTORE のボタンは残る（8 秒を数え直す）。戻す 429：サーバーの detail を含む（（決め）ボタンの有無・消える時期は確かめない）。
//     404（外す・戻す）：MINE_RECIPE_GONE を含み、MINE_RESTORE のボタンはない（戻すの 404 では、外しました の文を置きかえる）。
//   **戻す要求を送っている間（時間切れまで最長 30 秒）は、8 秒がたっても一言を消さない（時計を止める）。結果が届いたら、204 は消し、分からない・429・404 は 8 秒を数え直す。
//   429・404 の一言も、数え直した 8 秒で消える**（設計書 2.2 節「戻す」。2026-11-25 にユーザーが A で決定。mine-remove.test.ts の「戻すを送っている間は…」）。
//   外すの 404 も「成功が確定した」に数える（外す・戻すの 204 と同じに、古い一覧の返事を捨てて先頭から読み直し直す。設計書 2.2 節「外すの失敗」。同上の決定）。
//   外すの結果が分からない：行は残り、**行の中**に mineUnsure(kind, false)。404：行を外し、一言（mine-note-…）に MINE_RECIPE_GONE（戻すは出さない）。
//   「戻す」＝PUT /api/recipes/{番号}/staple|want。204 で一言を消し、**一覧を先頭から読み直す**（GET・目印なし）。送っている間は aria-disabled="true"（2 回押しは 1 回だけ送る）。
//   401：取り直して 1 回だけやり直す。だめならログイン画面へ（戻る先は fullPath。ログイン後に自動では外さない・戻さない）。
//   離れた（別の画面へ移った）：成功（204）は一言なし。結果が分からない・404・429 のときだけ、**移った先に一言を出す**（flash。role は問わない）：付ける・外す（詳細）と同じ関数
//     mineLeftMessage('unsure'｜'gone', kind, 題)（分からない＝'unsure'・404＝'gone'）・429 は detail をそのまま（設計書 2.2 節「人が変わった・離れた」。2026-11-25 にユーザーが A で決定）。
//     題は、外した行・戻す一言のレシピの題。行・一言の部品（mine-…）は離れた先に出さない。札を取り直せない 401 は、離れたあとはログイン画面へ動かさず、一言も出さない。
//   人が変わった：新しい人の画面に何も混ぜない。成功も失敗も、行・一言（戻す・失敗）・離れた先の言い方も出さず、新しい人の札で送り直さない（要求は 1 回だけ）。
//   タブを替えた：返事の結果は、元のタブの行・一言に入る（いま見えているタブに混ぜない）。
// ■ ヘッダー（SC104）：ログイン中だけ「マイ記録」（<a href="/me">。名前 MINE_HEADER_LINK）。パソコン幅は上の帯（<nav> の中）・スマホ幅はメニュー（☰）を開いた中。
//   ログインなし・取り直しが終わるまでは、どちらの幅でも出さない。押すと /me（既定のタブ）。
// ■ 印（フォーカス）（チェックリスト C3。（決め）設計書 2.2 節は行き先を決めていない）：「外す」「戻す」「もう一度読む」「もっと見る」を押して、そのボタンが消えたら、印をページの先頭（body）へ
//   落とさず、**タブのパネルの中のどこか**へ移す（行き先は問わない。src/focus.ts の takeFocusTicket・focusAfter を使う。パネルを tabindex="-1" にして、そこへ移すのでもよい）。
//   送っている間（aria-disabled。disabled にしない）は、印は押したボタンにそのまま残る。テストは mine-remove.test.ts の「C3 印の行き先」。
// ■ 設計書にない・曖昧で、テストが決めたもの：上の（決め）の印のもの、一言の置き場所（mine-note-…）と 404 の一言の置き場、一覧の返事を読む前の取りちがえの出し方、
//   札切れの行き先（読み方によらずログイン画面）。
// ======================================================================================================

export { type MineTab, tabOfKind, kindOfTab }
/** 外したあとの一言を出す長さ（設計書 2.2 節の「8 秒」。mineText.test.ts が設計書の文字と突き合わせる） */
export const NOTE_MS = 8000
export const ME_TABS: readonly MineTab[] = ['staples', 'wants']
export const mePath = (tab?: string) => (tab === undefined ? '/me' : `/me?tab=${tab}`)

// ---------------------------------------------------------------- 画面の要素の探し方
/** testid で探す。見えている要素だけ（隠れたタブの中・hidden の中は null） */
export function seen(ctx: Ctx, id: string): HTMLElement | null {
  const el = byTestId(ctx, id)
  return el && !isHidden(el) ? el : null
}
/** タブの帯（role="tablist"）。ちょうど 1 つ */
export function tabList(ctx: Ctx): HTMLElement {
  const found = Array.from(ctx.container.querySelectorAll<HTMLElement>('[role="tablist"]'))
  if (found.length !== 1) throw new Error(`role="tablist" が ${found.length} 個ある（ちょうど 1 つのはず）。画面の文字：${squash(ctx.text()).slice(0, 200)}`)
  return found[0]
}
/** タブ（role="tab"）。見えているもの、左から */
export const tabButtons = (ctx: Ctx): HTMLElement[] => Array.from(tabList(ctx).querySelectorAll<HTMLElement>('[role="tab"]')).filter((e) => !isHidden(e))
export function tabBtn(ctx: Ctx, tab: MineTab): HTMLElement {
  const found = tabButtons(ctx).filter((e) => squash(e.textContent ?? '') === squash(mineTabName(tab)))
  if (found.length !== 1) throw new Error(`タブ「${mineTabName(tab)}」が ${found.length} 個ある（ちょうど 1 つのはず）`)
  return found[0]
}
/** aria-selected="true" のタブ（"true"／"false" でなければ例外） */
export function selectedTabs(ctx: Ctx): MineTab[] {
  return ME_TABS.filter((t) => {
    const v = tabBtn(ctx, t).getAttribute('aria-selected')
    if (v !== 'true' && v !== 'false') throw new Error(`aria-selected が "true"／"false" でない：${String(v)}（選んでいないタブにも "false" を置く）`)
    return v === 'true'
  })
}
/** 見えているタブパネル（role="tabpanel"）。ちょうど 1 つでなければ例外 */
export function mePanel(ctx: Ctx): HTMLElement {
  const shown = Array.from(ctx.container.querySelectorAll<HTMLElement>('[role="tabpanel"]')).filter((e) => !isHidden(e))
  if (shown.length !== 1) throw new Error(`見えている role="tabpanel" が ${shown.length} 個ある（ちょうど 1 つのはず）。画面の文字：${squash(ctx.text()).slice(0, 200)}`)
  return shown[0]
}
/** 見えているタブパネルの文字（空白を除く） */
export const panelText = (ctx: Ctx): string => squash(visibleText(mePanel(ctx)))
export const panelHas = (ctx: Ctx, text: string): boolean => panelText(ctx).includes(squash(text))
export const rowTid = (tab: MineTab, id: number) => `mine-row-${tab}-${id}`
export const noteTid = (tab: MineTab, id: number) => `mine-note-${tab}-${id}`
const idsOf = (ctx: Ctx, prefix: string): number[] =>
  Array.from(ctx.container.querySelectorAll<HTMLElement>(`[data-testid^="${prefix}"]`))
    .filter((e) => !isHidden(e) && new RegExp(`^${prefix}\\d+$`).test(e.getAttribute('data-testid') ?? ''))
    .map((e) => Number((e.getAttribute('data-testid') ?? '').slice(prefix.length)))
/** 見えている行の番号（そのタブのもの。画面の上から順） */
export const meRows = (ctx: Ctx, tab: MineTab): number[] => idsOf(ctx, `mine-row-${tab}-`)
/** 見えている一言の持ち主の番号（そのタブのもの） */
export const meNotes = (ctx: Ctx, tab: MineTab): number[] => idsOf(ctx, `mine-note-${tab}-`)
/** 見えている行・一言の全部（どのタブでも）。「いま見えているタブに、ほかのタブのものが混ざらない」ことの確かめに使う */
export const everyMeTrace = (ctx: Ctx): string[] =>
  Array.from(ctx.container.querySelectorAll<HTMLElement>('[data-testid^="mine-row-"], [data-testid^="mine-note-"]'))
    .filter((e) => !isHidden(e))
    .map((e) => e.getAttribute('data-testid') ?? '')
export const meRow = (ctx: Ctx, tab: MineTab, id: number) => seen(ctx, rowTid(tab, id))
export function needMeRow(ctx: Ctx, tab: MineTab, id: number): HTMLElement {
  const el = meRow(ctx, tab, id)
  if (!el) throw new Error(`行 ${rowTid(tab, id)} が出ていない。見えている行：${meRows(ctx, tab).join(',')}`)
  return el
}
const buttonsIn = (root: HTMLElement | null, name: string) => (root ? controls(root, name).filter((e) => e.tagName === 'BUTTON') : [])
export const removeBtn = (ctx: Ctx, tab: MineTab, id: number): HTMLElement | null => buttonsIn(meRow(ctx, tab, id), MINE_REMOVE)[0] ?? null
export function needRemoveBtn(ctx: Ctx, tab: MineTab, id: number): HTMLElement {
  const els = buttonsIn(needMeRow(ctx, tab, id), MINE_REMOVE)
  if (els.length !== 1) throw new Error(`行 ${rowTid(tab, id)} の「${MINE_REMOVE}」ボタンが ${els.length} 個ある（ちょうど 1 つのはず）`)
  return els[0]
}
export const rowText = (ctx: Ctx, tab: MineTab, id: number): string => squash(meRow(ctx, tab, id)?.textContent ?? '')
export const meNote = (ctx: Ctx, tab: MineTab, id: number) => seen(ctx, noteTid(tab, id))
export function needNote(ctx: Ctx, tab: MineTab, id: number): HTMLElement {
  const el = meNote(ctx, tab, id)
  if (!el) throw new Error(`一言 ${noteTid(tab, id)} が出ていない。見えている一言：${meNotes(ctx, tab).join(',')}`)
  return el
}
export const noteText = (ctx: Ctx, tab: MineTab, id: number): string => squash(meNote(ctx, tab, id)?.textContent ?? '')
export const restoreBtn = (ctx: Ctx, tab: MineTab, id: number): HTMLElement | null => buttonsIn(meNote(ctx, tab, id), MINE_RESTORE)[0] ?? null
export function needRestoreBtn(ctx: Ctx, tab: MineTab, id: number): HTMLElement {
  const els = buttonsIn(needNote(ctx, tab, id), MINE_RESTORE)
  if (els.length !== 1) throw new Error(`一言 ${noteTid(tab, id)} の「${MINE_RESTORE}」ボタンが ${els.length} 個ある（ちょうど 1 つのはず）`)
  return els[0]
}
/** 見えているタブパネルの中のボタン（名前でちょうど一致。<button> だけ） */
export const panelButtons = (ctx: Ctx, name: string): HTMLElement[] => buttonsIn(mePanel(ctx), name)
export const moreBtn = (ctx: Ctx): HTMLElement | null => panelButtons(ctx, MINE_MORE)[0] ?? null
export function needMore(ctx: Ctx): HTMLElement {
  const b = moreBtn(ctx)
  if (!b) throw new Error(`「${MINE_MORE}」が出ていない。画面の文字：${panelText(ctx).slice(0, 200)}`)
  return b
}
export const reloadBtn = (ctx: Ctx): HTMLElement | null => panelButtons(ctx, MINE_RELOAD)[0] ?? null
export function needReload(ctx: Ctx): HTMLElement {
  const b = reloadBtn(ctx)
  if (!b) throw new Error(`「${MINE_RELOAD}」が出ていない。画面の文字：${panelText(ctx).slice(0, 200)}`)
  return b
}
export const retryBtns = (ctx: Ctx): HTMLElement[] => panelButtons(ctx, MINE_RETRY)

// ---------------------------------------------------------------- 一覧に入れておく・開く
/**
 * 見ている人（既定は me）の kind の一覧に、レシピを n 件付ける（付けた順＝古い順。1 秒ずつ進めるので、並びは新しいほうが先頭）。
 * 題は「定番01」「作りたい01」…。返すのは、付けた順（最後が一覧の先頭）
 */
export function seedMineList(w: MineWorld, kind: MineKind, n: number, o: { user?: FakeUser; prefix?: string } = {}): FakeRecipe[] {
  const user = o.user ?? w.me
  const name = o.prefix ?? kindName(kind)
  return Array.from({ length: n }, (_v, i) => {
    const r = w.api.seedRecipe({ author: w.owner, title: `${name}${String(i + 1).padStart(2, '0')}` })
    w.api.seedMine(kind, user, r)
    return r
  })
}
/** 一覧の見える順（新しいものが先頭）の番号 */
export const newestFirst = (rs: readonly FakeRecipe[]): number[] => [...rs].reverse().map((r) => r.id)
/** 見ている人 me でログインして `/me`（tab を渡さなければ `/me`）を開く */
export const openMe = (w: { api: FakeApi; me: FakeUser }, tab?: string, o: Omit<MountOptions, 'api' | 'user'> = {}): Promise<Ctx> =>
  mountAt(mePath(tab), { api: w.api, user: w.me, ...o })
/** いまのサーバーの、その人の一覧の先頭 n 件の番号（先頭から読み直したときの、あるべき並び） */
export const serverHead = (api: FakeApi, kind: MineKind, user: FakeUser, n = 20): number[] => api.mineIds(kind, user).slice(0, n)

// ---------------------------------------------------------------- 要求の見分け方
/** 先頭からの一覧の GET（目印なし） */
export const isHeadRead = (kind: MineKind) => (r: FakeRequest) => isMineGet(kind)(r) && r.query.before === undefined
/** 続きの一覧の GET（目印あり） */
export const isMoreRead = (kind: MineKind) => (r: FakeRequest) => isMineGet(kind)(r) && r.query.before !== undefined
/** 1 つのレシピへの付け外し（method を渡すとその方法だけ） */
export const isChangeOf = (kind: MineKind, method: 'PUT' | 'DELETE', id: number) => (r: FakeRequest) => isMineChange(kind, method)(r) && r.path === `/api/recipes/${id}/${kind}`

// ---------------------------------------------------------------- 外す・戻す
/** 行の「外す」を押して、要求を止めたまま返す（本当に止まっているかを確かめる） */
export async function pressRemoveHeld(ctx: Ctx, api: FakeApi, kind: MineKind, id: number) {
  const gate = api.hold(isChangeOf(kind, 'DELETE', id))
  click(needRemoveBtn(ctx, tabOfKind(kind), id))
  await settle(4)
  expect(gate.pending, '外すの要求が本当に止まっている').toBe(1)
  return gate
}
/** 行の「外す」を押して、返事まで待つ（204 を前提にしない。サーバーに任せる） */
export async function removeRow(ctx: Ctx, kind: MineKind, id: number) {
  click(needRemoveBtn(ctx, tabOfKind(kind), id))
  await settle(8)
}
/** 一言の「戻す」を押して、要求を止めたまま返す */
export async function pressRestoreHeld(ctx: Ctx, api: FakeApi, kind: MineKind, id: number) {
  const gate = api.hold(isChangeOf(kind, 'PUT', id))
  click(needRestoreBtn(ctx, tabOfKind(kind), id))
  await settle(4)
  expect(gate.pending, '戻すの要求が本当に止まっている').toBe(1)
  return gate
}

// ---------------------------------------------------------------- 画面に出ている一言
/** 外す・戻すの失敗の一言（その種類）。画面のどこかに出ているものを探す（帯の代わり） */
export const meFailureTexts = (kind: MineKind): string[] => [mineUnsure(kind, false), MINE_RESTORE_UNSURE, MINE_RECIPE_GONE, MINE_LIMIT_DETAIL[kind]]
/** 画面に出ている外す・戻すの失敗の一言を、つないだもの（なければ空）。標準の場面の「帯」に使う */
export const meBanner = (ctx: Ctx, kind: MineKind): string => meFailureTexts(kind).filter((t) => ctx.has(t)).join(' ')
/** 「このタブの種類」以外の、`/me` 側の固定の一言が画面に出ていないこと（離れた先・別の人の画面に混ざっていないことの確かめ）。出ている一言の一覧を返す */
export function strayMeMessages(ctx: Ctx): string[] {
  const fixed = [MINE_RESTORE_UNSURE, MINE_RECIPE_GONE, MINE_MORE_FAIL, ...MINE_KINDS.flatMap((k) => [mineUnsure(k, false), MINE_LIMIT_DETAIL[k]])]
  return [...new Set(fixed)].filter((t) => ctx.has(t))
}
/**
 * 離れた先に出る、外す・戻すの一言（mineLeftMessage の 'unsure'・'gone'。429 は detail）のうち、いま画面に出ているもの。
 * titles は探す題（外した行・戻す一言のレシピの題）。付ける・外す（詳細）の shownMineMessages と同じ作りで、`/me` の題に対して探す
 */
export function shownLeftMessages(ctx: Ctx, kind: MineKind, titles: readonly string[]): string[] {
  const all = [...titles.flatMap((t) => [mineLeftMessage('unsure', kind, t), mineLeftMessage('gone', kind, t)]), MINE_LIMIT_DETAIL[kind]]
  return [...new Set(all)].filter((m) => ctx.has(m))
}
/** 離れた先で期待する一言（結果ごと）：分からない＝unsure・404＝gone・429＝detail・204 などは一言なし（空） */
export function leftMessageFor(res: 'unsure' | '404' | '429' | 'none', kind: MineKind, title: string): string[] {
  if (res === 'unsure') return [mineLeftMessage('unsure', kind, title)]
  if (res === '404') return [mineLeftMessage('gone', kind, title)]
  if (res === '429') return [MINE_LIMIT_DETAIL[kind]]
  return []
}
/** 画面に `/me` の一覧・一言の部品（data-testid が mine- で始まるもの）が 1 つも見えていないこと */
export const meTraceCount = (ctx: Ctx): number => ctx.container.querySelectorAll('[data-testid^="mine-"]').length

// ---------------------------------------------------------------- 人が変わる
const csOf = (ctx: Ctx): CookShare => (ctx.container as unknown as { __vue_app__: { _context: { provides: Record<symbol, CookShare> } } }).__vue_app__._context.provides[COOKSHARE as symbol]
/** 同じ画面のまま、ログアウトする（ログアウトの通信を待っている間と同じ状態。ヘッダーのログアウトは、この直後に一覧へ移る。部品は作り直されない） */
export async function logoutInPlace(ctx: Ctx) {
  await csOf(ctx).session.logout()
  await settle(6)
}
/** 同じ画面のまま、別の人でログインする（ログイン画面を通らない＝部品が作り直されない。製品にない道。念のための守りの確かめ用） */
export async function loginInPlace(ctx: Ctx, user: FakeUser) {
  await csOf(ctx).session.login(user.email, user.password)
  await settle(6)
}
/** ログアウトして、別の人（または同じ人）でログインし、同じ画面（fullPath で比べる）へ戻る。switchUser は pathname で比べるので、`?tab=` つきの戻り先には使えない */
export async function switchUserTo(ctx: Ctx, to: FakeUser, backTo: string, beforeLogIn?: () => void) {
  await ctx.openMenu()
  await ctx.press('ログアウト')
  await ctx.router.push(`/login?redirect=${encodeURIComponent(backTo)}`)
  // ログイン画面に着いたあと（前の人の画面の部品は、もう外れている）・ログインを送る前：新しい人の読み込みだけを止めたいときに、ここで止める
  beforeLogIn?.()
  await ctx.logIn(to)
  expect(ctx.path()).toBe(backTo)
}

// ---------------------------------------------------------------- ヘッダー
/** ヘッダーの「マイ記録」のリンク（見えているもの）。なければ null */
export const headerLink = (ctx: Ctx): HTMLElement | null => controls(ctx.container, MINE_HEADER_LINK).find((e) => e.tagName === 'A' && e.closest('header') !== null) ?? null

/** 一覧の 1 行の日付の一言（addedAt の ISO 文字から。端末の日付） */
export const addedLine = (iso: string): string => mineAddedOn(localDate(iso))
