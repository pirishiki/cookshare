// マイ記録（`/me`）の 4 つのタブ：「全件外して行が 0 件・続きあり」で、続きを自動で読んでいる最中（G10）に別の出来事が重なる窓（3-3 ②-2 の再レビュー 1 回目・推奨 3）。
// 表 A（一覧の読み込み）・表 B（外す・戻す）の「全件外して空（続きあり）」のマスに、状況を足した形（出来事 × 結果 × 状況 × 対象）：
//   出来事＝戻す（成功）・先頭から読み直す・人が変わる（ログアウト → 同じ画面のままログインし直す）・ログアウト（ログインし直さない窓）・タブ替え
//   結果＝先頭の読み直しが「0 件・続きあり」を返す（また自動読みが要る形）・続きの返事が「0 件・続きなし」（本当に 0 件）
//   状況＝自動読みの最中（要求が止まっている）  対象＝4 つのタブ（戻すは物語にない。物語は外す・戻すがない）
// 守ること（設計書 2.2 節「読み進め」の G10・2.3 節）：
//  - 読み直しが 0 件・続きありを返したら、また自動で読む（次の読みがちょうど 1 回だけ出る）。読み直しの前に出した古い要求の返事では、読み込み中の表示を消さない・行を出さない。
//  - 読み直しの途中（headLoading）は stuckEmpty が偽。読み直しが終わった時点で真に変わり、そこで次の読みが出る（途中で真になると、続きを読む関数が「読み直し中」で何もせず、
//    あとは真のまま変わらないので、続きを読まない＝読み込み中の表示が出たまま止まる。`!headLoading.value` を外す変異で落ちる）。
//  - ログアウトの窓（人が誰もいない）では読まない。タブを替えて戻っても、要求を増やさない。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { settle, click } from './testing/harness'
import {
  mineWorld, seedTabList, openMe, meRows, meNotes, needRemoveBtn, needRestoreBtn, needReload, panelHas, moreBtn, tabReads, tabBtn, mePath, isTabMoreRead, isTabHeadRead, logoutInPlace, loginInPlace,
  ALL_ME_TABS, kindOfTab, type MineTab,
} from './testing/mineScenes'
import { json } from './testing/fakeApi'
import { MINE_LOADING, mineEmpty } from './mineText'

vi.setConfig({ testTimeout: 60000 })
afterEach(() => {
  vi.useRealTimers()
})

type World = ReturnType<typeof mineWorld>
const moreReads = (w: World, tab: MineTab) => tabReads(w.api, tab).filter((r) => r.query.before !== undefined)

/** いまの時点の、前の人 A（w.me）の一覧の本文（{ items, nextBefore }）。偽のサーバーから直に取る（札は要らない・呼び出しの記録に残らない） */
function bodyOfPreviousUser(w: World, tab: MineTab, before?: string): { items: unknown[]; nextBefore: unknown } {
  // before：止めてある古い要求が持つ目印。先頭ページの本文だと、続きの目印が「すでに読んだ目印」に戻り、読めない返事として捨てられて、行の漏れが見えない
  if (tab === 'revenge') return w.api.revengeBody(w.me, before)
  if (tab === 'stories') return w.api.storiesBody(w.me, before)
  return w.api.mineBody(kindOfTab(tab), w.me, before)
}

/** 続きを自動で読んでいる最中まで進める（要求は止めておく）。読み直しの返事は「0 件・続きあり」にしておけるよう、openMe の前後で仕掛ける */
async function reachInFlight(tab: MineTab) {
  const w = mineWorld()
  const list = seedTabList(w, tab, tab === 'stories' ? 3 : 45)
  const gate = w.api.hold(isTabMoreRead(tab), { times: 2 }) // 古い要求と、読み直しのあとの要求の 2 つまで止める
  if (tab === 'stories') w.api.intercept(isTabHeadRead(tab), () => json(200, { items: [], nextBefore: 999999 }), { times: 1 })
  const ctx = await openMe(w, tab)
  if (tab === 'stories') await settle(8)
  else {
    for (const id of list.ids.slice(0, 20)) {
      click(needRemoveBtn(ctx, tab, id))
      await settle(8)
    }
  }
  expect(meRows(ctx, tab), '前提：行が 0 件').toEqual([])
  expect(gate.pending, '前提：続きを自動で読んでいる（要求が止まっている）').toBe(1)
  expect(moreReads(w, tab), '前提：続きの要求は 1 回').toHaveLength(1)
  expect(panelHas(ctx, MINE_LOADING), '前提：読み込み中の表示').toBe(true)
  return { w, list, gate, ctx }
}
type InFlight = Awaited<ReturnType<typeof reachInFlight>>

/** 先頭からの読み直しの返事を、次の 1 回だけ「0 件・続きあり」にする（また自動で読む形） */
const headStuckOnce = (w: World, tab: MineTab) => w.api.intercept(isTabHeadRead(tab), () => json(200, { items: [], nextBefore: 888888 }), { times: 1 })

/**
 * 読み直しが終わって 0 件・続きありになったあと：次の続きの読みがちょうど 1 回だけ出る（古い要求と合わせて 2 回）。
 * 古い要求の返事では読み込み中の表示を消さない・行を出さない。新しい要求の返事（0 件・続きなし）で、読み込み中の表示が消えて空の文が出る
 */
async function expectReadsAgainOnce({ w, gate, ctx }: InFlight, tab: MineTab, oldReply: 'empty' | 'rowsOfPrevious' = 'empty') {
  await settle(10)
  expect(moreReads(w, tab), '続きの要求は、古いもの 1 回 + 読み直しのあとの 1 回＝ちょうど 2 回').toHaveLength(2)
  expect(gate.pending, '古い要求と新しい要求の 2 つが止まっている').toBe(2)
  expect(panelHas(ctx, MINE_LOADING), '読み込み中の表示（読み直しのあとの自動読みの間）').toBe(true)
  expect(panelHas(ctx, mineEmpty(tab))).toBe(false)
  expect(moreBtn(ctx)).toBeNull()
  // 古い要求（読み直しの前に出したもの）の返事：使わない。読み込み中の表示を消さず、行も出さない
  if (oldReply === 'empty') gate.respond(200, { items: [], nextBefore: null })
  else {
    // 前の人 A の行が入った古い返事（A の札はもう無効なので、ふつうに処理させると 401 になる。A の一覧の本文を偽のサーバーから直に取って返す）。
    // 前提：本当に A の行が入っている（空の返事だと、行の漏れが見えない）
    const body = bodyOfPreviousUser(w, tab, String(gate.requests[0].query.before))
    expect(body.items.length, '前提：古い返事に A の行が入っている').toBeGreaterThan(0)
    gate.respond(200, body)
  }
  await settle(8)
  expect(meRows(ctx, tab), '古い要求の返事の行（前の人 A の行）を、いまの人 B の画面に出さない').toEqual([])
  expect(panelHas(ctx, MINE_LOADING), '古い要求の返事では、読み込み中の表示を消さない').toBe(true)
  expect(panelHas(ctx, mineEmpty(tab)), '古い要求の返事で、空の文を出さない').toBe(false)
  expect(moreReads(w, tab), '古い要求の返事で、要求を増やさない').toHaveLength(2)
  // 新しい要求の返事：本当に 0 件（続きなし）。読み込み中の表示が消えて、空の文が出る
  gate.respond(200, { items: [], nextBefore: null })
  await settle(8)
  expect(panelHas(ctx, MINE_LOADING), '新しい要求の返事で、読み込み中の表示が消える').toBe(false)
  expect(panelHas(ctx, mineEmpty(tab)), '本当に 0 件なので空の文').toBe(true)
  expect(moreReads(w, tab), 'そのあと読み続けない').toHaveLength(2)
  await settle(20)
  expect(moreReads(w, tab)).toHaveLength(2)
}

describe('自動読みの最中 × 戻す（成功）：読み直しが 0 件・続きありを返したら、また 1 回だけ読む（定番・作りたい・リベンジ待ち。物語は戻すがない）', () => {
  it.each((['revenge', 'staples', 'wants'] as const).map((t) => [t] as const))('%s', async (tab) => {
    const s = await reachInFlight(tab)
    expect(meNotes(s.ctx, tab), '前提：外した 20 件の「戻す」の一言').toHaveLength(20)
    headStuckOnce(s.w, tab)
    click(needRestoreBtn(s.ctx, tab, s.list.ids[0]))
    await expectReadsAgainOnce(s, tab)
  })
})

describe('自動読みの最中 × 先頭から読み直す：読み直しが 0 件・続きありを返したら、また 1 回だけ読む（4 つのタブ）', () => {
  it.each(ALL_ME_TABS.map((t) => [t] as const))('%s', async (tab) => {
    const s = await reachInFlight(tab)
    headStuckOnce(s.w, tab)
    click(needReload(s.ctx))
    await expectReadsAgainOnce(s, tab)
  })
})

describe('自動読みの最中 × 人が変わる（ログアウト → 同じ画面のままログインし直す）：新しい人の先頭が 0 件・続きありなら、また 1 回だけ読む（4 つのタブ）', () => {
  it.each(ALL_ME_TABS.map((t) => [t] as const))('%s', async (tab) => {
    const s = await reachInFlight(tab)
    await logoutInPlace(s.ctx)
    expect(moreReads(s.w, tab), 'ログアウトの窓（人がいない）では、新しく読まない').toHaveLength(1)
    headStuckOnce(s.w, tab)
    await loginInPlace(s.ctx, s.w.me)
    await expectReadsAgainOnce(s, tab)
  })
})

describe('自動読みの最中 × ログアウト（ログインし直さない窓）：新しく読まない。前の人の古い返事で行も空の文も出さない（4 つのタブ）', () => {
  it.each(ALL_ME_TABS.map((t) => [t] as const))('%s', async (tab) => {
    const { w, gate, ctx } = await reachInFlight(tab)
    await logoutInPlace(ctx)
    expect(moreReads(w, tab), 'ログアウトのあと、新しく読まない').toHaveLength(1)
    // 前の人 A の行が入った古い返事が、ログアウトのあとに届く。ふつうに処理させると A の札が無効なので 401 になり、行の漏れが見えない
    // （再レビュー 3 回目の後回し分）。A の一覧の本文を偽のサーバーから直に取って返す。前提：本当に A の行が入っている
    const body = bodyOfPreviousUser(w, tab, String(gate.requests[0].query.before))
    expect(body.items.length, '前提：古い返事に A の行が入っている').toBeGreaterThan(0)
    gate.respond(200, body)
    await settle(10)
    expect(meRows(ctx, tab), '前の人の行を出さない').toEqual([])
    expect(panelHas(ctx, mineEmpty(tab)), '空の文も出さない').toBe(false)
    expect(moreReads(w, tab), '古い返事で、要求を増やさない').toHaveLength(1)
    await settle(20)
    expect(moreReads(w, tab)).toHaveLength(1)
    // 守りは 2 層：①古い返事の判定（judgeReply）②人が変わったら画面を「読み込み中」に戻して行を描かない（watch(me)）。
    // ①だけを外しても、②が行を隠すので目に見えない（変異で確かめた：両方を外すと「前の人の行を出さない」で落ち、②だけを外すと「空の文も出さない」で落ちる）。
    // 次に、次の人 B が入って B の先頭の読み込みを待つ間にも、A の行が出ないことを確かめる（B の先頭の返事を止めておく）
    const headGate = w.api.hold(isTabHeadRead(tab), { times: 1 })
    await loginInPlace(ctx, w.other)
    expect(headGate.pending, '前提：B の先頭の読み込みが止まっている').toBe(1)
    expect(meRows(ctx, tab), 'B の先頭を待つ間に、窓の間に届いた A の古い返事の行を出さない').toEqual([])
    headGate.releaseAll()
    await settle(10)
  })
})

describe('自動読みの最中 × タブ替え（別のタブへ替えて、戻る）：要求を増やさず、返事は元のタブに入る（4 つのタブ）', () => {
  it.each(ALL_ME_TABS.map((t) => [t] as const))('%s', async (tab) => {
    const { w, list, gate, ctx } = await reachInFlight(tab)
    const other: MineTab = tab === 'staples' ? 'wants' : 'staples'
    click(tabBtn(ctx, other))
    await settle(10)
    click(tabBtn(ctx, tab))
    await settle(10)
    expect(ctx.path(), '元のタブに戻った').toBe(mePath(tab))
    expect(moreReads(w, tab), 'タブを替えて戻っても、続きの要求を増やさない').toHaveLength(1)
    expect(gate.pending, '要求はまだ止まっている（1 つ）').toBe(1)
    expect(panelHas(ctx, MINE_LOADING), '読み込み中の表示のまま').toBe(true)
    gate.releaseAll()
    await settle(10)
    expect(meRows(ctx, tab), '返事は元のタブに入る').toEqual(tab === 'stories' ? list.ids : list.ids.slice(20, 40))
    expect(panelHas(ctx, MINE_LOADING)).toBe(false)
    expect(moreReads(w, tab)).toHaveLength(1)
  })
})

// 再レビュー 2 回目の任意 4：上の「人が変わる」は同じ人の再ログインだけ。別の人 B が入る場面（B の先頭が 0 件・続きあり）を足す。
// `userChanged`・`phase` を外しても、`superseded`（B の loadHead が上げる listGen）が止める。三層とも外すと落ちる（変異で確認済み）。
describe('自動読みの最中 × 別の人 B が入る（ログアウト → 同じ画面のまま B がログイン）：B の先頭が 0 件・続きありなら、また 1 回だけ読む。A の古い返事は B の画面に出さない（4 つのタブ）', () => {
  it.each(ALL_ME_TABS.map((t) => [t] as const))('%s', async (tab) => {
    const s = await reachInFlight(tab)
    await logoutInPlace(s.ctx)
    expect(moreReads(s.w, tab), 'ログアウトの窓（人がいない）では、新しく読まない').toHaveLength(1)
    headStuckOnce(s.w, tab)
    await loginInPlace(s.ctx, s.w.other)
    await expectReadsAgainOnce(s, tab, 'rowsOfPrevious')
  })
})
