// 送っている間に離れて戻る（A→B→A）で、戻った画面が押せず、返事のあとに結果の状態になる（3-4 の画面の準備の手順 5c。
// 決まりの本体は docs/screen-design-social.md の 1 節「送っている間に離れて戻る」：送信中の旗はアプリ全体で持つ）。
// 標準の場面（standardScenes.ts）の A→B→A は、戻った画面で「もう一度押す」と「離れている間に返事が届く」だけを見ていて、
// 「送っている間に戻って、何も押さずに待つ」を見ていなかった：戻った詳細は送る前の中身（付いていない）で開き、
// 返事で付いたのに、画面は「付いていない」のまま黙る（データと画面のずれ）。作りたい（詳細の上の段）で確かめる。
// 定番は成功の画面の中にあり、戻ったあと成功の画面を開き直すには 😋 を押し直す（記録が増える）ので、ここでは扱わない（同じ部品 mineToggle.ts）。
import { describe, it, expect } from 'vitest'
import { isDisabled, settle } from './testing/harness'
import { isMineChange } from './testing/fakeApi'
import { openMine, needMineBtn, isMinePressed, alertText, urlOf } from './testing/mineScenes'

describe.each([
  { name: '付ける', init: 'off' as const, putting: true },
  { name: '外す', init: 'on' as const, putting: false },
])('作りたいを$nameのを送っている間に離れて戻る（A→B→A）', ({ init, putting }) => {
  it('戻った画面は、送っている間は押せない（2 本目を送らない）。204 が届くと、押した結果の状態になる', async () => {
    const w = await openMine({ kind: 'want', init, ownerHas: false })
    const gate = w.api.hold(isMineChange('want', putting ? 'PUT' : 'DELETE'))
    needMineBtn(w.ctx, 'want').click()
    await settle(4)
    expect(gate.pending, '1 回目が本当に止まっている').toBe(1)
    await w.ctx.router.push(urlOf(w.r2))
    await settle(6)
    await w.ctx.router.push(urlOf(w.r1))
    await settle(6)
    // 戻った詳細は、送る前の中身で開いている（サーバーはまだ変わっていない）
    expect(isDisabled(needMineBtn(w.ctx, 'want')), '戻った画面でも、送っている間は押せない').toBe(true)
    needMineBtn(w.ctx, 'want').click()
    await settle(4)
    expect(w.api.mineCalls('want'), '戻った画面で押しても 2 本目を送らない').toHaveLength(1)
    gate.releaseAll()
    await settle(6)
    expect(w.api.mineHas('want', w.me, w.r1), '前提：サーバーは押した結果').toBe(putting)
    expect(isMinePressed(w.ctx, 'want'), '戻った画面も、押した結果の状態になる（送る前の古い状態のまま黙らない）').toBe(putting)
    expect(isDisabled(needMineBtn(w.ctx, 'want')), '返事のあとは押せる').toBe(false)
    expect(alertText(w.ctx)).toBe('')
  })

  it('対：送っている間に戻らなければ（離れたまま返事が届けば）、戻った画面は返事のあとの中身で開く', async () => {
    const w = await openMine({ kind: 'want', init, ownerHas: false })
    const gate = w.api.hold(isMineChange('want', putting ? 'PUT' : 'DELETE'))
    needMineBtn(w.ctx, 'want').click()
    await settle(4)
    await w.ctx.router.push(urlOf(w.r2))
    gate.releaseAll()
    await settle(6)
    await w.ctx.router.push(urlOf(w.r1))
    await settle(6)
    expect(isMinePressed(w.ctx, 'want')).toBe(putting)
    expect(isDisabled(needMineBtn(w.ctx, 'want'))).toBe(false)
  })
})
