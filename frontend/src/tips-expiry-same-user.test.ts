// みんなのコツ（TipsSection.vue）の「なるほど（付ける・外す）」「消す」：札切れ（SessionExpiredError）が出たとき、同じ人がまだログイン中
// （別のタブ・同じ画面でログインし直されて、取り直しが世代ちがいで捨てられた）なら、「結果が分からない」扱いにする
// （今までは何もせず黙っていた＝押したのに何も起きず理由も出ない）。人がいなければログイン画面へ・別の人なら何も混ぜない（今までどおり）。
// 判定は tipsLoadGuard.ts の judgeExpiry（unsure）。全マスの表：出口 3 × 返事（同じ人が残る・人がいない・別の人）= 9 マス。
import { describe, it, expect } from 'vitest'
import { mountAt, settle, click, squash } from './testing/harness'
import { MSG, isThanksPut, isThanksDelete, type FakeUser } from './testing/fakeApi'
import { tipsWorld, needThanksBtn, deleteBtn, isPressed, thanksCountOf, alertText, urlOf } from './testing/tipsScenes'
import { thanksUnsure, TIP_DELETE_UNSURE } from './tipText'
import { judgeExpiry } from './tipsLoadGuard'
import { COOKSHARE, type CookShare } from './context'
import type { Ctx } from './testing/harness'

const csOf = (ctx: Ctx): CookShare => (ctx.container as unknown as { __vue_app__: { _context: { provides: Record<symbol, CookShare> } } }).__vue_app__._context.provides[COOKSHARE as symbol]
const loginInPlace = async (ctx: Ctx, user: FakeUser) => {
  await csOf(ctx).session.login(user.email, user.password)
  await settle(6)
}
const UNAUTH = { code: 'unauthorized', detail: MSG.unauthorized }

type Exit = 'put' | 'unput' | 'remove'
const EXITS: readonly Exit[] = ['put', 'unput', 'remove']
type Who = 'same' | 'none' | 'other'
const WHOS: readonly Who[] = ['same', 'none', 'other']
/** 期待：unsure＝「分かりません」の一言・押す前に戻る／login＝ログイン画面へ／quiet＝何も混ぜない */
const SPEC: Record<Who, 'unsure' | 'login' | 'quiet'> = { same: 'unsure', none: 'login', other: 'quiet' }
const CELLS = EXITS.flatMap((exit) => WHOS.map((who) => ({ exit, who })))
const used = new Set<string>()

async function arm(exit: Exit) {
  const w = tipsWorld()
  const tip =
    exit === 'remove'
      ? w.api.seedTip({ user: w.me, recipe: w.r1, body: '自分のコツ', thankedBy: [w.third] })
      : w.api.seedTip({ user: w.other, recipe: w.r1, body: 'コツ', thankedBy: exit === 'unput' ? [w.third, w.me] : [w.third] })
  const ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me })
  const gate = w.api.hold(exit === 'unput' ? isThanksDelete : exit === 'put' ? isThanksPut : (r) => r.method === 'DELETE' && /^\/api\/cooks\/\d+\/tip$/.test(r.path))
  w.api.clearCalls()
  click(exit === 'remove' ? deleteBtn(ctx, tip.tipId) : needThanksBtn(ctx, tip.tipId))
  await settle(6)
  expect(gate.pending, '前提：要求が止まっている').toBe(1)
  return { w, tip, ctx, gate }
}

describe('judgeExpiry の悪い例の行（みんなのコツが使う形。ログインなしで札を取った場合も）', () => {
  it.each([
    { name: '同じ人が残る（別のタブが取り直した）→ unsure（黙って使われない操作にしない）', t: { user: 7, logoutSeq: 1 }, now: { user: 7, logoutSeq: 1 }, want: 'unsure' },
    { name: '人がいない → login', t: { user: 7, logoutSeq: 1 }, now: { user: null, logoutSeq: 1 }, want: 'login' },
    { name: '別の人 → ignore', t: { user: 7, logoutSeq: 1 }, now: { user: 8, logoutSeq: 1 }, want: 'ignore' },
    { name: 'ログインなしで札を取り、いま別の人がいる → ignore', t: { user: null, logoutSeq: 1 }, now: { user: 8, logoutSeq: 1 }, want: 'ignore' },
    { name: '同じ人でも、ログアウトを押したあと（通し番号が進んだ）→ ignore', t: { user: 7, logoutSeq: 1 }, now: { user: 7, logoutSeq: 2 }, want: 'ignore' },
  ] as const)('$name', ({ t, now, want }) => {
    expect(judgeExpiry(t, now)).toBe(want)
  })
})

describe('なるほど・消す：札切れの返事の行き先（全マスの表）', () => {
  it('マスは 3 × 3 = 9 ちょうど。期待の表は 3 行で、使われない行がない', () => {
    expect(CELLS).toHaveLength(9)
    expect(Object.keys(SPEC).sort()).toEqual([...WHOS].sort())
  })

  it.each(CELLS.map((c) => [`${c.exit}／${c.who}`, c] as const))('%s', async (_n, c) => {
    used.add(c.who)
    const o = await arm(c.exit)
    // 押す前の状態（なるほどの押した状態と数は、押した瞬間の見せかけを除くため、止めた要求の「前」の値＝付ける前は外れ・外す前は付いている）
    const before = { pressed: c.exit === 'unput', count: c.exit === 'unput' ? 2 : 1 }
    if (c.who === 'same') await loginInPlace(o.ctx, o.w.me)
    else if (c.who === 'other') await loginInPlace(o.ctx, o.w.third)
    else o.w.api.revokeAllSessions()
    o.gate.respond(401, UNAUTH)
    await settle(10)
    const want = SPEC[c.who]
    const sent = o.w.api.calls.filter((r) => r.method === (c.exit === 'put' ? 'PUT' : 'DELETE') && (/thanks$/.test(r.path) || /\/tip$/.test(r.path))).length
    expect(sent, '送り直さない').toBe(1)
    if (want === 'login') {
      expect(o.ctx.pathname()).toBe('/login')
      return
    }
    expect(o.ctx.pathname(), 'ログイン画面へ動かない').toBe(urlOf(o.w.r1))
    if (want === 'unsure') {
      const text = c.exit === 'remove' ? TIP_DELETE_UNSURE : thanksUnsure(c.exit === 'put')
      expect(alertText(o.ctx)).toContain(squash(text))
      if (c.exit === 'remove') expect(o.ctx.has('自分のコツ'), '行は残る').toBe(true)
      else {
        expect(isPressed(o.ctx, o.tip.tipId), '押す前の状態に戻る').toBe(before.pressed)
        expect(thanksCountOf(o.ctx, o.tip.tipId), '押す前の数に戻る').toBe(before.count)
      }
    } else {
      expect(alertText(o.ctx), '何も混ぜない').toBe('')
    }
  })

  it('（最後に）期待の表の行は、全部使われた', () => {
    expect([...used].sort()).toEqual([...WHOS].sort())
  })
})
