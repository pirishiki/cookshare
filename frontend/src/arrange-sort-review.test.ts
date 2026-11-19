// 一覧の帯と合図：画面の PR の最初のレビューと直しの再レビュー（2026-11-19）の指摘で足した場面 LS51〜LS56
// （screen-design-arrange.md 9 節の「読み進める間の帯と合図」の題と、状態の表 K3・K13）。
// 合図はどれも本物の道で起こす（削除・投稿・編集を送ってから一覧へ移り、返事を届ける。arrange-sort-signal.test.ts と同じ作り）。
// 待つのは時間でなく合図（hold・settle・偽の時計）。「ない」を確かめるテストには、同じ場面に「ある」の対を置く。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle } from './testing/harness'
import { isCreateCall, type FakeRequest } from './testing/fakeApi'
import {
  SORTS, ALL_SORTS, MORE, RETRY, LOAD_FAIL,
  isHeadOf, isContOf, isDeleteOf, headCount,
  name, titles, cardText, hasBand, alertBoxes, moreButton,
  expectRead, expectFocusOnCard, focusAndClick,
  seedNew, seedPattern, asParent, goTo, frameDelete,
  inFlightDelete, inFlightDeletes,
  type SortKey,
} from './testing/listScenes'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

/** 新 25（新しい順・更新順）か、ア 25（アレンジが多い順） */
const seed25 = (s: SortKey) => (s === 'arranged' ? seedPattern(25) : seedNew(25))
const settleMore = async (ctx: Awaited<ReturnType<typeof mountAt>>) => {
  await ctx.press(MORE)
  await settle(6)
}

// ---------------------------------------------------------------- LS51・LS56 の仕込み
// 先頭の 1 件の子の数：新しい順・更新順はレシピ25 を 0→2、アレンジが多い順は id 24 を 5→6（並びは変わらない）
const target = (s: SortKey) => (s === 'arranged' ? { id: 24, from: 5, to: 6 } : { id: 25, from: 0, to: 2 })

/**
 * 親のないレシピ01 の削除が時間切れ（サーバーは 1 秒あとに済ませる）。5 秒・15 秒の listCheck の取り直しを 2 本とも待たせた状態まで。
 * failSecond を渡すと、5 秒の 1 本目だけを待たせ、15 秒の 2 本目はその場で失敗させる（LS56 ①：あとから送ったほうが先に失敗）
 */
async function twoChecksHeld(s: SortKey, failSecond?: 'network' | 'html') {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { api, me } = seed25(s)
    const ctx = await mountAt('/recipes/1', { api, user: me })
    await ctx.press('削除する')
    api.hangUntilTimeout(isDeleteOf(1), { processAfterMs: 1000 })
    await ctx.press(frameDelete(ctx))
    await goTo(ctx, SORTS[s].url)
    expectRead(api, s)
    expect(titles(ctx)).toHaveLength(20)
    await vi.advanceTimersByTimeAsync(30_001) // 時間切れ → すぐの listVersion（K12 の読み直し）
    await settle(8)
    await vi.advanceTimersByTimeAsync(1_000) // サーバーが削除を済ませる
    const g = api.hold(isHeadOf(s), { times: failSecond ? 1 : 2 })
    await vi.advanceTimersByTimeAsync(4_000) // 時間切れから 5 秒：1 本目
    await settle(8)
    expect(g.pending, '5 秒の取り直し（1 本目）を待たせている').toBe(1)
    // 2 本目だけを失敗させる（1 本目は hold が取ったあとなので、ここから後の先頭の要求だけに効く）
    if (failSecond) api.failHeadRefetch(failSecond)
    const h = headCount(api, s)
    await vi.advanceTimersByTimeAsync(10_000) // 時間切れから 15 秒：2 本目
    await settle(8)
    expect(headCount(api, s), '15 秒の取り直し（2 本目）を送った').toBe(h + 1)
    if (!failSecond) expect(g.pending, '15 秒の取り直し（2 本目）も待たせている').toBe(2)
    return { api, ctx, g }
}
/** 1 本目の返事を、変わる前の中身（古い数）にして届ける */
const oldBody = (s: SortKey) => (body: any) => {
  const t = target(s)
  return { ...body, items: body.items.map((x: any) => (x.id === t.id ? { ...x, childCount: t.from } : x)) }
}

// ================================================================ LS51：古い取り直しの返事で差しかえない（K13）
describe('LS51: 先頭だけ出しているときに、そっと取り直しが 2 本重なり、1 本目の返事が 2 本目より後に届く（K13。3 つの並び）', () => {
  it.each(ALL_SORTS)('LS51: %s：2 本目（新しい中身）を先に届けて差しかえたあと、1 本目（古い中身）が届いても、印は新しい数のまま（古い返事で差しかえない）。帯は出ない', async (_n, s) => {
    const { api, ctx, g } = await twoChecksHeld(s)
    const t = target(s)
    api.setChildCount(t.id, t.to)
    g.releaseLast() // 2 本目を先に
    await settle(8)
    expect(cardText(ctx, name(t.id)), '先に：2 本目で差しかえた').toContain(`アレンジ${t.to}件`)
    g.releaseMapped(oldBody(s)) // 1 本目（変わる前に読まれた中身）が後から届く
    await settle(8)
    expect(cardText(ctx, name(t.id)), '古い返事で差しかえない').toContain(`アレンジ${t.to}件`)
    expect(titles(ctx)).toHaveLength(20)
    expect(hasBand(ctx, s)).toBe(false)
  })
  it.each(ALL_SORTS)('LS51（対）: %s：順に届けば（1 本目＝古い中身、2 本目＝新しい中身）、最後は新しい数で差しかえる', async (_n, s) => {
    const { api, ctx, g } = await twoChecksHeld(s)
    const t = target(s)
    api.setChildCount(t.id, t.to)
    g.releaseMapped(oldBody(s))
    await settle(8)
    g.release()
    await settle(8)
    expect(cardText(ctx, name(t.id)), '新しい数で差しかえる').toContain(`アレンジ${t.to}件`)
    expect(titles(ctx)).toHaveLength(20)
    expect(hasBand(ctx, s)).toBe(false)
  })
})

// ================================================================ LS56：あとから送った取り直しが失敗しても、先に送った読める返事は使う（K13）
describe('LS56: そっと取り直しが 2 本重なり、あとから送ったほうが失敗、先に送ったほうが読める（K13。3 つの並び）', () => {
  const FAILS: ['network' | 'html', string][] = [
    ['network', '通信切れ'],
    ['html', '読めない返事（HTML）'],
  ]
  const cases = ALL_SORTS.flatMap(([n, s]) => FAILS.map(([k, label]) => [n, label, s, k] as [string, string, SortKey, 'network' | 'html']))

  it.each(cases)('LS56 ①: %s：15 秒の取り直しが先に失敗（%s）、そのあと 5 秒の取り直しが読める → 5 秒の返事で差しかえ、新しい数の印', async (_n, _l, s, kind) => {
    const { api, ctx, g } = await twoChecksHeld(s, kind)
    const t = target(s)
    expect(cardText(ctx, name(t.id)), '先に：まだ古い数').not.toContain(`アレンジ${t.to}件`)
    api.setChildCount(t.id, t.to)
    g.release() // 5 秒の取り直し（先に送ったほう）が、あとから読める
    await settle(8)
    expect(cardText(ctx, name(t.id)), '先に送ったほうの読める返事で差しかえる').toContain(`アレンジ${t.to}件`)
    expect(titles(ctx)).toHaveLength(20)
    expect(hasBand(ctx, s)).toBe(false)
    expect(alertBoxes(ctx, SORTS[s].red)).toHaveLength(0)
    expect(ctx.has(LOAD_FAIL)).toBe(false)
  })
  it.each(ALL_SORTS)('LS56 ②: %s：5 秒の取り直しが先に読め、そのあと 15 秒の取り直しが通信切れ → 5 秒の返事で差しかえたまま', async (_n, s) => {
    const { api, ctx, g } = await twoChecksHeld(s)
    const t = target(s)
    api.setChildCount(t.id, t.to)
    g.release() // 5 秒の取り直し（先に送ったほう）が先に読める
    await settle(8)
    expect(cardText(ctx, name(t.id)), '先に送ったほうでも、まだ新しい返事が届いていなければ差しかえる').toContain(`アレンジ${t.to}件`)
    g.fail() // 15 秒の取り直しが通信切れ
    await settle(8)
    expect(cardText(ctx, name(t.id)), '差しかえたまま').toContain(`アレンジ${t.to}件`)
    expect(titles(ctx)).toHaveLength(20)
    expect(hasBand(ctx, s)).toBe(false)
    expect(alertBoxes(ctx, SORTS[s].red)).toHaveLength(0)
    expect(ctx.has(LOAD_FAIL)).toBe(false)
  })
})

// ================================================================ LS52：K3 でも消えたレシピを外す
describe('LS52: 読み直し中に削除の合図が来て、送り直した読み直しが失敗（K3。3 つの並び）', () => {
  it.each(ALL_SORTS)('LS52: %s：レシピ10 の削除で読み直し中に、レシピ09 の削除の合図 → 読み直しを送り直す。送り直しが通信切れでも、2 つとも一覧から外れている（18 件）', async (_n, s) => {
    const { api, me } = seed25(s)
    const { ctx, gates } = await inFlightDeletes(api, me, [10, 9], SORTS[s].url)
    expectRead(api, s)
    expect(titles(ctx), '先に：返事の前は 20 件').toHaveLength(20)
    expect(titles(ctx)).toContain(name(10))
    expect(titles(ctx), '先に：レシピ09 は出ている').toContain(name(9))
    const g = api.hold(isHeadOf(s), { times: 2 })
    gates[0].release() // K12：消えたレシピ10 を外し、読み直し（待たせる）
    await settle(8)
    expect(g.pending, '読み直しを待っている').toBe(1)
    expect(titles(ctx)).not.toContain(name(10))
    const h = headCount(api, s)
    gates[1].release() // K3：読み直し中の合図 → 送り直す
    await settle(8)
    expect(headCount(api, s), '読み直しを送り直した').toBe(h + 1)
    g.release() // 先に送った読み直しの返事（使わない）
    await settle(8)
    g.fail() // 送り直した読み直しが通信切れ
    await settle(8)
    expect(alertBoxes(ctx, LOAD_FAIL), '上に赤「読み込めませんでした」').toHaveLength(1)
    expect(ctx.buttons(RETRY).length).toBeGreaterThan(0)
    expect(titles(ctx), '消えたレシピを一覧に残さない').not.toContain(name(9))
    expect(titles(ctx)).toHaveLength(18)
  })
})

// ================================================================ LS53：投稿・編集の画面にいたまま時間切れ
describe('LS53: 投稿・編集の画面にいたまま時間切れになり、すぐ一覧へ移る（新しい順。新 25）', () => {
  const isPut25 = (r: FakeRequest) => r.method === 'PUT' && r.path === '/api/recipes/25'

  it('LS53 ①: レシピ25 を親にしたアレンジの投稿が時間切れ → 一覧へ移る → サーバーが済ませたあと、5 秒の取り直しで、レシピ99 が先頭・レシピ25 に「アレンジ 1 件」', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { api, me } = seedNew(25)
    asParent(api, 25)
    const ctx = await mountAt('/recipes/new?parent=25', { api, user: me })
    await settle(4)
    await ctx.fill({ title: 'レシピ99' })
    api.hangUntilTimeout(isCreateCall, { processAfterMs: 1000 })
    await ctx.press('投稿する')
    await vi.advanceTimersByTimeAsync(30_001)
    await settle(8)
    expect(ctx.pathname(), '投稿の画面のまま').toBe('/recipes/new')
    expect(ctx.has('保存できたか分かりません'), '「分からない」の帯').toBe(true)
    await goTo(ctx, '/')
    expectRead(api, 'created')
    expect(titles(ctx)).toHaveLength(20)
    expect(titles(ctx), 'サーバーはまだ作っていない').not.toContain(name(99))
    await vi.advanceTimersByTimeAsync(1_000) // サーバーが投稿を済ませる
    expect(api.recipes.some((r) => r.title === 'レシピ99')).toBe(true)
    api.setChildCount(25, 1)
    const h = headCount(api, 'created')
    await vi.advanceTimersByTimeAsync(4_000) // 時間切れから 5 秒
    await settle(8)
    expect(headCount(api, 'created'), '5 秒の listCheck で先頭をそっと取り直す').toBe(h + 1)
    expect(titles(ctx)[0], '新しいレシピが先頭に出る').toBe(name(99))
    expect(cardText(ctx, name(25)), '親の「アレンジ 1 件」').toContain('アレンジ1件')
    expect(hasBand(ctx, 'created')).toBe(false)
  })

  it('LS53 ②: 編集（レシピ25 の題を「レシピ98」に）が時間切れ → 一覧へ移る → 5 秒の取り直しで、題が「レシピ98」に変わる', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { api, me } = seedNew(25)
    const ctx = await mountAt('/recipes/25/edit', { api, user: me })
    await settle(4)
    await ctx.fill({ title: 'レシピ98' })
    api.hangUntilTimeout(isPut25, { processAfterMs: 1000 })
    await ctx.press('保存する')
    await vi.advanceTimersByTimeAsync(30_001)
    await settle(8)
    expect(ctx.pathname(), '編集の画面のまま').toBe('/recipes/25/edit')
    await goTo(ctx, '/')
    expectRead(api, 'created')
    expect(titles(ctx)[0], 'サーバーはまだ直していない').toBe(name(25))
    await vi.advanceTimersByTimeAsync(1_000) // サーバーが保存を済ませる
    const h = headCount(api, 'created')
    await vi.advanceTimersByTimeAsync(4_000) // 時間切れから 5 秒
    await settle(8)
    expect(headCount(api, 'created'), '5 秒の listCheck で先頭をそっと取り直す').toBe(h + 1)
    expect(titles(ctx)[0], '直した題が出る').toBe(name(98))
    expect(titles(ctx)).not.toContain(name(25))
  })

  it('LS53（対）: 確かに断られた投稿（400）では、一覧へ移って 15 秒進めても、先頭の要求は増えない', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { api, me } = seedNew(25)
    asParent(api, 25)
    const ctx = await mountAt('/recipes/new?parent=25', { api, user: me })
    await settle(4)
    await ctx.fill({ title: 'レシピ99' })
    api.replyCreate(400, 'invalid_input', 'タイトルを入れてください', { title: 'タイトルを入れてください' })
    await ctx.press('投稿する')
    await settle(8)
    expect(api.createCalls(), '投稿を送った').toHaveLength(1)
    expect(ctx.pathname()).toBe('/recipes/new')
    await goTo(ctx, '/')
    expectRead(api, 'created')
    const h = headCount(api, 'created')
    await vi.advanceTimersByTimeAsync(15_001)
    await settle(8)
    expect(headCount(api, 'created'), '5 秒・15 秒の取り直しはない').toBe(h)
  })
})

// ================================================================ LS54：読めない返事（items の 1 件が壊れている）
describe('LS54: 読めない返事：items の 1 件が壊れている（3 つの並び。新 25・ア 25）', () => {
  const BROKEN: [string, (x: any) => unknown][] = [
    ['中身が null', () => null],
    ['中身が数', () => 5],
    ['中身が文字列', () => 'x'],
    ['id が文字列', (x) => ({ ...x, id: String(x.id) })],
    ['id が 0', (x) => ({ ...x, id: 0 })],
    ['id が負', (x) => ({ ...x, id: -1 })],
    ['id が小数', (x) => ({ ...x, id: 1.5 })],
    ['title が数', (x) => ({ ...x, title: 25 })],
    ['title が欠け', (x) => {
      const { title: _t, ...rest } = x
      return rest
    }],
  ]
  const cases = ALL_SORTS.flatMap(([n, s]) => BROKEN.map(([b, f]) => [n, b, s, f] as [string, string, SortKey, (x: any) => unknown]))
  /** 返事の i 番目の 1 件を壊す */
  const breakAt = (f: (x: any) => unknown, i: number) => (body: any) => ({ ...body, items: body.items.map((x: any, j: number) => (j === i ? f(x) : x)) })

  it.each(cases)('LS54 先頭: %s・%s：画面いっぱいの「読み込めませんでした」＋「もう一度読み込む」（壊れた 1 件だけを外して出さない）', async (_n, _b, s, f) => {
    const { api } = seed25(s)
    const g = api.hold(isHeadOf(s))
    const ctx = await mountAt(SORTS[s].url, { api })
    expect(g.pending, '先頭を待たせている').toBe(1)
    g.releaseMapped(breakAt(f, 3))
    await settle(8)
    expect(ctx.has(LOAD_FAIL)).toBe(true)
    expect(ctx.buttons(RETRY)).toHaveLength(1)
    expect(titles(ctx), '1 件だけ外して出さない').toHaveLength(0)
  })
  it.each(cases)('LS54 続き: %s・%s：出ている 20 件はそのまま、一覧の下に「読み込めませんでした」＋「もう一度読み込む」（続きは付けない）', async (_n, _b, s, f) => {
    const { api } = seed25(s)
    const ctx = await mountAt(SORTS[s].url, { api })
    expectRead(api, s)
    expect(titles(ctx)).toHaveLength(20)
    const gC = api.hold(isContOf(s))
    await settleMore(ctx)
    expect(gC.pending).toBe(1)
    gC.releaseMapped(breakAt(f, 0))
    await settle(8)
    expect(titles(ctx), '続きは付けない').toHaveLength(20)
    expect(alertBoxes(ctx, LOAD_FAIL)).toHaveLength(1)
    expect(ctx.buttons(RETRY)).toHaveLength(1)
    expect(moreButton(ctx), '「さらに読み込む」は「もう一度読み込む」に変わる').toBeNull()
  })
  it.each(cases.filter(([, , s]) => s !== 'created'))('LS54 取り直し: %s・%s：「さらに読み込む」の先頭の取り直しが壊れている → 赤が 1 つ（続きは付く）', async (_n, _b, s, f) => {
    const { api } = seed25(s)
    const ctx = await mountAt(SORTS[s].url, { api })
    expectRead(api, s)
    const gH = api.hold(isHeadOf(s))
    await settleMore(ctx)
    expect(titles(ctx), '続きは付く').toHaveLength(25)
    gH.releaseMapped(breakAt(f, 0))
    await settle(8)
    expect(alertBoxes(ctx, SORTS[s].red)).toHaveLength(1)
    expect(titles(ctx)).toHaveLength(25)
  })
  it.each(cases)('LS54 listVersion のそっと取り直し（K14）: %s・%s：読み進めた 25 件でレシピ03 の削除の合図 → 壊れた取り直し。帯も赤も出ず、一覧はレシピ03 だけ外れた 24 件のまま', async (_n, _b, s, f) => {
    const { api, me } = seed25(s)
    const { ctx, gate } = await inFlightDelete(api, me, 3, SORTS[s].url)
    expectRead(api, s)
    await settleMore(ctx)
    expect(titles(ctx), '先に：読み進めた 25 件').toHaveLength(25)
    const before = titles(ctx).filter((x) => x !== name(3))
    const cardBefore = cardText(ctx, name(s === 'arranged' ? 24 : 25))
    // 先頭の 1 件の値を変えておく：壊れた返事を使ってしまうと、比べる値が変わって帯が出る（偽の合格にしない）
    api.setChildCount(s === 'arranged' ? 24 : 25, s === 'arranged' ? 9 : 4)
    const gH = api.hold(isHeadOf(s))
    gate.release()
    await settle(8)
    expect(gH.pending, '合図で先頭をそっと取り直している').toBe(1)
    gH.releaseMapped(breakAt(f, 1))
    await settle(8)
    expect(hasBand(ctx, s), '壊れた返事で帯を出さない').toBe(false)
    expect(alertBoxes(ctx, SORTS[s].red)).toHaveLength(0)
    expect(ctx.has(LOAD_FAIL)).toBe(false)
    expect(titles(ctx), 'レシピ03 だけが外れ、並びは変わらない').toEqual(before)
    expect(cardText(ctx, name(s === 'arranged' ? 24 : 25)), '印も変えない').toBe(cardBefore)
  })
  it.each(cases)('LS54 listVersion の読み直し（K12）: %s・%s：先頭 20 件だけのときにレシピ03 の削除の合図 → 壊れた読み直し。一覧は 20 件のまま差しかえず、帯は出ず、上に赤「読み込めませんでした」', async (_n, _b, s, f) => {
    const { api, me } = seed25(s)
    const { ctx, gate } = await inFlightDelete(api, me, 3, SORTS[s].url)
    expectRead(api, s)
    const before = titles(ctx)
    expect(before, '先に：先頭 20 件').toHaveLength(20)
    const gH = api.hold(isHeadOf(s))
    gate.release()
    await settle(8)
    expect(gH.pending, '合図で先頭から読み直している').toBe(1)
    gH.releaseMapped(breakAt(f, 1))
    await settle(8)
    expect(titles(ctx), '壊れた返事で差しかえない').toEqual(before)
    expect(hasBand(ctx, s)).toBe(false)
    expect(alertBoxes(ctx, LOAD_FAIL), 'K12 の読み直しの失敗と同じ').toHaveLength(1)
    expect(ctx.buttons(RETRY)).toHaveLength(1)
  })
  it.each(ALL_SORTS)('LS54（対）: %s：listVersion のそっと取り直し（K14）が壊れていなければ、先頭の値の変化で帯が出る（上の「出ない」が、取り直しを使わないからではないことの確かめ）', async (_n, s) => {
    const { api, me } = seed25(s)
    const { ctx, gate } = await inFlightDelete(api, me, 3, SORTS[s].url)
    expectRead(api, s)
    await settleMore(ctx)
    expect(titles(ctx)).toHaveLength(25)
    api.setChildCount(s === 'arranged' ? 24 : 25, s === 'arranged' ? 9 : 4)
    gate.release()
    await settle(8)
    expect(hasBand(ctx, s)).toBe(true)
  })
  it.each(ALL_SORTS)('LS54（対）: %s：壊れていない返事では、先頭・続き・取り直しのどれも失敗にならない', async (_n, s) => {
    const { api } = seed25(s)
    const ctx = await mountAt(SORTS[s].url, { api })
    expectRead(api, s)
    expect(titles(ctx)).toHaveLength(20)
    await settleMore(ctx)
    expect(titles(ctx)).toHaveLength(25)
    expect(ctx.has(LOAD_FAIL)).toBe(false)
    expect(alertBoxes(ctx, SORTS[s].red)).toHaveLength(0)
  })
})

// ================================================================ LS55：「さらに読み込む」の印の行き先は、付ける直前の件数で決める
describe('LS55: 「さらに読み込む」を待つ間に、出ているレシピが削除の合図で 1 件外れる（3 つの並び）', () => {
  it.each(ALL_SORTS)('LS55: %s：続きを届けると 24 件・「さらに読み込む」が消え、印は新しく出た最初のカード（レシピ05）', async (_n, s) => {
    const { api, me } = seed25(s)
    const { ctx, gate } = await inFlightDelete(api, me, 10, SORTS[s].url)
    expectRead(api, s)
    expect(titles(ctx)).toHaveLength(20)
    const gC = api.hold(isContOf(s))
    focusAndClick(ctx.get(MORE))
    await settle(6)
    expect(gC.pending, '続きを待っている').toBe(1)
    gate.release() // 削除の合図：レシピ10 が外れる
    await settle(8)
    expect(titles(ctx), '待つ間に 1 件外れた').toHaveLength(19)
    gC.release()
    await settle(8)
    expect(titles(ctx)).toHaveLength(24)
    expect(moreButton(ctx)).toBeNull()
    expectFocusOnCard(ctx, name(5)) // レシピ04 に飛ばない
  })
})
