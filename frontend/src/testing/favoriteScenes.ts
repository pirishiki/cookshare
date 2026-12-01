// ♡ お気に入り（3-4 の画面）のテストの部品。開き方・ボタンの探し方・数と一言の見方（作りたいの mineScenes.ts と同じ考え方）。
// 決まりの本体は docs/screen-design-social.md の 1 節。実装が守る名前：
//   詳細の上の段の <button>「♡ お気に入り」（aria-pressed・送っている間は aria-disabled）・数は data-testid="favorite-count"（「{n} 人がお気に入り」）・
//   読み直しの失敗の一言は data-testid="favorite-count-note"・失敗の帯は role="alert"（作りたいと同じ MineToggle.vue）。
import { mountAt, controls, type Ctx } from './harness'
import { FAVORITE_LIMIT_DETAIL, type FakeApi } from './fakeApi'
import { mineWorld, TITLE_R1, TITLE_R2 } from './mineScenes'
import { FAVORITE_BUTTON, FAVORITE_RECIPE_GONE, favoriteLeftMessage, favoriteUnsure, favoriteCountDetail, FAVORITE_COUNT_FAIL } from '../socialText'

export { TITLE_R1, TITLE_R2 }

/** ページにある「♡ お気に入り」のボタン。ちょうど 1 つあればそれ・なければ null。2 つ以上は例外 */
export function favBtn(ctx: Ctx): HTMLElement | null {
  const found = controls(ctx.container, FAVORITE_BUTTON).filter((e) => e.tagName === 'BUTTON')
  if (found.length > 1) throw new Error(`「${FAVORITE_BUTTON}」のボタンが ${found.length} 個ある`)
  return found[0] ?? null
}
export function needFavBtn(ctx: Ctx): HTMLElement {
  const el = favBtn(ctx)
  if (!el) throw new Error(`「${FAVORITE_BUTTON}」のボタンが出ていない。画面の文字：${ctx.text().replace(/\s+/g, ' ').slice(0, 200)}`)
  return el
}
export function isFavPressed(ctx: Ctx): boolean {
  const v = needFavBtn(ctx).getAttribute('aria-pressed')
  if (v !== 'true' && v !== 'false') throw new Error(`aria-pressed が "true"／"false" でない：${String(v)}`)
  return v === 'true'
}
/** いま出ている数の文字（出ていなければ null） */
export const favCountText = (ctx: Ctx): string | null => ctx.container.querySelector('[data-testid="favorite-count"]')?.textContent?.trim() ?? null
/** 「数を更新できませんでした」が出ているか */
export const favNoteShown = (ctx: Ctx): boolean => ctx.container.querySelector('[data-testid="favorite-count-note"]')?.textContent?.trim() === FAVORITE_COUNT_FAIL
/** 数の期待の文字 */
export const countText = (n: number) => favoriteCountDetail(n)

/** ♡ の一言（どこかに出ているか見るもの）。全部の向き・両方の題と、上限の detail */
export function favMessages(): string[] {
  const out = [FAVORITE_RECIPE_GONE, FAVORITE_LIMIT_DETAIL, favoriteUnsure(true), favoriteUnsure(false)]
  for (const t of [TITLE_R1, TITLE_R2]) out.push(favoriteLeftMessage('unsure', t), favoriteLeftMessage('gone', t))
  return out
}
/** 画面に出ている ♡ の一言の一覧（空白をつめて比べる） */
export function shownFavMessages(ctx: Ctx): string[] {
  const text = ctx.text().replace(/\s+/g, '')
  return favMessages().filter((m) => text.includes(m.replace(/\s+/g, '')))
}
/** ♡ の付け外しの要求の数 */
export const favRequests = (api: FakeApi) => api.favoriteCalls().length

export type FavInit = 'off' | 'on' | 'bad' | 'nokey'
/** 見ている人 me でログインして R1 の詳細を開く。others はほかの人の分のお気に入りの数（数が自分の分だけでないことを確かめる） */
export async function openFavorite(o: { init: FavInit; bad?: unknown; ownerHas?: boolean; others?: number }) {
  const w = mineWorld()
  if (o.init === 'on') w.api.seedMine('favorite', w.me, w.r1)
  if (o.ownerHas) w.api.seedMine('favorite', w.owner, w.r1)
  for (let i = 0; i < (o.others ?? 2); i++) w.api.seedMine('favorite', w.api.seedUser(), w.r1)
  if (o.init === 'bad') w.r1.detailTopRaw = { favoritedByMe: o.bad }
  if (o.init === 'nokey') w.r1.detailTopRaw = { favoritedByMe: undefined }
  const ctx = await mountAt(`/recipes/${w.r1.id}`, { api: w.api, user: w.me })
  return { ...w, ctx }
}
export type OpenedFavorite = Awaited<ReturnType<typeof openFavorite>>
