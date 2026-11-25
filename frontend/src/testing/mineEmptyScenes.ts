// 「全件外して行が 0 件になったのに、続き（nextBefore）が残っている」場面の実行部品（3-3 ②-2 のレビュー指摘 4。設計書 2.2 節の「読み進め」・2.3 節の A・B の「全件外して空」）。
// 決まり（設計書 2.2 節「読み進め」の末尾）：行が 0 件で nextBefore が残っているときは、「リベンジ待ちはありません」などの空の文を出さず、
// 続きを自動で読む（返事が 0 件で目印が進んでいれば、また読む。同じ目印・読んだことのある目印・失敗・札切れで止まる。この部品の場面は、返事に行がある・失敗・札切れなので 1 回で終わる。読み込み中の表示を出す。失敗したら「つづきを読み込めませんでした」と「もう一度読む」。「もっと見る」は同時に出さない）。
// 一覧の全マスの表（mine-list-matrix.test.ts・mine-revenge-matrix.test.ts）と、外す・戻すの全マスの表（mine-dismiss-matrix.test.ts）が、ここの部品で 1 マスずつ確かめる。
// 実装（MineTabPanel.vue）は見ずに、設計書だけから書いた。
import { expect } from 'vitest'
import { settle, click } from './harness'
import { MSG, json } from './fakeApi'
import {
  mineWorld, seedTabList, openMe, mePath, meRows, meNotes, needRemoveBtn, moreBtn, retryBtns, panelHas, isTabMoreRead, isTabHeadRead, tabReads, meTraceCount, urlOf, type MineTab,
} from './mineScenes'
import { MINE_LOADING, MINE_MORE_FAIL, MINE_MORE, mineEmpty } from '../mineText'

/** 続きの自動読みの結果：ok＝成功・fail＝通信切れ・expired＝札切れ（取り直しもだめ） */
export type EmptiedRes = 'ok' | 'fail' | 'expired'

const unauthorized = { code: 'unauthorized', detail: MSG.unauthorized }
const moreReads = (w: { api: Parameters<typeof tabReads>[0] }, tab: MineTab) => tabReads(w.api, tab).filter((r) => r.query.before !== undefined)

/** 空の文も「もっと見る」も出ていないこと（同時に出ない）。読み込み中の表示が出ているかは loading で指定する */
export function expectNoEmptyAndNoMore(ctx: Parameters<typeof panelHas>[0], tab: MineTab, why: string) {
  expect(panelHas(ctx, mineEmpty(tab)), `${why}：空の文を出さない`).toBe(false)
  expect(moreBtn(ctx), `${why}：「${MINE_MORE}」を同時に出さない`).toBeNull()
}

/**
 * 全件外して空・続きあり。tab は 4 つのどれでも：
 *  - 定番・作りたい・リベンジ待ち：45 件を入れ、先頭の 20 件を 1 つずつ外して空にする（最後の 1 件で続きの自動読みが始まる）
 *  - 物語：外す道がない（読むだけ）ので、サーバーが「0 件・続きあり」の先頭を返したものとして作る（本物のサーバーは返さないが、画面は読めた返事をそのまま扱う）
 * res：続きの自動読みの結果。left：続きを読んでいる間に別の画面へ移る。
 * 戻り値：最後までに送った「続き」の要求の数（成功・札切れ・離れた＝1・失敗して「もう一度読む」を押した＝2。呼ぶ側のテストが、この数でも縛る）
 */
export async function runEmptied(tab: MineTab, res: EmptiedRes, left: boolean): Promise<number> {
  const w = mineWorld()
  const list = seedTabList(w, tab, tab === 'stories' ? 3 : 45)
  const gate = w.api.hold(isTabMoreRead(tab)) // 続きの読みは、止めておく
  let ctx: Awaited<ReturnType<typeof openMe>>
  let removedCount = 0
  if (tab === 'stories') {
    // 先頭の返事を「0 件・続きあり」にする（1 回だけ）。続きの返事は、サーバーのとおり
    w.api.intercept(isTabHeadRead(tab), () => json(200, { items: [], nextBefore: 999999 }), { times: 1 })
    ctx = await openMe(w, tab)
    await settle(8)
  } else {
    ctx = await openMe(w, tab)
    expect(meRows(ctx, tab), '前提：先頭の 20 件が出ている').toEqual(list.ids.slice(0, 20))
    for (const id of list.ids.slice(0, 20)) {
      expect(gate.pending, '最後の 1 件を外すまでは、続きを読まない').toBe(0)
      click(needRemoveBtn(ctx, tab, id))
      await settle(8)
      removedCount++
    }
    expect(meRows(ctx, tab), '前提：20 件を全部外して、行が 0 件').toEqual([])
    expect(meNotes(ctx, tab), '前提：外した 20 件の「戻す」の一言が出ている').toHaveLength(20)
  }
  // 行が 0 件で、続きが残っている：空の文も「もっと見る」も出さず、続きを 1 回だけ自動で読む（読み込み中の表示を出す）
  expect(gate.pending, '続きを自動で読んでいる（要求が止まっている）').toBe(1)
  expect(moreReads(w, tab), '続きの要求は 1 回だけ').toHaveLength(1)
  expect(panelHas(ctx, MINE_LOADING), '読み込み中の表示').toBe(true)
  expectNoEmptyAndNoMore(ctx, tab, '読んでいる間')

  if (left) {
    // 読んでいる間に離れる：離れた先に何も混ぜない・返事で読み直さない。戻ると、新しい画面は先頭から
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
    if (res === 'ok') gate.releaseAll()
    else if (res === 'fail') gate.fail()
    else {
      w.api.revokeAllSessions() // 取り直しもだめ
      gate.respond(401, unauthorized)
    }
    await settle(8)
    expect(ctx.pathname(), '離れた先のまま（札切れでも、ログイン画面へ動かさない）').toBe(urlOf(w.r2))
    expect(meTraceCount(ctx), '離れた先に /me の部品はない').toBe(0)
    expect(moreReads(w, tab), '離れたあとの返事で、さらに読まない').toHaveLength(1)
    if (res === 'expired') return moreReads(w, tab).length
    await ctx.router.push(mePath(tab))
    await settle(10)
    if (tab !== 'stories') expect(meRows(ctx, tab), '戻ると新しい画面は、サーバーの先頭').toEqual(list.ids.slice(20, 40))
    else expect(meRows(ctx, tab)).toEqual(list.ids)
    expect(panelHas(ctx, mineEmpty(tab))).toBe(false)
    return moreReads(w, tab).length
  }
  if (res === 'ok') {
    gate.releaseAll()
    await settle(10)
    if (tab !== 'stories') {
      expect(meRows(ctx, tab), '続きの中身が出る（外した 20 件の次の 20 件）').toEqual(list.ids.slice(20, 40))
      expect(moreBtn(ctx), '続きがまだあれば「もっと見る」が出る').not.toBeNull()
      expect(meNotes(ctx, tab), '外した行の「戻す」の一言は、続きの読み込みで消えない').toHaveLength(removedCount)
    } else {
      expect(meRows(ctx, tab), '続きの中身（物語）が出る').toEqual(list.ids)
      expect(moreBtn(ctx)).toBeNull()
    }
    expect(panelHas(ctx, MINE_LOADING), '読み終えたら、読み込み中の表示を消す').toBe(false)
    expect(panelHas(ctx, mineEmpty(tab))).toBe(false)
    expect(moreReads(w, tab), '続きの自動読みは 1 回で終わる').toHaveLength(1)
  } else if (res === 'fail') {
    gate.fail()
    await settle(10)
    expect(panelHas(ctx, MINE_MORE_FAIL), '「つづきを読み込めませんでした」').toBe(true)
    expect(retryBtns(ctx), '「もう一度読む」がちょうど 1 つ').toHaveLength(1)
    expect(panelHas(ctx, MINE_LOADING), '読み込み中の表示は消える').toBe(false)
    expectNoEmptyAndNoMore(ctx, tab, '続きが失敗したあと')
    expect(moreReads(w, tab), '失敗のあと、勝手に読み続けない（繰り返さない）').toHaveLength(1)
    await settle(20)
    expect(moreReads(w, tab)).toHaveLength(1)
    // 「もう一度読む」を押すと、続きを読み直す（今度は成功）
    gate.remove()
    click(retryBtns(ctx)[0])
    await settle(10)
    expect(moreReads(w, tab), '押した 1 回だけ読む').toHaveLength(2)
    expect(panelHas(ctx, MINE_MORE_FAIL)).toBe(false)
    if (tab !== 'stories') expect(meRows(ctx, tab)).toEqual(list.ids.slice(20, 40))
    else expect(meRows(ctx, tab)).toEqual(list.ids)
  } else {
    w.api.revokeAllSessions() // 取り直しもだめ
    gate.respond(401, unauthorized)
    await settle(10)
    expect(ctx.pathname(), '札切れは、ログイン画面へ').toBe('/login')
    expect(ctx.query().redirect, '戻る先は同じ /me?tab=…').toBe(mePath(tab))
    const settled = moreReads(w, tab).length
    await settle(20)
    expect(moreReads(w, tab), '読み続けない').toHaveLength(settled)
  }
  return moreReads(w, tab).length
}
