// アレンジの投稿の台帳の合図（決まりの本体は docs/change-ledger.md の 3 節 postRecipe・6 節の DetailView）。
// 場面：孫のアレンジ（親 P は元 R の子）を送っている間に、元 R か親 P の詳細へ移る。移った詳細の GET は、サーバーが投稿より先に読む
// （返事だけ遅れて届く。testing/ledgerScenes.ts の lateReply）。投稿の返事のあとの合図で、詳細が静かに読み直す
// （元は「家系図（N 件）」「N 人がアレンジしました」、親は子の数。偽のサーバーの件数は仕込んだ値のままなので、読み直しの本数で確かめる）。
// 軸：移る先 2（root・parent）× 届く順 2 × 結果 4 ＝16 マス。除くマスはない。
// 対：関係ないレシピの詳細へ移ったときは読み直さない
import { describe, expect, it } from 'vitest'
import { mountAt, settle } from './testing/harness'
import { createFakeApi, isCreateCall, isDetailGet } from './testing/fakeApi'
import { WRITE_OUTCOMES, controlledWrite, lateReply, signalsBy, type WriteOutcome } from './testing/ledgerScenes'
import { csOf } from './testing/mineScenes'
import { freshChanges } from './changeLedger'

type Target = 'root' | 'parent' | 'other'
type Order = 'loading' | 'ready'
const cells: { target: Target; order: Order; outcome: WriteOutcome }[] = []
for (const target of ['root', 'parent'] as const) for (const order of ['loading', 'ready'] as const) for (const outcome of WRITE_OUTCOMES) cells.push({ target, order, outcome })

function world() {
  const api = createFakeApi()
  const me = api.seedUser()
  const other = api.seedUser()
  const root = api.seedRecipe({ author: other, title: '元の肉じゃが', arrange: { childCount: 1, familySize: 2, familyAuthorCount: 1 } })
  const parent = api.seedRecipe({ author: other, title: '子の肉じゃが', arrange: { parentRecipeId: root.id, parentTitle: '元の肉じゃが', rootRecipeId: root.id, generation: 1 } })
  const unrelated = api.seedRecipe({ author: other, title: '卵焼き', arrange: {} })
  return { api, me, root, parent, unrelated }
}

async function run(target: Target, order: Order, outcome: WriteOutcome) {
  const w = world()
  const ctx = await mountAt(`/recipes/new?parent=${w.parent.id}`, { api: w.api, user: w.me })
  await settle(6)
  await ctx.fill({ title: '孫の肉じゃが' })
  const post = controlledWrite(w.api, isCreateCall)
  await ctx.press('投稿する')
  await settle(4)
  expect(post.arrived, '前提：投稿が止まっている').toBe(true)
  const to = target === 'root' ? w.root : target === 'parent' ? w.parent : w.unrelated
  const get = lateReply(w.api, isDetailGet(to.id))
  const nav = ctx.router.push(`/recipes/${to.id}`)
  await settle()
  if (ctx.has('移る')) await ctx.press('移る')
  await nav
  await settle(6)
  expect(get.arrived, '前提：移った詳細の GET はサーバーに読まれ、返事が止まっている').toBe(true)
  const before = w.api.callsTo(isDetailGet(to.id)).length
  if (order === 'loading') {
    post.finish(outcome)
    await settle(6)
    get.deliver()
  } else {
    get.deliver()
    await settle(6)
    post.finish(outcome)
  }
  await settle(12)
  return { rereads: w.api.callsTo(isDetailGet(to.id)).length - before, ctx }
}

// 預かりから戻した親（親を読まずに開く。screen-design-arrange.md の FA8）：家族の位置が分からないので、成功の返事の元の番号で補う（LG9）
describe('預かりから戻した親で投稿する：元の「家系図（N 件）」の合図', () => {
  async function restored() {
    const w = world()
    const ctx = await mountAt(`/recipes/new?parent=${w.parent.id}`, { api: w.api, user: w.me })
    await settle(6)
    await ctx.fill({ title: '孫の肉じゃが' })
    w.api.networkDown(isCreateCall)
    await ctx.press('投稿する')
    await settle(4)
    expect(ctx.sessionStorage.getItem('cookshare.pendingPost'), '前提：投稿の預かりがある').not.toBeNull()
    const reads = w.api.callsTo(isDetailGet(w.parent.id)).length
    await ctx.reload(`/recipes/new?parent=${w.parent.id}`)
    await settle(8)
    expect(w.api.callsTo(isDetailGet(w.parent.id)).length - reads, '前提：預かりの親で開き、親は読まない（FA8）').toBe(0)
    return { w, ctx }
  }
  const famcountSignals = (ctx: Awaited<ReturnType<typeof mountAt>>, root: number) =>
    freshChanges(csOf(ctx).changes, 0).items.filter((i) => i.keys.includes(`famcount:${root}`)).length
  it('成功：成功の返事の元の番号で補う', async () => {
    const { w, ctx } = await restored()
    // 本物のサーバーは、できた子の rootRecipeId に親の元の番号を返す（偽のサーバーは計算しないので、返事を仕込む。frontend-test-contract.md 8 節）
    w.api.intercept(isCreateCall, async (_r, next) => {
      const res = await next()
      const body = (await res.clone().json()) as { recipe: { arrange?: Record<string, unknown> } }
      body.recipe.arrange = { ...(body.recipe.arrange ?? {}), rootRecipeId: w.root.id }
      return new Response(JSON.stringify(body), { status: res.status, headers: { 'Content-Type': 'application/json' } })
    }, { times: 1 })
    const before = famcountSignals(ctx, w.root.id)
    await ctx.press('投稿する')
    await settle(10)
    expect(famcountSignals(ctx, w.root.id) - before).toBe(1)
  })
  it('対（残る限界＝LG9）：結果が分からない：元の番号は分からず、元の合図は出ない（親を元とみなした合図は出る）', async () => {
    const { w, ctx } = await restored()
    w.api.networkDown(isCreateCall)
    const before = famcountSignals(ctx, w.root.id)
    await ctx.press('投稿する')
    await settle(10)
    expect(famcountSignals(ctx, w.root.id) - before).toBe(0)
    expect(famcountSignals(ctx, w.parent.id), '親を元とみなした合図は出る').toBeGreaterThanOrEqual(1)
  })
})

describe('孫のアレンジを送っている間に、元・親の詳細へ移る', () => {
  it('マスは 2 × 2 × 4 ＝ 16（ちょうど）', () => expect(cells).toHaveLength(16))
  it.each(cells.map((c) => [`${c.target}・${c.order}・${c.outcome}`, c] as const))('%s', async (_n, c) => {
    const { rereads, ctx } = await run(c.target, c.order, c.outcome)
    expect(rereads, '合図が出たときだけ 1 回静かに読み直す').toBe(signalsBy(c.outcome) ? 1 : 0)
    expect(ctx.has('読み込めませんでした')).toBe(false)
  })
  it('対：関係ないレシピの詳細は読み直さない', async () => {
    const { rereads } = await run('other', 'ready', 'ok')
    expect(rereads).toBe(0)
  })
})
