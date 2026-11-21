// 第 3 段階 3-1・作ってみた（画面）：Opus のレビュー（cookPlan.ts 全体の整合）の指摘 1〜8 と、ユーザーが決めた α・β（2026-11-21）
// （docs/screen-design-stage3.md 6 節の SC63〜SC71）。実装を直す前に書いた落ちるテスト（どれが落ちたかは PR の説明文に書く。
// SC68・SC69・SC70 の「対」は直す前から通った＝もとからある動きを守るテスト。変異で落ちることを確かめた）。
// - SC71（全組み合わせの表で見つけた）：😅 を送っている間に離れて同じレシピへ戻り 404：戻った画面に開き直す
// - SC63（指摘 1・α＝A）：コツの預かりは記録ごと（tips）。離れたときの記録 2 の書きかけが、記録 1 のコツを置きかえない。
//   開いたときに戻すのは、いまの記録（詳細の myLast）のコツだけ。前の版（v1 の tip）も読む。
//   ほかの記録のコツは、はじめ「預かりに残す」と決めたが、2026-11-21 に「文を添えた一言を出して外す」に決め直した（α の残りの A。
//   cooks-review7.test.ts の SC72）。この節の期待も、それに合わせて直した
// - SC64（指摘 2）：コツを送っている間に同じ人がログインし直した（札切れ）：一言を出し、成功の画面のコツ欄を開き直す（SC57 のコツ版）
// - SC65（指摘 3）：コツを送っている最中に 😋 で記録 2：送っている最中のコツに「外しました」と言わない
// - SC66（指摘 4）：ログアウトしたまま確かな失敗が届き、書きかけがない：送る直前の預かりを外す（SC61 の空の対）
// - SC67（指摘 5）：送り終えた文に打ち戻したら、預かりを外す（保存済みの文を「戻しました」で出さない）
// - SC68（指摘 7）：別の人がログインしてから、前の人の確かな失敗・404・成功が届いた：前の人のメモを預かりに書かない
// - SC69（指摘 8）：ログアウト中に成功し、送っている間に直した 😅 は、フォームに残る
// - SC70（β＝A）：札切れ（401）は「送っていない」で預ける。初めて送った札なら、7 日後も期限切れの一言を出さない
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, click, MemoryStorage, type Ctx } from './testing/harness'
import { isCookPost, isTipPut } from './testing/fakeApi'
import { CK, world, urlOf, failForm, panel, switchUser } from './testing/cooksScenes'
import { PENDING_COOK_KEY } from './cookStore'
import { DRAFT_UNREADABLE, PENDING_RESTORED } from './draft'
import { COOK_PENDING_EXPIRED, tipOtherRecord } from './cookText'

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
/** その記録のコツの預かり（なければ null） */
const tipOf = (ctx: Ctx, userId: number, recipeId: number, cookId: number): string | null => pendingOf(ctx, userId, recipeId)?.tips?.[cookId] ?? null
const go = async (ctx: Ctx, url: string) => {
  await ctx.router.push(url)
  await settle(6)
}
async function logout(ctx: Ctx) {
  await ctx.openMenu()
  await ctx.press('ログアウト')
  await settle(4)
}
async function relogin(ctx: Ctx, u: { email: string; password: string }, url: string) {
  await logout(ctx)
  await ctx.router.push(`/login?redirect=${encodeURIComponent(url)}`)
  await ctx.logIn(u)
  await settle(6)
}
const tipField = (ctx: Ctx) => ctx.field(CK.TIP_LABEL) as HTMLInputElement | null
/** サーバーは処理して保存し、返事だけを止める（ログアウト・人の切りかえのあとに成功を届けるため） */
function holdAfterSave(api: ReturnType<typeof world>['api'], match: Parameters<typeof api.intercept>[0]) {
  let deliver: () => void = () => {}
  api.intercept(
    match,
    async (_r, next) => {
      const res = await next()
      return new Promise<Response>((resolve) => {
        deliver = () => resolve(res)
      })
    },
    { times: 1 },
  )
  return { deliver: () => deliver() }
}

describe('SC63（指摘 1・α＝A）：コツの預かりは記録ごと', () => {
  it.each(['uncertain', 'certain'] as const)('記録 1 のコツ（%s）が、記録 2 の欄の書きかけで置きかわらない（離れたあとも）', async (how) => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    const c1 = api.cooks[0].id
    await ctx.type(CK.TIP_LABEL, TIP)
    const gate = api.hold(isTipPut)
    click(ctx.get(CK.TIP_SEND))
    await settle(4)
    await ctx.press(CK.GOOD)
    const c2 = api.cooks[1].id
    await ctx.type(CK.TIP_LABEL, 'X')
    if (how === 'uncertain') gate.fail()
    else gate.respond(400, { code: 'invalid', detail: '入力内容を確認してください', fields: {} })
    await settle(6)
    // 記録 1 の文は、記録 2 の欄に入らず、開き直しで「記録 1 に書いていたコツ」の一言にして外す（2026-11-21 に決定＝α の残りの A。SC72）
    expect(ctx.has(tipOtherRecord(c1, TIP)), '記録 1 の文は一言に残る').toBe(true)
    expect(tipOf(ctx, me.id, r1.id, c1)).toBeNull()
    await go(ctx, urlOf(r2))
    expect(tipOf(ctx, me.id, r1.id, c1), '離れたあとも、記録 2 の書きかけが記録 1 の分に入らない').toBeNull()
    expect(tipOf(ctx, me.id, r1.id, c2), '記録 2 の書きかけは、記録 2 の分として').toBe('X')
  })

  it('開いたときは、いまの記録（詳細の myLast）のコツだけを戻す。ほかの記録のコツは一言にして外す（SC72）', async () => {
    const { api, me, r1 } = world()
    const c1 = api.seedCook({ user: me, recipe: r1 }).id
    const c2 = api.seedCook({ user: me, recipe: r1 }).id
    const s = new MemoryStorage()
    s.setItem(PENDING_COOK_KEY, JSON.stringify({ [`${me.id}:${r1.id}`]: { v: 2, userId: me.id, recipeId: r1.id, savedAt: Date.now(), tips: { [c1]: '記録 1 のコツ', [c2]: '記録 2 のコツ' } } }))
    const ctx = await mountAt(urlOf(r1), { api, user: me, sessionStorage: s })
    expect(panel(ctx)).not.toBeNull()
    expect(tipField(ctx)?.value).toBe('記録 2 のコツ')
    expect(ctx.has(PENDING_RESTORED)).toBe(true)
    expect(tipOf(ctx, me.id, r1.id, c1), '記録 1 のコツは、一言にして外す（SC72）').toBeNull()
  })

  it('いまの記録のコツがなければ、ほかの記録のコツで成功の画面を開かない（一言にして外す。SC72）', async () => {
    const { api, me, r1 } = world()
    const c1 = api.seedCook({ user: me, recipe: r1 }).id
    api.seedCook({ user: me, recipe: r1 })
    const s = new MemoryStorage()
    s.setItem(PENDING_COOK_KEY, JSON.stringify({ [`${me.id}:${r1.id}`]: { v: 2, userId: me.id, recipeId: r1.id, savedAt: Date.now(), tips: { [c1]: '記録 1 のコツ' } } }))
    const ctx = await mountAt(urlOf(r1), { api, user: me, sessionStorage: s })
    expect(panel(ctx)).toBeNull()
    expect(ctx.has(tipOtherRecord(c1, '記録 1 のコツ'))).toBe(true)
    expect(tipOf(ctx, me.id, r1.id, c1)).toBeNull()
  })

  it.each([
    ['v: 1', 1],
    ['版なし', undefined],
  ] as const)('前の版（%s の tip）も読んで戻す（読み取れなかったと言わない）', async (_n, v) => {
    const { api, me, r1 } = world()
    const c1 = api.seedCook({ user: me, recipe: r1 }).id
    const s = new MemoryStorage()
    s.setItem(PENDING_COOK_KEY, JSON.stringify({ [`${me.id}:${r1.id}`]: { v, userId: me.id, recipeId: r1.id, savedAt: Date.now(), tip: { cookId: c1, body: TIP } } }))
    const ctx = await mountAt(urlOf(r1), { api, user: me, sessionStorage: s })
    expect(tipField(ctx)?.value).toBe(TIP)
    expect(ctx.has(DRAFT_UNREADABLE)).toBe(false)
    // 直すと、新しい版（記録ごとの tips）で書き直す
    await ctx.type(CK.TIP_LABEL, TIP + '。弱火で')
    expect(pendingOf(ctx, me.id, r1.id)).toMatchObject({ v: 2, tips: { [c1]: TIP + '。弱火で' } })
    expect(pendingOf(ctx, me.id, r1.id)?.tip).toBeUndefined()
  })

  it('記録 1 の 404 は、記録 1 のコツだけを外す（記録 2 のコツは残す）', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    const c1 = api.cooks[0].id
    await ctx.type(CK.TIP_LABEL, TIP)
    const gate = api.hold(isTipPut)
    click(ctx.get(CK.TIP_SEND))
    await settle(4)
    await ctx.press(CK.GOOD)
    const c2 = api.cooks[1].id
    await ctx.type(CK.TIP_LABEL, '記録 2 のコツ')
    await go(ctx, urlOf(r2))
    expect(tipOf(ctx, me.id, r1.id, c2), '（準備）').toBe('記録 2 のコツ')
    gate.respond(404, { code: 'not_found', detail: '見つかりません' })
    await settle(6)
    expect(tipOf(ctx, me.id, r1.id, c1)).toBeNull()
    expect(tipOf(ctx, me.id, r1.id, c2)).toBe('記録 2 のコツ')
  })
})

describe('SC64（指摘 2）：コツを送っている間に同じ人がログインし直した（札切れ）', () => {
  it('一言が出て、成功の画面のコツ欄が戻る（記録の SC57 と同じ形）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    const c1 = api.cooks[0].id
    await ctx.type(CK.TIP_LABEL, TIP)
    const gate = api.hold(isTipPut)
    click(ctx.get(CK.TIP_SEND))
    await settle(4)
    await relogin(ctx, me, urlOf(r1))
    gate.release()
    await settle(8)
    expect(ctx.has('ログインし直したため送られませんでした')).toBe(true)
    expect(tipOf(ctx, me.id, r1.id, c1), '預かりにある').toBe(TIP)
    expect(panel(ctx), '「もう一度押してください」の押す先が画面にある').not.toBeNull()
    expect(tipField(ctx)?.value).toBe(TIP)
  })
})

describe('SC65（指摘 3）：コツを送っている最中に 😋 で記録 2', () => {
  it('送っている最中のコツに「外しました」と言わない（届けば保存される）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    await ctx.type(CK.TIP_LABEL, TIP)
    const gate = api.hold(isTipPut)
    click(ctx.get(CK.TIP_SEND))
    await settle(4)
    await ctx.press(CK.GOOD)
    const said = ctx.has('新しい記録には移さず外しました')
    gate.release()
    await settle(6)
    expect(api.cooks[0].tip, 'サーバーには保存').toBe(TIP)
    expect(said, '送っている最中＝保存されたのに「外しました」').toBe(false)
  })
})

describe('SC66（指摘 4）：ログアウトしたまま確かな失敗が届き、書きかけがない（SC61 の空の対）', () => {
  it('😋：送る直前の預かりを外す', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    const gate = api.hold(isCookPost)
    await ctx.press(CK.GOOD)
    await logout(ctx)
    gate.respond(429, { code: 'write_rate', detail: 'しばらくしてから、もう一度記録してください' })
    await settle(6)
    expect(pendingOf(ctx, me.id, r1.id)).toBeNull()
  })
  it('空の 😅：預かりを外し、同じ人が戻っても空のフォームを開かない（SC41 と同じ）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.FAIL)
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.RECORD))
    await settle(4)
    await logout(ctx)
    gate.respond(429, { code: 'write_rate', detail: 'しばらくしてから、もう一度記録してください' })
    await settle(6)
    expect(pendingOf(ctx, me.id, r1.id)).toBeNull()
    await ctx.router.push(`/login?redirect=${encodeURIComponent(urlOf(r1))}`)
    await ctx.logIn(me)
    await settle(6)
    expect(failForm(ctx)).toBeNull()
  })
})

describe('SC67（指摘 5）：送り終えた文に打ち戻したら、預かりを外す', () => {
  it('送っている間に直し、届いたあと送った文に戻した：保存済みの文を預かりに残さない（開き直しても「戻しました」と出さない）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    const c1 = api.cooks[0].id
    await ctx.type(CK.TIP_LABEL, TIP)
    const gate = api.hold(isTipPut)
    click(ctx.get(CK.TIP_SEND))
    await settle(4)
    await ctx.type(CK.TIP_LABEL, TIP + '。弱火で')
    gate.release()
    await settle(6)
    await ctx.type(CK.TIP_LABEL, TIP + '。弱火で煮る')
    expect(tipOf(ctx, me.id, r1.id, c1), '（準備）送っていない文は預ける').toBe(TIP + '。弱火で煮る')
    await ctx.type(CK.TIP_LABEL, TIP)
    expect(tipOf(ctx, me.id, r1.id, c1)).toBeNull()
    await ctx.reload(urlOf(r1))
    expect(ctx.has(PENDING_RESTORED)).toBe(false)
  })
})

describe('SC68（指摘 7）：別の人がログインしてから、前の人の返事が届いた', () => {
  it.each(['certain', 'gone'] as const)('😅 の書きかけ（%s）：前の人の預かりに書かない', async (how) => {
    const { api, me, other, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.RECORD))
    await settle(4)
    await switchUser(ctx, other, urlOf(r1))
    await settle(6)
    if (how === 'certain') gate.respond(429, { code: 'write_rate', detail: 'しばらくしてから、もう一度記録してください' })
    else gate.respond(404, { code: 'not_found', detail: '見つかりません' })
    await settle(6)
    expect(pendingOf(ctx, me.id, r1.id)).toBeNull()
  })
  it('成功（送っている間に直した 😅）：前の人の預かりに書かない', async () => {
    const { api, me, other, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    const h = holdAfterSave(api, isCookPost)
    click(ctx.get(CK.RECORD))
    await settle(4)
    await ctx.type(CK.MEMO_LABEL, MEMO + '。次は減らす')
    await switchUser(ctx, other, urlOf(r1))
    await settle(6)
    h.deliver()
    await settle(6)
    expect(api.cooks).toHaveLength(1)
    expect(pendingOf(ctx, me.id, r1.id)).toBeNull()
  })
})

describe('SC69（指摘 8）：ログアウト中に成功し、送っている間に直した 😅', () => {
  it('直した入力はフォームに残る（記録されたのは送った分だけ）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    const h = holdAfterSave(api, isCookPost)
    click(ctx.get(CK.RECORD))
    await settle(4)
    await ctx.type(CK.MEMO_LABEL, MEMO + '。次は減らす')
    await logout(ctx)
    h.deliver()
    await settle(6)
    expect(api.cooks).toHaveLength(1)
    expect(failForm(ctx), 'フォームが残る').not.toBeNull()
    expect((ctx.field(CK.MEMO_LABEL) as HTMLTextAreaElement | null)?.value).toBe(MEMO + '。次は減らす')
  })
  it('対：直していなければ、記録された入力はフォームから消す（SC59）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    const h = holdAfterSave(api, isCookPost)
    click(ctx.get(CK.RECORD))
    await settle(4)
    await logout(ctx)
    h.deliver()
    await settle(6)
    expect(api.cooks).toHaveLength(1)
    expect(failForm(ctx)).toBeNull()
  })
})

describe('SC71（全組み合わせの表で見つけた）：😅 を送っている間に離れて同じレシピへ戻り、404 が届いた', () => {
  it('戻った画面に、書いた 😅 を開き直す（新しい札の書きかけ）', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.RECORD))
    await settle(4)
    await go(ctx, urlOf(r2))
    await go(ctx, urlOf(r1))
    expect(failForm(ctx), '（準備）送っている最中の預かりは戻さない').toBeNull()
    gate.respond(404, { code: 'not_found', detail: '見つかりません' })
    await settle(6)
    expect(failForm(ctx)).not.toBeNull()
    expect((ctx.field(CK.MEMO_LABEL) as HTMLTextAreaElement).value).toBe(MEMO)
    expect(pendingOf(ctx, me.id, r1.id)?.cook).toMatchObject({ sent: false, note: MEMO })
  })
})

describe('SC70（β＝A）：札切れ（401）は「送っていない」で預ける', () => {
  it('初めて送った札：7 日後に開き直しても期限切れの一言を出さず、書きかけを戻す（サーバーは記録していない）', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-21T00:00:00Z'))
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.RECORD))
    await settle(4)
    await relogin(ctx, me, urlOf(r1))
    gate.release()
    await settle(8)
    expect(ctx.has('ログインし直したため送られませんでした'), '（準備）札切れ').toBe(true)
    expect(pendingOf(ctx, me.id, r1.id)?.cook).toMatchObject({ sent: false, note: MEMO })
    vi.setSystemTime(new Date('2026-11-28T00:00:01Z'))
    await ctx.reload(urlOf(r1))
    expect(api.cooks).toHaveLength(0)
    expect(ctx.has(COOK_PENDING_EXPIRED)).toBe(false)
    expect(failForm(ctx)).not.toBeNull()
  })
  it('画面にいたまま札切れ（ログイン画面へ移る）：移るときの預けが「送った」で書き直さない', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.RECORD))
    await settle(4)
    api.expireAccessTokens()
    api.expireRefreshTokens()
    gate.release()
    await settle(8)
    expect(ctx.pathname(), '（準備）ログイン画面へ').toBe('/login')
    expect(pendingOf(ctx, me.id, r1.id)?.cook).toMatchObject({ sent: false, note: MEMO })
  })
  it('対：前に結果が分からない送信があった札は「送った」のまま（期限を当てる）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    api.networkDown(isCookPost)
    await ctx.press(CK.RECORD)
    await settle(4)
    expect(pendingOf(ctx, me.id, r1.id)?.cook?.sent, '（準備）結果が分からない').toBe(true)
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.RECORD))
    await settle(4)
    await relogin(ctx, me, urlOf(r1))
    gate.release()
    await settle(8)
    expect(pendingOf(ctx, me.id, r1.id)?.cook?.sent).toBe(true)
  })
})
