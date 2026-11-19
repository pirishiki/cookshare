// 第 3 段階 3-1・作ってみた（画面）：送る前に離れたときの書きかけ（2026-11-20 にユーザーが B に決定。docs/screen-design-stage3.md 6 節の SC27〜SC30）。
// 「記録する」「コツを送る」を押す前に、別の画面へ移る・開き直す（部品が外れる）とき、書きかけのメモ・理由・コツを黙って預かり（sessionStorage）に書き、
// 戻ったとき開き直す。自動では送らない。空なら預けない。成功したら捨てる。別の人には戻さない。
// 実装より先に書いた落ちるテスト（落ちるのを見てから実装した）。名前の一覧は src/testing/cooksScenes.ts の先頭。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, type Ctx } from './testing/harness'
import { CK, world, urlOf, failForm, isOn, switchUser, panel } from './testing/cooksScenes'
import { DRAFT_MISMATCH } from './draft'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

const MEMO = '塩が多かった'
const TIP = '水を少なめに'
const memoField = (ctx: Ctx) => ctx.field(CK.MEMO_LABEL)
async function fill(ctx: Ctx, codes: string[], memo: string) {
  await ctx.press(CK.FAIL)
  for (const c of codes) await ctx.press(CK.REASONS[c])
  await ctx.type(CK.MEMO_LABEL, memo)
}
const go = async (ctx: Ctx, url: string) => {
  await ctx.router.push(url)
  await settle(6)
}

describe('SC27：😅 を書きかけのまま離れる → 戻ると開き直す（自動では送らない）', () => {
  it('A→B→A：別のレシピへ移って戻ると、フォームが開いて理由・メモが戻る。押せば 1 件', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['moisture', 'heat'], MEMO)
    await go(ctx, urlOf(r2))
    expect(failForm(ctx), '別のレシピには開かない').toBeNull()
    await go(ctx, urlOf(r1))
    expect(failForm(ctx)).not.toBeNull()
    expect(memoField(ctx).value).toBe(MEMO)
    expect(isOn(ctx.get(CK.REASONS.moisture))).toBe(true)
    expect(isOn(ctx.get(CK.REASONS.heat))).toBe(true)
    expect(isOn(ctx.get(CK.REASONS.taste)), '選ばなかった理由は外れたまま（対）').toBe(false)
    expect(api.cookCalls(), '自動では送らない').toHaveLength(0)
    await ctx.press(CK.RECORD)
    expect(api.cooks).toHaveLength(1)
    expect(api.cooks[0].note).toBe(MEMO)
  })

  it('開き直す（再読み込み）：フォームが開いて、メモが戻る', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    await ctx.reload(urlOf(r1))
    expect(failForm(ctx)).not.toBeNull()
    expect(memoField(ctx).value).toBe(MEMO)
    expect(isOn(ctx.get(CK.REASONS.taste))).toBe(true)
    expect(api.cookCalls()).toHaveLength(0)
  })

  it('理由だけ選んで離れても戻る。何も書いていない（空のフォーム）なら預けず、戻ってもフォームは開かない', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.FAIL)
    await go(ctx, urlOf(r2))
    expect(ctx.sessionStorage.dumpValues().some((v) => v.includes('"recipeId":' + r1.id)), '空は預けない').toBe(false)
    await go(ctx, urlOf(r1))
    expect(failForm(ctx), '空のフォームは開き直さない').toBeNull()
    await ctx.press(CK.FAIL)
    await ctx.press(CK.REASONS.other)
    await go(ctx, urlOf(r2))
    await go(ctx, urlOf(r1))
    expect(failForm(ctx), '理由だけでも戻る（対）').not.toBeNull()
    expect(isOn(ctx.get(CK.REASONS.other))).toBe(true)
  })

  it('成功したら預かりを捨てる：戻して記録したあと、離れて戻ってもフォームは開かず、メモはどこにも残らない', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    await go(ctx, urlOf(r2))
    await go(ctx, urlOf(r1))
    await ctx.press(CK.RECORD)
    expect(api.cooks).toHaveLength(1)
    await go(ctx, urlOf(r2))
    await go(ctx, urlOf(r1))
    expect(failForm(ctx)).toBeNull()
    expect(ctx.sessionStorage.holds(MEMO)).toBe(false)
  })
})

describe('SC28：書きかけのまま、人が変わる', () => {
  it('別の人がログイン：戻さず捨てて「別のアカウント」の一言。メモはどこにも残らない。前の人に戻っても戻らない', async () => {
    const { api, me, other, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    await switchUser(ctx, other, urlOf(r1))
    await settle(6)
    expect(ctx.has(DRAFT_MISMATCH)).toBe(true)
    expect(failForm(ctx)).toBeNull()
    expect(ctx.sessionStorage.holds(MEMO)).toBe(false)
    expect(ctx.localStorage.holds(MEMO)).toBe(false)
    await switchUser(ctx, me, urlOf(r1))
    await settle(6)
    expect(failForm(ctx)).toBeNull()
  })

  it('同じ人がログアウトして、ログインし直す：戻る（対）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['heat'], MEMO)
    await switchUser(ctx, me, urlOf(r1))
    await settle(6)
    expect(failForm(ctx)).not.toBeNull()
    expect(memoField(ctx).value).toBe(MEMO)
  })
})

describe('SC29：コツを書きかけのまま離れる', () => {
  it('成功の画面のコツ欄に書いて別のレシピへ → 戻ると、コツ欄が開いて文が戻る。押すと同じ記録へ', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    const cookId = api.cooks[0].id
    await ctx.type(CK.TIP_LABEL, TIP)
    await go(ctx, urlOf(r2))
    await go(ctx, urlOf(r1))
    expect(panel(ctx)).not.toBeNull()
    expect(ctx.field(CK.TIP_LABEL).value).toBe(TIP)
    expect(api.tipCalls(), '自動では送らない').toHaveLength(0)
    await ctx.press(CK.TIP_SEND)
    expect(api.tipCalls()[0].path).toBe(`/api/cooks/${cookId}/tip`)
    expect(api.cooks[0].tip).toBe(TIP)
  })

  it('送り終えた文のまま離れたら預けない（戻っても成功の画面は開かない）', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    await ctx.type(CK.TIP_LABEL, TIP)
    await ctx.press(CK.TIP_SEND)
    expect(ctx.has(CK.TIP_OK)).toBe(true)
    await go(ctx, urlOf(r2))
    await go(ctx, urlOf(r1))
    expect(panel(ctx), '送り終えた文は預けない').toBeNull()
    expect(ctx.sessionStorage.holds(TIP)).toBe(false)
  })

  it('対：同じ記録で送ったあと、文を直して離れる → 戻ると直した文（レビュー指摘 13 で「同じ記録」の場面に直した）', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    const cookId = api.cooks[0].id
    await ctx.type(CK.TIP_LABEL, TIP)
    await ctx.press(CK.TIP_SEND)
    await ctx.type(CK.TIP_LABEL, TIP + '。弱火で')
    await go(ctx, urlOf(r2))
    await go(ctx, urlOf(r1))
    expect(ctx.field(CK.TIP_LABEL).value).toBe(TIP + '。弱火で')
    await ctx.press(CK.TIP_SEND)
    expect(api.tipCalls()[api.tipCalls().length - 1].path).toBe(`/api/cooks/${cookId}/tip`)
  })
})

describe('SC30：書きかけの預かりは、送っている間の預かりとぶつからない', () => {
  it('「記録する」を押して送っている間に離れたときは、書きかけとして預けない（成功したら、戻ってもフォームは開かない）', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    const gate = api.hold((r) => r.method === 'POST' && /\/cooks$/.test(r.path))
    await ctx.press(CK.RECORD)
    await go(ctx, urlOf(r2))
    gate.release()
    await settle(6)
    await go(ctx, urlOf(r1))
    expect(failForm(ctx)).toBeNull()
    expect(ctx.sessionStorage.holds(MEMO)).toBe(false)
    expect(api.cooks).toHaveLength(1)
  })
})
