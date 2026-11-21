// 第 3 段階 3-1・作ってみた（画面）：α の残り（2026-11-21 にユーザーが決定＝A。docs/screen-design-stage3.md 6 節の SC72〜SC74）。
// 実装の前に書いた落ちるテスト。
// - SC72：開き直す（restore）とき、いまの記録でない記録のコツは、「記録 N に書いていたコツ：…」と文を添えた一言を出してから、預かりから外す
//   （開く道のないコツを、黙って預かりに残さない）。いまの記録のコツは今までどおり成功の画面で戻す
// - SC73：いまの記録が分からない（札なしで読んだ詳細）ときは、開かず・言わず・外さない（記録が分かったときに開く）
// - SC74：送っている最中のコツは、いまの記録でなくても外さない（その返事の後始末に任せる）
import { describe, it, expect, vi } from 'vitest'
import { mountAt, settle, click, MemoryStorage, type Ctx } from './testing/harness'
import { isTipPut } from './testing/fakeApi'
import { CK, world, urlOf, panel } from './testing/cooksScenes'
import { PENDING_COOK_KEY } from './cookStore'
import { PENDING_RESTORED } from './draft'
import { tipOtherRecord } from './cookText'

vi.setConfig({ testTimeout: 30000 })

const TIP = '水を少なめに'
function pendingOf(ctx: Ctx, userId: number, recipeId: number): any {
  const raw = ctx.sessionStorage.getItem(PENDING_COOK_KEY)
  return raw ? JSON.parse(raw)[`${userId}:${recipeId}`] ?? null : null
}
const tipOf = (ctx: Ctx, userId: number, recipeId: number, cookId: number): string | null => pendingOf(ctx, userId, recipeId)?.tips?.[cookId] ?? null
function seedTips(s: MemoryStorage, userId: number, recipeId: number, tips: Record<number, string>) {
  s.setItem(PENDING_COOK_KEY, JSON.stringify({ [`${userId}:${recipeId}`]: { v: 2, userId, recipeId, savedAt: Date.now(), tips } }))
}

describe('SC72（α の残り＝A）：いまの記録でない記録のコツは、文を添えて一言を出してから外す', () => {
  it('いまの記録（myLast）のコツは成功の画面で戻し、ほかの記録のコツは一言にして外す', async () => {
    const { api, me, r1 } = world()
    const c1 = api.seedCook({ user: me, recipe: r1 }).id
    const c2 = api.seedCook({ user: me, recipe: r1 }).id
    const s = new MemoryStorage()
    seedTips(s, me.id, r1.id, { [c1]: '記録 1 のコツ', [c2]: '記録 2 のコツ' })
    const ctx = await mountAt(urlOf(r1), { api, user: me, sessionStorage: s })
    expect((ctx.field(CK.TIP_LABEL) as HTMLInputElement).value).toBe('記録 2 のコツ')
    expect(ctx.has(PENDING_RESTORED)).toBe(true)
    expect(ctx.has(tipOtherRecord(c1, '記録 1 のコツ')), '文を添えた一言').toBe(true)
    expect(tipOf(ctx, me.id, r1.id, c1), '預かりから外す').toBeNull()
    expect(tipOf(ctx, me.id, r1.id, c2), 'いまの記録のコツは残す').toBe('記録 2 のコツ')
  })
  it('いまの記録のコツがなくても、ほかの記録のコツは一言にして外す（成功の画面は開かない）', async () => {
    const { api, me, r1 } = world()
    const c1 = api.seedCook({ user: me, recipe: r1 }).id
    api.seedCook({ user: me, recipe: r1 })
    const s = new MemoryStorage()
    seedTips(s, me.id, r1.id, { [c1]: '記録 1 のコツ' })
    const ctx = await mountAt(urlOf(r1), { api, user: me, sessionStorage: s })
    expect(panel(ctx)).toBeNull()
    expect(ctx.has(tipOtherRecord(c1, '記録 1 のコツ'))).toBe(true)
    expect(pendingOf(ctx, me.id, r1.id)).toBeNull()
  })
  it('同じ画面で記録 2 に切りかわったあと、記録 1 のコツの結果が分からない：記録 1 のコツを一言にして外す', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    const c1 = api.cooks[0].id
    await ctx.type(CK.TIP_LABEL, TIP)
    const gate = api.hold(isTipPut)
    click(ctx.get(CK.TIP_SEND))
    await settle(4)
    await ctx.press(CK.GOOD) // 記録 2
    gate.fail()
    await settle(6)
    expect(ctx.has(tipOtherRecord(c1, TIP))).toBe(true)
    expect(tipOf(ctx, me.id, r1.id, c1)).toBeNull()
  })
})

describe('SC73：いまの記録が分からないときは、開かず・言わず・外さない', () => {
  it('札なしで読んだ詳細（札の取り直しが 500）：コツは預かりに残る', async () => {
    const { api, me, r1 } = world()
    const c1 = api.seedCook({ user: me, recipe: r1 }).id
    const s = new MemoryStorage()
    seedTips(s, me.id, r1.id, { [c1]: '記録 1 のコツ' })
    const ctx0 = await mountAt('/', { api, user: me, sessionStorage: s })
    api.expireAccessTokens()
    api.replyError((r) => r.path === '/api/auth/refresh', 500, 'internal', '調子が悪いようです')
    await ctx0.router.push(urlOf(r1))
    await settle(8)
    expect(panel(ctx0)).toBeNull()
    expect(ctx0.has(tipOtherRecord(c1, '記録 1 のコツ'))).toBe(false)
    expect(tipOf(ctx0, me.id, r1.id, c1)).toBe('記録 1 のコツ')
  })
})

describe('SC74：送っている最中のコツは、いまの記録でなくても外さない', () => {
  it('記録 1 のコツを送っている間に記録 2 → 離れて戻る：記録 1 のコツは一言にせず預かりに残す（返事の後始末に任せる）', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    const c1 = api.cooks[0].id
    await ctx.type(CK.TIP_LABEL, TIP)
    const gate = api.hold(isTipPut)
    click(ctx.get(CK.TIP_SEND))
    await settle(4)
    await ctx.press(CK.GOOD) // 記録 2
    await ctx.router.push(urlOf(r2))
    await settle(6)
    await ctx.router.push(urlOf(r1))
    await settle(6)
    expect(ctx.has(tipOtherRecord(c1, TIP)), '送っている最中は言わない').toBe(false)
    expect(tipOf(ctx, me.id, r1.id, c1), '送る直前の預かりのまま').toBe(TIP)
    gate.release()
    await settle(6)
    expect(api.cooks[0].tip).toBe(TIP)
  })
})
