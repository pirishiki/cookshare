// 3-4 のコメントの画面のテストの道具（comment*.test.ts・comments-*.test.ts が使う）。
//
// ======================================================================================================
// 実装が守る名前の一覧（テストは、ここにある名前だけで画面を探す）
// ======================================================================================================
// 出どころ：docs/screen-design-social.md の 2 節（コメント・文言の表・3 つの全マスの表）、docs/api-design-stage3.md の 6 節（返事の形）。
// 文言は src/socialText.ts と、共通の文言（mineText.ts の MINE_MORE・MINE_MORE_FAIL・MINE_RETRY・MINE_RELOAD）だけを使う。
// 名前は tipsScenes.ts の流儀に合わせて決めた（決め）。
//
// ■ 要素の名前（data-testid）
//   comments-section        コメントの欄（詳細の「みんなのコツ」の下。見出し h2 は COMMENTS_HEADING＝「コメント」だけ。数は出さない）。
//                           開いたとき GET /api/recipes/{id}/comments を読む。札があれば Authorization を付ける・なければ付けない。
//                           読めない・通信切れ・時間切れは、欄の中に COMMENTS_LOAD_FAIL と、名前が MINE_RETRY のボタン。
//                           一覧の 404 は、欄の中身を COMMENTS_RECIPE_GONE（data-testid="comments-gone"）に置きかえる。
//   comment-{id}            1 行（コメントの番号）。作者の表示名（3-6 でユーザーの画面へのリンクにした＝S19 の済み）・日時・本文を含む。
//   comment-author-{id}     作者の表示名（author.id の形が合えば /users/{id} への <a>。外れていれば UserText の文字だけ）
//   comment-date-{id}       日時（端末の時刻で YYYY-MM-DD HH:MM。format.ts の localDateTime。S29）
//   comment-body-{id}       本文（共通の部品 UserText＝white-space: pre-wrap・overflow-wrap: anywhere）
//   comments-more           「もっと見る」（名前は MINE_MORE）。nextBefore が null なら出さない。読んでいる間・先頭から読み直している間は aria-disabled="true"。
//                           続きの失敗は、出した行を消さず、欄の下に MINE_MORE_FAIL と MINE_RETRY のボタン。
//   comments-reload         一覧の下の「先頭から読み直す」（名前は MINE_RELOAD）。一覧が読めているときはいつも（0 件でも）。読んでいる間は aria-disabled="true"。
//   comments-gone           一覧の 404 の一言（tabindex="-1"）
// ■ 書く欄（手順 11。一覧の上。一覧が読めない・欄が置きかわった〔comments-gone〕ときも出す＝書いた文を見えなくしない）
//   comment-form            書く欄の箱（ログインしているときだけ）
//   comment-input           入力欄（textarea。名前は見出しの「コメント」＝aria-labelledby。送っている間も打てる＝readonly にしない）
//                           理由があるときは aria-invalid="true"
//   comment-count           字数「{n}/500」（n は前後の空白・見えない字を除いたコードポイントの数＝サーバーと同じ数え方）
//   comment-submit          「コメントする」（送っている間は aria-disabled="true"。戻った画面〔A→B→A〕でも返事まで同じ）
//   comment-error           欄の下の理由（送る前の検査・400 の fields.body）
//   comment-band            帯（role="alert"）：429 の detail・404／409 の文・結果が分からない・400 の fields.body 以外の理由
//   comment-resend          「もう一度送る」（結果が分からないときだけ。同じ札で送る）
//   comment-login           ログインなしのとき、欄の代わりのリンク「ログインするとコメントできます」（/login?redirect=いまの詳細）
// ■ 消す（手順 12）
//   comment-delete-{id}     自分のコメント（mine）の行にだけ「削除」（作者でも他人のコメントには出さない）。消している間は aria-disabled="true"
//                           （アプリ全体で 1 つ＝A→B→A で戻った画面でも）
//   comment-confirm-{id}    確認の箱（行の中。「このコメントを消しますか」）
//   comment-confirm-yes-{id}「消す」（DELETE /api/comments/{id} を送る）
//   comment-confirm-no-{id} 「やめる」（何も送らずに閉じる）
//   comment-row-msg-{id}    行の中の一言（403「自分のコメントだけ消せます」・分からない「消せたか分かりません（もう一度押せます）」）
// ■ 書きかけの預かり：sessionStorage の cookshare.pendingComment（commentStore.ts。{v:1, userId, items:{[レシピ]:{key, body, sent, savedAt}}}）
// ======================================================================================================
import { setValue, settle, squash, type Ctx } from './harness'
import { createFakeApi, isCommentsGet, type FakeApi, type FakeRecipe, type FakeRequest } from './fakeApi'
import { byTestId, urlOf } from './cooksScenes'
import { PENDING_COMMENT_KEY } from '../commentStore'

export { byTestId, urlOf }

export const CM = {
  SECTION: 'comments-section',
  MORE: 'comments-more',
  RELOAD: 'comments-reload',
  GONE: 'comments-gone',
  FORM: 'comment-form',
  INPUT: 'comment-input',
  COUNT: 'comment-count',
  SUBMIT: 'comment-submit',
  ERROR: 'comment-error',
  BAND: 'comment-band',
  RESEND: 'comment-resend',
  LOGIN: 'comment-login',
}

// ---------------------------------------------------------------- 書く欄（手順 11）
export function needInput(ctx: Ctx): HTMLTextAreaElement {
  const el = byTestId(ctx, CM.INPUT)
  if (!el) throw new Error(`コメントの入力欄（data-testid="${CM.INPUT}"）が出ていない。画面の文字：${squash(ctx.text()).slice(0, 200)}`)
  return el as HTMLTextAreaElement
}
export function needSubmit(ctx: Ctx): HTMLElement {
  const el = byTestId(ctx, CM.SUBMIT)
  if (!el) throw new Error(`「コメントする」（data-testid="${CM.SUBMIT}"）が出ていない`)
  return el
}
/** 欄に打つ（いまの文を置きかえる） */
export async function typeComment(ctx: Ctx, text: string) {
  setValue(needInput(ctx), text)
  await settle(2)
}
export const inputValue = (ctx: Ctx) => (byTestId(ctx, CM.INPUT) as HTMLTextAreaElement | null)?.value ?? null
export const bandText = (ctx: Ctx) => squash(byTestId(ctx, CM.BAND)?.textContent ?? '')
export const errorText = (ctx: Ctx) => squash(byTestId(ctx, CM.ERROR)?.textContent ?? '')
// ---------------------------------------------------------------- 消す（手順 12）
export const deleteBtn = (ctx: Ctx, id: number) => byTestId(ctx, `comment-delete-${id}`)
export const rowMsg = (ctx: Ctx, id: number) => squash(byTestId(ctx, `comment-row-msg-${id}`)?.textContent ?? '')
/** 「削除」→ 確認の「消す」まで押す（待たない）。確認が出なければ、実装がないことが分かる文で落ちる */
export async function pressDelete(ctx: Ctx, id: number) {
  const del = deleteBtn(ctx, id)
  if (!del) throw new Error(`コメント ${id} の「削除」（data-testid="comment-delete-${id}"）が出ていない`)
  del.click()
  await settle(2)
  const yes = byTestId(ctx, `comment-confirm-yes-${id}`)
  if (!yes) throw new Error(`コメント ${id} の確認の「消す」（data-testid="comment-confirm-yes-${id}"）が出ていない`)
  yes.click()
}
/** 送った番号札（Idempotency-Key）を、送った順に */
export const sentKeys = (api: FakeApi) => api.commentPosts().map((r) => r.headers['idempotency-key'])
/** 預かりの置き場をそのまま読む（なければ null） */
export function pendingSlot(ctx: Ctx): { v: number; userId: number; items: Record<string, { key: string; body: string; sent: boolean; savedAt: number }> } | null {
  const raw = ctx.sessionStorage.getItem(PENDING_COMMENT_KEY)
  return raw === null ? null : JSON.parse(raw)
}
/** そのレシピの預かり（持ち主が who でなければ null） */
export function pendingOf(ctx: Ctx, who: { id: number }, recipe: { id: number }) {
  const s = pendingSlot(ctx)
  if (!s || s.userId !== who.id) return null
  return s.items[String(recipe.id)] ?? null
}

/** 作者 O・見る人 me・別の人 other・もう 1 人 third。レシピ R1（肉じゃが）・R2（卵焼き） */
export function commentsWorld() {
  const api = createFakeApi()
  const owner = api.seedUser()
  const me = api.seedUser()
  const other = api.seedUser()
  const third = api.seedUser()
  const r1 = api.seedRecipe({ author: owner, title: '肉じゃが' })
  const r2 = api.seedRecipe({ author: owner, title: '卵焼き' })
  return { api, owner, me, other, third, r1, r2 }
}
export type CommentsWorld = ReturnType<typeof commentsWorld>

/** n 件のコメント（other が書いた。番号の小さい順に返す＝画面の並びはこの逆） */
export const seedComments = (w: CommentsWorld, n: number, recipe: FakeRecipe = w.r1) =>
  Array.from({ length: n }, (_v, i) => w.api.seedComment(recipe, w.other, `コメント${i + 1}`))

/** 欄が出ていることを確かめて返す。出ていなければ、実装がないことが分かる文で落ちる */
export function needSection(ctx: Ctx): HTMLElement {
  const el = byTestId(ctx, CM.SECTION)
  if (!el) throw new Error(`コメントの欄（data-testid="${CM.SECTION}"）が出ていない。画面の文字：${squash(ctx.text()).slice(0, 200)}`)
  return el
}
export const commentRow = (ctx: Ctx, id: number) => byTestId(ctx, `comment-${id}`)
export function needRow(ctx: Ctx, id: number): HTMLElement {
  const el = commentRow(ctx, id)
  if (!el) throw new Error(`コメント ${id} の行（data-testid="comment-${id}"）が出ていない`)
  return el
}
/** 欄の中の行の番号（画面の上から順） */
export const rowIds = (ctx: Ctx): number[] =>
  Array.from(needSection(ctx).querySelectorAll<HTMLElement>('[data-testid]'))
    .map((e) => /^comment-(\d+)$/.exec(e.getAttribute('data-testid') ?? ''))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => Number(m[1]))
export const sectionText = (ctx: Ctx) => squash(needSection(ctx).textContent ?? '')
export const rowText = (ctx: Ctx, id: number) => squash(commentRow(ctx, id)?.textContent ?? '')
export const moreBtn = (ctx: Ctx) => byTestId(ctx, CM.MORE)
export function needMore(ctx: Ctx): HTMLElement {
  const b = moreBtn(ctx)
  if (!b) throw new Error(`「もっと見る」（data-testid="${CM.MORE}"）が出ていない`)
  return b
}
export const reloadBtn = (ctx: Ctx) => byTestId(ctx, CM.RELOAD)
export function needReload(ctx: Ctx): HTMLElement {
  const b = reloadBtn(ctx)
  if (!b) throw new Error(`「先頭から読み直す」（data-testid="${CM.RELOAD}"）が出ていない`)
  return b
}
/** 先頭からの GET（目印なし）・続きの GET（目印あり） */
export const isHead = (r: FakeRequest) => isCommentsGet(r) && r.query.before === undefined
export const isCont = (r: FakeRequest) => isCommentsGet(r) && r.query.before !== undefined
/** そのレシピのコメントの一覧の GET の記録 */
export const commentReads = (api: FakeApi, recipe?: FakeRecipe) =>
  api.commentGets().filter((r) => recipe === undefined || r.path === `/api/recipes/${recipe.id}/comments`)
/** いまのサーバーの 1 ページ目（ログインなしで読む。呼び出しの記録には残る＝数えるテストは、これより前の数で比べる） */
export const headIdsNow = async (w: CommentsWorld, recipe: FakeRecipe = w.r1): Promise<number[]> =>
  ((await (await w.api.fetch(`/api/recipes/${recipe.id}/comments`)).json()) as { items: { id: number }[] }).items.map((x) => x.id)
