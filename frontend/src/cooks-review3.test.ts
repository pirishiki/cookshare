// 第 3 段階 3-1・作ってみた（画面）：差分の再レビュー（Sonnet 2 回目）の指摘 1・2 と、レビューが挙げた不足（docs/screen-design-stage3.md 6 節の SC44〜SC46）。
// 実装を直す前に書いた落ちるテスト（落ちるのを見てから直した）。
// - SC44（指摘 1）：😅 にメモを書いたまま 😋 を押し、札切れ（取り直しもだめ）→ ログインして戻るとメモが戻る。対：ログアウトしただけ・別の人がログイン
// - SC45（不足）：😋 を送っている間に離れ、404 でも 😅 の書きかけは戻る。結果が分からない（同じ札で預けた 😅）を戻して「記録する」→
//   前の 😋 が記録されていた（200・中身がちがう）なら、入力は残り、次の押下は新しい札で 😅 が記録される
// - SC46（指摘 2）：札なしで読み直した詳細で書きかけ → ログアウト → 同じ人でログインし直すと戻る。別の人には戻さない
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, click, type Ctx } from './testing/harness'
import { isCookPost } from './testing/fakeApi'
import { CK, world, urlOf, failForm, isOn, switchUser } from './testing/cooksScenes'
import { COOK_DIFFERENT, DETAIL_MINE_UNSURE } from './cookText'
import { DRAFT_MISMATCH } from './draft'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

const MEMO = '塩が多かった'
const memoField = (ctx: Ctx) => ctx.field(CK.MEMO_LABEL)
const keysOf = (api: ReturnType<typeof world>['api']) => api.cookCalls().map((r) => r.headers['idempotency-key'])
async function fill(ctx: Ctx, codes: string[], memo: string) {
  await ctx.press(CK.FAIL)
  for (const c of codes) await ctx.press(CK.REASONS[c])
  await ctx.type(CK.MEMO_LABEL, memo)
}
const go = async (ctx: Ctx, url: string) => {
  await ctx.router.push(url)
  await settle(6)
}
async function logout(ctx: Ctx) {
  await ctx.openMenu()
  await ctx.press('ログアウト')
}

describe('SC44（指摘 1）：😅 にメモを書いたまま 😋 を押し、札切れ', () => {
  it('取り直しもだめ → ログイン画面 → 同じ人がログインして戻ると、😅 のフォームにメモと理由が戻る（😋 は記録されていない）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['moisture'], MEMO)
    api.revokeAllSessions()
    await ctx.press(CK.GOOD)
    expect(ctx.pathname()).toBe('/login')
    await ctx.logIn(me)
    await settle(6)
    expect(ctx.pathname()).toBe(urlOf(r1))
    expect(failForm(ctx)).not.toBeNull()
    expect(memoField(ctx).value).toBe(MEMO)
    expect(isOn(ctx.get(CK.REASONS.moisture))).toBe(true)
    expect(api.cooks).toHaveLength(0)
  })

  it('対：😋 を送っている間にログアウトしただけ（だれもいない）→ 同じ人がログインして戻ると、メモが戻る', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    const gate = api.hold(isCookPost) // release の時点で処理する＝ログアウトで無効になった札は 401（取り直しもだめ）
    click(ctx.get(CK.GOOD))
    await settle(4)
    await logout(ctx)
    gate.release()
    await settle(6)
    await ctx.router.push(`/login?redirect=${encodeURIComponent(urlOf(r1))}`)
    await ctx.logIn(me)
    await settle(6)
    expect(failForm(ctx)).not.toBeNull()
    expect(memoField(ctx).value).toBe(MEMO)
  })

  it('対：😋 を送っている間に別の人がログインした → 別の人にメモを見せず、預かりにも残さない', async () => {
    const { api, me, other, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.GOOD))
    await settle(4)
    await switchUser(ctx, other, urlOf(r1))
    gate.release()
    await settle(6)
    expect(failForm(ctx)).toBeNull()
    expect(ctx.sessionStorage.holds(MEMO)).toBe(false)
  })
})

describe('SC45（レビューが挙げた不足）：😋 を送っている間の 😅 の書きかけ', () => {
  it('😋 の返事が 404（レシピが消えた・札の記録が消された）でも、戻ると 😅 のフォームにメモが戻る', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['heat'], MEMO)
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.GOOD))
    await settle(4)
    await go(ctx, urlOf(r2))
    gate.respond(404, { code: 'not_found', detail: 'このレシピか、前の記録は削除されています' })
    await settle(6)
    await go(ctx, urlOf(r1))
    expect(failForm(ctx)).not.toBeNull()
    expect(memoField(ctx).value).toBe(MEMO)
  })

  it('結果が分からない（前の 😋 は記録されていた）→ 戻した 😅 で「記録する」：F2 の一言、入力は残り、次の押下は新しい札で 😅 が記録される', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    // サーバーは 😋 を保存し、返事だけが（離れたあとに）通信切れで届かない
    let lose: () => void = () => {}
    api.intercept(
      isCookPost,
      async (_r, next) => {
        await next()
        await new Promise<void>((r) => (lose = r))
        throw new TypeError('Failed to fetch')
      },
      { times: 1 },
    )
    click(ctx.get(CK.GOOD))
    await settle(4)
    await go(ctx, urlOf(r2))
    lose()
    await settle(6)
    await go(ctx, urlOf(r1))
    expect(failForm(ctx), '（準備）😅 の書きかけが戻った').not.toBeNull()
    await ctx.press(CK.RECORD)
    expect(keysOf(api)[1], '同じ札で送る').toBe(keysOf(api)[0])
    expect(ctx.has(COOK_DIFFERENT)).toBe(true)
    expect(failForm(ctx), '入力は残る（Q2）').not.toBeNull()
    expect(memoField(ctx).value).toBe(MEMO)
    await ctx.press(CK.RECORD)
    expect(keysOf(api)[2], '次の押下は新しい札').not.toBe(keysOf(api)[0])
    expect(api.cooks).toHaveLength(2)
    expect(api.cooks[1]).toMatchObject({ result: 'fail', note: MEMO })
  })
})

describe('SC46（指摘 2）：札なしで読み直した詳細で書きかけ → ログアウト', () => {
  async function setup() {
    const w = world()
    const ctx = await mountAt('/', { api: w.api, user: w.me })
    w.api.expireAccessTokens()
    w.api.replyError((r) => r.path === '/api/auth/refresh', 500, 'server_error', '調子が悪いようです')
    await go(ctx, urlOf(w.r1))
    expect(ctx.has(DETAIL_MINE_UNSURE), '（準備）札なしで読み直した').toBe(true)
    await fill(ctx, ['taste'], MEMO)
    await logout(ctx)
    await settle(4)
    return { ...w, ctx }
  }

  it('同じ人でログインし直すと、フォームにメモが戻る（ログアウトしただけなら書く）', async () => {
    const { ctx, me, r1 } = await setup()
    await ctx.router.push(`/login?redirect=${encodeURIComponent(urlOf(r1))}`)
    await ctx.logIn(me)
    await settle(6)
    expect(failForm(ctx)).not.toBeNull()
    expect(memoField(ctx).value).toBe(MEMO)
  })

  it('別の人がログインしたら、戻さず捨てて「別のアカウント」の一言。メモはどこにも残らない', async () => {
    const { ctx, other, r1 } = await setup()
    await ctx.router.push(`/login?redirect=${encodeURIComponent(urlOf(r1))}`)
    await ctx.logIn(other)
    await settle(6)
    expect(ctx.has(DRAFT_MISMATCH)).toBe(true)
    expect(failForm(ctx)).toBeNull()
    expect(ctx.sessionStorage.holds(MEMO)).toBe(false)
  })
})
