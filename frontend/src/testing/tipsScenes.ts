// 第 3 段階 3-2 の PR ③（画面）：みんなのコツ・なるほど・コツを消す・届いたこと・リベンジの印のテストの道具（tips-*.test.ts が使う）。
//
// ======================================================================================================
// 実装が守る名前の一覧（実装担当は、まずここを読む。テストは、ここにある名前だけで画面を探す）
// ======================================================================================================
// 出どころ：docs/screen-design-stage3.md の 1 節・2.1 節・6 節の SC82〜SC93、docs/api-design-stage3.md の 3 節・4 節。
// 設計書に名前がなく、cooksScenes.ts の流儀に合わせて**テストが決めたもの**には「（決め）」と付けた。
// 実装が別の名前にしたいときは、このファイルの TP（文言の関数は src/tipText.ts）と testid の 2 か所を直せば、全部のテストが追いつく。
//
// ■ 文言（src/tipText.ts。実装担当が最初に作る。cookText.ts と同じ作りの純粋な関数・定数。名前と値は src/tipText.test.ts が決める）
//   TIPS_HEADING・TIPS_EMPTY・TIPS_LOAD_FAIL・TIPS_RETRY・TIPS_MORE・TIPS_MORE_FAIL（決め）・TIPS_RECIPE_GONE・TIP_ROW_GONE・
//   thanksButtonName(n)・thanksUnsure(putting)・nextThanksCount(count, wasThanked, putting)・TIP_DELETE・TIP_DELETED・TIP_ALREADY_GONE・
//   TIP_DELETE_UNSURE・receivedLine(name, date)・RECEIVED_LOAD_FAIL・KIND_REVENGE_MARK・KIND_ARRANGE_MARK・kindOf(v)・kindMark(v)・
//   thanksLeftMessage(kind, putting, title)（決め。離れた画面の一言）。出す場所は、この関数が返す文だけを使い、文言を画面の中に書かない。
//
// ■ 要素の名前（data-testid。（決め）はすべて）
//   tips-section        みんなのコツの欄（詳細の「作ってみた」の下。見出し h2 は「みんなのコツ」）。詳細を開いたとき GET /api/recipes/{id}/tips を読む。
//                       札があれば Authorization を付ける・なければ付けない。読めない・通信切れ・時間切れは、この欄の中に TIPS_LOAD_FAIL と、
//                       名前が TIPS_RETRY のボタン（詳細のほかの部分は出す）。レシピごと消えたときは、欄の中身を TIPS_RECIPE_GONE に置きかえる。
//   tip-{tipId}         1 行（コツの番号 = 一覧の id）。作者の表示名・コツの文・なるほどの数を含む。404 のコツは、同じ要素の中身が TIP_ROW_GONE だけになる（数・ボタンなし）。
//   tip-body-{tipId}    コツの文（共通の部品 UserText＝white-space: pre-wrap・overflow-wrap: anywhere）
//   tip-thanks-{tipId}  他人のコツの「なるほど」の押しボタン（<button>）。名前は thanksButtonName(数)。付いている間は aria-pressed="true"。
//                       送っている間は aria-disabled="true"（disabled にしない）。自分のコツ（mine が真）には、この要素を出さない。
//   tip-count-{tipId}   自分のコツ（mine）だけ：「なるほど {数}」の文字（押せない）。
//   tip-delete-{tipId}  自分のコツだけ：「消す」ボタン（名前は TIP_DELETE）。送っている間は aria-disabled="true"。確認の質問は出さない。
//   tips-more           「もっと見る」ボタン（名前は TIPS_MORE）。nextBefore が null なら出さない。続きを読んでいる間は aria-disabled="true"。
//                       続きの失敗は、すでに出した行を消さず、欄の下に TIPS_MORE_FAIL と TIPS_RETRY のボタン。
//   tips-reload         一覧の下の「先頭から読み直す」ボタン（名前は TIPS_RELOAD。2026-11-23 にユーザーが A で決定）。一覧が読めているときは
//                       いつでも出す（0 件でも）。押すと先頭から読み直し、読み進めた分は閉じる。読んでいる間は aria-disabled="true"。
//   received-section    元の投稿者の詳細だけ：届いたこと（GET /api/me/received?recipe={id}）。0 件・作者でない・ログインなしは、この要素ごと出さない。
//   received-{cookId}   1 行：receivedLine(作った人の表示名, 日付)。日付は harness の localDate と同じ YYYY-MM-DD（決め）。
//                       読めないときは、この欄の中に RECEIVED_LOAD_FAIL の文字だけ（ボタン・催促なし）。
//   kind-mark           詳細のリベンジの印（kind が "revenge" のときだけ。中身は KIND_REVENGE_MARK）。
// ■ 失敗の帯：なるほど・コツを消すの失敗は、role="alert" の帯（この欄の中）に出す。成功の一言（TIP_DELETED・TIP_ALREADY_GONE）と、
//   離れた画面の一言は、ほかの一言と同じ部品（flash）。
// ■ 設計書にない・曖昧で、テストが決めたもの（報告の「分かれ道」に一覧）：TIPS_MORE_FAIL の文言・離れた画面の一言（thanksLeftMessage）・
//   日付の形・成功のなるほどに一言を出さないこと・詳細の「アレンジ版」の印を出さないこと・kind の印の要素名・失敗の role。
// ======================================================================================================
import { expect } from 'vitest'
import { squash, type Ctx } from './harness'
import { createFakeApi, type FakeApi, type FakeRecipe, type FakeUser } from './fakeApi'
import { alertText, byTestId, urlOf } from './cooksScenes'

export { alertText, byTestId, urlOf }

export const TP = {
  SECTION: 'tips-section',
  MORE: 'tips-more',
  RELOAD: 'tips-reload',
  RECEIVED: 'received-section',
  KIND: 'kind-mark',
}

/** 作者 O（みどり）・見る人 me・別の人 other・もう 1 人 third。レシピ R1（肉じゃが）・R2（卵焼き） */
export function tipsWorld() {
  const api = createFakeApi()
  const owner = api.seedUser()
  const me = api.seedUser()
  const other = api.seedUser()
  const third = api.seedUser()
  const r1 = api.seedRecipe({ author: owner, title: '肉じゃが' })
  const r2 = api.seedRecipe({ author: owner, title: '卵焼き' })
  return { api, owner, me, other, third, r1, r2 }
}
export type TipsWorld = ReturnType<typeof tipsWorld>

/** 欄が出ていることを確かめて返す。出ていなければ、実装がないことが分かる文で落ちる */
export function needSection(ctx: Ctx): HTMLElement {
  const el = byTestId(ctx, TP.SECTION)
  if (!el) throw new Error(`みんなのコツの欄（data-testid="${TP.SECTION}"）が出ていない。画面の文字：${squash(ctx.text()).slice(0, 200)}`)
  return el
}
export const tipRow = (ctx: Ctx, id: number) => byTestId(ctx, `tip-${id}`)
export function needRow(ctx: Ctx, id: number): HTMLElement {
  const el = tipRow(ctx, id)
  if (!el) throw new Error(`コツ ${id} の行（data-testid="tip-${id}"）が出ていない`)
  return el
}
/** 欄の中の行の番号（画面の上から順） */
export const rowIds = (ctx: Ctx): number[] =>
  Array.from(needSection(ctx).querySelectorAll<HTMLElement>('[data-testid]'))
    .map((e) => /^tip-(\d+)$/.exec(e.getAttribute('data-testid') ?? ''))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => Number(m[1]))
export const thanksBtn = (ctx: Ctx, id: number) => byTestId(ctx, `tip-thanks-${id}`)
export function needThanksBtn(ctx: Ctx, id: number): HTMLElement {
  const el = thanksBtn(ctx, id)
  if (!el) throw new Error(`コツ ${id} の「なるほど」ボタン（data-testid="tip-thanks-${id}"）が出ていない`)
  return el
}
export const deleteBtn = (ctx: Ctx, id: number) => byTestId(ctx, `tip-delete-${id}`)
export function needDeleteBtn(ctx: Ctx, id: number): HTMLElement {
  const el = deleteBtn(ctx, id)
  if (!el) throw new Error(`コツ ${id} の「消す」ボタン（data-testid="tip-delete-${id}"）が出ていない`)
  return el
}
export const isPressed = (ctx: Ctx, id: number) => needThanksBtn(ctx, id).getAttribute('aria-pressed') === 'true'
/** 「なるほど {数}」の数（ボタン・自分のコツの文字のどちらでも） */
export function thanksCountOf(ctx: Ctx, id: number): number {
  const el = thanksBtn(ctx, id) ?? byTestId(ctx, `tip-count-${id}`)
  if (!el) throw new Error(`コツ ${id} の「なるほど」の数が出ていない`)
  const m = /なるほど\s*(\d+)/.exec(el.textContent ?? '')
  if (!m) throw new Error(`コツ ${id} の数が読めない：${el.textContent}`)
  return Number(m[1])
}
export const rowText = (ctx: Ctx, id: number) => squash(tipRow(ctx, id)?.textContent ?? '')
export const sectionText = (ctx: Ctx) => squash(needSection(ctx).textContent ?? '')
export const receivedRows = (ctx: Ctx): HTMLElement[] =>
  Array.from(ctx.container.querySelectorAll<HTMLElement>('[data-testid]')).filter((e) => /^received-\d+$/.test(e.getAttribute('data-testid') ?? ''))
export const tipsReads = (api: FakeApi, recipe?: FakeRecipe) =>
  api.tipsGets().filter((r) => recipe === undefined || r.path === `/api/recipes/${recipe.id}/tips`)

/** 「いま」のサーバーの正しい状態と、画面の行が合っているか（数・押した状態） */
export function expectRowMatchesServer(ctx: Ctx, api: FakeApi, tipId: number, viewer: FakeUser) {
  expect(thanksCountOf(ctx, tipId), `コツ ${tipId} の数がサーバーと合う`).toBe(api.thanksCount(tipId))
  expect(isPressed(ctx, tipId), `コツ ${tipId} の押した状態がサーバーと合う`).toBe(api.thankedBy(tipId).includes(viewer.id))
}

export { urlOf as recipeUrl }
