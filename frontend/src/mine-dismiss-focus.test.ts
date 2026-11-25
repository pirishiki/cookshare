// 第 3 段階 3-3 の ②-2（画面）：マイ記録（`/me`）の「リベンジ待ち」の「もう気にしない」「戻す」で、押したボタンが消えたとき、印（フォーカス）が行き場を失わない（チェックリスト C3）。
// ②-1 の mine-remove.test.ts の「C3 印の行き先」と同じ検査を、リベンジ待ち（もう気にしない・戻す）に当てたもの（②-2 の実装が入ったあとに足した。設計書 2.3 節は「動きは 2.2 節の外す・戻すと同じ」）。
// 設計書は印の行き先を決めていない。ここでは「ページの先頭（body）へ落ちず、このパネルの中のどこかにある」だけを確かめる（行き先は実装に任せる。②-1 と同じ）。
// 本物のブラウザで消えたボタンの印が先頭へ飛ぶ動きは jsdom でも再現できる（消えた要素にあった印は body になる）。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { settle, click, isDisabled } from './testing/harness'
import {
  mineWorld, seedTabList, openMe, meRows, needRemoveBtn, needRestoreBtn, needReload, needMore, moreBtn, retryBtns, mePanel, isTabHeadRead, pressDismissHeld, dismissRow,
} from './testing/mineScenes'
import { mineLoadFail } from './mineText'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

const TAB = 'revenge' as const

/** 見ている人 me のリベンジ待ちを n 件入れて、そのタブで `/me` を開く */
async function openWith(n: number) {
  const w = mineWorld()
  const list = seedTabList(w, TAB, n)
  const ctx = await openMe(w, TAB)
  return { w, ctx, ids: list.ids }
}
type Opened = Awaited<ReturnType<typeof openWith>>

const stillInPanel = (o: Opened) => {
  const a = document.activeElement
  expect(a, '印がページの先頭（body）に落ちていない').not.toBe(document.body)
  expect(a?.isConnected, '印が消えた要素にない').toBe(true)
  expect(mePanel(o.ctx).contains(a), '印がタブのパネルの中にある').toBe(true)
}

describe('C3 印の行き先（リベンジ待ち）：押したボタンが消えても、印がパネルの外・ページの先頭に落ちない', () => {
  it('「もう気にしない」を押して行が消えても、送っている間も、印は残る（行が消えたあとは、パネルの中の別の場所へ）', async () => {
    const o = await openWith(3)
    const target = o.ids[1]
    const btn = needRemoveBtn(o.ctx, TAB, target)
    btn.focus()
    expect(document.activeElement, '前提：印は押すボタンにある').toBe(btn)
    const gate = await pressDismissHeld(o.ctx, o.w.api, target)
    expect(document.activeElement, '送っている間（aria-disabled。disabled にしない）も、印は同じボタンにある').toBe(btn)
    expect(isDisabled(btn), '前提：送っている間は押せない').toBe(true)
    gate.releaseAll()
    await settle(8)
    expect(meRows(o.ctx, TAB)).not.toContain(target)
    stillInPanel(o)
  })

  it('最後の 1 件を「もう気にしない」で外して、一覧が空になっても、印は落ちない', async () => {
    const o = await openWith(1)
    needRemoveBtn(o.ctx, TAB, o.ids[0]).focus()
    await dismissRow(o.ctx, o.ids[0])
    expect(meRows(o.ctx, TAB)).toEqual([])
    stillInPanel(o)
  })

  it('「もう気にしない」が 404（記録が消えていた）で行が消えても、印は落ちない', async () => {
    const o = await openWith(2)
    const target = o.ids[0]
    needRemoveBtn(o.ctx, TAB, target).focus()
    o.w.api.removeCookBehindTheScenes(target)
    await dismissRow(o.ctx, target)
    expect(meRows(o.ctx, TAB)).not.toContain(target)
    stillInPanel(o)
  })

  it('「戻す」を押して一言が消えても、印は落ちない（先頭から読み直している間も、読み終えたあとも）', async () => {
    const o = await openWith(3)
    const target = o.ids[1]
    await dismissRow(o.ctx, target)
    const btn = needRestoreBtn(o.ctx, TAB, target)
    btn.focus()
    const head = o.w.api.hold(isTabHeadRead(TAB))
    click(btn)
    await settle(8)
    expect(head.pending, '前提：204 のあと、先頭からの読み直しが返事を待っている').toBe(1)
    stillInPanel(o)
    head.releaseAll()
    await settle(8)
    expect(meRows(o.ctx, TAB)[0], '戻した記録の行が先頭に出る').toBe(o.ids[0])
    expect(meRows(o.ctx, TAB)).toContain(target)
    stillInPanel(o)
  })

  it('読めないときの「もう一度読む」を押して、読めて、ボタンが消えても、印は落ちない', async () => {
    const o = await openWith(3)
    const down = o.w.api.networkDown(isTabHeadRead(TAB))
    click(needReload(o.ctx))
    await settle(8)
    down.remove()
    expect(o.ctx.has(mineLoadFail(TAB)), '前提：読めなかった').toBe(true)
    const retry = retryBtns(o.ctx)[0]
    retry.focus()
    click(retry)
    await settle(8)
    expect(meRows(o.ctx, TAB)).toEqual(o.ids)
    expect(retryBtns(o.ctx)).toHaveLength(0)
    stillInPanel(o)
  })

  it('最後のページの「もっと見る」を押して、ボタンが消えても、印は落ちない', async () => {
    const o = await openWith(21)
    const more = needMore(o.ctx)
    more.focus()
    click(more)
    await settle(8)
    expect(meRows(o.ctx, TAB)).toHaveLength(21)
    expect(moreBtn(o.ctx), '前提：続きがなくなって、ボタンが消えた').toBeNull()
    stillInPanel(o)
  })
})
