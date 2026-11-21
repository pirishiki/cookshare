// 第 3 段階 3-1・作ってみた（画面）：差分の再レビュー（Sonnet・作りの見直しと A のあと）の指摘 1〜7 と、ユーザーが決めた A1・B1
// （docs/screen-design-stage3.md 6 節の SC52〜SC57）。実装を直す前に書いた落ちるテスト（落ちるのを見てから直した）。
// - SC52（指摘 1）：記録 1 のコツを送っている間に記録 2 へ切りかわり、記録 2 のコツ欄に打った文で、記録 1 のコツを置きかえない
// - SC53（A1・指摘 7）：送っている札を、離れる・ページが隠れるときに書き直すと「送った」（届いたかもしれない）。送る直前の最初の預かりは「送っていない」
// - SC54（B1・指摘 7）：送っている間にログアウトして返事が届いた：預かりの札が同じなら、成功・404 は外し、結果が分からないは「送った」に。別の人のスロットには触らない
// - SC55（指摘 4）：コツ欄を空にして預かりを外したあとの打ち直しも、その場で預かりに書く
// - SC56（指摘 5）：sessionStorage が満杯でも、成功した送りでは「入力を預かれませんでした」を出さない
// - SC57（指摘 6）：送っている間に同じ人がログインし直した札切れは、「ログインし直したため送られませんでした」の一言
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, click, MemoryStorage, type Ctx } from './testing/harness'
import { isCookPost, isTipPut } from './testing/fakeApi'
import { CK, world, urlOf, failForm, switchUser } from './testing/cooksScenes'
import { PENDING_COOK_KEY } from './cookStore'
import { PENDING_NOT_STORED } from './draft'
import { tipOtherRecord } from './cookText'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

const MEMO = '塩が多かった'
const TIP = '水を少なめに'
const keysOf = (api: ReturnType<typeof world>['api']) => api.cookCalls().map((r) => r.headers['idempotency-key'])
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
/** サーバーは処理して保存し、返事だけを止める（届ける・通信切れにする、を選べる） */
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

describe('SC52（指摘 1）：記録 1 のコツを送っている間に、記録 2 の成功の画面へ切りかわる', () => {
  it.each(['ok', 'uncertain', 'certain'] as const)('記録 1 の返事が %s：記録 2 のコツ欄に打った文で、記録 1 のコツ・預かりを置きかえない', async (how) => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    const c1 = api.cooks[0].id
    await ctx.type(CK.TIP_LABEL, TIP)
    const gate = api.hold(isTipPut)
    click(ctx.get(CK.TIP_SEND))
    await settle(4)
    await ctx.press(CK.GOOD) // 記録 2
    await ctx.type(CK.TIP_LABEL, 'X')
    if (how === 'ok') gate.release()
    else if (how === 'uncertain') gate.fail()
    else gate.respond(400, { code: 'invalid', detail: '入力内容を確認してください', fields: {} })
    await settle(6)
    if (how === 'ok') expect(api.cooks.find((c) => c.id === c1)!.tip, 'サーバーには送った文').toBe(TIP)
    const p = pendingOf(ctx, me.id, r1.id)
    expect(p?.tips?.[c1] ?? null, '記録 1 の預かりに、記録 2 の欄の文を入れない').not.toBe('X')
    // 結果が分からない・確かな失敗：記録 1 の文は、開き直しで「記録 1 に書いていたコツ」の一言にして外す（2026-11-21 に決定＝α の残りの A。SC72）
    if (how !== 'ok') {
      expect(ctx.has(tipOtherRecord(c1, TIP))).toBe(true)
      expect(p?.tips?.[c1] ?? null).toBeNull()
    }
    expect(ctx.field(CK.TIP_LABEL).value, '記録 2 の欄の文は画面に残る').toBe('X')
  })
})

describe('SC53（A1）：送っている札を書き直すと「送った」', () => {
  it('😅：送る直前は「送っていない」。送っている間にメモを直してページが隠れたら、同じ札で「送った」に書き直す。開き直すと直したメモが戻る', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    holdAfterSave(api, isCookPost)
    click(ctx.get(CK.RECORD))
    await settle(4)
    expect(pendingOf(ctx, me.id, r1.id)?.cook?.sent, '送る直前は「送っていない」').toBe(false)
    await ctx.type(CK.MEMO_LABEL, MEMO + '。直した')
    window.dispatchEvent(new Event('pagehide'))
    await settle(2)
    expect(pendingOf(ctx, me.id, r1.id)?.cook).toMatchObject({ key: keysOf(api)[0], note: MEMO + '。直した', sent: true })
    await ctx.reload(urlOf(r1))
    expect(ctx.field(CK.MEMO_LABEL).value).toBe(MEMO + '。直した')
    await ctx.press(CK.RECORD)
    expect(keysOf(api)[1], '同じ札で送り直す').toBe(keysOf(api)[0])
    expect(api.cooks).toHaveLength(1)
  })

  it('コツ：送っている間に文を直してページが隠れたら、預かりのコツが直した文になる', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    await ctx.type(CK.TIP_LABEL, TIP)
    api.hold(isTipPut)
    click(ctx.get(CK.TIP_SEND))
    await settle(4)
    await ctx.type(CK.TIP_LABEL, TIP + '。弱火で')
    window.dispatchEvent(new Event('pagehide'))
    await settle(2)
    expect(pendingOf(ctx, me.id, r1.id)?.tips).toEqual({ [api.cooks[0].id]: TIP + '。弱火で' })
  })
})

describe('SC54（B1）：送っている間にログアウトして、返事が届いた', () => {
  async function loggedOutDuringSend(how: 'deliver' | 'drop' | 'gone') {
    const w = world()
    const ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me })
    await fill(ctx, ['taste'], MEMO)
    let finish: () => void
    if (how === 'gone') {
      const gate = w.api.hold(isCookPost)
      finish = () => gate.respond(404, { code: 'not_found', detail: 'このレシピか、前の記録は削除されています' })
    } else {
      const h = holdAfterSave(w.api, isCookPost)
      finish = how === 'deliver' ? h.deliver : h.drop
    }
    click(ctx.get(CK.RECORD))
    await settle(4)
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await settle(4)
    finish()
    await settle(6)
    return { ...w, ctx }
  }

  it('成功：預かりの札が同じなので外す（送る直前の「送っていない」が残らない）', async () => {
    const { ctx, me, r1 } = await loggedOutDuringSend('deliver')
    expect(pendingOf(ctx, me.id, r1.id)).toBeNull()
  })
  it('404：送った札の預かりは外す。書いた 😅 のメモは、新しい札の「送っていない」書きかけとして残す（黙って消さない。同じ人の 404 と同じ）', async () => {
    const { ctx, me, r1, api } = await loggedOutDuringSend('gone')
    const p = pendingOf(ctx, me.id, r1.id)
    expect(p?.cook?.key, '送った札の預かりは外れる').not.toBe(keysOf(api)[0])
    expect(p?.cook).toMatchObject({ note: MEMO, sent: false })
  })
  it('結果が分からない：同じ札のまま「送った」に書き直す', async () => {
    const { ctx, me, r1, api } = await loggedOutDuringSend('drop')
    expect(pendingOf(ctx, me.id, r1.id)?.cook).toMatchObject({ key: keysOf(api)[0], sent: true, note: MEMO })
  })

  it('😅 に書きかけを残したまま 😋 を送り、ログアウトしてから成功：😋 の預かりは外し、😅 の書きかけは新しい札・「送っていない」で残す（黙って消さない）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['heat'], MEMO)
    const h = holdAfterSave(api, isCookPost)
    click(ctx.get(CK.GOOD))
    await settle(4)
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await settle(4)
    h.deliver()
    await settle(6)
    const p = pendingOf(ctx, me.id, r1.id)
    expect(p?.cook).toMatchObject({ result: 'fail', note: MEMO, reasons: ['heat'], sent: false })
    expect(p?.cook?.key, '😋 の札とはちがう新しい札').not.toBe(keysOf(api)[0])
  })

  it('別の人がログインしてから返事が届いても、別の人のスロット（その人の書きかけ）には触らない', async () => {
    const { api, me, other, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    const h = holdAfterSave(api, isCookPost)
    click(ctx.get(CK.GOOD))
    await settle(4)
    await switchUser(ctx, other, urlOf(r1))
    await settle(6)
    await fill(ctx, ['heat'], '別の人のメモ')
    await go(ctx, urlOf(r2)) // 別の人の書きかけを預ける
    const before = pendingOf(ctx, other.id, r1.id)
    expect(before?.cook?.note, '（準備）').toBe('別の人のメモ')
    h.deliver()
    await settle(6)
    expect(pendingOf(ctx, other.id, r1.id)).toEqual(before)
    expect(pendingOf(ctx, me.id, r1.id)).toBeNull()
  })
})

describe('SC55（指摘 4）：コツ欄を空にして預かりを外したあとの打ち直し', () => {
  it('結果が分からない（預けた）→ 欄を空にする（外れる）→ 打ち直す：その場で預かりに書く', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    await ctx.type(CK.TIP_LABEL, TIP)
    api.networkDown(isTipPut)
    await ctx.press(CK.TIP_SEND)
    await ctx.type(CK.TIP_LABEL, '')
    expect(pendingOf(ctx, me.id, r1.id)?.tips ?? null, '（準備）空にしたら外れる').toBeNull()
    await ctx.type(CK.TIP_LABEL, '打ち直したコツ')
    expect(Object.values(pendingOf(ctx, me.id, r1.id)?.tips ?? {})).toEqual(['打ち直したコツ'])
  })
})

describe('SC56（指摘 5）：sessionStorage が満杯でも、成功した送りでは一言を出さない', () => {
  class Full extends MemoryStorage {
    setItem(k: string, v: string) {
      if (k === PENDING_COOK_KEY) throw new Error('QuotaExceededError')
      super.setItem(k, v)
    }
  }
  it('😅・😋・コツが成功：「入力を預かれませんでした」は出ない。対：結果が分からないときは出る', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me, sessionStorage: new Full() })
    await fill(ctx, ['taste'], MEMO)
    await ctx.press(CK.RECORD)
    await ctx.press(CK.GOOD)
    await ctx.type(CK.TIP_LABEL, TIP)
    await ctx.press(CK.TIP_SEND)
    expect(ctx.has(PENDING_NOT_STORED)).toBe(false)
    api.networkDown(isCookPost)
    await ctx.press(CK.GOOD)
    expect(ctx.has(PENDING_NOT_STORED), '対').toBe(true)
  })
})

describe('SC57（指摘 6）：送っている間に同じ人がログインし直した札切れ', () => {
  it('「ログインし直したため送られませんでした」の一言（「ログインが切りかわった」とは言わない）。フォームは戻る', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.RECORD))
    await settle(4)
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await ctx.router.push(`/login?redirect=${encodeURIComponent(urlOf(r1))}`)
    await ctx.logIn(me)
    await settle(6)
    gate.release()
    await settle(8)
    expect(ctx.has('ログインし直したため送られませんでした')).toBe(true)
    expect(ctx.has('ログインが切りかわった')).toBe(false)
    expect(failForm(ctx)).not.toBeNull()
  })
})
