// みんなのコツ（TipsSection.vue）の札切れ（SessionExpiredError）の行き先の全マスの表。判定は tipsLoadGuard.ts の judgeExpiry（login／ignore／unsure）と judgeReply。
//  - 表 A（なるほど・外す・消す）：出口 3 × 返事の状況 7 = 21 マス。同じ人が残る＝「結果が分からない」の一言（黙って使われない操作にしない）／人がいない（本物の札切れ）＝ログイン画面へ／
//    別の人・ログアウトの窓・ログアウトが済んだあと・ログアウトして同じ人が入り直した＝何も混ぜない／離れた画面の本物の札切れ＝動かさず一言も出さない（2.2 節の作りたい・定番と同じ）。
//  - 表 B（なるほどの 404 のあとの判定の読み直し）：出口 2 × 状況 4 = 8 マス。読み直しの 401 を「分からない」に握りつぶさず、A と同じ行き先に従う。
//  - 表 C（先頭の読み・続き）：出口 2 × 状況 3 = 6 マス。
import { describe, it, expect } from 'vitest'
import { mountAt, settle, click, squash } from './testing/harness'
import { MSG, isThanksPut, isThanksDelete, isTipsGet, isTipDelete, type FakeUser } from './testing/fakeApi'
import { tipsWorld, needThanksBtn, deleteBtn, isPressed, thanksCountOf, alertText, urlOf, byTestId, rowIds, TP } from './testing/tipsScenes'
import { THANKS_CHECK_FAIL, thanksUnsure, thanksLeftMessage, deleteLeftMessage, TIP_DELETE_UNSURE, TIPS_LOAD_FAIL, TIPS_MORE_FAIL } from './tipText'
import { judgeExpiry } from './tipsLoadGuard'
import { COOKSHARE, type CookShare } from './context'
import type { Ctx } from './testing/harness'

const csOf = (ctx: Ctx): CookShare => (ctx.container as unknown as { __vue_app__: { _context: { provides: Record<symbol, CookShare> } } }).__vue_app__._context.provides[COOKSHARE as symbol]
const loginInPlace = async (ctx: Ctx, user: FakeUser) => {
  await csOf(ctx).session.login(user.email, user.password)
  await settle(6)
}
const UNAUTH = { code: 'unauthorized', detail: MSG.unauthorized }
const NOT_FOUND = { code: 'not_found', detail: MSG.notFound }
const LOGIN_AGAIN = 'もう一度ログインしてください'

describe('judgeExpiry の悪い例の行（みんなのコツが使う形。ログインなしで札を取った場合・ログアウトの窓も）', () => {
  it.each([
    { name: '同じ人が残る（取り直しの世代がちがった）→ unsure（黙って使われない操作にしない）', t: { user: 7, logoutSeq: 1 }, now: { user: 7, logoutSeq: 1 }, want: 'unsure' },
    { name: '人がいない → login', t: { user: 7, logoutSeq: 1 }, now: { user: null, logoutSeq: 1 }, want: 'login' },
    { name: '別の人 → ignore', t: { user: 7, logoutSeq: 1 }, now: { user: 8, logoutSeq: 1 }, want: 'ignore' },
    { name: 'ログインなしで札を取り、いま別の人がいる → ignore', t: { user: null, logoutSeq: 1 }, now: { user: 8, logoutSeq: 1 }, want: 'ignore' },
    { name: 'ログアウトの窓（通し番号が進んだ・人がいない）→ ignore', t: { user: 7, logoutSeq: 1 }, now: { user: null, logoutSeq: 2 }, want: 'ignore' },
    { name: 'ログアウトして同じ人が入り直した（通し番号が進んだ・同じ人）→ ignore', t: { user: 7, logoutSeq: 1 }, now: { user: 7, logoutSeq: 2 }, want: 'ignore' },
  ] as const)('$name', ({ t, now, want }) => {
    expect(judgeExpiry(t, now)).toBe(want)
  })
})

// ---------------------------------------------------------------- 返事の状況
type Who = 'same' | 'none' | 'other' | 'window' | 'after' | 'relogin' | 'leftNone' | 'leftSame'
const WHOS: readonly Who[] = ['same', 'none', 'other', 'window', 'after', 'relogin', 'leftNone', 'leftSame']
/**
 * unsure＝「分かりません」の一言／login＝ログイン画面へ／quiet＝何も混ぜない・ログイン画面へ動かさない・一言を出さない／
 * leftUnsure＝別のレシピへ移ったあと、同じ人が入り直していた：移った先に「できたか確かめられませんでした」の一言（ログイン画面へは動かさない）
 */
type Expect = 'unsure' | 'login' | 'quiet' | 'leftUnsure'
const SPEC: Record<Who, Expect> = { same: 'unsure', none: 'login', other: 'quiet', window: 'quiet', after: 'quiet', relogin: 'quiet', leftNone: 'quiet', leftSame: 'leftUnsure' }
const TITLE_R1 = '肉じゃが'

type World = ReturnType<typeof tipsWorld>
/** 返事（401）を届ける前に、状況をつくる。あとで（返事のあと）後片づけする関数を返す */
async function applyWho(who: Who, ctx: Ctx, w: World): Promise<() => Promise<void>> {
  const noop = async () => undefined
  if (who === 'same') await loginInPlace(ctx, w.me)
  else if (who === 'other') await loginInPlace(ctx, w.third)
  else if (who === 'none') w.api.revokeAllSessions()
  else if (who === 'leftNone' || who === 'leftSame') {
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
    if (who === 'leftNone') w.api.revokeAllSessions()
    else await loginInPlace(ctx, w.me) // 離れたあとに、同じ人が入り直した（世代が進む）
  } else {
    const logoutGate = w.api.hold('POST /api/auth/logout')
    await ctx.openMenu()
    click(ctx.get('ログアウト'))
    await settle(6)
    if (who === 'window') {
      expect(logoutGate.pending, '前提：ログアウトの通信が止まっている（窓）').toBe(1)
      return async () => {
        logoutGate.releaseAll()
        await settle(10)
      }
    }
    logoutGate.releaseAll()
    await settle(10)
    if (who === 'relogin') await loginInPlace(ctx, w.me)
  }
  return noop
}
/** 返事のあとの、画面の期待のうち、状況だけで決まる共通の部分（login・quiet） */
function expectCommon(who: Who, ctx: Ctx, w: World, exit: Exit | 'put' | 'unput') {
  const want = SPEC[who]
  if (want === 'login') {
    expect(ctx.pathname()).toBe('/login')
    return
  }
  expect(ctx.pathname(), 'ログイン画面へ動かない').toBe(who === 'leftNone' || who === 'leftSame' ? urlOf(w.r2) : urlOf(w.r1))
  expect(ctx.has(LOGIN_AGAIN), '「もう一度ログインしてください」を出さない').toBe(false)
  if (want === 'quiet') expect(alertText(ctx), '何も混ぜない').toBe('')
  if (want === 'leftUnsure') {
    // 移った先に、できたか確かめられなかった旨の一言（なるほど＝thanksLeftMessage・消す＝deleteLeftMessage）
    expect(ctx.has(exit === 'remove' ? deleteLeftMessage(TITLE_R1) : thanksLeftMessage('unsure', exit === 'put', TITLE_R1))).toBe(true)
  }
}

// ====================================================================== 表 A：なるほど・外す・消す
type Exit = 'put' | 'unput' | 'remove'
const EXITS: readonly Exit[] = ['put', 'unput', 'remove']
const CELLS_A = EXITS.flatMap((exit) => WHOS.map((who) => ({ exit, who })))
const usedA = new Set<string>()

async function armA(exit: Exit) {
  const w = tipsWorld()
  const tip =
    exit === 'remove'
      ? w.api.seedTip({ user: w.me, recipe: w.r1, body: '自分のコツ', thankedBy: [w.third] })
      : w.api.seedTip({ user: w.other, recipe: w.r1, body: 'コツ', thankedBy: exit === 'unput' ? [w.third, w.me] : [w.third] })
  const ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me })
  const gate = w.api.hold(exit === 'unput' ? isThanksDelete : exit === 'put' ? isThanksPut : isTipDelete)
  w.api.clearCalls()
  click(exit === 'remove' ? deleteBtn(ctx, tip.tipId) : needThanksBtn(ctx, tip.tipId))
  await settle(6)
  expect(gate.pending, '前提：要求が止まっている').toBe(1)
  return { w, tip, ctx, gate }
}

describe('表 A：なるほど・消す：札切れの返事の行き先（全マスの表）', () => {
  it('マスは 3 × 8 = 24 ちょうど。期待の表は 8 行で、unsure 1・login 1・leftUnsure 1・quiet 5', () => {
    expect(CELLS_A).toHaveLength(24)
    expect(Object.keys(SPEC).sort()).toEqual([...WHOS].sort())
    expect(Object.values(SPEC).filter((v) => v === 'unsure')).toHaveLength(1)
    expect(Object.values(SPEC).filter((v) => v === 'login')).toHaveLength(1)
    expect(Object.values(SPEC).filter((v) => v === 'leftUnsure')).toHaveLength(1)
    expect(Object.values(SPEC).filter((v) => v === 'quiet')).toHaveLength(5)
  })

  it.each(CELLS_A.map((c) => [`${c.exit}／${c.who}`, c] as const))('%s', async (_n, c) => {
    usedA.add(c.who)
    const o = await armA(c.exit)
    const before = { pressed: c.exit === 'unput', count: c.exit === 'unput' ? 2 : 1 }
    const after = await applyWho(c.who, o.ctx, o.w)
    o.gate.respond(401, UNAUTH)
    await settle(10)
    await after()
    const sent = o.w.api.calls.filter((r) => r.method === (c.exit === 'put' ? 'PUT' : 'DELETE') && (/thanks$/.test(r.path) || /\/tip$/.test(r.path))).length
    expect(sent, '送り直さない').toBe(1)
    expectCommon(c.who, o.ctx, o.w, c.exit)
    if (SPEC[c.who] === 'unsure') {
      const text = c.exit === 'remove' ? TIP_DELETE_UNSURE : thanksUnsure(c.exit === 'put')
      expect(alertText(o.ctx)).toContain(squash(text))
      if (c.exit === 'remove') expect(o.ctx.has('自分のコツ'), '行は残る').toBe(true)
      else {
        expect(isPressed(o.ctx, o.tip.tipId), '押す前の状態に戻る').toBe(before.pressed)
        expect(thanksCountOf(o.ctx, o.tip.tipId), '押す前の数に戻る').toBe(before.count)
      }
    }
  })

  it('（最後に）期待の表の行は、全部使われた', () => {
    expect([...usedA].sort()).toEqual([...WHOS].sort())
  })
})

// ====================================================================== 表 B：なるほどの 404 のあとの判定の読み直しが 401 になる
const WHOS_B: readonly Who[] = WHOS // 表 A と同じ 8 つの状況（判定の読み直しの返事も、同じ行き先に従う）
const CELLS_B = (['put', 'unput'] as const).flatMap((exit) => WHOS_B.map((who) => ({ exit, who })))
describe('表 B：なるほどが 404 → 判定の読み直しが 401（札切れ）になる：握りつぶさず、表 A と同じ行き先に従う', () => {
  it('マスは 2 × 8 = 16 ちょうど。期待は表 A の行（8 つの状況）と同じ（消すは 404 の判定の読み直しをしないので、出口は付ける・外すの 2 つ）', () => {
    expect(CELLS_B).toHaveLength(16)
    expect(WHOS_B.map((x) => SPEC[x])).toEqual(['unsure', 'login', 'quiet', 'quiet', 'quiet', 'quiet', 'quiet', 'leftUnsure'])
  })
  it.each(CELLS_B.map((c) => [`${c.exit}／${c.who}`, c] as const))('%s', async (_n, c) => {
    const o = await armA(c.exit)
    const judge = o.w.api.hold(isTipsGet) // 404 のあとの判定の読み直し（一覧の GET）
    o.gate.respond(404, NOT_FOUND)
    await settle(8)
    expect(judge.pending, '前提：判定の読み直しが止まっている').toBe(1)
    const after = await applyWho(c.who, o.ctx, o.w)
    judge.respond(401, UNAUTH)
    await settle(10)
    await after()
    expectCommon(c.who, o.ctx, o.w, c.exit)
    if (SPEC[c.who] === 'unsure') expect(alertText(o.ctx)).toContain(squash(thanksUnsure(c.exit === 'put')))
    // 判定が札切れだったのに、判定そのものの失敗（THANKS_CHECK_FAIL）に握りつぶさない（離れた先の「できたか確かめられませんでした」は、別の文）
    // （leftSame は、離れた先の一言の文言が THANKS_CHECK_FAIL の語を含むので、expectCommon の「その一言がある」で確かめる）
    if (c.who !== 'leftSame') expect(alertText(o.ctx), '判定の失敗の一言に握りつぶさない').not.toContain(squash(THANKS_CHECK_FAIL))
  })
  it('（最後に）期待の表の行（8 つの状況）は、全部の出口で使われた', () => {
    expect(new Set(CELLS_B.map((c) => c.who))).toEqual(new Set(WHOS))
  })
})

// ====================================================================== 表 C：先頭の読み・続き
// 状況：窓・済んだあと・本物の札切れ・離れた（別のレシピへ移っただけ）・離れて人がいない（本物の札切れ）・離れて同じ人が入り直した
type Sit = 'window' | 'after' | 'none' | 'left' | 'leftNone' | 'leftSame'
const SITS: readonly Sit[] = ['window', 'after', 'none', 'left', 'leftNone', 'leftSame']
const CELLS_C = (['head', 'more'] as const).flatMap((exit) => SITS.map((sit) => ({ exit, sit })))
describe('表 C：先頭からの読み直し・続きの読み込みが札切れの 401：ログイン画面へは動かさず、ログアウトの窓・済んだあとは一言も出さない。離れたあとは、移った先の一覧を触らず一言も出さない', () => {
  it('マスは 2 × 6 = 12 ちょうど', () => {
    expect(CELLS_C).toHaveLength(12)
    expect(new Set(CELLS_C.map((c) => c.sit))).toEqual(new Set(SITS))
  })
  it.each(CELLS_C.map((c) => [`${c.exit}／${c.sit}`, c] as const))('%s', async (_n, c) => {
    const w = tipsWorld()
    for (let i = 0; i < 25; i++) w.api.seedTip({ user: w.other, recipe: w.r1, body: `コツ${i}` })
    const ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me })
    expect(rowIds(ctx).length, '前提：先頭の 20 件').toBe(20)
    const gate = w.api.hold(isTipsGet)
    click(byTestId(ctx, c.exit === 'head' ? TP.RELOAD : TP.MORE))
    await settle(6)
    expect(gate.pending, '前提：読み込みが止まっている').toBe(1)
    let after = async () => undefined as void
    if (c.sit === 'left') {
      await ctx.router.push(urlOf(w.r2)) // 別のレシピへ移っただけ（札は有効。取り直せる）
      await settle(6)
    } else {
      after = await applyWho(c.sit, ctx, w)
    }
    gate.respond(401, UNAUTH)
    await settle(12)
    await after()
    if (c.sit === 'left' || c.sit === 'leftNone' || c.sit === 'leftSame') {
      // 離れたあとの返事：移った先の画面（別のレシピ）に何も混ぜない。ログイン画面へ動かさず、一言も出さない（一覧の読み込みは「離れた」の枝）
      expect(ctx.pathname()).toBe(urlOf(w.r2))
      expect(ctx.has(LOGIN_AGAIN)).toBe(false)
      expect(ctx.has(TIPS_LOAD_FAIL)).toBe(false)
      expect(ctx.has(TIPS_MORE_FAIL)).toBe(false)
      expect(rowIds(ctx), '前のレシピのコツを、移った先に混ぜない').toEqual([])
      expect(alertText(ctx)).toBe('')
      return
    }
    expect(ctx.pathname(), 'ログイン画面へは動かさない').toBe(urlOf(w.r1))
    if (c.sit !== 'none') {
      expect(ctx.has(LOGIN_AGAIN)).toBe(false)
      expect(ctx.has(TIPS_LOAD_FAIL), '人が変わった扱い：ログインなしで読み直す（読み込みの失敗の一言にしない）').toBe(false)
      expect(ctx.has(TIPS_MORE_FAIL)).toBe(false)
      expect(rowIds(ctx).length, 'ログインなしで先頭から読み直した一覧').toBeGreaterThan(0)
    } else if (c.exit === 'head') {
      expect(ctx.has(TIPS_LOAD_FAIL), '本物の札切れ：欄を「読み込めませんでした」にする').toBe(true)
    } else {
      expect(rowIds(ctx).length, '本物の札切れ（続き）：ログインなしで先頭から読み直す').toBeGreaterThan(0)
    }
  })
})
