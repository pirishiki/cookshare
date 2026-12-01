// 3-4 の画面：一覧の ♡ の数は「更新があります」の帯のために比べない（2026-11-28、最初のレビュー R1。ユーザー決定 B）。
// 決まりの本体は docs/screen-design-arrange.md の 9 節「比べる値」。♡ はほかの人がよく押すので、比べると読み進めるたびに帯が出すぎる。
// 先頭 1 ページだけのときのそっと差しかえ（表示する値の全部）には、今までどおり ♡ の数も入る。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle } from './testing/harness'
import { SORTS, ALL_SORTS, MORE, name, titles, cardText, hasBand, expectRead, seedNew, seedPattern, inFlightDelete, type SortKey } from './testing/listScenes'
import { favoriteCountCard } from './socialText'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

const seed25 = (s: SortKey) => (s === 'arranged' ? seedPattern(25) : seedNew(25))
/** 先頭の 1 件目（新しい順・更新順はレシピ25、アレンジが多い順はレシピ24） */
const topId = (s: SortKey) => (s === 'arranged' ? 24 : 25)

describe('一覧の帯：♡ の数だけの変化では帯を出さない', () => {
  it.each(ALL_SORTS)('%s：読み進めた 25 件で、先頭のレシピに別の人が ♡ を付けたあと合図で先頭を取り直しても、帯は出ない', async (_n, s) => {
    const { api, me, rs } = seed25(s)
    const { ctx, gate } = await inFlightDelete(api, me, 3, SORTS[s].url)
    expectRead(api, s)
    await ctx.press(MORE)
    await settle(6)
    expect(titles(ctx), '先に：読み進めた 25 件').toHaveLength(25)
    const top = rs.find((r) => r.id === topId(s))!
    api.seedMine('favorite', api.seedUser(), top)
    gate.release()
    await settle(8)
    expect(hasBand(ctx, s)).toBe(false)
  })

  it.each(ALL_SORTS)('%s（対）：同じ仕込みで、先頭のタイトルが変われば帯が出る（上の「出ない」が、取り直しを使わないからではない）', async (_n, s) => {
    const { api, me, rs } = seed25(s)
    const { ctx, gate } = await inFlightDelete(api, me, 3, SORTS[s].url)
    expectRead(api, s)
    await ctx.press(MORE)
    await settle(6)
    const top = rs.find((r) => r.id === topId(s))!
    api.seedMine('favorite', api.seedUser(), top)
    top.title = `${name(topId(s))} 改`
    gate.release()
    await settle(8)
    // アレンジが多い順は、タイトルも帯のためには比べない（9 節）。新しい順・更新順だけが帯を出す
    expect(hasBand(ctx, s)).toBe(s !== 'arranged')
  })

  // 3 つの並びとも（アレンジが多い順もふくむ。S37。2026-11-28、再レビュー 1 回目の F9：前は新しい順だけを流していた）
  it.each(ALL_SORTS)('%s：先頭 1 ページだけのときは、♡ の数の変化もそっと差しかえる（表示する値の全部で比べる）。帯は出さない', async (_n, s) => {
    const { api, me, rs } = seed25(s)
    const { ctx, gate } = await inFlightDelete(api, me, 3, SORTS[s].url)
    expectRead(api, s)
    expect(titles(ctx), '先に：先頭 20 件だけ').toHaveLength(20)
    expect(cardText(ctx, name(topId(s))), '前提：まだ ♡ の数は出ていない').not.toContain('♡')
    api.seedMine('favorite', api.seedUser(), rs.find((r) => r.id === topId(s))!)
    gate.release()
    await settle(8)
    expect(cardText(ctx, name(topId(s)))).toContain(favoriteCountCard(1).replace(/\s/g, '')) // cardText は空白を詰める
    expect(hasBand(ctx, s)).toBe(false)
  })
})
