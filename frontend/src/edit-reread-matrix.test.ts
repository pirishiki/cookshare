// 編集の保存の台帳の合図（決まりの本体は docs/change-ledger.md の 3 節 editRecipe・6 節の DetailView）。
// 場面：編集を保存して送っている間に、詳細へ移る（そのレシピ X か、X の子 Y）。移った詳細の GET は、サーバーが保存より先に読む
// （返事だけ遅れて届く。testing/ledgerScenes.ts の lateReply）。保存の返事のあとの合図で、詳細が静かに読み直す。
// 軸：移る先 2（self＝X の詳細・child＝子 Y の詳細。子の「アレンジ元：題」は偽のサーバーでは変わらないので、読み直しの本数で確かめる）
//   × 届く順 2（loading・ready）× 結果 4（成功・返事だけ消えた・通信切れ・400）＝16 マス。除くマスはない。
// 対：同じ画面のまま保存に成功すると、詳細へ移り、その GET は保存より新しいので読み直さない（詳細の GET は 1 本）
import { describe, expect, it } from 'vitest'
import { mountAt, settle } from './testing/harness'
import { createFakeApi, isDetailGet, type FakeRequest } from './testing/fakeApi'
import { WRITE_OUTCOMES, controlledWrite, lateReply, savedBy, signalsBy, type WriteOutcome } from './testing/ledgerScenes'

type Target = 'self' | 'child'
type Order = 'loading' | 'ready'
const cells: { target: Target; order: Order; outcome: WriteOutcome }[] = []
for (const target of ['self', 'child'] as const) for (const order of ['loading', 'ready'] as const) for (const outcome of WRITE_OUTCOMES) cells.push({ target, order, outcome })

const NEW_TITLE = '直した肉じゃが'

function world() {
  const api = createFakeApi()
  const me = api.seedUser()
  const other = api.seedUser()
  const x = api.seedRecipe({ author: me, title: '肉じゃが', arrange: {} })
  const y = api.seedRecipe({ author: other, title: '子の肉じゃが', arrange: { parentRecipeId: x.id, parentTitle: '肉じゃが', rootRecipeId: x.id, generation: 1 } })
  const isPutX = (r: FakeRequest) => r.method === 'PUT' && r.path === `/api/recipes/${x.id}`
  return { api, me, x, y, isPutX }
}
const heading = (ctx: Awaited<ReturnType<typeof mountAt>>) => ctx.container.querySelector('h1')?.textContent ?? ''

describe('編集の保存を送っている間に詳細へ移る', () => {
  it('マスは 2 × 2 × 4 ＝ 16（ちょうど）', () => expect(cells).toHaveLength(16))
  it.each(cells.map((c) => [`${c.target}・${c.order}・${c.outcome}`, c] as const))('%s', async (_n, c) => {
    const w = world()
    const ctx = await mountAt(`/recipes/${w.x.id}/edit`, { api: w.api, user: w.me })
    await ctx.fill({ title: NEW_TITLE })
    const put = controlledWrite(w.api, w.isPutX)
    await ctx.press('保存する')
    await settle(4)
    expect(put.arrived, '前提：保存が止まっている').toBe(true)
    const target = c.target === 'self' ? w.x : w.y
    const get = lateReply(w.api, isDetailGet(target.id))
    const nav = ctx.router.push(`/recipes/${target.id}`)
    await settle()
    await ctx.press('移る')
    await nav
    await settle(6)
    expect(get.arrived, '前提：移った詳細の GET はサーバーに読まれ、返事が止まっている').toBe(true)
    const before = w.api.callsTo(isDetailGet(target.id)).length
    if (c.order === 'loading') {
      put.finish(c.outcome)
      await settle(6)
      get.deliver()
    } else {
      get.deliver()
      await settle(6)
      put.finish(c.outcome)
    }
    await settle(12)
    expect(w.api.callsTo(isDetailGet(target.id)).length - before, '合図が出たときだけ 1 回静かに読み直す').toBe(signalsBy(c.outcome) ? 1 : 0)
    expect(ctx.has('読み込めませんでした')).toBe(false)
    if (c.target === 'self') expect(heading(ctx), 'X の詳細の題').toBe(savedBy(c.outcome) ? NEW_TITLE : '肉じゃが')
    else expect(heading(ctx), '子の詳細のまま').toBe('子の肉じゃが')
  })
})

describe('対：同じ画面のまま保存に成功した', () => {
  it('詳細へ移り、その GET は保存より新しいので、読み直さない', async () => {
    const w = world()
    const ctx = await mountAt(`/recipes/${w.x.id}/edit`, { api: w.api, user: w.me })
    await ctx.fill({ title: NEW_TITLE })
    const before = w.api.callsTo(isDetailGet(w.x.id)).length
    await ctx.press('保存する')
    await settle(12)
    expect(ctx.pathname()).toBe(`/recipes/${w.x.id}`)
    expect(heading(ctx)).toBe(NEW_TITLE)
    expect(w.api.callsTo(isDetailGet(w.x.id)).length - before, '詳細の GET は移った 1 本だけ').toBe(1)
  })
})
