// 第 3 段階 3-1・作ってみた（画面）：差分の再レビュー（Sonnet 1 回目）の指摘 1〜7（docs/screen-design-stage3.md 6 節の SC39〜SC43）。
// 実装を直す前に書いた落ちるテスト（落ちるのを見てから直した）。
// - 指摘 1（SC39）：😅 にメモを書いたまま 😋 を押し、返事の前に離れる → どの返事でも、戻るとフォームにメモ
// - 指摘 2（SC40）：札の取り直しが 500 で、札なしで読み直した詳細でも、書きかけを預けて戻せる
// - 指摘 4（SC41）：確かな失敗で預けた 😅 は「送っていない」扱い（7 日後に期限切れの一言を出さない）。何も書いていない 😅 は預けない
// - 指摘 5（SC42）：コツ欄を空にしたら、コツの預かりを外す
// - 指摘 7（SC43）：(a) 一度送った札は、あとの書きかけの書き直しで「送っていない」に戻らない
//                  (b) 札の取り直しの通信切れ・時間切れ・別のタブの札を確かめる /api/auth/me の失敗でも、詳細は札なしで開ける
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, click, fieldByLabel, type Ctx } from './testing/harness'
import { isCookPost, isTipPut, type FakeApi, type FakeUser } from './testing/fakeApi'
import { CK, world, urlOf, failForm, isOn } from './testing/cooksScenes'
import { COOK_PENDING_EXPIRED, DETAIL_MINE_UNSURE } from './cookText'
import { PENDING_RESTORED } from './draft'
import { REFRESH_KEY } from './session'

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
async function loginAs(api: FakeApi, u: FakeUser) {
  const res = await api.fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: u.email, password: u.password }),
  })
  return (await res.json()) as { accessToken: string; refreshToken: string }
}

describe('SC39（指摘 1）：😅 にメモを書いたまま 😋 を押し、返事の前に離れる', () => {
  it.each(['release', 'fail', 'respond400'] as const)('😋 の返事が %s でも、戻ると 😅 のフォームにメモと理由が戻る', async (how) => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['heat'], MEMO)
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.GOOD))
    await settle(4)
    await go(ctx, urlOf(r2))
    if (how === 'release') gate.release()
    else if (how === 'fail') gate.fail()
    else gate.respond(400, { code: 'invalid', detail: '入力内容を確認してください', fields: {} })
    await settle(6)
    await go(ctx, urlOf(r1))
    expect(failForm(ctx)).not.toBeNull()
    expect(memoField(ctx).value).toBe(MEMO)
    expect(isOn(ctx.get(CK.REASONS.heat))).toBe(true)
  })
})

describe('SC40（指摘 2）：札の取り直しが 500 で、札なしで読み直した詳細', () => {
  it('メモを書いて離れて戻ると、フォームにメモが戻る（黙って消えない）', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt('/', { api, user: me })
    api.expireAccessTokens()
    api.replyError((r) => r.path === '/api/auth/refresh', 500, 'server_error', '調子が悪いようです')
    await go(ctx, urlOf(r1))
    expect(ctx.has(DETAIL_MINE_UNSURE), '（準備）札なしで読み直した').toBe(true)
    await fill(ctx, ['taste'], MEMO)
    await go(ctx, urlOf(r2))
    await go(ctx, urlOf(r1))
    expect(failForm(ctx)).not.toBeNull()
    expect(memoField(ctx).value).toBe(MEMO)
  })
})

describe('SC41（指摘 4）：確かな失敗で預けた 😅・何も書いていない 😅', () => {
  it('確かな失敗（429）で離れて預けた 😅 は、7 日後に戻っても「保存されたか分かりません」を出さない（送ったが断られた＝サーバーに札がない）', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-20T00:00:00Z'))
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.RECORD))
    await settle(4)
    await go(ctx, urlOf(r2))
    gate.respond(429, { code: 'write_rate', detail: 'しばらくしてから、もう一度記録してください' })
    await settle(6)
    vi.setSystemTime(new Date('2026-11-27T00:00:01Z'))
    await go(ctx, urlOf(r1))
    expect(failForm(ctx)).not.toBeNull()
    expect(ctx.has(COOK_PENDING_EXPIRED)).toBe(false)
  })

  it('理由もメモも空の 😅 が 429 で断られて離れても、預けない（戻っても空のフォームは開かない）', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.FAIL)
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.RECORD))
    await settle(4)
    await go(ctx, urlOf(r2))
    gate.respond(429, { code: 'write_rate', detail: 'しばらくしてから、もう一度記録してください' })
    await settle(6)
    await go(ctx, urlOf(r1))
    expect(failForm(ctx)).toBeNull()
    expect(ctx.has(PENDING_RESTORED)).toBe(false)
  })
})

describe('SC42（指摘 5）：コツ欄を空にしたら、コツの預かりを外す', () => {
  it('コツを預けたあと（結果が分からない）、欄を空にして開き直すと、成功の画面もコツ欄も開かず「戻しました」も出ない', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    await ctx.type(CK.TIP_LABEL, TIP)
    api.networkDown(isTipPut)
    await ctx.press(CK.TIP_SEND)
    await ctx.type(CK.TIP_LABEL, '')
    await ctx.reload(urlOf(r1))
    expect(fieldByLabel(ctx.container, CK.TIP_LABEL)).toBeNull()
    expect(ctx.has(PENDING_RESTORED)).toBe(false)
  })
})

describe('SC43（指摘 7）', () => {
  it('(a) 結果が分からない → 入力を直す → 離れる → 7 日後に戻る：期限切れの一言が出る（直しで「送っていない」に戻らない）', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-20T00:00:00Z'))
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    api.networkDown(isCookPost)
    await ctx.press(CK.RECORD)
    await ctx.type(CK.MEMO_LABEL, MEMO + '。直した')
    await go(ctx, urlOf(r2))
    vi.setSystemTime(new Date('2026-11-27T00:00:01Z'))
    await go(ctx, urlOf(r1))
    expect(ctx.has(COOK_PENDING_EXPIRED)).toBe(true)
    expect(memoField(ctx).value).toBe(MEMO + '。直した')
  })

  it('(b) 札の取り直しが通信切れでも、詳細は札なしで開き「確かめられませんでした」', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt('/', { api, user: me })
    api.expireAccessTokens()
    api.networkDown((r) => r.path === '/api/auth/refresh')
    await go(ctx, urlOf(r1))
    expect(ctx.has('肉じゃが')).toBe(true)
    expect(ctx.has(DETAIL_MINE_UNSURE)).toBe(true)
  })

  it('(b) 札の取り直しが時間切れ（30 秒）でも、詳細は札なしで開く', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { api, me, r1 } = world()
    const ctx = await mountAt('/', { api, user: me })
    api.expireAccessTokens()
    api.hangUntilTimeout((r) => r.path === '/api/auth/refresh')
    void ctx.router.push(urlOf(r1))
    await settle(6)
    await vi.advanceTimersByTimeAsync(30_001)
    await settle(8)
    expect(ctx.has('肉じゃが')).toBe(true)
    expect(ctx.has(DETAIL_MINE_UNSURE)).toBe(true)
  })

  it('(b) 別のタブで同じ人がログインし直した札を確かめる /api/auth/me が 500 でも、詳細は札なしで開く', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt('/', { api, user: me })
    const other = await loginAs(api, me)
    ctx.localStorage.setItem(REFRESH_KEY, other.refreshToken)
    api.expireAccessTokens()
    api.replyError((r) => r.path === '/api/auth/me', 500, 'server_error', '調子が悪いようです')
    await go(ctx, urlOf(r1))
    expect(ctx.has('肉じゃが')).toBe(true)
    expect(ctx.has(DETAIL_MINE_UNSURE)).toBe(true)
  })
})
