// マイ記録（`/me`）の 4 つのタブ：続きの目印が一巡する返事（X → Y → X …）で、無限に読み続けない（3-3 ②-2 の再レビュー 1 回目・必須 1。設計書 2.2 節「読み進め」・G10）。
// 決まり：そのタブの一覧で、すでに読んだ目印がまた返ったら、読めない返事として扱う（「つづきを読み込めませんでした」と「もう一度読む」。先頭から読み直すと読んだ目印は忘れる）。
// 行が 0 件で続きが残っている場面（全件外した）に、続きの返事が毎回「0 件・別の目印」でも、読み続けないこと。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { settle, click } from './testing/harness'
import { mineWorld, seedTabList, openMe, meRows, needRemoveBtn, panelHas, moreBtn, retryBtns, tabReads, tabBody, needMore, needReload, isTabMoreRead, isTabHeadRead, ALL_ME_TABS, type MineTab } from './testing/mineScenes'
import { json } from './testing/fakeApi'
import { MINE_LOADING, MINE_MORE_FAIL, MINE_MORE, mineEmpty } from './mineText'

vi.setConfig({ testTimeout: 60000 })
afterEach(() => {
  vi.useRealTimers()
})

const Y = '777777'

describe('続きの目印が一巡する（X → Y → X）：続きの要求はちょうど 2 回で止まり、失敗として出る（4 つのタブ）', () => {
  it.each(ALL_ME_TABS.map((t) => [t] as const))('%s', async (tab: MineTab) => {
    const w = mineWorld()
    const list = seedTabList(w, tab, tab === 'stories' ? 3 : 45)
    // 物語は外す道がない：サーバーが「0 件・続きあり（目印 X）」の先頭を返したものとして作る
    const x = tab === 'stories' ? '999999' : String(tabBody(w.api, tab, w.me).nextBefore)
    // 続きの返事は、いつも「0 件」で、目印だけが X → Y → X → Y … と一巡する（開く前に仕掛ける：物語は開いてすぐ続きを読む）
    const cursorFor = (before: unknown) => (before === x ? Y : x)
    const asBody = (before: unknown) => (tab === 'stories' || tab === 'revenge' ? Number(cursorFor(before)) : cursorFor(before))
    w.api.intercept(isTabMoreRead(tab), (req) => json(200, { items: [], nextBefore: asBody(req.query.before) }), { times: 200 })
    if (tab === 'stories') w.api.intercept(isTabHeadRead(tab), () => json(200, { items: [], nextBefore: Number(x) }), { times: 1 })
    const ctx = await openMe(w, tab)
    if (tab !== 'stories') {
      expect(meRows(ctx, tab), '前提：先頭の 20 件が出ている').toEqual(list.ids.slice(0, 20))
      for (const id of list.ids.slice(0, 20)) {
        click(needRemoveBtn(ctx, tab, id))
        await settle(8)
      }
    }
    await settle(40)
    const reads = () => tabReads(w.api, tab).filter((r) => r.query.before !== undefined)
    // X を読む（返事は Y）→ Y を読む（返事は X ＝ すでに読んだ目印）→ そこで止まる。ちょうど 2 回
    expect(reads().map((r) => String(r.query.before)), '続きの要求は、X・Y の 2 回で止まる').toEqual([x, Y])
    expect(panelHas(ctx, MINE_MORE_FAIL), '「つづきを読み込めませんでした」').toBe(true)
    expect(retryBtns(ctx), '「もう一度読む」がちょうど 1 つ').toHaveLength(1)
    expect(panelHas(ctx, MINE_LOADING), '読み込み中の表示は消える').toBe(false)
    expect(panelHas(ctx, mineEmpty(tab)), '続きが残っているので、空の文は出さない').toBe(false)
    expect(moreBtn(ctx), `「${MINE_MORE}」を同時に出さない`).toBeNull()
    // 「もう一度読む」を押しても、Y の返事がまた X：押した 1 回だけ読み、また失敗として出る（読み続けない）
    click(retryBtns(ctx)[0])
    await settle(40)
    expect(reads(), '押した 1 回だけ増える').toHaveLength(3)
    expect(panelHas(ctx, MINE_MORE_FAIL)).toBe(true)
    expect(retryBtns(ctx)).toHaveLength(1)
  })
})

describe('先頭から読み直すと、読んだ目印は忘れる：同じ目印の続きを、また普通に読める（4 つのタブ）', () => {
  // 目印の「読んだ」は、その一覧（先頭から読み直すまで）の中だけ。読み直したあとの同じ目印を、一巡と取りちがえて失敗にしない
  it.each(ALL_ME_TABS.map((t) => [t] as const))('%s：もっと見る × 2 → 先頭から読み直す → もっと見る（読んだ目印が、続きの返事に出る）', async (tab: MineTab) => {
    const w = mineWorld()
    const list = seedTabList(w, tab, 65)
    const ctx = await openMe(w, tab)
    for (let i = 0; i < 2; i++) {
      click(needMore(ctx))
      await settle(10)
    }
    expect(meRows(ctx, tab), '前提：続きを 2 回読んで 60 件').toEqual(list.ids.slice(0, 60))
    click(needReload(ctx))
    await settle(10)
    expect(meRows(ctx, tab), '先頭の 20 件に閉じた').toEqual(list.ids.slice(0, 20))
    click(needMore(ctx))
    await settle(10)
    // 読み直す前に、2 ページ目の目印（Y）を読んでいる。読み直したあとの続きの返事の目印も Y：忘れていなければ、一巡と取りちがえて失敗にしてしまう
    expect(panelHas(ctx, MINE_MORE_FAIL), '読み直したあとなので、同じ目印の返事を失敗にしない').toBe(false)
    expect(meRows(ctx, tab), '続きがまた出る').toEqual(list.ids.slice(0, 40))
    expect(tabReads(w.api, tab).filter((r) => r.query.before !== undefined), '続きの要求は 3 回').toHaveLength(3)
  })
})
