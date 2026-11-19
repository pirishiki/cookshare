// 第 3 段階 3-1・作ってみた（画面）：送っている間に離れる・別の人になる・戻ってくる・閉じて開き直す（SC3 と足した場面）。
// 実装が守る名前の一覧は src/testing/cooksScenes.ts の先頭。
// 仕様：docs/screen-design-stage3.md の 6 節の SC3「返事は、いまの画面に混ぜない。移動先には一言だけ。人が変わったときは、預かりに触らず一言だけ」。
// チェックリスト C2（返事が返ったとき、まだこの画面か・同じ人か・同じレシピか／A→B→A／閉じて開き直す）・C5（一言）。
// 足した場面：確かな失敗・結果が分からない失敗・429 のあとの一言／A→B→A（送っている間に戻ってきて押す）／
//   画面を閉じて開き直したあとに、古い返事が届く／離れたあとの「ある」の対（同じ画面にいれば成功の画面が出る）。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, click } from './testing/harness'
import { isCookPost } from './testing/fakeApi'
import { CK, world, urlOf, seedCookers, panel, countText, switchUser, byTestId } from './testing/cooksScenes'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

describe('SC3：返事が来る前に、別のレシピへ移動', () => {
  it('成功：移動先に成功の画面を混ぜず、「「肉じゃが」の記録を保存しました」の一言だけ。移動先の数・ボタンは影響を受けない', async () => {
    const { api, me, r1, r2 } = world()
    seedCookers(api, r2, 3)
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.GOOD))
    await settle(4)
    await ctx.router.push(urlOf(r2))
    await settle(6)
    expect(ctx.has('卵焼き')).toBe(true)
    gate.release()
    await settle(6)
    expect(ctx.pathname()).toBe(urlOf(r2))
    expect(panel(ctx), '移動先に成功の画面を出さない').toBeNull()
    expect(countText(ctx), '移動先の数は、移動先のまま').toBe(CK.count(3).replace(/\s/g, ''))
    expect(ctx.has(CK.leftOk('肉じゃが'))).toBe(true)
    expect(api.cooks.filter((c) => c.userId === me.id)).toHaveLength(1)
    expect(ctx.has('もう一度ログイン'), '引き戻しもログイン画面もない').toBe(false)
    await ctx.press(CK.GOOD) // 対：移動先の画面では、ふつうに押せて、移動先の成功の画面が出る
    expect(panel(ctx)).not.toBeNull()
  })

  it('対：離れなければ、同じ返事で成功の画面が出て、「保存しました」の一言は出ない', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    expect(panel(ctx)).not.toBeNull()
    expect(ctx.has(CK.leftOk('肉じゃが'))).toBe(false)
  })

  it('結果が分からない失敗（返事だけ消えた）：「保存できたか確かめられませんでした」。「保存しました」「保存できませんでした」と言わない', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.GOOD))
    await settle(4)
    await ctx.router.push(urlOf(r2))
    await settle(6)
    gate.fail() // 通信切れ（届かなかった）
    await settle(6)
    expect(ctx.has(CK.leftUnsure('肉じゃが'))).toBe(true)
    expect(ctx.has(CK.leftOk('肉じゃが'))).toBe(false)
    expect(ctx.has(CK.leftFail('肉じゃが'))).toBe(false)
    expect(panel(ctx)).toBeNull()
  })

  it('確かな失敗（code のある 400）：「保存できませんでした」。上限（429）：続けて detail。どちらも「確かめられませんでした」と言わない', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.GOOD))
    await settle(4)
    await ctx.router.push(urlOf(r2))
    await settle(6)
    gate.respond(400, { code: 'invalid', detail: '入力内容を確認してください', fields: {} })
    await settle(6)
    expect(ctx.has(CK.leftFail('肉じゃが'))).toBe(true)
    expect(ctx.has('確かめられませんでした')).toBe(false)

    const gate2 = api.hold(isCookPost)
    await ctx.router.push(urlOf(r1))
    await settle(6)
    click(ctx.get(CK.GOOD))
    await settle(4)
    await ctx.router.push(urlOf(r2))
    await settle(6)
    gate2.respond(429, { code: 'write_rate', detail: 'しばらくしてから、もう一度記録してください' })
    await settle(6)
    expect(ctx.has(CK.leftFail('肉じゃが'))).toBe(true)
    expect(ctx.has('しばらくしてから、もう一度記録してください')).toBe(true)
  })

  it('返事の前にログアウト→別の人がログイン：成功の画面を別の人に出さず、一言だけ。預かり（sessionStorage）に触らない', async () => {
    const { api, me, other, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    // サーバーはすぐ保存し、返事だけを遅らせる（hold は release の時点で処理するので、ログアウトで me の札が無効になったあとの 401 になり、
    // 「me の記録が 1 件残る」の期待と食いちがう。実装の PR でテストの誤りとして直した。401 の場合は cooks-pending.test.ts）
    let deliver: () => void = () => {}
    api.intercept(isCookPost, async (_r, next) => {
      const res = await next()
      await new Promise<void>((r) => (deliver = r))
      return res
    }, { times: 1 })
    click(ctx.get(CK.GOOD))
    await settle(4)
    await switchUser(ctx, other, urlOf(r2))
    const before = ctx.sessionStorage.dumpValues()
    deliver()
    await settle(6)
    expect(panel(ctx), '別の人の画面に成功の画面を出さない').toBeNull()
    expect(ctx.has('「肉じゃが」の記録'), '一言は出る').toBe(true)
    expect(ctx.sessionStorage.dumpValues(), '預かりに触らない').toEqual(before)
    expect(ctx.pathname()).toBe(urlOf(r2))
    // 記録は、押した人（me）のものとして残る。別の人（other）の記録にはならない
    expect(api.cooks.filter((c) => c.userId === me.id)).toHaveLength(1)
    expect(api.cooks.filter((c) => c.userId === other.id)).toHaveLength(0)
  })
})

describe('A→B→A と、閉じて開き直す', () => {
  it('送っている間に、別のレシピを開いて、もとのレシピへ戻って押しても、記録は 1 件（同じ番号札）', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    const gate = api.hold(isCookPost) // 1 回目だけ止める（2 回目以降はそのまま通る）
    click(ctx.get(CK.GOOD))
    await settle(4)
    await ctx.router.push(urlOf(r2))
    await settle(6)
    await ctx.router.push(urlOf(r1))
    await settle(6)
    const again = ctx.get(CK.GOOD)
    click(again) // 戻ってきた画面で、返事の前にもう一度押す（押せない形でもよい）
    await settle(6)
    gate.releaseAll()
    await settle(8)
    const keys = new Set(api.cookCalls().map((r) => r.headers['idempotency-key']))
    expect(keys.size, '送った番号札は 1 種類').toBe(1)
    expect(api.cooks.filter((c) => c.userId === me.id), '記録は 1 件').toHaveLength(1)
  })

  it('遅れて届いた古い返事は、戻ってきた新しい画面の数・ボタンをこわさない（押せる・成功の画面が増えない）', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.GOOD))
    await settle(4)
    await ctx.router.push(urlOf(r2))
    await ctx.router.push(urlOf(r1))
    await settle(6)
    gate.release()
    await settle(8)
    expect(ctx.container.querySelectorAll('[data-testid="cook-result"]').length).toBeLessThanOrEqual(1)
    expect(ctx.find(CK.GOOD)).not.toBeNull()
    expect(ctx.pathname()).toBe(urlOf(r1))
  })

  it('画面を閉じて開き直した（再読み込み）：成功の画面は消え、数はサーバーのとおり。返事が消えていても、押し直しで落ちない', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    api.lostReply(isCookPost)
    await ctx.press(CK.GOOD)
    expect(api.cooks).toHaveLength(1)
    await ctx.reload(urlOf(r1))
    expect(panel(ctx), '開き直すと成功の画面はない').toBeNull()
    expect(countText(ctx), '数はサーバーのとおり').toBe(CK.count(1).replace(/\s/g, ''))
    expect(ctx.find(CK.GOOD), 'ボタンはある').not.toBeNull()
  })

  it('画面を閉じて開き直したあとに、閉じる前に送った返事が届いても、新しい画面は壊れず、成功の画面も出ない', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.GOOD))
    await settle(4)
    await ctx.reload(urlOf(r1))
    gate.release()
    await settle(8)
    expect(byTestId(ctx, 'cook-result')).toBeNull()
    expect(ctx.find(CK.GOOD)).not.toBeNull()
  })
})
