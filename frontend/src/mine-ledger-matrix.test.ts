// マイ記録・お気に入りと詳細の台帳の合図（決まりの本体は docs/change-ledger.md の 3 節 toggleWant・toggleFavorite・toggleStaple・
// mineRemove・mineRestore、6 節の DetailView・MineTabPanel。4-1 の C-F4 と、調べものの表の「外す・戻す → 詳細」）。
// 移った先の GET は、サーバーが変更より先に読む（返事だけ遅れて届く。testing/ledgerScenes.ts の lateReply）。
// A：詳細で押す（作りたい・♡・定番）を送っている間にタブへ移る：道 3 × 届く順 2 × 結果 4 ＝ 24 マス
// B：タブで外すを送っている間に詳細へ移る：タブ 2（作りたい・お気に入り）× 届く順 2 × 結果 4 ＝ 16 マス
// 除くマスはない（定番の外すは、詳細の ⭐ が成功の画面の中にしかないので B の対象に入れない＝定番の押した状態は A で確かめる）
import { describe, expect, it } from 'vitest'
import { mountAt, settle } from './testing/harness'
import { isDetailGet, isFavoriteChange, isFavoritesGet, isMineChange, isMineGet, type FakeRequest } from './testing/fakeApi'
import { CK } from './testing/cooksScenes'
import { isMinePressed, mineWorld, needMineBtn, stapleBtn } from './testing/mineScenes'
import { isFavPressed, needFavBtn } from './testing/favoriteScenes'
import { WRITE_OUTCOMES, controlledWrite, lateReply, savedBy, signalsBy, type WriteOutcome } from './testing/ledgerScenes'

type Order = 'loading' | 'ready'
type Kind = 'want' | 'favorite' | 'staple'
const ORDERS: readonly Order[] = ['loading', 'ready']
const tabOf = (k: Kind) => (k === 'want' ? 'wants' : k === 'staple' ? 'staples' : 'favorites')
const pathOf = (k: Kind) => (k === 'favorite' ? '/me/favorites' : `/me?tab=${tabOf(k)}`)
const changeOf = (k: Kind, method: 'PUT' | 'DELETE') => (k === 'favorite' ? isFavoriteChange(method) : isMineChange(k, method))
const headOf = (k: Kind) => (r: FakeRequest) => (k === 'favorite' ? isFavoritesGet(r) : isMineGet(k)(r)) && r.query.before === undefined
const rowOf = (ctx: Awaited<ReturnType<typeof mountAt>>, k: Kind, id: number) => ctx.container.querySelector(`[data-testid="mine-row-${tabOf(k)}-${id}"]`)

async function finishInOrder(order: Order, finish: () => void, deliver: () => void) {
  if (order === 'loading') {
    finish()
    await settle(6)
    deliver()
  } else {
    deliver()
    await settle(6)
    finish()
  }
  await settle(12)
}

const cellsA = (['want', 'favorite', 'staple'] as const).flatMap((kind) => ORDERS.flatMap((order) => WRITE_OUTCOMES.map((outcome) => ({ kind, order, outcome }))))
describe('A：詳細で押すのを送っている間に、マイ記録・お気に入りのタブへ移る', () => {
  it('マスは 3 × 2 × 4 ＝ 24（ちょうど）', () => expect(cellsA).toHaveLength(24))
  it.each(cellsA.map((c) => [`${c.kind}・${c.order}・${c.outcome}`, c] as const))('%s', async (_n, c: { kind: Kind; order: Order; outcome: WriteOutcome }) => {
    const w = mineWorld()
    const ctx = await mountAt(`/recipes/${w.r1.id}`, { api: w.api, user: w.me })
    await settle(6)
    if (c.kind === 'staple') await ctx.press(CK.GOOD) // ⭐ は成功の画面の中
    const put = controlledWrite(w.api, changeOf(c.kind, 'PUT'))
    const btn = c.kind === 'want' ? needMineBtn(ctx, 'want') : c.kind === 'favorite' ? needFavBtn(ctx) : stapleBtn(ctx)
    expect(btn, '前提：押すボタンがある').not.toBeNull()
    btn!.click()
    await settle(4)
    expect(put.arrived, '前提：押したのが止まっている').toBe(true)
    const get = lateReply(w.api, headOf(c.kind))
    await ctx.router.push(pathOf(c.kind))
    await settle(6)
    expect(get.arrived, '前提：タブの GET はサーバーに読まれ、返事が止まっている').toBe(true)
    const before = w.api.callsTo(headOf(c.kind)).length
    await finishInOrder(c.order, () => put.finish(c.outcome), get.deliver)
    expect(w.api.callsTo(headOf(c.kind)).length - before, '合図が出たときだけ 1 回、先頭から読み直す').toBe(signalsBy(c.outcome) ? 1 : 0)
    expect(rowOf(ctx, c.kind, w.r1.id) !== null, '付けた行は、保存されたときだけ出る').toBe(savedBy(c.outcome))
  })
})

const cellsB = (['want', 'favorite'] as const).flatMap((kind) => ORDERS.flatMap((order) => WRITE_OUTCOMES.map((outcome) => ({ kind, order, outcome }))))
describe('B：タブで外すのを送っている間に、そのレシピの詳細へ移る', () => {
  it('マスは 2 × 2 × 4 ＝ 16（ちょうど）', () => expect(cellsB).toHaveLength(16))
  it.each(cellsB.map((c) => [`${c.kind}・${c.order}・${c.outcome}`, c] as const))('%s', async (_n, c: { kind: 'want' | 'favorite'; order: Order; outcome: WriteOutcome }) => {
    const w = mineWorld()
    w.api.seedMine(c.kind, w.me, w.r1)
    const ctx = await mountAt(pathOf(c.kind), { api: w.api, user: w.me })
    await settle(6)
    const del = controlledWrite(w.api, changeOf(c.kind, 'DELETE'))
    const row = rowOf(ctx, c.kind, w.r1.id)
    expect(row, '前提：行が出ている').not.toBeNull()
    const remove = Array.from(row!.querySelectorAll('button')).find((b) => /外す/.test(b.textContent ?? ''))
    expect(remove, '前提：外すボタンがある').toBeDefined()
    remove!.click()
    await settle(4)
    expect(del.arrived, '前提：外すのが止まっている').toBe(true)
    const get = lateReply(w.api, isDetailGet(w.r1.id))
    await ctx.router.push(`/recipes/${w.r1.id}`)
    await settle(6)
    expect(get.arrived, '前提：詳細の GET はサーバーに読まれ、返事が止まっている').toBe(true)
    const before = w.api.callsTo(isDetailGet(w.r1.id)).length
    await finishInOrder(c.order, () => del.finish(c.outcome), get.deliver)
    expect(w.api.callsTo(isDetailGet(w.r1.id)).length - before, '合図が出たときだけ 1 回、静かに読み直す').toBe(signalsBy(c.outcome) ? 1 : 0)
    const pressed = c.kind === 'want' ? isMinePressed(ctx, 'want') : isFavPressed(ctx)
    expect(pressed, '詳細の押した状態は、外れたときだけ「押していない」').toBe(!savedBy(c.outcome))
  })
})
