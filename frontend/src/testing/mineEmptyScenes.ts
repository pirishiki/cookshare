// 「全件外して行が 0 件になったのに、続き（nextBefore）が残っている」場面の実行部品（3-3 ②-2 のレビュー指摘 4。設計書 2.2 節の「読み進め」・2.3 節の A・B の「全件外して空」）。
// 決まり（設計書 2.2 節「読み進め」の末尾）：行が 0 件で nextBefore が残っているときは、「リベンジ待ちはありません」などの空の文を出さず、
// 続きを自動で読む（返事が 0 件で目印が進んでいれば、また読む。同じ目印・読んだことのある目印・失敗・札切れで止まる。この部品の場面は、返事に行がある・失敗・札切れなので 1 回で終わる。読み込み中の表示を出す。失敗したら「つづきを読み込めませんでした」と「もう一度読む」。「もっと見る」は同時に出さない）。
// 一覧の全マスの表（mine-list-matrix.test.ts・mine-revenge-matrix.test.ts）と、外す・戻すの全マスの表（mine-dismiss-matrix.test.ts）が、ここの部品で 1 マスずつ確かめる。
// 実装（MineTabPanel.vue）は見ずに、設計書だけから書いた。
import { expect } from 'vitest'
import { settle, click } from './harness'
import { MSG, json } from './fakeApi'
import {
  mineWorld, seedTabList, openMe, mePath, meRows, meNotes, needRemoveBtn, moreBtn, retryBtns, panelHas, isTabMoreRead, isTabHeadRead, tabReads, meTraceCount, urlOf,
  needReload, tabHead, pressRestoreHeld, pressUndoHeld, type MineTab,
} from './mineScenes'
import { kindOfTab } from '../mineText'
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
/** 空にする前の読み方（一覧の表の読み方の軸と同じ値）と、続きの自動読みの返事と「戻す」の成功の順番（none＝戻すを押さない） */
export type EmptiedOpts = { read?: 'open' | 'more' | 'head' | 'moreFailHead'; order?: 'none' | 'before' | 'after' }

/**
 * 2026-11-27：読み方（続き・先頭から・続きの失敗のあとの先頭から）と、順番（続きを自動で読んでいる間に、外した行の一言の「戻す」を押し、
 * その成功が自動読みの返事の前か・あとか）を足した（「ありえない」の除きすぎを直した。前は「開く × 順番なし」だけを流していた）。
 * 順番「あと」（戻すの成功が先）：自動読みの返事（成功より古い）は捨てて、先頭から読み直す。札切れなら、捨てる返事でもログイン画面へ（S34）。
 * 順番「前」（自動読みの返事が先）：その返事を当てたあと、戻すの成功で先頭から読み直す（札切れなら、もうログイン画面にいる）
 */
export async function runEmptied(tab: MineTab, res: EmptiedRes, left: boolean, opts: EmptiedOpts = {}): Promise<number> {
  const read = opts.read ?? 'open'
  const order = opts.order ?? 'none'
  if (tab === 'stories' && (read !== 'open' || order !== 'none')) throw new Error('物語は外す・戻すがないので、開く × 順番なしだけ')
  const w = mineWorld()
  const list = seedTabList(w, tab, tab === 'stories' ? 3 : 45)
  let ctx: Awaited<ReturnType<typeof openMe>>
  let removedCount = 0
  // 空にする行と、その次に読む続き（続きまで読んでから空にすると、40 件を外して、次は 41〜45 件目）
  const shownIds = read === 'more' ? list.ids.slice(0, 40) : list.ids.slice(0, 20)
  const nextIds = read === 'more' ? list.ids.slice(40, 45) : list.ids.slice(20, 40)
  let gate: ReturnType<typeof w.api.hold>
  let moreBefore = 0
  if (tab === 'stories') {
    gate = w.api.hold(isTabMoreRead(tab)) // 続きの読みは、止めておく
    // 先頭の返事を「0 件・続きあり」にする（1 回だけ）。続きの返事は、サーバーのとおり
    w.api.intercept(isTabHeadRead(tab), () => json(200, { items: [], nextBefore: 999999 }), { times: 1 })
    ctx = await openMe(w, tab)
    await settle(8)
  } else {
    ctx = await openMe(w, tab)
    expect(meRows(ctx, tab), '前提：先頭の 20 件が出ている').toEqual(list.ids.slice(0, 20))
    if (read !== 'open') {
      // 読み方の前置き：続き（40 件）・続きのあとに先頭から（20 件に閉じる）・続きの失敗のあとに先頭から
      if (read === 'moreFailHead') {
        const down = w.api.networkDown(isTabMoreRead(tab))
        click(moreBtn(ctx))
        await settle(8)
        down.remove()
        expect(panelHas(ctx, MINE_MORE_FAIL), '前提：続きが失敗した').toBe(true)
      } else {
        click(moreBtn(ctx))
        await settle(8)
        expect(meRows(ctx, tab), '前提：続きまで読んだ').toEqual(list.ids.slice(0, 40))
      }
      if (read !== 'more') {
        click(needReload(ctx))
        await settle(8)
        expect(meRows(ctx, tab), '前提：先頭から読み直して 20 件').toEqual(list.ids.slice(0, 20))
      }
    }
    moreBefore = moreReads(w, tab).length // 前置きで読んだ続きの数（空にする前に控える）
    gate = w.api.hold(isTabMoreRead(tab)) // 続きの自動読みは、止めておく
    for (const id of shownIds) {
      expect(gate.pending, '最後の 1 件を外すまでは、続きを読まない').toBe(0)
      click(needRemoveBtn(ctx, tab, id))
      await settle(8)
      removedCount++
    }
    expect(meRows(ctx, tab), `前提：${shownIds.length} 件を全部外して、行が 0 件`).toEqual([])
    expect(meNotes(ctx, tab), `前提：外した ${shownIds.length} 件の「戻す」の一言が出ている`).toHaveLength(shownIds.length)
  }
  // 行が 0 件で、続きが残っている：空の文も「もっと見る」も出さず、続きを 1 回だけ自動で読む（読み込み中の表示を出す）
  expect(gate.pending, '続きを自動で読んでいる（要求が止まっている）').toBe(1)
  const autoReads = () => moreReads(w, tab).length - moreBefore // 空にしたあとに送った「続き」の要求の数
  expect(autoReads(), '続きの自動読みの要求は 1 回だけ').toBe(1)
  expect(panelHas(ctx, MINE_LOADING), '読み込み中の表示').toBe(true)
  expectNoEmptyAndNoMore(ctx, tab, '読んでいる間')
  const nextShown = tab === 'stories' ? list.ids : nextIds
  const hasMoreAfter = tab !== 'stories' && read !== 'more' // 続きの 1 ページのあとにも続きがあるか（続きまで読んで 40 件を外したときは、41〜45 件目で終わり）
  if (order !== 'none') return runEmptiedOrdered({ ctx, w, tab, res, left, order, gate, nextIds, autoReads, removedCount })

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
    expect(autoReads(), '離れたあとの返事で、さらに読まない').toBe(1)
    if (res === 'expired') return autoReads()
    await ctx.router.push(mePath(tab))
    await settle(10)
    expect(meRows(ctx, tab), '戻ると新しい画面は、サーバーの先頭').toEqual(nextShown)
    expect(panelHas(ctx, mineEmpty(tab))).toBe(false)
    return autoReads()
  }
  if (res === 'ok') {
    gate.releaseAll()
    await settle(10)
    expect(meRows(ctx, tab), '続きの中身が出る（外した行の次の分）').toEqual(nextShown)
    if (hasMoreAfter) expect(moreBtn(ctx), '続きがまだあれば「もっと見る」が出る').not.toBeNull()
    else expect(moreBtn(ctx), '続きがもうなければ「もっと見る」は出ない').toBeNull()
    if (tab !== 'stories') expect(meNotes(ctx, tab), '外した行の「戻す」の一言は、続きの読み込みで消えない').toHaveLength(removedCount)
    expect(panelHas(ctx, MINE_LOADING), '読み終えたら、読み込み中の表示を消す').toBe(false)
    expect(panelHas(ctx, mineEmpty(tab))).toBe(false)
    expect(autoReads(), '続きの自動読みは 1 回で終わる').toBe(1)
  } else if (res === 'fail') {
    gate.fail()
    await settle(10)
    expect(panelHas(ctx, MINE_MORE_FAIL), '「つづきを読み込めませんでした」').toBe(true)
    expect(retryBtns(ctx), '「もう一度読む」がちょうど 1 つ').toHaveLength(1)
    expect(panelHas(ctx, MINE_LOADING), '読み込み中の表示は消える').toBe(false)
    expectNoEmptyAndNoMore(ctx, tab, '続きが失敗したあと')
    expect(autoReads(), '失敗のあと、勝手に読み続けない（繰り返さない）').toBe(1)
    await settle(20)
    expect(autoReads()).toBe(1)
    // 「もう一度読む」を押すと、続きを読み直す（今度は成功）
    gate.remove()
    click(retryBtns(ctx)[0])
    await settle(10)
    expect(autoReads(), '押した 1 回だけ読む').toBe(2)
    expect(panelHas(ctx, MINE_MORE_FAIL)).toBe(false)
    expect(meRows(ctx, tab)).toEqual(nextShown)
  } else {
    w.api.revokeAllSessions() // 取り直しもだめ
    gate.respond(401, unauthorized)
    await settle(10)
    expect(ctx.pathname(), '札切れは、ログイン画面へ').toBe('/login')
    expect(ctx.query().redirect, '戻る先は同じ /me?tab=…').toBe(mePath(tab))
    const settled = autoReads()
    await settle(20)
    expect(autoReads(), '読み続けない').toBe(settled)
  }
  return autoReads()
}

/**
 * 続きを自動で読んでいる間に、外した行の一言の「戻す」を押す（外した最初の行）。戻すの返事は 204（成功）。
 * order＝after：戻すの成功が先（自動読みの返事は、成功より古いので捨てる）。before：自動読みの返事が先。
 * left：戻すを押したあと、両方の返事の前に離れる（離れた先に何も混ぜない。戻ると、サーバーの先頭）
 */
async function runEmptiedOrdered(o: {
  ctx: Awaited<ReturnType<typeof openMe>>
  w: ReturnType<typeof mineWorld>
  tab: MineTab
  res: EmptiedRes
  left: boolean
  order: 'before' | 'after'
  gate: ReturnType<ReturnType<typeof mineWorld>['api']['hold']>
  nextIds: number[]
  autoReads: () => number
  removedCount: number
}): Promise<number> {
  const { ctx, w, tab, res, left, order, gate, autoReads } = o
  const kind = tab === 'revenge' ? null : kindOfTab(tab as 'staples' | 'wants')
  const restored = meNotes(ctx, tab)[0] // 外した最初の行（一言に「戻す」がある）
  const rg = kind ? await pressRestoreHeld(ctx, w.api, kind, restored) : await pressUndoHeld(ctx, w.api, restored)
  if (left) {
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
  }
  const answerAuto = async () => {
    if (res === 'ok') gate.respond(200, staleMore)
    else if (res === 'fail') gate.fail()
    else {
      w.api.revokeAllSessions()
      gate.respond(401, unauthorized)
    }
    await settle(10)
  }
  // 自動読みの返事の中身は、押した時点のもの（戻すの成功より古い）
  const held = gate.requests[0]
  const staleMore = await (await w.api.fetch(`${held.path}${held.search}`)).json()
  if (order === 'after') {
    rg.release()
    await settle(10)
  }
  await answerAuto()
  if (order === 'before') {
    rg.release()
    await settle(10)
  }
  if (left) {
    expect(ctx.pathname(), '離れた先のまま（札切れでも、ログイン画面へ動かさない）').toBe(urlOf(w.r2))
    expect(meTraceCount(ctx), '離れた先に /me の部品はない').toBe(0)
    if (res === 'expired') return autoReads()
    await ctx.router.push(mePath(tab))
    await settle(10)
    expect(meRows(ctx, tab), '戻ると新しい画面は、サーバーの先頭（戻した行もふくむ）').toEqual(tabHead(w.api, tab, w.me))
    return autoReads()
  }
  if (res === 'expired') {
    // 札切れ：捨てる返事（成功より古い）でも、札そのものが使えないので、ログイン画面へ（S34）
    expect(ctx.pathname(), '札切れは、ログイン画面へ').toBe('/login')
    expect(ctx.query().redirect, '戻る先は同じ /me?tab=…').toBe(mePath(tab))
    return autoReads()
  }
  // 戻すが成功した：先頭から読み直す（自動読みの返事が先なら、それを当てたあとに読み直す。あとなら、古い返事は捨てる）
  expect(meRows(ctx, tab), '終わりの一覧は、サーバーの先頭（戻した行が出る）').toEqual(tabHead(w.api, tab, w.me))
  expect(meRows(ctx, tab)).toContain(restored)
  expect(panelHas(ctx, MINE_MORE_FAIL), '古い返事の失敗の一言を出さない').toBe(false)
  expect(panelHas(ctx, MINE_LOADING)).toBe(false)
  expect(panelHas(ctx, mineEmpty(tab))).toBe(false)
  return autoReads()
}
