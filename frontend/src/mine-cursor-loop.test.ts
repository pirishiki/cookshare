// マイ記録（`/me`）の 4 つのタブ：続きの目印が一巡する返事（X → Y → X …）で、無限に読み続けない（3-3 ②-2 の再レビュー 1 回目・必須 1。設計書 2.2 節「読み進め」・G10）。
// 決まり：そのタブの一覧で、すでに読んだ目印がまた返ったら、読めない返事として扱う（「つづきを読み込めませんでした」と「もう一度読む」。先頭から読み直すと読んだ目印は忘れる）。
// 行が 0 件で続きが残っている場面（全件外した）に、続きの返事が毎回「0 件・別の目印」でも、読み続けないこと。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { settle, click } from './testing/harness'
import { mineWorld, seedTabList, openMe, meRows, needRemoveBtn, needRestoreBtn, logoutInPlace, loginInPlace, panelHas, moreBtn, retryBtns, tabReads, tabBody, needMore, needReload, isTabMoreRead, isTabHeadRead, ALL_ME_TABS, type MineTab } from './testing/mineScenes'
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

// ---------------------------------------------------------------- 再レビュー 2 回目の推奨 2（変異 A・C）・任意 4
// 読んだ目印（readCursors）を忘れるのは「先頭から読み直すとき」＝ loadHead の先頭。読み直す道は reloadHead（「先頭から読み直す」・「もう一度読む」）だけではない：
//   戻す成功のあと・読み直し直し（redo）・別の人 B が入ったあと（watch(me)）も loadHead を通る。どの道でも、読んだ目印を忘れて、同じ目印の続きをまた普通に読める。
// 変異 A（`readCursors.clear()` を loadHead から外して reloadHead だけに置く）で、下の 3 つの describe が落ちる。

const asCursor = (tab: MineTab, v: string | null) => (v === null ? null : tab === 'stories' || tab === 'revenge' ? Number(v) : v)
type W = ReturnType<typeof mineWorld>
const moreReadsOf = (w: W, tab: MineTab) => tabReads(w.api, tab).filter((r) => r.query.before !== undefined)
const headReadsOf = (w: W, tab: MineTab) => tabReads(w.api, tab).filter((r) => r.query.before === undefined)
const WITH_REMOVE = ['revenge', 'staples', 'wants'] as const

describe('戻す成功のあと（loadHead）：読んだ目印は忘れる。続きの目印がまた同じでも、普通に読める（物語は戻すがない）', () => {
  it.each(WITH_REMOVE.map((t) => [t] as const))('%s：もっと見る × 2 → 外す → 戻す → もっと見る', async (tab) => {
    const w = mineWorld()
    const list = seedTabList(w, tab, 65)
    const ctx = await openMe(w, tab)
    for (let i = 0; i < 2; i++) {
      click(needMore(ctx))
      await settle(10)
    }
    expect(meRows(ctx, tab), '前提：続きを 2 回読んで 60 件').toEqual(list.ids.slice(0, 60))
    click(needRemoveBtn(ctx, tab, list.ids[0]))
    await settle(10)
    click(needRestoreBtn(ctx, tab, list.ids[0]))
    await settle(10)
    expect(headReadsOf(w, tab), '前提：戻したあとに、先頭から読み直した（開いたとき 1 回 + 戻したあと 1 回）').toHaveLength(2)
    expect(meRows(ctx, tab), '前提：先頭の 20 件に閉じた').toHaveLength(20)
    click(needMore(ctx))
    await settle(10)
    expect(panelHas(ctx, MINE_MORE_FAIL), '読み直したあとなので、同じ目印の返事を失敗にしない').toBe(false)
    expect(meRows(ctx, tab), '続きがまた出る').toHaveLength(40)
    expect(moreReadsOf(w, tab), '続きの要求は 3 回（読み直す前の 2 回 + あとの 1 回）').toHaveLength(3)
  })
})

describe('読み直し直し（redo）のあと（loadHead）：読んだ目印は忘れる（物語は外す・戻すがない）', () => {
  it.each(WITH_REMOVE.map((t) => [t] as const))('%s：戻すの読み直しの返事を待つ間に別の行を外す → 返事は捨てられて読み直し直す → もっと見る', async (tab) => {
    const w = mineWorld()
    const list = seedTabList(w, tab, 65)
    const ctx = await openMe(w, tab)
    for (let i = 0; i < 2; i++) {
      click(needMore(ctx))
      await settle(10)
    }
    expect(moreReadsOf(w, tab), '前提：続きを 2 回読んだ').toHaveLength(2)
    click(needRemoveBtn(ctx, tab, list.ids[0]))
    await settle(10)
    // 戻すの読み直し（先頭からの読み）を止めておく
    const gate = w.api.hold(isTabHeadRead(tab), { times: 1 })
    click(needRestoreBtn(ctx, tab, list.ids[0]))
    await settle(10)
    expect(gate.pending, '前提：戻したあとの先頭からの読み直しが止まっている').toBe(1)
    // 止まっている間に、別の行の外すが成功する（読み直しの返事は、成功より古い中身になる）
    click(needRemoveBtn(ctx, tab, list.ids[1]))
    await settle(10)
    gate.releaseAll()
    await settle(15)
    expect(headReadsOf(w, tab), '読み直しの返事は捨てられ、もう 1 回読み直した（開いたとき・戻したあと・読み直し直しの 3 回）').toHaveLength(3)
    expect(gate.pending).toBe(0)
    // 別の行を外したので、読み直したあとの一覧の目印は、読み直す前の目印（X・Y）とずれている。そこで、続きの返事を「0 件・目印 Y」にして、
    // 読み直す前に読んだ目印（Y）が、読み直したあとの一覧で「初めて読む目印」になる形を作る（忘れていなければ、一巡と取りちがえて失敗にしてしまう）
    const y = String(moreReadsOf(w, tab)[1].query.before)
    w.api.intercept(isTabMoreRead(tab), () => json(200, { items: [], nextBefore: asCursor(tab, y) }), { times: 1 })
    click(needMore(ctx))
    await settle(10)
    expect(panelHas(ctx, MINE_MORE_FAIL), '読み直し直したあとなので、同じ目印の返事を失敗にしない').toBe(false)
    expect(moreReadsOf(w, tab), '続きの要求は 3 回（読み直す前の 2 回 + あとの 1 回）').toHaveLength(3)
    expect(moreBtn(ctx), '続きの目印が進んだので、「もっと見る」がまた出る').not.toBeNull()
    expect(retryBtns(ctx)).toHaveLength(0)
  })
})

describe('別の人 B が入ったあと（watch(me) の loadHead）：A の読んだ目印は B の一覧に持ちこさない（4 つのタブ）', () => {
  it.each(ALL_ME_TABS.map((t) => [t] as const))('%s：A が目印 X・Y を読む → ログアウト → 同じ画面のまま B がログイン（B の先頭は 0 件・目印 X）→ 続きの返事が目印 Y でも失敗にしない', async (tab) => {
    const w = mineWorld()
    seedTabList(w, tab, 65)
    const ctx = await openMe(w, tab)
    for (let i = 0; i < 2; i++) {
      click(needMore(ctx))
      await settle(10)
    }
    const [x, y] = moreReadsOf(w, tab).map((r) => String(r.query.before))
    expect(moreReadsOf(w, tab), '前提：A は目印 X・Y の 2 つを読んだ').toHaveLength(2)
    expect(x).not.toBe(y)
    await logoutInPlace(ctx)
    // B の一覧：先頭は 0 件・続きあり（目印 X）。X の続きは 0 件・目印 Y。Y の続きは 0 件・続きなし。A が読んだ目印と同じ値が、B の一覧では「初めて読む目印」になる
    w.api.intercept(isTabHeadRead(tab), () => json(200, { items: [], nextBefore: asCursor(tab, x) }), { times: 1 })
    w.api.intercept(
      isTabMoreRead(tab),
      (req) => json(200, { items: [], nextBefore: String(req.query.before) === x ? asCursor(tab, y) : null }),
      { times: 10 },
    )
    await loginInPlace(ctx, w.other)
    await settle(30)
    expect(moreReadsOf(w, tab).map((r) => String(r.query.before)), 'B の続きの要求は X・Y（A のあとに続けて 2 回）').toEqual([x, y, x, y])
    expect(panelHas(ctx, MINE_MORE_FAIL), 'A の読んだ目印を持ちこして、B の続きを失敗にしない').toBe(false)
    expect(retryBtns(ctx)).toHaveLength(0)
    expect(panelHas(ctx, mineEmpty(tab)), '本当に 0 件なので空の文').toBe(true)
  })
})

describe('手動の「もっと見る」：行がある返事で、続きの目印が読んだ目印に戻ったら、その返事は使わず失敗として出す（変異 C。4 つのタブ）', () => {
  it.each(ALL_ME_TABS.map((t) => [t] as const))('%s', async (tab: MineTab) => {
    const w = mineWorld()
    const list = seedTabList(w, tab, 65)
    const ctx = await openMe(w, tab)
    expect(meRows(ctx, tab), '前提：先頭の 20 件').toEqual(list.ids.slice(0, 20))
    const x = String(tabBody(w.api, tab, w.me).nextBefore)
    // 2 ページ目を、行つきで返す。ただし続きの目印は、いま読んだ目印 X（読んだ目印に戻る）
    const page2 = tabBody(w.api, tab, w.me, x) as { items: unknown[]; nextBefore: unknown }
    expect(page2.items.length, '前提：返事に行がある').toBeGreaterThan(0)
    w.api.intercept(isTabMoreRead(tab), () => json(200, { items: page2.items, nextBefore: asCursor(tab, x) }), { times: 1 })
    click(needMore(ctx))
    await settle(10)
    expect(panelHas(ctx, MINE_MORE_FAIL), '「つづきを読み込めませんでした」').toBe(true)
    expect(meRows(ctx, tab), '読めない返事の行は出さない（すでに出した 20 件のまま）').toEqual(list.ids.slice(0, 20))
    expect(retryBtns(ctx), '「もう一度読む」がちょうど 1 つ').toHaveLength(1)
    expect(moreBtn(ctx), `「${MINE_MORE}」を同時に出さない`).toBeNull()
    expect(moreReadsOf(w, tab), '続きの要求は 1 回（読み続けない）').toHaveLength(1)
    // 対：「もう一度読む」を押すと、本物の返事が返り、続きが出る（失敗に固定されない）
    click(retryBtns(ctx)[0])
    await settle(10)
    expect(panelHas(ctx, MINE_MORE_FAIL)).toBe(false)
    expect(meRows(ctx, tab), '押し直しで続きが出る').toEqual(list.ids.slice(0, 40))
  })
})
