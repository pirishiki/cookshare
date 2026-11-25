// マイ記録（`/me`）の 4 つのタブで、「全件外して行が 0 件になったのに、続き（nextBefore）が残っている」とき（3-3 ②-2 のレビュー指摘 4）。
// 決まり（設計書 2.2 節「読み進め」の末尾・G10）：空の文（「リベンジ待ちはありません」など）と「もっと見る」を同時に出さず、続きを自動で読む（返事が 0 件で目印が進んでいれば、また読む。同じ目印・読んだことのある目印・失敗・札切れで止まる）。
// 目印が一巡する返事（X → Y → X）は mine-cursor-loop.test.ts が確かめる。
// 表 A・B の「全件外して空」のマスは、一覧の全マスの表（mine-list-matrix.test.ts・mine-revenge-matrix.test.ts）と外す・戻すの全マスの表（mine-dismiss-matrix.test.ts）が確かめる。
// ここは、4 つのタブ（物語を含む）× 続きの結果（成功・失敗・札切れ）× 離れる、を同じ部品（testing/mineEmptyScenes.ts）で流す。
// 実装（MineTabPanel.vue）は見ずに、設計書だけから書いた。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { settle, click } from './testing/harness'
import { mineWorld, seedTabList, openMe, meRows, needRemoveBtn, panelHas, moreBtn, retryBtns, tabReads, isTabMoreRead, ALL_ME_TABS } from './testing/mineScenes'
import { json } from './testing/fakeApi'
import { runEmptied, type EmptiedRes } from './testing/mineEmptyScenes'
import { MINE_LOADING, MINE_MORE_FAIL, mineEmpty } from './mineText'

vi.setConfig({ testTimeout: 60000 })
afterEach(() => {
  vi.useRealTimers()
})

const RESULTS: EmptiedRes[] = ['ok', 'fail', 'expired']

describe('全件外して空・続きあり：空の文を出さず、続きを自動で読む（4 つのタブ。返事に行がある・失敗・札切れの場面なので 1 回で終わる）', () => {
  it.each(ALL_ME_TABS.flatMap((t) => RESULTS.map((r) => [t, r] as const)))('%s：続きの自動読みの結果＝%s', async (tab, res) => {
    // 続きの要求の数：成功・札切れ＝1・失敗＝2（失敗のあと「もう一度読む」を押した 1 回を足す）
    expect(await runEmptied(tab, res, false)).toBe(res === 'fail' ? 2 : 1)
  })
})

describe('全件外して空・続きあり：続きを読んでいる間に離れる（4 つのタブ）', () => {
  it.each(ALL_ME_TABS.flatMap((t) => RESULTS.map((r) => [t, r] as const)))('%s：離れたあとに届く返事＝%s', async (tab, res) => {
    // 離れたあとに届いた返事で、続きを増やさない（どの結果でも 1）
    expect(await runEmptied(tab, res, true)).toBe(1)
  })
})

describe('対：一部だけ外したとき・最後まで読んで本当に 0 件のときは、今までどおり', () => {
  it('19 件だけ外した（行が 1 件残っている）：続きを自動で読まない。「もっと見る」は出る', async () => {
    const w = mineWorld()
    const list = seedTabList(w, 'revenge', 45)
    const ctx = await openMe(w, 'revenge')
    for (const id of list.ids.slice(0, 19)) {
      click(needRemoveBtn(ctx, 'revenge', id))
      await settle(8)
    }
    expect(meRows(ctx, 'revenge')).toEqual([list.ids[19]])
    expect(tabReads(w.api, 'revenge').filter((r) => r.query.before !== undefined), '続きを読んでいない').toHaveLength(0)
    expect(moreBtn(ctx), '「もっと見る」が出る').not.toBeNull()
    expect(panelHas(ctx, mineEmpty('revenge'))).toBe(false)
    expect(panelHas(ctx, MINE_LOADING)).toBe(false)
  })

  it('全部で 3 件・全件外した（続きなし）：空の文を出す。続きを読まない', async () => {
    const w = mineWorld()
    const list = seedTabList(w, 'revenge', 3)
    const ctx = await openMe(w, 'revenge')
    const gate = w.api.hold(isTabMoreRead('revenge'))
    for (const id of list.ids) {
      click(needRemoveBtn(ctx, 'revenge', id))
      await settle(8)
    }
    expect(meRows(ctx, 'revenge')).toEqual([])
    expect(panelHas(ctx, mineEmpty('revenge')), '本当に 0 件なので、空の文を出す').toBe(true)
    expect(gate.pending, '続きを読まない').toBe(0)
    expect(panelHas(ctx, MINE_LOADING)).toBe(false)
    expect(moreBtn(ctx)).toBeNull()
  })

  it('続きを自動で読んだ返事も 0 件で、続きの目印が進まない（壊れたサーバー）：読み続けず、失敗として扱う（無限に要求しない）', async () => {
    const w = mineWorld()
    const list = seedTabList(w, 'revenge', 45)
    const ctx = await openMe(w, 'revenge')
    // 続きの返事を、いつも「0 件・同じ目印」にする
    const cursor = w.api.revengeBody(w.me).nextBefore
    w.api.intercept(isTabMoreRead('revenge'), () => json(200, { items: [], nextBefore: cursor }), { times: 50 })
    for (const id of list.ids.slice(0, 20)) {
      click(needRemoveBtn(ctx, 'revenge', id))
      await settle(8)
    }
    await settle(30)
    const n = tabReads(w.api, 'revenge').filter((r) => r.query.before !== undefined).length
    expect(n, '同じ目印の続きは、ちょうど 1 回だけ読む（0 回でも、繰り返しでもない）').toBe(1)
    expect(panelHas(ctx, MINE_MORE_FAIL), '失敗として「つづきを読み込めませんでした」を出す').toBe(true)
    expect(retryBtns(ctx), '「もう一度読む」がちょうど 1 つ').toHaveLength(1)
    expect(panelHas(ctx, MINE_LOADING), '読み込み中の表示は消える').toBe(false)
    expect(panelHas(ctx, mineEmpty('revenge')), '空の文は出さない（続きが残っているのに「ない」と言わない）').toBe(false)
  })
})
