// レシピの削除の台帳の合図（決まりの本体は docs/change-ledger.md の 3 節 deleteRecipe・6 節の DetailView）。
// 場面：孫 G（親 P・元 R）を、その詳細で削除して送っている間に、親 P か元 R の詳細へ移る。移った詳細の GET は、サーバーが削除より先に読む
// （返事だけ遅れて届く。testing/ledgerScenes.ts の lateReply）。削除の返事のあとの合図で、移った詳細が静かに読み直す
// （親は子の数、元は「家系図（N 件）」。偽のサーバーの件数は仕込んだ値のままなので、読み直しの本数で確かめる）。
// 軸：移る先 2（parent・root）× 届く順 2 × 結果 4 ＝16 マス。除くマスはない。
// 対：関係ないレシピの詳細は読み直さない。子 C の詳細は、消した親の「アレンジ元：削除されたレシピ」のために読み直す
import { describe, expect, it } from 'vitest'
import { mountAt, settle } from './testing/harness'
import { createFakeApi, isDetailGet, isRevengeGet, type FakeRequest } from './testing/fakeApi'
import { WRITE_OUTCOMES, controlledWrite, lateReply, signalsBy, type WriteOutcome } from './testing/ledgerScenes'

type Target = 'parent' | 'root' | 'other' | 'child'
type Order = 'loading' | 'ready'
const cells: { target: Target; order: Order; outcome: WriteOutcome }[] = []
for (const target of ['parent', 'root'] as const) for (const order of ['loading', 'ready'] as const) for (const outcome of WRITE_OUTCOMES) cells.push({ target, order, outcome })

function world() {
  const api = createFakeApi()
  const me = api.seedUser()
  const other = api.seedUser()
  const root = api.seedRecipe({ author: other, title: '元の肉じゃが', arrange: { childCount: 1, familySize: 3, familyAuthorCount: 1 } })
  const parent = api.seedRecipe({ author: other, title: '子の肉じゃが', arrange: { parentRecipeId: root.id, parentTitle: '元の肉じゃが', rootRecipeId: root.id, generation: 1, childCount: 1 } })
  const g = api.seedRecipe({ author: me, title: '孫の肉じゃが', arrange: { parentRecipeId: parent.id, parentTitle: '子の肉じゃが', rootRecipeId: root.id, generation: 2, childCount: 1 } })
  const child = api.seedRecipe({ author: other, title: 'ひ孫の肉じゃが', arrange: { parentRecipeId: g.id, parentTitle: '孫の肉じゃが', rootRecipeId: root.id, generation: 3 } })
  const unrelated = api.seedRecipe({ author: other, title: '卵焼き', arrange: {} })
  const isDeleteG = (r: FakeRequest) => r.method === 'DELETE' && r.path === `/api/recipes/${g.id}`
  return { api, me, root, parent, g, child, unrelated, isDeleteG }
}

async function run(target: Target, order: Order, outcome: WriteOutcome) {
  const w = world()
  const ctx = await mountAt(`/recipes/${w.g.id}`, { api: w.api, user: w.me })
  await settle(6)
  const del = controlledWrite(w.api, w.isDeleteG)
  await ctx.press('削除する')
  await ctx.press('削除する') // 確認の枠の中の「削除する」
  await settle(4)
  expect(del.arrived, '前提：削除が止まっている').toBe(true)
  const to = { parent: w.parent, root: w.root, other: w.unrelated, child: w.child }[target]
  const get = lateReply(w.api, isDetailGet(to.id))
  await ctx.router.push(`/recipes/${to.id}`)
  await settle(6)
  expect(get.arrived, '前提：移った詳細の GET はサーバーに読まれ、返事が止まっている').toBe(true)
  const before = w.api.callsTo(isDetailGet(to.id)).length
  if (order === 'loading') {
    del.finish(outcome)
    await settle(6)
    get.deliver()
  } else {
    get.deliver()
    await settle(6)
    del.finish(outcome)
  }
  await settle(12)
  return { rereads: w.api.callsTo(isDetailGet(to.id)).length - before, ctx }
}

describe('孫を削除して送っている間に、親・元の詳細へ移る', () => {
  it('マスは 2 × 2 × 4 ＝ 16（ちょうど）', () => expect(cells).toHaveLength(16))
  it.each(cells.map((c) => [`${c.target}・${c.order}・${c.outcome}`, c] as const))('%s', async (_n, c) => {
    const { rereads, ctx } = await run(c.target, c.order, c.outcome)
    expect(rereads, '合図が出たときだけ 1 回静かに読み直す').toBe(signalsBy(c.outcome) ? 1 : 0)
    expect(ctx.has('読み込めませんでした')).toBe(false)
  })
  it('対：関係ないレシピの詳細は読み直さない', async () => {
    expect((await run('other', 'ready', 'ok')).rereads).toBe(0)
  })
  it('子（消したレシピがアレンジ元）の詳細は読み直す（「アレンジ元：削除されたレシピ」）', async () => {
    expect((await run('child', 'ready', 'ok')).rereads).toBe(1)
  })
})

// 2026-11-30、再レビュー 1 回目の M1：リベンジ待ちは、消えたレシピを「削除されたレシピ」として出し続ける（サーバーの LEFT JOIN）ので、
// 削除を送っている間に移ったリベンジ待ちのタブも、合図で読み直す。軸：届く順 2 × 結果 4 ＝ 8 マス
describe('失敗の記録があるレシピを削除して送っている間に、リベンジ待ちのタブへ移る', () => {
  const rev = (['loading', 'ready'] as const).flatMap((order) => WRITE_OUTCOMES.map((outcome) => ({ order, outcome })))
  it.each(rev.map((c) => [`${c.order}・${c.outcome}`, c] as const))('%s', async (_n, c) => {
    const w = world()
    w.api.seedCook({ user: w.me, recipe: w.g, result: 'fail' })
    const ctx = await mountAt(`/recipes/${w.g.id}`, { api: w.api, user: w.me })
    await settle(6)
    const del = controlledWrite(w.api, w.isDeleteG)
    await ctx.press('削除する')
    await ctx.press('削除する')
    await settle(4)
    const isHead = (r: FakeRequest) => isRevengeGet(r) && r.query.before === undefined
    const get = lateReply(w.api, isHead)
    await ctx.router.push('/me?tab=revenge')
    await settle(6)
    expect(get.arrived, '前提：リベンジ待ちの GET はサーバーに読まれ、返事が止まっている').toBe(true)
    const before = w.api.callsTo(isHead).length
    if (c.order === 'loading') {
      del.finish(c.outcome)
      await settle(6)
      get.deliver()
    } else {
      get.deliver()
      await settle(6)
      del.finish(c.outcome)
    }
    await settle(12)
    expect(w.api.callsTo(isHead).length - before, '合図が出たときだけ 1 回、先頭から読み直す').toBe(signalsBy(c.outcome) ? 1 : 0)
  })
})
