// 第 3 段階 3-2 の PR ③（画面）：「なるほど」を押す・外す。SC84〜SC88。
// 実装が守る名前の一覧は src/testing/tipsScenes.ts の先頭。仕様：docs/screen-design-stage3.md の 2.1 節（「なるほど」を押す・並びは動かさない・
// 失敗の扱い・ログインなし・人が変わったとき）と 6 節の SC84〜SC88。サーバーの決まり：docs/api-design-stage3.md の 4 節「なるほど」。
// 出来事 × 結果 × 状況 × 対象 の全部のマスは tips-matrix.test.ts。2 回押し・離れて戻る・別の人・通信切れ・時間切れは tips-standard-scenes.test.ts（標準の場面）。
// 確かめる部品は components/TipsSection.vue（みんなのコツの欄・なるほどのボタン）。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, click, isDisabled } from './testing/harness'
import { isThanksPut, isThanksDelete, isThanksAny, isTipsGet, json, MSG } from './testing/fakeApi'
import { UNCERTAIN_KINDS, alertText, switchUser } from './testing/cooksScenes'
import {
  tipsWorld, needSection, needThanksBtn, thanksBtn, deleteBtn, isPressed, thanksCountOf, rowIds, rowText, tipRow, sectionText, expectRowMatchesServer, urlOf, type TipsWorld,
} from './testing/tipsScenes'
import { thanksUnsure, TIP_ROW_GONE, TIPS_RECIPE_GONE, THANKS_CHECK_FAIL, TIPS_LOAD_FAIL, TIPS_MORE_FAIL, TIP_DELETED } from './tipText'
import { COOKSHARE, type CookShare } from './context'
import type { Ctx } from './testing/harness'
import type { FakeUser, FakeRequest } from './testing/fakeApi'

vi.setConfig({ testTimeout: 30000 })

/** 画面の文脈（テストだけが、取り直しの間に別の人がログインした場面を作るために使う。画面の部品は useCookShare で同じものを持つ） */
const csOf = (ctx: Ctx): CookShare => (ctx.container as unknown as { __vue_app__: { _context: { provides: Record<symbol, CookShare> } } }).__vue_app__._context.provides[COOKSHARE as symbol]
/** 同じ画面のまま、別の人でログインする（ログイン画面を通らない＝部品が作り直されない。取り直しの間に別の人がログインした場面） */
async function loginInPlace(ctx: Ctx, user: FakeUser) {
  await csOf(ctx).session.login(user.email, user.password)
  await settle(6)
}
/** 同じ画面のままログアウトする（ヘッダーから。詳細はログインなしでも読めるので、部品は作り直されない） */
async function logoutInPlace(ctx: Ctx) {
  await ctx.openMenu()
  await ctx.press('ログアウト')
  await settle(8)
}
afterEach(() => {
  vi.useRealTimers()
})

const open = (w: TipsWorld, who: typeof w.me | undefined = w.me) => mountAt(urlOf(w.r1), { api: w.api, user: who })
/** 他人のコツを 1 つ（third が付けている＝数 1）。delete の場面では me も付けている（数 2） */
function oneTip(w: TipsWorld, thankedByMe: boolean) {
  return w.api.seedTip({ user: w.other, recipe: w.r1, body: 'コツ', thankedBy: thankedByMe ? [w.third, w.me] : [w.third] })
}

describe('SC84：「なるほど」を押す・外す・2 回押す', () => {
  it('押すと付き（aria-pressed）数が +1。送っている間は押した状態に見せて押せず、204 で確定する。もう 1 回で外れて −1', async () => {
    const w = tipsWorld()
    const t = oneTip(w, false)
    const ctx = await open(w)
    expect(isPressed(ctx, t.tipId)).toBe(false)
    expect(thanksCountOf(ctx, t.tipId)).toBe(1)

    const put = w.api.hold(isThanksPut)
    click(needThanksBtn(ctx, t.tipId))
    await settle(4)
    expect(put.pending, '要求が本当に止まっている').toBe(1)
    expect(isPressed(ctx, t.tipId), '送っている間は、押した状態に切りかえて見せる').toBe(true)
    expect(thanksCountOf(ctx, t.tipId)).toBe(2)
    expect(isDisabled(needThanksBtn(ctx, t.tipId)), '送っている間は押せない').toBe(true)
    expect(w.api.thanksCount(t.tipId), 'サーバーにはまだない').toBe(1)
    put.releaseAll()
    await settle(6)
    expect(isPressed(ctx, t.tipId)).toBe(true)
    expect(thanksCountOf(ctx, t.tipId)).toBe(2)
    expect(isDisabled(needThanksBtn(ctx, t.tipId)), '返事のあとは、また押せる').toBe(false)
    expect(w.api.thankedBy(t.tipId)).toContain(w.me.id)
    const call = w.api.thanksCalls()[0]
    expect([call.method, call.path]).toEqual(['PUT', `/api/tips/${t.tipId}/thanks`])
    expect(call.headers['authorization']).toMatch(/^Bearer /)
    expect(alertText(ctx)).toBe('')

    const del = w.api.hold(isThanksDelete)
    click(needThanksBtn(ctx, t.tipId))
    await settle(4)
    expect(del.pending).toBe(1)
    expect(isPressed(ctx, t.tipId), '送っている間は、外れた状態に見せる').toBe(false)
    expect(thanksCountOf(ctx, t.tipId)).toBe(1)
    del.releaseAll()
    await settle(6)
    expect(isPressed(ctx, t.tipId)).toBe(false)
    expect(thanksCountOf(ctx, t.tipId)).toBe(1)
    expect(w.api.thankedBy(t.tipId)).not.toContain(w.me.id)
    expect(w.api.thanksCalls().map((c) => c.method)).toEqual(['PUT', 'DELETE'])
  })

  it('送っている間の 2 回押しは、1 回目だけ送る（要求は 1 つ。数は +1 のまま）', async () => {
    const w = tipsWorld()
    const t = oneTip(w, false)
    const ctx = await open(w)
    const gate = w.api.hold(isThanksAny)
    click(needThanksBtn(ctx, t.tipId))
    await settle(4)
    click(needThanksBtn(ctx, t.tipId))
    click(needThanksBtn(ctx, t.tipId))
    await settle(4)
    expect(gate.pending).toBe(1)
    gate.releaseAll()
    await settle(6)
    expect(w.api.thanksCalls()).toHaveLength(1)
    expect(thanksCountOf(ctx, t.tipId)).toBe(2)
    expect(isPressed(ctx, t.tipId)).toBe(true)
  })

  it('押したあとも、行の並びは入れかわらない（数だけが変わる）。開き直すと、サーバーの並びになる', async () => {
    const w = tipsWorld()
    const a = w.api.seedTip({ user: w.other, recipe: w.r1, body: 'A', thankedBy: [w.third, w.owner] }) // 2
    const b = w.api.seedTip({ user: w.other, recipe: w.r1, body: 'B', thankedBy: [w.third] }) // 1
    const ctx = await open(w)
    expect(rowIds(ctx)).toEqual([a.tipId, b.tipId])
    click(needThanksBtn(ctx, b.tipId))
    await settle(6)
    expect(thanksCountOf(ctx, b.tipId)).toBe(2) // A と同数になった（同数は新しい順なら B が先）
    expect(rowIds(ctx), '押したあと、並びは動かない').toEqual([a.tipId, b.tipId])
    await ctx.reload()
    expect(rowIds(ctx), '開き直すと、同数は新しい順').toEqual([b.tipId, a.tipId])
  })

  it('付いていた人が付け直す（返事だけ消えて押し直した）：数は 1 回ぶんだけふえる。サーバーと合う', async () => {
    const w = tipsWorld()
    const t = oneTip(w, false)
    const ctx = await open(w)
    w.api.lostReply(isThanksPut) // サーバーには付いた。返事は届かない
    click(needThanksBtn(ctx, t.tipId))
    await settle(6)
    expect(isPressed(ctx, t.tipId), '分からないので、押す前の状態に戻す').toBe(false)
    expect(thanksCountOf(ctx, t.tipId)).toBe(1)
    expect(w.api.thanksCount(t.tipId), 'サーバーには付いている').toBe(2)
    click(needThanksBtn(ctx, t.tipId))
    await settle(6)
    expectRowMatchesServer(ctx, w.api, t.tipId, w.me)
    expect(thanksCountOf(ctx, t.tipId), '2 回ぶんふえない').toBe(2)
  })

  it('別のタブで先に外された状態から、このタブで「外す」：204 で同じ状態に落ち着く。エラーを出さない（SC9）。対：先に付けられた状態から付けるも同じ', async () => {
    const w = tipsWorld()
    const t = oneTip(w, true) // 画面は 2・押した状態
    const ctx = await open(w)
    w.api.thankBehindTheScenes(t.tipId, w.me, false) // 別のタブで外した（サーバーは 1）
    click(needThanksBtn(ctx, t.tipId))
    await settle(6)
    expect(alertText(ctx)).toBe('')
    expectRowMatchesServer(ctx, w.api, t.tipId, w.me)

    const w2 = tipsWorld()
    const t2 = oneTip(w2, false) // 画面は 1・押していない
    const ctx2 = await open(w2)
    w2.api.thankBehindTheScenes(t2.tipId, w2.me, true) // 別のタブで付けた（サーバーは 2）
    click(needThanksBtn(ctx2, t2.tipId))
    await settle(6)
    expect(alertText(ctx2)).toBe('')
    expectRowMatchesServer(ctx2, w2.api, t2.tipId, w2.me)
  })
})

// 2026-11-23（最初のレビューの必須 1）：送っている間に一覧を先頭から読み直すと、あとから届いた成功が捨てられていた
describe('SC84：「なるほど」を送っている間に一覧を読み直した', () => {
  const reloadBtn = (ctx: Awaited<ReturnType<typeof open>>) => ctx.container.querySelector<HTMLElement>('[data-testid="tips-reload"]')
  it.each([[true], [false]])('付ける=%s：読み直した行も押せないまま（押した向きで見せる）。成功は読み直した行に当たり、サーバーと合う', async (putting) => {
    const w = tipsWorld()
    const t = oneTip(w, !putting)
    const ctx = await open(w)
    const gate = w.api.hold(isThanksAny)
    click(needThanksBtn(ctx, t.tipId))
    await settle(4)
    expect(gate.pending).toBe(1)
    click(reloadBtn(ctx))
    await settle(6)
    expect(isDisabled(needThanksBtn(ctx, t.tipId)), '読み直した行も、送っている間は押せない').toBe(true)
    expect(isPressed(ctx, t.tipId), '押した向きで見せる').toBe(putting)
    click(needThanksBtn(ctx, t.tipId))
    await settle(4)
    expect(gate.pending, '読み直した行を押しても、2 本目を送らない').toBe(1)
    gate.releaseAll()
    await settle(6)
    expect(isPressed(ctx, t.tipId)).toBe(putting)
    expectRowMatchesServer(ctx, w.api, t.tipId, w.me)
    expect(w.api.thanksCalls()).toHaveLength(1)
    expect(isDisabled(needThanksBtn(ctx, t.tipId))).toBe(false)
  })
})

// 2026-11-23（再レビューの必須 1。ユーザーが A で決定）：読み直しの要求を出したあとに、なるほどの成功が確定した。
// あとから届いた読み直しの返事（成功より古い中身）で、付けたなるほどを消さない（その返事は捨てて、先頭から読み直し直す）
describe('SC84：読み直しの返事が、なるほどの成功よりあとに届いた', () => {
  it.each([[true], [false]])('付ける=%s：古い返事は使わず、読み直し直した画面がサーバーと合う（読み直しの要求は、古い 1 本と読み直し直しの 1 本）', async (putting) => {
    const w = tipsWorld()
    const t = oneTip(w, !putting)
    const ctx = await open(w)
    const put = w.api.hold(isThanksAny)
    click(needThanksBtn(ctx, t.tipId))
    await settle(4)
    const head = w.api.hold((r) => isTipsGet(r) && r.query.before === undefined)
    w.api.clearCalls()
    click(ctx.container.querySelector<HTMLElement>('[data-testid="tips-reload"]'))
    await settle(4)
    expect(head.pending, '読み直しの要求が本当に止まっている').toBe(1)
    const stale = await (await w.api.fetch(`/api/recipes/${w.r1.id}/tips`)).json() // 成功より古い中身（ログインなしで読んだもの）
    put.releaseAll()
    await settle(6)
    expect(isPressed(ctx, t.tipId), '成功は当たっている').toBe(putting)
    head.respond(200, stale)
    await settle(8)
    expect(isPressed(ctx, t.tipId), '古い返事で、成功を消さない').toBe(putting)
    expectRowMatchesServer(ctx, w.api, t.tipId, w.me)
    // 画面の要求だけを数える（テストが古い中身を取るために送った、札なしの GET は除く）
    const screenHeads = w.api.tipsGets().filter((r) => r.query.before === undefined && r.headers['authorization'] !== undefined)
    expect(screenHeads, '古い 1 本＋読み直し直しの 1 本').toHaveLength(2)
  })
})

// 2026-11-23（再レビュー 2 回目の任意 2）：読み直している間に、なるほどの 404 でレシピごと消えたと分かった（欄の置きかえで一覧の世代が進む）。
// 読み直しの返事が捨てられても、「読んでいる間」の印は必ず戻る（戻らないと、そのあと人が変わっても読み直さない）
describe('SC86：読み直している間に、レシピごと消えたと分かった', () => {
  it('読んでいる間の印が戻り、そのあと同じ画面のままログアウトすると、先頭から読み直す', async () => {
    const w = tipsWorld()
    const t = oneTip(w, false)
    const ctx = await open(w)
    const head = w.api.hold((r) => isTipsGet(r) && r.query.before === undefined && r.headers['authorization'] !== undefined, { times: 1 })
    click(ctx.container.querySelector<HTMLElement>('[data-testid="tips-reload"]'))
    await settle(4)
    expect(head.pending).toBe(1)
    w.api.removeBehindTheScenes(w.r1.id)
    click(needThanksBtn(ctx, t.tipId))
    await settle(8)
    expect(sectionText(ctx)).toContain(TIPS_RECIPE_GONE)
    head.releaseAll() // 古い世代の読み直しの返事（捨てられる）
    await settle(6)
    const before = w.api.tipsGets().length
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await settle(8)
    expect(w.api.tipsGets().length, '人が変わったので、先頭から読み直した').toBeGreaterThan(before)
  })
})

describe('SC85：結果が分からない・確かな失敗', () => {
  const kinds = [true, false].flatMap((putting) => UNCERTAIN_KINDS.map((k) => ({ putting, ...k })))
  it.each(kinds)('$name・$putting（付ける=true）：押す前の状態と数に戻し、「…分かりません（もう一度押せます）」。押し直せて、成功すれば一言は消える', async ({ putting, arm }) => {
    const w = tipsWorld()
    const t = oneTip(w, !putting) // 付けるときは付いていない・外すときは付いている
    const ctx = await open(w)
    const before = { pressed: isPressed(ctx, t.tipId), count: thanksCountOf(ctx, t.tipId) }
    arm(w.api, putting ? isThanksPut : isThanksDelete)
    click(needThanksBtn(ctx, t.tipId))
    await settle(6)
    expect(isPressed(ctx, t.tipId)).toBe(before.pressed)
    expect(thanksCountOf(ctx, t.tipId)).toBe(before.count)
    expect(alertText(ctx)).toContain(thanksUnsure(putting))
    expect(isDisabled(needThanksBtn(ctx, t.tipId)), '押し直せる').toBe(false)
    // 対：押し直すと（今度はサーバーが答える）、押した状態が切りかわり、一言は消え、サーバーと合う
    click(needThanksBtn(ctx, t.tipId))
    await settle(6)
    expect(isPressed(ctx, t.tipId)).toBe(putting)
    expect(alertText(ctx)).toBe('')
    expectRowMatchesServer(ctx, w.api, t.tipId, w.me)
  })

  it('確かな失敗（code のある 400）も、同じ一言と同じ戻し方（設計書は、付ける・外すの失敗を、結果が分からないものと分けない）', async () => {
    const w = tipsWorld()
    const t = oneTip(w, false)
    const ctx = await open(w)
    w.api.replyError(isThanksPut, 400, 'invalid', MSG.invalid)
    click(needThanksBtn(ctx, t.tipId))
    await settle(6)
    expect(alertText(ctx)).toContain(thanksUnsure(true))
    expect(isPressed(ctx, t.tipId)).toBe(false)
    expect(thanksCountOf(ctx, t.tipId)).toBe(1)
    expect(w.api.thanksCalls(), '勝手に送り直さない').toHaveLength(1)
  })
})

describe('SC86：そのコツがもうない・レシピごと消えていた（404）', () => {
  it.each([[true], [false]])('コツがない（付ける=%s）：その行を「このコツは削除されました」の 1 行に置きかえる（黙って消さない）。ほかの行・欄は変わらず、「分かりません」とは言わない', async (putting) => {
    const w = tipsWorld()
    const gone = oneTip(w, !putting)
    const stay = w.api.seedTip({ user: w.third, recipe: w.r1, body: 'のこるコツ' })
    const ctx = await open(w)
    w.api.removeTipBehindTheScenes(gone.cook.id) // 別のタブで、書いた人が消した
    click(needThanksBtn(ctx, gone.tipId))
    await settle(6)
    expect(rowText(ctx, gone.tipId)).toContain(TIP_ROW_GONE)
    expect(thanksBtn(ctx, gone.tipId), '数・ボタンは出さない').toBeNull()
    expect(rowText(ctx, gone.tipId), '数も出さない').not.toMatch(/なるほど/)
    expect(alertText(ctx)).not.toContain(thanksUnsure(putting))
    // ほかの行はそのまま
    expect(rowIds(ctx)).toContain(stay.tipId)
    expect(isPressed(ctx, stay.tipId)).toBe(false)
    expect(sectionText(ctx)).not.toContain(TIPS_RECIPE_GONE)
    // 対：のこっているコツには、ふつうに付けられる
    click(needThanksBtn(ctx, stay.tipId))
    await settle(6)
    expect(isPressed(ctx, stay.tipId)).toBe(true)
  })

  // 2026-11-23 に足した（③の実装の担当）：404 の判定の読み直しも失敗した（設計書の 2.1 節「失敗の扱い」の「読み直しも失敗したら「確かめられませんでした」」）
  it.each([[true], [false]])('404 のあとの読み直しも通信切れ（付ける=%s）：欄の帯に「確かめられませんでした」。行は置きかえず・欄も置きかえず、押す前の状態と数に戻して押し直せる', async (putting) => {
    const w = tipsWorld()
    const gone = oneTip(w, !putting)
    const ctx = await open(w)
    const before = { pressed: isPressed(ctx, gone.tipId), count: thanksCountOf(ctx, gone.tipId) }
    w.api.removeTipBehindTheScenes(gone.cook.id)
    w.api.networkDown(isTipsGet) // 判定のための読み直しが届かない
    w.api.clearCalls()
    click(needThanksBtn(ctx, gone.tipId))
    await settle(8)
    expect(w.api.thanksCalls()).toHaveLength(1)
    expect(w.api.tipsGets(), '判定のために 1 回だけ読み直した').toHaveLength(1)
    expect(alertText(ctx)).toContain(THANKS_CHECK_FAIL)
    expect(alertText(ctx), '「分かりません」とは言わない（404 は確か）').not.toContain(thanksUnsure(putting))
    expect(rowText(ctx, gone.tipId), '分からないので、行を「削除されました」に置きかえない').not.toContain(TIP_ROW_GONE)
    expect(sectionText(ctx)).not.toContain(TIPS_RECIPE_GONE)
    expect(isPressed(ctx, gone.tipId)).toBe(before.pressed)
    expect(thanksCountOf(ctx, gone.tipId)).toBe(before.count)
    expect(isDisabled(needThanksBtn(ctx, gone.tipId)), '押し直せる').toBe(false)
    // 対：押し直すと（今度は読み直しが届く）、コツだけ消えたと分かって行を置きかえ、帯は消える
    click(needThanksBtn(ctx, gone.tipId))
    await settle(8)
    expect(rowText(ctx, gone.tipId)).toContain(TIP_ROW_GONE)
    expect(alertText(ctx)).toBe('')
  })

  it.each([[true], [false]])('レシピごと消えていた（付ける=%s）：コツの欄を「このレシピは削除されました」に置きかえる。行は出ない', async (putting) => {
    const w = tipsWorld()
    const t = oneTip(w, !putting)
    const ctx = await open(w)
    w.api.removeBehindTheScenes(w.r1.id)
    click(needThanksBtn(ctx, t.tipId))
    await settle(6)
    expect(sectionText(ctx)).toContain(TIPS_RECIPE_GONE)
    expect(rowIds(ctx)).toEqual([])
    expect(tipRow(ctx, t.tipId)).toBeNull()
  })
})

describe('SC87：ログインなし・札切れ（401）', () => {
  it('ログインなしで押すと、ログイン画面へ（戻る先は同じレシピ）。何も送らない。ログインして戻っても、自動では付けない', async () => {
    const w = tipsWorld()
    const t = oneTip(w, false)
    // ログインなしで開く（open(w, undefined) は既定の引数で w.me になってしまうので、mountAt を直接呼ぶ。③の実装の担当が直した）
    const ctx = await mountAt(urlOf(w.r1), { api: w.api })
    expect(rowIds(ctx), '一覧はログインなしで読める').toEqual([t.tipId])
    click(needThanksBtn(ctx, t.tipId))
    await settle(6)
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.query().redirect).toBe(`/recipes/${w.r1.id}`)
    expect(w.api.thanksCalls(), 'ログインなしでは送らない').toHaveLength(0)
    await ctx.logIn(w.me)
    await settle(6)
    expect(ctx.path()).toBe(`/recipes/${w.r1.id}`)
    expect(w.api.thanksCalls(), 'ログイン後に自動では付けない').toHaveLength(0)
    expect(isPressed(ctx, t.tipId)).toBe(false)
    expect(thanksCountOf(ctx, t.tipId)).toBe(1)
    expect(w.api.thanksCount(t.tipId)).toBe(1)
  })

  it('札が切れていて 401：札を取り直して、1 回だけやり直す。付く', async () => {
    const w = tipsWorld()
    const t = oneTip(w, false)
    const ctx = await open(w)
    w.api.expireAccessTokens()
    click(needThanksBtn(ctx, t.tipId))
    await settle(10)
    expect(w.api.thanksCalls().map((c) => c.method)).toEqual(['PUT', 'PUT'])
    expect(isPressed(ctx, t.tipId)).toBe(true)
    expectRowMatchesServer(ctx, w.api, t.tipId, w.me)
    expect(ctx.pathname()).toBe(`/recipes/${w.r1.id}`)
  })

  it('札を取り直せない：ログイン画面へ（戻る先は同じレシピ）。付かない。要求は 1 つだけ', async () => {
    const w = tipsWorld()
    const t = oneTip(w, false)
    const ctx = await open(w)
    w.api.revokeAllSessions()
    click(needThanksBtn(ctx, t.tipId))
    await settle(10)
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.query().redirect).toBe(`/recipes/${w.r1.id}`)
    expect(w.api.thanksCalls()).toHaveLength(1)
    expect(w.api.thanksCount(t.tipId)).toBe(1)
  })

  it('やり直しの返事も 401 なら、それ以上やり直さない（ちょうど 2 回）', async () => {
    const w = tipsWorld()
    const t = oneTip(w, false)
    const ctx = await open(w)
    w.api.replyError(isThanksPut, 401, 'unauthorized', MSG.unauthorized, undefined, { times: 20 })
    click(needThanksBtn(ctx, t.tipId))
    await settle(12)
    expect(w.api.thanksCalls()).toHaveLength(2)
    expect(w.api.thanksCount(t.tipId)).toBe(1)
  })
})

describe('SC88：自分のコツ・人が変わる・403', () => {
  it('自分のコツには「なるほど」を押せるボタンを出さず、数を文字だけで出し、「消す」を出す。他人のコツには「消す」を出さない（対）', async () => {
    const w = tipsWorld()
    const mine = w.api.seedTip({ user: w.me, recipe: w.r1, body: '自分の', thankedBy: [w.other] })
    const theirs = w.api.seedTip({ user: w.other, recipe: w.r1, body: '他人の' })
    const ctx = await open(w)
    expect(thanksBtn(ctx, mine.tipId)).toBeNull()
    expect(thanksCountOf(ctx, mine.tipId)).toBe(1)
    expect(deleteBtn(ctx, mine.tipId)).not.toBeNull()
    expect(thanksBtn(ctx, theirs.tipId)).not.toBeNull()
    expect(deleteBtn(ctx, theirs.tipId)).toBeNull()
  })

  it('自分のコツへの PUT が 403（画面が mine を出し分けているので、ふつう届かない守り）：その行の mine を真にして読み直す', async () => {
    const w = tipsWorld()
    const t = oneTip(w, false)
    const ctx = await open(w)
    // 読み直しの返事だけ、その行を「自分のコツ」にして返す（サーバーが 403 を返した事情の再現）
    w.api.replyError(isThanksPut, 403, 'forbidden', MSG.forbidden)
    w.api.intercept(
      isTipsGet,
      async (_req, next) => {
        const body = await (await next()).clone().json()
        for (const it of body.items) if (it.id === t.tipId) Object.assign(it, { mine: true, cookId: t.cook.id })
        return json(200, body)
      },
      { times: 1 },
    )
    w.api.clearCalls()
    click(needThanksBtn(ctx, t.tipId))
    await settle(8)
    expect(w.api.tipsGets(), '読み直しは 1 回').toHaveLength(1)
    expect(w.api.thanksCalls(), '送り直さない').toHaveLength(1)
    expect(thanksBtn(ctx, t.tipId), 'mine になったので、ボタンは出ない').toBeNull()
    expect(deleteBtn(ctx, t.tipId), '代わりに「消す」が出る').not.toBeNull()
  })

  it('別の人でログインすると、一覧を先頭から読み直す：新しい人の mine・押した状態になる（前の人の状態を引きずらない）', async () => {
    const w = tipsWorld()
    const mine = w.api.seedTip({ user: w.me, recipe: w.r1, body: '自分の' })
    const theirs = w.api.seedTip({ user: w.other, recipe: w.r1, body: '他人の', thankedBy: [w.me] })
    const ctx = await open(w)
    expect(isPressed(ctx, theirs.tipId)).toBe(true)
    expect(thanksBtn(ctx, mine.tipId)).toBeNull()
    w.api.clearCalls()
    await switchUser(ctx, w.other, urlOf(w.r1))
    await settle(6)
    expect(w.api.tipsGets().length, '読み直した').toBeGreaterThanOrEqual(1)
    expect(thanksBtn(ctx, mine.tipId), '前の人のコツは、新しい人には他人のコツ').not.toBeNull()
    expect(isPressed(ctx, mine.tipId)).toBe(false)
    expect(thanksBtn(ctx, theirs.tipId), '新しい人の自分のコツ').toBeNull()
    expect(deleteBtn(ctx, theirs.tipId)).not.toBeNull()
  })

  // 2026-11-23（③の実装の担当が足した）：同じ画面のまま人が変わった（ヘッダーからログアウト。部品は作り直されない）
  it('同じ画面のまま、送っている間にログアウトした：読み直した一覧の行に、前の人の「送っている」の印（押した状態・押せない）を見せない', async () => {
    const w = tipsWorld()
    const t = oneTip(w, false)
    const ctx = await open(w)
    const gate = w.api.hold(isThanksPut)
    click(needThanksBtn(ctx, t.tipId))
    await settle(4)
    expect(gate.pending).toBe(1)
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await settle(8)
    expect(ctx.pathname(), '同じ画面のまま').toBe(`/recipes/${w.r1.id}`)
    expect(isPressed(ctx, t.tipId), 'ログインなしの一覧では、押していない').toBe(false)
    expect(isDisabled(needThanksBtn(ctx, t.tipId)), '前の人の送信で、押せなくしない').toBe(false)
    expect(thanksCountOf(ctx, t.tipId), '数はサーバーの読んだ時点のまま').toBe(1)
    gate.fail()
    await settle(6)
    expect(alertText(ctx), '前の人の「分かりません」を出さない').toBe('')
  })

  // 2026-11-24（3-3 の最初の見直し・宿題）：同じ画面のまま人が変わったあと、読み直しの返事が届くまでの間、前の人の行
  // （前の人の mine の「消す」・前の人の押した状態）をいまの人に見せて押させない（押すと、前の人の状態で向きが決まり、いまの人の操作が黙って使われない）
  it.each([['ログアウト'], ['別の人でログイン']])('同じ画面のまま人が変わった（%s）：読み直しの返事が届くまで、前の人の行を出さない', async (how) => {
    const w = tipsWorld()
    const mine = w.api.seedTip({ user: w.me, recipe: w.r1, body: '自分の' })
    const theirs = w.api.seedTip({ user: w.other, recipe: w.r1, body: '他人の', thankedBy: [w.me] })
    const ctx = await open(w)
    expect(isPressed(ctx, theirs.tipId), '前の人は付けている').toBe(true)
    expect(deleteBtn(ctx, mine.tipId), '前の人の自分のコツには「消す」がある').not.toBeNull()
    const gate = w.api.hold(isTipsGet) // 読み直しの返事を止める
    if (how === 'ログアウト') await logoutInPlace(ctx)
    else {
      await ctx.openMenu()
      await ctx.press('ログアウト')
      await settle(4)
      await csOf(ctx).session.login(w.third.email, w.third.password)
      await settle(6)
    }
    expect(gate.pending, '読み直しの要求が本当に止まっている').toBeGreaterThanOrEqual(1)
    expect(thanksBtn(ctx, theirs.tipId), '返事が届くまで、前の人の押した状態のボタンを出さない').toBeNull()
    expect(deleteBtn(ctx, mine.tipId), '返事が届くまで、前の人の「消す」を出さない').toBeNull()
    gate.releaseAll()
    await settle(8)
    expect(isPressed(ctx, theirs.tipId), '届いたら、いまの人の状態で出る（ある の対）').toBe(false)
    expect(deleteBtn(ctx, mine.tipId), '前の人のコツは、いまの人には他人のコツ').toBeNull()
    expect(thanksBtn(ctx, mine.tipId)).not.toBeNull()
  })

  it('送っている間に人が変わったら、返事（成功も失敗も）は、いまの行に混ぜない', async () => {
    const w = tipsWorld()
    const t = oneTip(w, false)
    const ctx = await open(w)
    const gate = w.api.hold(isThanksPut)
    click(needThanksBtn(ctx, t.tipId))
    await settle(4)
    expect(gate.pending).toBe(1)
    await switchUser(ctx, w.third, urlOf(w.r1))
    await settle(6)
    expect(isPressed(ctx, t.tipId), '新しい人（third）はもともと付けている').toBe(true)
    const shown = thanksCountOf(ctx, t.tipId)
    gate.releaseAll() // 前の人の成功が、ここで届く
    await settle(6)
    expect(thanksCountOf(ctx, t.tipId), '前の人の成功を、新しい人の数に足さない').toBe(shown)
    expect(alertText(ctx)).toBe('')

    // 失敗：前の人の「分かりません」を、新しい人の画面に出さない
    const w2 = tipsWorld()
    const t2 = oneTip(w2, false)
    const ctx2 = await open(w2)
    const gate2 = w2.api.hold(isThanksPut)
    click(needThanksBtn(ctx2, t2.tipId))
    await settle(4)
    expect(gate2.pending).toBe(1)
    await switchUser(ctx2, w2.third, urlOf(w2.r1))
    await settle(6)
    gate2.fail()
    await settle(6)
    expect(alertText(ctx2)).toBe('')
    expect(needSection(ctx2).textContent).not.toContain(thanksUnsure(true))
  })
})

// 2026-11-23（再レビュー 3 回目の必須 1）：同じ画面のまま人が変わったあとに、前の人の成功（204）の返事が届く。
// 部品が作り直されない（ヘッダーからログアウト）ので、成功を当てる所の札の判定（judgeReply）だけが守る
describe('SC88：同じ画面のままログアウトしたあとに、前の人の成功（204）が届く', () => {
  it.each([[true], [false]])('なるほど（付ける=%s）：ログインなしの一覧に、前の人の成功を当てない（押した状態・数は読んだ時点のまま）', async (putting) => {
    const w = tipsWorld()
    const t = oneTip(w, !putting)
    const ctx = await open(w)
    const gate = w.api.hold(isThanksAny)
    click(needThanksBtn(ctx, t.tipId))
    await settle(4)
    expect(gate.pending).toBe(1)
    await logoutInPlace(ctx)
    const shown = { pressed: isPressed(ctx, t.tipId), count: thanksCountOf(ctx, t.tipId) }
    expect(shown.pressed, 'ログインなしの一覧は押していない').toBe(false)
    gate.respond(204) // 前の人の成功の返事そのもの（そのまま通すと、ログアウトで札が使えず 401 になる）
    await settle(8)
    expect(isPressed(ctx, t.tipId), '前の人の成功を当てない').toBe(false)
    expect(thanksCountOf(ctx, t.tipId), '数は読んだ時点のまま').toBe(shown.count)
  })

  it('消す：ログインなしの一覧から、前の人の成功で行を外さない・「コツを消しました」を出さない', async () => {
    const w = tipsWorld()
    const t = w.api.seedTip({ user: w.me, recipe: w.r1, body: '自分のコツ' })
    const ctx = await open(w)
    const gate = w.api.hold((r: FakeRequest) => r.method === 'DELETE' && r.path === `/api/cooks/${t.cook.id}/tip`)
    click(deleteBtn(ctx, t.tipId))
    await settle(4)
    expect(gate.pending).toBe(1)
    await logoutInPlace(ctx)
    expect(tipRow(ctx, t.tipId), '前提：ログインなしの一覧にも行がある').not.toBeNull()
    gate.respond(204)
    await settle(8)
    expect(tipRow(ctx, t.tipId), '前の人の成功で行を外さない').not.toBeNull()
    expect(ctx.has(TIP_DELETED)).toBe(false)
  })
})

// 2026-11-23（再レビュー 4 回目の M1）：同じ画面のまま別の人がログインしたあとに、前の人の成功（204）が届く。
// 新しい人の行の状態がちがうとき（外す：新しい人も付けている／付ける：新しい人は付けていない）に、前の人の成功を当てると画面が化ける場面
describe('SC88：同じ画面のまま別の人がログインしたあとに、前の人の成功が届く', () => {
  it('外す：新しい人（third）も付けているコツで、前の人の「外す」204 を当てない（押した状態・数 2 のまま）', async () => {
    const w = tipsWorld()
    const t = w.api.seedTip({ user: w.other, recipe: w.r1, body: 'コツ', thankedBy: [w.third, w.me] }) // 数 2
    const ctx = await open(w)
    const gate = w.api.hold(isThanksDelete)
    click(needThanksBtn(ctx, t.tipId))
    await settle(4)
    expect(gate.pending).toBe(1)
    await loginInPlace(ctx, w.third)
    expect(isPressed(ctx, t.tipId), '前提：新しい人の一覧では押した状態').toBe(true)
    expect(thanksCountOf(ctx, t.tipId)).toBe(2)
    gate.respond(204)
    await settle(8)
    expect(isPressed(ctx, t.tipId), '前の人の「外す」を当てない').toBe(true)
    expect(thanksCountOf(ctx, t.tipId), '数は 2 のまま').toBe(2)
  })
  it('付ける（対）：新しい人（third）が付けていないコツで、前の人の「付ける」204 を当てない（押していない・数 1 のまま）', async () => {
    const w = tipsWorld()
    const t = w.api.seedTip({ user: w.other, recipe: w.r1, body: 'コツ', thankedBy: [w.owner] }) // 数 1
    const ctx = await open(w)
    const gate = w.api.hold(isThanksPut)
    click(needThanksBtn(ctx, t.tipId))
    await settle(4)
    expect(gate.pending).toBe(1)
    await loginInPlace(ctx, w.third)
    expect(isPressed(ctx, t.tipId), '前提：新しい人の一覧では押していない').toBe(false)
    gate.respond(204)
    await settle(8)
    expect(isPressed(ctx, t.tipId), '前の人の「付ける」を当てない').toBe(false)
    expect(thanksCountOf(ctx, t.tipId), '数は 1 のまま').toBe(1)
  })
})

// 2026-11-23（再レビュー 3 回目の必須 2。ユーザーが A で決定）：取り直しの間に別の人がログインした（session は札切れとして投げるが、いまの人は null でない）。
// 「札切れ」はログアウトの状態になったときだけ。別の人がいれば「人が変わった」として、その人で先頭から読み直す（読み込めませんでした、にしない）
describe('SC88：取り直しの間に別の人がログインした（読み込みの種類ごと）', () => {
  const unauthorized = { code: 'unauthorized', detail: MSG.unauthorized }
  it('先頭からの読み直し：「読み込めませんでした」にせず、新しい人で先頭から読み直す', async () => {
    const w = tipsWorld()
    const t = oneTip(w, false) // third が付けている
    const ctx = await open(w)
    const head = w.api.hold((r: FakeRequest) => isTipsGet(r) && r.query.before === undefined)
    click(ctx.container.querySelector<HTMLElement>('[data-testid="tips-reload"]'))
    await settle(4)
    expect(head.pending).toBe(1)
    await loginInPlace(ctx, w.third)
    head.respond(401, unauthorized) // 前の人の札の 401。取り直しの前に人が変わっているので、session は札切れとして投げる
    await settle(10)
    expect(sectionText(ctx)).not.toContain(TIPS_LOAD_FAIL)
    expect(isPressed(ctx, t.tipId), '新しい人（third）の一覧').toBe(true)
  })
  it('続き：「つづきを読み込めませんでした」にせず、新しい人の一覧のまま', async () => {
    const w = tipsWorld()
    const t = oneTip(w, false)
    for (let i = 0; i < 20; i++) w.api.seedTip({ user: w.other, recipe: w.r1, body: `ほか${i}` })
    const ctx = await open(w)
    const cont = w.api.hold((r: FakeRequest) => isTipsGet(r) && r.query.before !== undefined)
    click(ctx.container.querySelector<HTMLElement>('[data-testid="tips-more"]'))
    await settle(4)
    expect(cont.pending).toBe(1)
    await loginInPlace(ctx, w.third)
    cont.respond(401, unauthorized)
    await settle(10)
    expect(sectionText(ctx)).not.toContain(TIPS_MORE_FAIL)
    expect(sectionText(ctx)).not.toContain(TIPS_LOAD_FAIL)
    expect(rowIds(ctx), '新しい人で先頭から読み直した 20 件').toHaveLength(20)
    expect(isPressed(ctx, t.tipId)).toBe(true)
  })
  it('404 の判定の読み直し：「確かめられませんでした」も、置きかえも出さない', async () => {
    const w = tipsWorld()
    const t = oneTip(w, false)
    // 「ある」の対に使う、残るコツ（新しい人 third が付けている）
    const stay = w.api.seedTip({ user: w.owner, recipe: w.r1, body: 'のこるコツ', thankedBy: [w.third] })
    const ctx = await open(w)
    w.api.removeTipBehindTheScenes(t.cook.id)
    const judge = w.api.hold((r: FakeRequest) => isTipsGet(r) && r.query.before === undefined)
    click(needThanksBtn(ctx, t.tipId)) // PUT は 404 → 判定の読み直しを止める
    await settle(6)
    expect(judge.pending).toBe(1)
    await loginInPlace(ctx, w.third)
    judge.respond(401, unauthorized)
    await settle(10)
    expect(judge.pending, '止めた判定の読み直しは、返し終えた').toBe(0)
    expect(alertText(ctx), '帯は空').toBe('')
    expect(ctx.text()).not.toContain(TIP_ROW_GONE)
    expect(sectionText(ctx)).not.toContain(TIPS_LOAD_FAIL)
    // 「ある」の対：新しい人（third）で先頭から読み直した一覧が出ている（残るコツは third が付けている＝押した状態）
    expect(rowIds(ctx), '新しい人の一覧（消えたコツはない）').toEqual([stay.tipId])
    expect(isPressed(ctx, stay.tipId)).toBe(true)
  })
  it('なるほどの返事：ログイン画面へ移らず、帯も出さない（新しい人の一覧のまま）', async () => {
    const w = tipsWorld()
    const t = oneTip(w, false)
    const ctx = await open(w)
    const put = w.api.hold(isThanksPut)
    click(needThanksBtn(ctx, t.tipId))
    await settle(4)
    expect(put.pending).toBe(1)
    await loginInPlace(ctx, w.third)
    put.respond(401, unauthorized)
    await settle(10)
    expect(ctx.pathname()).toBe(`/recipes/${w.r1.id}`)
    expect(alertText(ctx)).toBe('')
    expect(isPressed(ctx, t.tipId), '新しい人（third）の一覧').toBe(true)
  })
})
