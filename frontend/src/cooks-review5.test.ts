// 第 3 段階 3-1・作ってみた（画面）：差分の再レビュー（Sonnet）の指摘 1〜4 と、ユーザーが決めた指摘 3 の A（2026-11-21）
// （docs/screen-design-stage3.md 6 節の SC58〜SC62）。実装を直す前に書いたテスト。
// 正直な記録（2026-11-21 の Opus のレビュー指摘 6）：SC60 は、直す前の実装でも通った（もとからあった動きを守るテスト）。
// SC62 の画面のテストも、直す前の実装で通った（runTip の heldTip を外す条件の直しは、動きを変えていなかった）。そのため SC62 は、
// planTip の純粋なテスト（人が変わっていても 404 は外す計画）に書き直し、画面のテストは動きの固定として残した。
// - SC58（指摘 1）：コツを送っている間にログアウトして返事：成功・404＝コツの預かりを外す。結果が分からない＝そのまま（コツの預かりには「送ったか」がない）。別の人のスロットに触らない
// - SC59（指摘 1）：ログアウト → 成功 → 同じ人がログイン → 戻る：記録もコツも、保存済みのものを「戻しました」で出さない
// - SC60（指摘 2）：送っている間に pagehide（「送った」）→ 429：預かりは「送っていない」に戻り、7 日後も期限切れの一言を出さない
// - SC61（指摘 3・2026-11-21 にユーザーが決定＝A）：ログアウトしたまま確かな失敗が届いた：書きかけがあれば「送っていない」に戻す
// - SC62（指摘 4）：コツの 404 は、人が変わっていても、その記録のコツの預かりを外す（純粋なテスト）。別の記録の 404 で、いまの記録のコツの追いかけを外さない（画面）
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, click, type Ctx } from './testing/harness'
import { isCookPost, isTipPut } from './testing/fakeApi'
import { CK, world, urlOf, failForm, panel, switchUser } from './testing/cooksScenes'
import { PENDING_COOK_KEY } from './cookStore'
import { PENDING_RESTORED } from './draft'
import { COOK_PENDING_EXPIRED } from './cookText'
import { planTip } from './cookPlan'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

const MEMO = '塩が多かった'
const TIP = '水を少なめに'
async function fill(ctx: Ctx, codes: string[], memo: string) {
  await ctx.press(CK.FAIL)
  for (const c of codes) await ctx.press(CK.REASONS[c])
  await ctx.type(CK.MEMO_LABEL, memo)
}
function pendingOf(ctx: Ctx, userId: number, recipeId: number): any {
  const raw = ctx.sessionStorage.getItem(PENDING_COOK_KEY)
  return raw ? JSON.parse(raw)[`${userId}:${recipeId}`] ?? null : null
}
const go = async (ctx: Ctx, url: string) => {
  await ctx.router.push(url)
  await settle(6)
}
async function logout(ctx: Ctx) {
  await ctx.openMenu()
  await ctx.press('ログアウト')
  await settle(4)
}
async function loginBack(ctx: Ctx, u: { email: string; password: string }, url: string) {
  await ctx.router.push(`/login?redirect=${encodeURIComponent(url)}`)
  await ctx.logIn(u)
  await settle(6)
}
/** サーバーは処理して保存し、返事だけを止める */
function holdAfterSave(api: ReturnType<typeof world>['api'], match: Parameters<typeof api.intercept>[0]) {
  let deliver: () => void = () => {}
  let drop: () => void = () => {}
  api.intercept(
    match,
    async (_r, next) => {
      const res = await next()
      return new Promise<Response>((resolve, reject) => {
        deliver = () => resolve(res)
        drop = () => reject(new TypeError('Failed to fetch'))
      })
    },
    { times: 1 },
  )
  return { deliver: () => deliver(), drop: () => drop() }
}

describe('SC58（指摘 1）：コツを送っている間にログアウトして、返事が届いた', () => {
  async function tipSentThenLogout(how: 'deliver' | 'drop' | 'gone') {
    const w = world()
    const ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me })
    await ctx.press(CK.GOOD)
    await ctx.type(CK.TIP_LABEL, TIP)
    let finish: () => void
    if (how === 'gone') {
      const gate = w.api.hold(isTipPut)
      finish = () => gate.respond(404, { code: 'not_found', detail: '見つかりません' })
    } else {
      const h = holdAfterSave(w.api, isTipPut)
      finish = how === 'deliver' ? h.deliver : h.drop
    }
    click(ctx.get(CK.TIP_SEND))
    await settle(4)
    await logout(ctx)
    finish()
    await settle(6)
    return { ...w, ctx }
  }
  it('成功：送る直前に預けたコツを外す', async () => {
    const { ctx, me, r1 } = await tipSentThenLogout('deliver')
    expect(pendingOf(ctx, me.id, r1.id)?.tips ?? null).toBeNull()
  })
  it('404：外す', async () => {
    const { ctx, me, r1 } = await tipSentThenLogout('gone')
    expect(pendingOf(ctx, me.id, r1.id)?.tips ?? null).toBeNull()
  })
  it('結果が分からない：送った文のまま残す（コツの預かりには「送ったか」がない。置きかえなので送り直しても 2 つにならない）', async () => {
    const { ctx, me, r1, api } = await tipSentThenLogout('drop')
    expect(pendingOf(ctx, me.id, r1.id)?.tips).toEqual({ [api.cooks[0].id]: TIP })
  })
  it('別の人がログインしてから成功が届いても、別の人のコツの書きかけ（別のスロット）には触らない', async () => {
    const { api, me, other, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    await ctx.type(CK.TIP_LABEL, TIP)
    const h = holdAfterSave(api, isTipPut)
    click(ctx.get(CK.TIP_SEND))
    await settle(4)
    await switchUser(ctx, other, urlOf(r1))
    await settle(6)
    await ctx.press(CK.GOOD)
    await ctx.type(CK.TIP_LABEL, '別の人のコツ')
    await go(ctx, urlOf(r2))
    const before = pendingOf(ctx, other.id, r1.id)
    expect(Object.values(before?.tips ?? {}), '（準備）').toEqual(['別の人のコツ'])
    h.deliver()
    await settle(6)
    expect(pendingOf(ctx, other.id, r1.id)).toEqual(before)
  })
})

describe('SC59（指摘 1）：ログアウト → 成功 → 同じ人がログイン → 戻る', () => {
  it('記録：保存済みの 😅 を「戻しました」で出さない（フォームも開かない）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    const h = holdAfterSave(api, isCookPost)
    click(ctx.get(CK.RECORD))
    await settle(4)
    await logout(ctx)
    h.deliver()
    await settle(6)
    await loginBack(ctx, me, urlOf(r1))
    expect(failForm(ctx)).toBeNull()
    expect(ctx.has(PENDING_RESTORED)).toBe(false)
    expect(api.cooks).toHaveLength(1)
  })
  it('コツ：保存済みの文を「戻しました」で出さない（成功の画面も開かない）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    await ctx.type(CK.TIP_LABEL, TIP)
    const h = holdAfterSave(api, isTipPut)
    click(ctx.get(CK.TIP_SEND))
    await settle(4)
    await logout(ctx)
    h.deliver()
    await settle(6)
    await loginBack(ctx, me, urlOf(r1))
    expect(panel(ctx)).toBeNull()
    expect(ctx.has(PENDING_RESTORED)).toBe(false)
    expect(api.cooks[0].tip).toBe(TIP)
  })
})

describe('SC60（指摘 2）：送っている間にページが隠れて「送った」になったあと、429', () => {
  it('預かりは「送っていない」に戻り、7 日後に開き直しても期限切れの一言を出さない', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-21T00:00:00Z'))
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.RECORD))
    await settle(4)
    window.dispatchEvent(new Event('pagehide'))
    await settle(2)
    expect(pendingOf(ctx, me.id, r1.id)?.cook?.sent, '（準備）書き直しで「送った」').toBe(true)
    gate.respond(429, { code: 'write_rate', detail: 'しばらくしてから、もう一度記録してください' })
    await settle(6)
    expect(pendingOf(ctx, me.id, r1.id)?.cook).toMatchObject({ sent: false, note: MEMO })
    vi.setSystemTime(new Date('2026-11-28T00:00:01Z'))
    await ctx.reload(urlOf(r1))
    expect(failForm(ctx)).not.toBeNull()
    expect(ctx.has(COOK_PENDING_EXPIRED)).toBe(false)
  })
})

describe('SC61（指摘 3・2026-11-21 にユーザーが決定＝A）：ログアウトしたまま確かな失敗が届いた', () => {
  it('書きかけがあれば「送っていない」に戻す（ページが隠れて「送った」になっていても）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.RECORD))
    await settle(4)
    window.dispatchEvent(new Event('pagehide'))
    await settle(2)
    await logout(ctx)
    gate.respond(429, { code: 'write_rate', detail: 'しばらくしてから、もう一度記録してください' })
    await settle(6)
    expect(pendingOf(ctx, me.id, r1.id)?.cook).toMatchObject({ sent: false, note: MEMO })
  })
})

describe('SC62（指摘 4）：コツの 404 は、人が変わっていても、その記録のコツの預かりを外す', () => {
  // 純粋なテスト（2026-11-21 の Opus のレビュー指摘 6 で書き直した）：planTip が、送った人とちがう人のときの 404 でも外す計画を返す
  it.each([
    ['ログアウトした', true],
    ['別の人がログインした', false],
  ] as const)('%s：drop がある（その記録の分を、文に関係なく）', (_n, loggedOut) => {
    const p = planTip(
      { kind: 'reply', cookId: 7, outcome: 'gone', onScreen: false, sameUser: false, loggedOut, sentBody: TIP },
      { cookId: null, good: false, text: '', blank: true, sentBody: null, gone: false, sending: false },
    )
    expect(p.drop).toEqual({ cookId: 7 })
    expect(p.gone).toBe(true)
  })
  // 画面のテスト（前の実装でも通る。動きの固定：別の記録の 404 のあとも、いまの記録のコツを直すと預かりに書く）
  it('記録 1 のコツを送っている間に記録 2 へ → 記録 2 のコツが結果の分からない失敗 → 記録 1 が 404 → 記録 2 のコツを直すと、その場で預かりに書く', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    await ctx.type(CK.TIP_LABEL, TIP)
    const gate = api.hold(isTipPut)
    click(ctx.get(CK.TIP_SEND))
    await settle(4)
    await ctx.press(CK.GOOD) // 記録 2
    const c2 = api.cooks[1].id
    await ctx.type(CK.TIP_LABEL, '記録 2 のコツ')
    api.networkDown(isTipPut)
    await ctx.press(CK.TIP_SEND)
    gate.respond(404, { code: 'not_found', detail: '見つかりません' })
    await settle(6)
    await ctx.type(CK.TIP_LABEL, '記録 2 のコツ。直した')
    expect(pendingOf(ctx, me.id, r1.id)?.tips?.[c2]).toBe('記録 2 のコツ。直した')
  })
})
