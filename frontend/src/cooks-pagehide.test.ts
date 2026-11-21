// 第 3 段階 3-1・作ってみた（画面）：預かりを書く所を 1 つにまとめた（cookPlan.ts）あとの守りと、
// 送っている間の再読み込み・タブを閉じる（pagehide）の決まり A（2026-11-20 にユーザーが決定。docs/screen-design-stage3.md 6 節の SC47〜SC51）。
// - SC47：預けているあいだに直した入力は、離れる前（その場）に預かりへ書かれる（ブラウザが落ちても直した分が残る）
// - SC48〜SC51（A）：送る直前に、書きかけ（😋 だけなら札だけ）を「送っていない」として預ける。送っている間に pagehide → 預かりに同じ札と入力。
//   成功したら外れる。結果が分からないは「送った」へ。確かな失敗は書いたものだけ残す。別の人・ログアウト。閉じて開き直して同じ札で送り直しても 2 件にならない
// SC47 はまとめたあとに足した守り（落ちるのは、まとめた計画の変異で見た）。SC48〜SC51 は実装の前に書き、落ちるのを見てから実装した。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, click, type Ctx } from './testing/harness'
import { isCookPost, isTipPut } from './testing/fakeApi'
import { CK, world, urlOf, failForm, panel, switchUser } from './testing/cooksScenes'
import { PENDING_COOK_KEY } from './cookStore'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

const MEMO = '塩が多かった'
const TIP = '水を少なめに'
const memoField = (ctx: Ctx) => ctx.field(CK.MEMO_LABEL)
const keysOf = (api: ReturnType<typeof world>['api']) => api.cookCalls().map((r) => r.headers['idempotency-key'])
async function fill(ctx: Ctx, codes: string[], memo: string) {
  await ctx.press(CK.FAIL)
  for (const c of codes) await ctx.press(CK.REASONS[c])
  await ctx.type(CK.MEMO_LABEL, memo)
}
/** 預かり（cookshare.pendingCook）の 1 件を読む */
function pendingOf(ctx: Ctx, userId: number, recipeId: number): any {
  const raw = ctx.sessionStorage.getItem(PENDING_COOK_KEY)
  return raw ? JSON.parse(raw)[`${userId}:${recipeId}`] ?? null : null
}
const pagehide = async () => {
  window.dispatchEvent(new Event('pagehide'))
  await settle(2)
}

describe('SC47（まとめたあとの守り）：預けているあいだに直した入力は、その場で預かりへ', () => {
  it('😅 が結果の分からない失敗 → メモを直す：離れる前に、預かりのメモが直したものになっている（同じ札・送った）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    api.networkDown(isCookPost)
    await ctx.press(CK.RECORD)
    await ctx.type(CK.MEMO_LABEL, MEMO + '。直した')
    const p = pendingOf(ctx, me.id, r1.id)
    expect(p?.cook?.note).toBe(MEMO + '。直した')
    expect(p?.cook?.key).toBe(keysOf(api)[0])
    expect(p?.cook?.sent).toBe(true)
  })

  it('コツが結果の分からない失敗 → 文を直す：離れる前に、預かりのコツが直した文になっている', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    await ctx.type(CK.TIP_LABEL, TIP)
    api.networkDown(isTipPut)
    await ctx.press(CK.TIP_SEND)
    await ctx.type(CK.TIP_LABEL, TIP + '。弱火で')
    expect(Object.values(pendingOf(ctx, me.id, r1.id)?.tips ?? {})).toEqual([TIP + '。弱火で'])
  })
})

describe('SC48（A）：送っている間にページが隠れる（再読み込み・タブを閉じる）', () => {
  it('😅：送る直前に、同じ札・入力が「送っていない」で預かりにある。pagehide のときは、いまの入力で書き直す', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['heat'], MEMO)
    api.hold(isCookPost)
    click(ctx.get(CK.RECORD))
    await settle(4)
    const p = pendingOf(ctx, me.id, r1.id)
    expect(p?.cook).toMatchObject({ key: keysOf(api)[0], result: 'fail', note: MEMO, reasons: ['heat'], sent: false })
    await ctx.type(CK.MEMO_LABEL, MEMO + '。直した')
    await pagehide()
    expect(pendingOf(ctx, me.id, r1.id)?.cook).toMatchObject({ key: keysOf(api)[0], note: MEMO + '。直した' })
  })

  it('😋：送る直前に、札だけが預かりにある（入力なし）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    api.hold(isCookPost)
    click(ctx.get(CK.GOOD))
    await settle(4)
    expect(pendingOf(ctx, me.id, r1.id)?.cook).toMatchObject({ key: keysOf(api)[0], result: 'good', sent: false })
  })

  it('コツ：送る直前に、その記録のコツの文が預かりにある', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    await ctx.type(CK.TIP_LABEL, TIP)
    api.hold(isTipPut)
    click(ctx.get(CK.TIP_SEND))
    await settle(4)
    expect(pendingOf(ctx, me.id, r1.id)?.tips).toEqual({ [api.cooks[0].id]: TIP })
  })
})

describe('SC49（A）：送っている間に閉じて開き直す（サーバーは保存済み・返事は届かない）', () => {
  it('😅：開き直すとフォームに入力が戻り、押すと同じ札で送る＝2 件にならない', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    // サーバーは保存し、返事は返さない（画面が閉じられた）
    api.intercept(isCookPost, async (_r, next) => {
      await next()
      return new Promise<Response>(() => {})
    }, { times: 1 })
    click(ctx.get(CK.RECORD))
    await settle(4)
    await ctx.reload(urlOf(r1))
    expect(failForm(ctx)).not.toBeNull()
    expect(memoField(ctx).value).toBe(MEMO)
    await ctx.press(CK.RECORD)
    expect(keysOf(api)[1]).toBe(keysOf(api)[0])
    expect(api.cooks).toHaveLength(1)
  })

  it('😋：開き直して押すと同じ札で送る＝2 件にならない（成功の画面が出る）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    api.intercept(isCookPost, async (_r, next) => {
      await next()
      return new Promise<Response>(() => {})
    }, { times: 1 })
    click(ctx.get(CK.GOOD))
    await settle(4)
    await ctx.reload(urlOf(r1))
    await ctx.press(CK.GOOD)
    expect(keysOf(api)[1]).toBe(keysOf(api)[0])
    expect(api.cooks).toHaveLength(1)
    expect(panel(ctx)).not.toBeNull()
  })
})

describe('SC50（A）：送る直前の預かりと、返事の後始末', () => {
  it('成功したら外れる（😅・😋・コツ）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    await ctx.press(CK.RECORD)
    expect(pendingOf(ctx, me.id, r1.id), '😅').toBeNull()
    await ctx.press(CK.GOOD)
    expect(pendingOf(ctx, me.id, r1.id), '😋').toBeNull()
    await ctx.type(CK.TIP_LABEL, TIP)
    await ctx.press(CK.TIP_SEND)
    expect(pendingOf(ctx, me.id, r1.id), 'コツ').toBeNull()
  })

  it('結果が分からない：送った札のまま「送った」になる（期限を当てる）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    api.networkDown(isCookPost)
    await ctx.press(CK.RECORD)
    expect(pendingOf(ctx, me.id, r1.id)?.cook).toMatchObject({ key: keysOf(api)[0], sent: true })
  })

  it('確かな失敗（429）：書いたものは「送っていない」のまま残す。何も書いていない 😅・😋 は、送る直前の預かりを外す', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    api.replyError(isCookPost, 429, 'write_rate', 'しばらくしてから、もう一度記録してください')
    await ctx.press(CK.RECORD)
    expect(pendingOf(ctx, me.id, r1.id)?.cook).toMatchObject({ note: MEMO, sent: false })
    await ctx.reload(urlOf(r1))
    expect(failForm(ctx), '開き直すと戻る').not.toBeNull()

    const w = world()
    const ctx2 = await mountAt(urlOf(w.r1), { api: w.api, user: w.me })
    w.api.replyError(isCookPost, 429, 'write_rate', 'しばらくしてから、もう一度記録してください')
    await ctx2.press(CK.GOOD)
    expect(pendingOf(ctx2, w.me.id, w.r1.id), '😋 の 429 は残さない').toBeNull()
  })
})

describe('SC51（A）：送っている間に人が変わる', () => {
  it('ログアウトしただけ → 同じ人がログイン：送っている最中は戻さず、前の送信が終わった（札切れの 401）ら、同じ札で戻る', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    const gate = api.hold(isCookPost) // release の時点で処理する＝ログアウトで無効になった札は 401
    click(ctx.get(CK.RECORD))
    await settle(4)
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await ctx.router.push(`/login?redirect=${encodeURIComponent(urlOf(r1))}`)
    await ctx.logIn(me)
    await settle(6)
    expect(failForm(ctx), '送っている最中の預かりは戻さない').toBeNull()
    gate.release()
    await settle(8)
    expect(failForm(ctx)).not.toBeNull()
    expect(memoField(ctx).value).toBe(MEMO)
    await ctx.press(CK.RECORD)
    expect(keysOf(api)[1], '同じ札').toBe(keysOf(api)[0])
    expect(api.cooks).toHaveLength(1)
  })

  it('別の人がログイン：前の人の預かりは捨て、メモはどこにも残らない', async () => {
    const { api, me, other, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    api.hold(isCookPost)
    click(ctx.get(CK.RECORD))
    await settle(4)
    await switchUser(ctx, other, urlOf(r1))
    await settle(6)
    expect(failForm(ctx)).toBeNull()
    expect(ctx.sessionStorage.holds(MEMO)).toBe(false)
  })
})
