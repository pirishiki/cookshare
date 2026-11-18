// 一覧の帯・合図の場面（screen-design-arrange.md 9 節の LS13〜LS50）に共通の道具。テストそのものではない。
// 画面の実装は見ずに、設計書だけから作ってある。
import { expect } from 'vitest'
import { mountAt, settle, squash, isHidden, leafTexts, type Ctx } from './harness'
import { createFakeApi, isCreateCall, type FakeApi, type FakeRecipe, type FakeRequest, type FakeUser } from './fakeApi'

// ---------------------------------------------------------------- 3 つの並び
export type SortKey = 'created' | 'updated' | 'arranged'
export const SORTS: Record<SortKey, { chip: string; url: string; band: string; red: string }> = {
  created: { chip: '新しい順', url: '/', band: '更新があります。先頭から読み直す', red: '更新を確かめられませんでした' },
  updated: { chip: '更新順', url: '/?sort=updated', band: '更新があります。先頭から読み直す', red: '更新を確かめられませんでした' },
  arranged: { chip: 'アレンジが多い順', url: '/?sort=arranged', band: '並びが変わりました。先頭から読み直す', red: '並びを確かめられませんでした' },
}
export const ALL_SORTS: [string, SortKey][] = [
  ['新しい順', 'created'],
  ['更新順', 'updated'],
  ['アレンジが多い順', 'arranged'],
]
export const NEW_AND_UPDATED: [string, SortKey][] = ALL_SORTS.slice(0, 2)
export const MORE = 'さらに読み込む'
export const RETRY = 'もう一度読み込む'
export const LOAD_FAIL = '読み込めませんでした'
export const FRAME = 'このレシピを削除しますか？'

// ---------------------------------------------------------------- 要求の見分け方
export const isListGet = (r: FakeRequest) => r.method === 'GET' && r.path === '/api/recipes'
export const sortOfReq = (r: FakeRequest): SortKey => (r.query.sort === 'updated' || r.query.sort === 'arranged' ? r.query.sort : 'created')
/** その並びの、先頭（before なし）の一覧の要求 */
export const isHeadOf = (s: SortKey) => (r: FakeRequest) => isListGet(r) && r.query.before === undefined && sortOfReq(r) === s
/** その並びの、続き（before あり）の一覧の要求 */
export const isContOf = (s: SortKey) => (r: FakeRequest) => isListGet(r) && r.query.before !== undefined && sortOfReq(r) === s
export const isDeleteOf = (id: number) => (r: FakeRequest) => r.method === 'DELETE' && r.path === `/api/recipes/${id}`
export const headCount = (api: FakeApi, s: SortKey) => api.calls.filter(isHeadOf(s)).length
export const contCalls = (api: FakeApi, s: SortKey) => api.calls.filter(isContOf(s))

// ---------------------------------------------------------------- 画面の読み取り
export const name = (id: number) => `レシピ${String(id).padStart(2, '0')}`
export const titles = (ctx: Ctx) => leafTexts(ctx, /^レシピ\d\d/)
export const numbered = (from: number, to: number) => {
  const out: string[] = []
  for (let i = from; i >= to; i--) out.push(name(i))
  return out
}
/** タイトルのカード（材料の数の行をふくむ、一番内側の枠）の文字 */
export function cardText(ctx: Ctx, title: string): string {
  let n: HTMLElement | null = ctx.exact(title)[0] ?? null
  if (!n) throw new Error(`「${title}」のカードが見つからない。画面の文字：${ctx.text().slice(0, 300)}`)
  while (n && !(n.textContent ?? '').includes('材料')) n = n.parentElement
  if (!n) throw new Error(`「${title}」のカードの枠が見つからない`)
  return squash(n.textContent ?? '')
}
/** その並びの帯のボタン（名前が帯の文言そのもの）。帯の外側の role は、LS18・LS33 だけが確かめる */
export const bandButtons = (ctx: Ctx, s: SortKey) => ctx.buttons(SORTS[s].band)
export const hasBand = (ctx: Ctx, s: SortKey) => bandButtons(ctx, s).length > 0
/** role="status" の入れ物のうち、その文字をふくむもの（見えているものだけ） */
export const statusBoxes = (ctx: Ctx, text: string) =>
  Array.from(ctx.container.querySelectorAll<HTMLElement>('[role="status"]')).filter((e) => !isHidden(e) && squash(e.textContent ?? '').includes(squash(text)))
export const alertBoxes = (ctx: Ctx, text: string) =>
  Array.from(ctx.container.querySelectorAll<HTMLElement>('[role="alert"]')).filter((e) => !isHidden(e) && squash(e.textContent ?? '').includes(squash(text)))
/** 「さらに読み込む」（読み直し中は「読み込んでいます…」に変わった同じボタン） */
export const moreButton = (ctx: Ctx) => ctx.find(/^(さらに読み込む|読み込んでいます…)$/)

export const active = () => document.activeElement as HTMLElement | null
/** 印を置いてから押す（jsdom の click は印を動かさないので、本物のブラウザと同じく先に置く） */
export function focusAndClick(el: HTMLElement) {
  el.focus()
  el.click()
}
/** 読み込みを待っている間に、画面の何もない所をクリックした（印は body に戻る） */
export function clickAway() {
  document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
  ;(document.activeElement as HTMLElement | null)?.blur()
}
/**
 * 印（フォーカス）が、そのタイトルのカード 1 つにある。
 * body に印があるとき（押したボタンが消えて行き場を失ったとき）は、body の textContent が一覧全体の文字をふくむので、
 * 「textContent にタイトルが入っている」だけで確かめると偽の合格になる。だから body でないことと、一覧全体でないことも確かめる
 */
export function expectFocusOnCard(ctx: Ctx, title: string) {
  const a = active()
  expect(a, '印がある').not.toBeNull()
  expect(a, `印が body に落ちている（「${title}」のカードへ移っていない）`).not.toBe(document.body)
  expect(ctx.container.contains(a), '印は画面の中にある').toBe(true)
  const t = squash(a!.textContent ?? '')
  expect(t, `印は「${title}」のカードにある`).toContain(squash(title))
  expect(titles(ctx).filter((x) => t.includes(x)).length, '印があるのは、そのカード 1 つ（一覧全体ではない）').toBe(1)
}
/** 先に「ある」ことを確かめる：その並びで一覧を読んでいる（確かめずに「ない」を調べると、画面がなくても通ってしまう） */
export function expectRead(api: FakeApi, s: SortKey) {
  expect(headCount(api, s), `${SORTS[s].chip}（sort=${s}）で一覧の先頭を読んでいる`).toBeGreaterThan(0)
}

// ---------------------------------------------------------------- 仕込み
/** 新 N：レシピ01〜N（子 0 件）。新しい順・更新順の先頭 20 件はレシピ N〜(N-19) */
export function seedNew(n: number) {
  const api = createFakeApi()
  const me = api.seedUser()
  const rs = api.seedMany(n, me)
  return { api, me, rs }
}
/**
 * LS13〜LS32 の仕込み（arrange-sort.test.ts の setup と同じ形を n 件に広げたもの）。
 * id24：子 5 件・アレンジ版／id22・id20：子 2 件／id23：アレンジ版だけ／ほかは子 0。
 * アレンジが多い順は 24・22・20、そのあと子 0 件が id の大きい順
 */
export function seedPattern(n = 25) {
  const { api, me, rs } = seedNew(n)
  api.setChildCount(24, 5)
  api.setChildCount(22, 2)
  api.setChildCount(20, 2)
  rs[23].isArrangement = true
  rs[22].isArrangement = true
  return { api, me, rs }
}
/** ア 45：45 件で、id 26〜45 の 20 件が子 2 件・ほかは子 0 件（アレンジが多い順の先頭 20 件は id 45〜26、目印 `2-26`。続き 1 回目は id 25〜6、目印 `0-6`。2 回目は id 5〜1） */
export function seedA45() {
  const { api, me, rs } = seedNew(45)
  for (let id = 26; id <= 45; id++) api.setChildCount(id, 2)
  return { api, me, rs }
}
/** child が parent のアレンジ（詳細の arrange.parentRecipeId・一覧の isArrangement）。子の数（childCount）は仕込まない＝テストが setChildCount で仕込む */
export function makeChild(api: FakeApi, childId: number, parentId: number) {
  const r = api.recipes.find((x) => x.id === childId)!
  r.arrange = { parentRecipeId: parentId }
  r.isArrangement = true
}
/** 親の詳細に arrange 欄を持たせる（アレンジして作る画面が親を読めるように） */
export function asParent(api: FakeApi, id: number): FakeRecipe {
  const r = api.recipes.find((x) => x.id === id)!
  if (!r.arrange) r.arrange = {}
  return r
}

// ---------------------------------------------------------------- 合図を起こす（本物の道で。form-review.test.ts の ⑥-4 と同じ作り）
/** 画面を移る（離れる確認が出たら「移る」を押す） */
export async function goTo(ctx: Ctx, path: string) {
  const nav = ctx.router.push(path)
  await settle()
  if (ctx.has('入力が消えます。移りますか？') || ctx.has('入力は預かってあります。移りますか？')) await ctx.press('移る')
  await nav
  await settle(6)
}
/** 削除の確認の枠の中の「削除する」 */
export function frameDelete(ctx: Ctx): HTMLElement {
  const frame = ctx.box(FRAME)
  const b = frame && Array.from(frame.querySelectorAll('button')).find((x) => squash(x.textContent ?? '') === '削除する')
  if (!b) throw new Error('確認の枠の「削除する」が見つからない')
  return b as HTMLElement
}
/**
 * レシピ ids を（1 つずつ詳細で）削除して送っている間に、一覧 listUrl へ移った状態にする。
 * 返事は gates[i] が止めている：gates[i].release() で届くと、一覧に合図（listVersion）が来る
 */
export async function inFlightDeletes(api: FakeApi, me: FakeUser, ids: number[], listUrl: string) {
  const ctx = await mountAt(`/recipes/${ids[0]}`, { api, user: me })
  const gates = []
  for (let i = 0; i < ids.length; i++) {
    if (i > 0) {
      await ctx.router.push(`/recipes/${ids[i]}`)
      await settle(4)
    }
    await ctx.press('削除する')
    const gate = api.hold(isDeleteOf(ids[i]))
    await ctx.press(frameDelete(ctx))
    expect(gate.pending, `レシピ${ids[i]} の削除を送っている`).toBe(1)
    gates.push(gate)
  }
  await ctx.router.push(listUrl)
  await settle(6)
  return { ctx, gates }
}
export async function inFlightDelete(api: FakeApi, me: FakeUser, id: number, listUrl: string) {
  const { ctx, gates } = await inFlightDeletes(api, me, [id], listUrl)
  return { ctx, gate: gates[0] }
}
/** parent のアレンジを投稿して送っている間に、一覧 listUrl へ移った状態にする。返事は gate が止めている（届くと一覧に、番号 [parent] つきの合図が来る） */
export async function inFlightArrangePost(api: FakeApi, me: FakeUser, parentId: number, listUrl: string, opts: { timeout?: boolean; beforeLeave?: () => void } = {}) {
  asParent(api, parentId)
  const ctx = await mountAt(`/recipes/new?parent=${parentId}`, { api, user: me })
  await settle(4)
  // 一覧の題名の形（レシピ NN）にそろえる：titles(ctx) の件数が、カードの数と合う
  await ctx.fill({ title: 'レシピ99' })
  // opts.timeout：返事が 30 秒（偽の時計）たっても来ない。時間切れの 1 秒あとに、サーバーだけが処理を済ませる（呼ぶ前に vi.useFakeTimers を）
  const gate = opts.timeout ? null : api.hold(isCreateCall)
  if (opts.timeout) api.hangUntilTimeout(isCreateCall, { processAfterMs: 1000 })
  await ctx.press('投稿する')
  if (gate) expect(gate.pending, 'アレンジの投稿を送っている').toBe(1)
  else expect(api.createCalls(), 'アレンジの投稿を送っている').toHaveLength(1)
  expect(api.createCalls()[0].body.parentRecipeId, '送った親の番号').toBe(parentId)
  // 一覧を開く直前に呼ぶ（一覧の最初の読み込みを止めたいとき。ログインのあとの一覧の読み込みを巻き込まないため、mountAt より後に仕込む）
  opts.beforeLeave?.()
  await goTo(ctx, listUrl)
  return { ctx, gate }
}
