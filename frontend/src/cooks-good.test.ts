// 第 3 段階 3-1・作ってみた（画面）：😋 おいしかった の記録。SC1・SC2・SC6（記録の 2 回目）と、足した場面。
// 実装より先に書いた落ちるテスト。実装が守る名前の一覧は src/testing/cooksScenes.ts の先頭に書いてある。
// 仕様：docs/screen-design-stage3.md の 2 節の 4・3 節・6 節の SC1・SC2・SC6／docs/api-design-stage3.md の 3 節。
// 足した場面（SC にないもの）：2 回押しの「押せても同じ番号札」・送信中に 😅 を押す・成功のあとの次の押下は新しい札・
//   時間切れ・札切れ（取り直して同じ番号札で送り直す）・ログインしていない・リフレッシュ切れ・別のタブ・自分のレシピ・確かな失敗の対。
// 待つのは時間でなく合図（hold・settle・偽の時計）。「ない」を確かめるテストには「ある」の対を置く。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, isDisabled, click } from './testing/harness'
import { isCookPost, MSG } from './testing/fakeApi'
import { CK, world, urlOf, seedCookers, panel, panelText, countText, alertText, byTestId, UNCERTAIN_KINDS } from './testing/cooksScenes'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

const keysOf = (api: ReturnType<typeof world>['api']) => api.cookCalls().map((r) => r.headers['idempotency-key'])

describe('SC1：😋 を押して記録する', () => {
  it('1 回押すだけで、確認なしに POST（本文は result だけ・番号札つき）。成功の画面が記録の下に開き、数は返事に合わせる', async () => {
    const { api, me, r1 } = world()
    seedCookers(api, r1, 12)
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    expect(countText(ctx), '押す前の数（詳細の cookers）').toBe(CK.count(12).replace(/\s/g, ''))
    expect(panel(ctx), '押す前は成功の画面がない（対）').toBeNull()
    await ctx.press(CK.GOOD)
    expect(api.cookCalls(), '確認の質問なしで 1 回で送る').toHaveLength(1)
    const post = api.cookCalls()[0]
    expect(post.path).toBe(`/api/recipes/${r1.id}/cooks`)
    expect(post.body).toEqual({ result: 'good' })
    expect(post.headers['idempotency-key']).toBe(ctx.randomIds[0])
    expect(ctx.pathname(), '別の画面に飛ばさない').toBe(urlOf(r1))
    expect(panel(ctx)).not.toBeNull()
    expect(panel(ctx)!.getAttribute('role')).toBe('status')
    expect(panelText(ctx)).toContain(CK.reached('みどり').replace(/\s/g, ''))
    expect(panelText(ctx), '初めての成功：数の変化').toContain('12→13')
    expect(countText(ctx), '数は返事の数に合わせる').toBe(CK.count(13).replace(/\s/g, ''))
    expect(api.cooks.filter((c) => c.userId === me.id)).toHaveLength(1)
  })

  it('成功の画面に、コツ欄（任意・「公開されます」）と「🌱 次は変えてみる」（アレンジの画面へ）と「⭐ 定番にする」（3-3）。写真・リベンジの誘導はない', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    expect(ctx.field(CK.TIP_LABEL)).toBeTruthy()
    expect(panelText(ctx)).toContain(CK.TIP_PUBLIC)
    expect(ctx.hrefOf(ctx.get(CK.NEXT))).toBe(`/recipes/new?parent=${r1.id}`)
    expect(ctx.has('写真を足す'), '写真は 3-5 まで出さない').toBe(false)
    expect(ctx.has('定番にする'), '「⭐ 定番にする」は成功の画面に出る（3-3 の ②-1。設計書 2.2 節。中身は mine-toggle.test.ts が確かめる）').toBe(true)
    expect(ctx.has('リベンジ')).toBe(false)
  })

  it('送っている間は 😋 も 😅 も aria-disabled。2 回押しても POST は 1 回・記録は 1 件・成功の画面は 1 つ。返事のあとはまた押せる', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.GOOD))
    await settle(4)
    expect(gate.pending).toBe(1)
    expect(isDisabled(ctx.get(CK.GOOD))).toBe(true)
    expect(isDisabled(ctx.get(CK.FAIL))).toBe(true)
    await ctx.press(CK.GOOD) // 2 回目
    await ctx.press(CK.FAIL) // 送信中にもう一方（失敗の記録のフォームは開かない）
    expect(ctx.has(CK.RECORD), '失敗のフォームが開かない').toBe(false)
    expect(api.cookCalls(), '送っているのは 1 回だけ').toHaveLength(1)
    gate.release()
    await settle(6)
    expect(api.cooks).toHaveLength(1)
    expect(ctx.container.querySelectorAll('[data-testid="cook-result"]'), '成功の画面は 1 つ').toHaveLength(1)
    expect(isDisabled(ctx.get(CK.GOOD)), '返事のあとはまた押せる（対）').toBe(false)
  })

  it('押せてしまっても（aria-disabled を無視して click）、同じ番号札で送る＝記録は 1 件', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    const gate = api.hold(isCookPost, { times: 2 })
    const btn = ctx.get(CK.GOOD)
    click(btn)
    click(btn)
    await settle(4)
    gate.releaseAll()
    await settle(6)
    expect(new Set(keysOf(api)).size, '送ったものの番号札は 1 種類').toBe(1)
    expect(api.cooks).toHaveLength(1)
  })

  it('番号札は押す操作ごとに 1 つ：成功のあとの次の押下は新しい札。記録は 2 件になる（わざと 2 回作った）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    await ctx.press(CK.GOOD)
    const keys = keysOf(api)
    expect(keys).toHaveLength(2)
    expect(keys[0]).not.toBe(keys[1])
    expect(api.cooks).toHaveLength(2)
  })
})

describe('SC6：同じレシピを 2 回目に成功', () => {
  it('数の変化を出さず「もう一度作ったことを記録しました」。コツ欄は出る。数は変わらない', async () => {
    const { api, me, r1 } = world()
    seedCookers(api, r1, 12)
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    expect(panelText(ctx)).toContain('12→13') // 対：1 回目は出る
    await ctx.press(CK.GOOD)
    expect(panelText(ctx)).toContain(CK.AGAIN.replace(/\s/g, ''))
    expect(panelText(ctx)).not.toContain('→')
    expect(panelText(ctx)).not.toContain('13→')
    expect(ctx.field(CK.TIP_LABEL)).toBeTruthy()
    expect(countText(ctx), '数は 13 のまま').toBe(CK.count(13).replace(/\s/g, ''))
  })

  it('別のタブで先に作っていた：このタブの詳細は古いが、返事の firstTime（false）に従う。画面が数えて決めない', async () => {
    const { api, me, r1 } = world()
    seedCookers(api, r1, 12)
    const tab1 = await mountAt(urlOf(r1), { api, user: me })
    const tab2 = await mountAt(urlOf(r1), { api, user: me })
    await tab1.press(CK.GOOD)
    expect(panelText(tab1)).toContain('12→13')
    await tab2.press(CK.GOOD) // このタブは、まだ「自分は初めて」と思っている
    expect(panelText(tab2)).toContain(CK.AGAIN.replace(/\s/g, ''))
    expect(panelText(tab2)).not.toContain('→')
    expect(api.cooks.filter((c) => c.userId === me.id)).toHaveLength(2)
  })

  it('返事の中身どおりに出す：返事が firstTime=false・cookers=40 なら、数の変化は出さず、数は 40', async () => {
    const { api, me, r1 } = world()
    seedCookers(api, r1, 12)
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    api.intercept(isCookPost, async (_r, next) => {
      const res = await next()
      const body = (await res.clone().json()) as any
      return new Response(JSON.stringify({ ...body, cookers: 40, firstTime: false }), { status: 201, headers: { 'Content-Type': 'application/json' } })
    })
    await ctx.press(CK.GOOD)
    expect(panelText(ctx)).not.toContain('→')
    expect(countText(ctx)).toBe(CK.count(40).replace(/\s/g, ''))
  })

  it('自分のレシピにも付けられる（CK9）：作者本人が押して成功の画面が出る', async () => {
    const { api, owner, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: owner })
    await ctx.press(CK.GOOD)
    expect(panel(ctx)).not.toBeNull()
    expect(countText(ctx)).toBe(CK.count(1).replace(/\s/g, ''))
  })
})

describe('SC2：通信切れ・時間切れ・読めない返事は「記録できたか分かりません」', () => {
  it.each(UNCERTAIN_KINDS)('$name：「分かりません」と言い、「できませんでした」と言わない。ボタンは押せて、同じ番号札で送り直す。2 件にならない', async ({ saved, arm }) => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    arm(api, isCookPost)
    await ctx.press(CK.GOOD)
    const band = alertText(ctx)
    expect(band).toContain(CK.UNSURE)
    expect(band).not.toContain(CK.CERTAIN)
    expect(panel(ctx), '成功の画面は出さない').toBeNull()
    expect(api.cooks, '返事が消えただけの場合はサーバーに 1 件ある').toHaveLength(saved ? 1 : 0)
    expect(isDisabled(ctx.get(CK.GOOD)), 'ボタンは押せる').toBe(false)
    await ctx.press(CK.GOOD)
    const keys = keysOf(api)
    expect(keys).toHaveLength(2)
    expect(keys[1], '同じ番号札').toBe(keys[0])
    expect(api.cooks, '2 件にならない').toHaveLength(1)
    expect(panel(ctx), '送り直しの成功で、成功の画面が出る').not.toBeNull()
    expect(alertText(ctx), '成功したら帯は消える').not.toContain(CK.UNSURE)
  })

  it('時間切れ（30 秒）：サーバーは遅れて保存。「分かりません」→ 押し直しは同じ番号札で、2 件にならない', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    api.hangUntilTimeout(isCookPost, { processAfterMs: 1000 })
    await ctx.press(CK.GOOD)
    await vi.advanceTimersByTimeAsync(30_001)
    await settle(6)
    expect(alertText(ctx)).toContain(CK.UNSURE)
    expect(alertText(ctx)).not.toContain(CK.CERTAIN)
    await vi.advanceTimersByTimeAsync(1_000) // サーバーが保存を済ませる
    expect(api.cooks).toHaveLength(1)
    await ctx.press(CK.GOOD)
    expect(keysOf(api)[1]).toBe(keysOf(api)[0])
    expect(api.cooks).toHaveLength(1)
  })

  it('対：code のある 4xx（400）は確かな失敗＝「記録できませんでした」。「分かりません」と言わない', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    api.replyError(isCookPost, 400, 'invalid', MSG.invalid, { result: MSG.cookResultBad })
    await ctx.press(CK.GOOD)
    expect(alertText(ctx)).toContain(CK.CERTAIN)
    expect(alertText(ctx)).not.toContain(CK.UNSURE)
    expect(alertText(ctx), '欄に対応しない理由（result）も捨てずに帯へ').toContain(MSG.cookResultBad.replace(/\s/g, ''))
    expect(panel(ctx)).toBeNull()
  })

  it('上限（429）：サーバーの detail をそのまま帯に出す。「分かりません」と言わない。ボタンは押せる', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    const detail = '短い間に、たくさん記録されました。1 時間に「作ってみた」を記録できるのは 30 件までです。しばらくしてから、もう一度記録してください'
    api.replyError(isCookPost, 429, 'write_rate', detail)
    await ctx.press(CK.GOOD)
    expect(alertText(ctx)).toContain(detail.replace(/\s/g, ''))
    expect(alertText(ctx)).not.toContain(CK.UNSURE)
    expect(isDisabled(ctx.get(CK.GOOD))).toBe(false)
  })

  it('SC10 の入口：レシピが消えていた（404）→「このレシピか、前の記録は削除されています」。もう一度押しても、また同じ一言が出る（何も起きない形にしない）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    api.removeBehindTheScenes(r1.id)
    await ctx.press(CK.GOOD)
    expect(alertText(ctx)).toContain(CK.GONE)
    expect(alertText(ctx)).not.toContain(CK.UNSURE)
    expect(panel(ctx)).toBeNull()
    await ctx.press(CK.GOOD)
    expect(api.cookCalls(), '押したら送る').toHaveLength(2)
    expect(alertText(ctx)).toContain(CK.GONE)
  })
})

describe('札・ログイン（SC2 の足し）', () => {
  it('アクセストークンが切れていた：取り直して同じ番号札で送り直す＝記録は 1 件・成功の画面が出る', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    api.expireAccessTokens()
    await ctx.press(CK.GOOD)
    const keys = keysOf(api)
    expect(keys.length, '1 回目は 401、取り直したあとの 2 回目').toBe(2)
    expect(keys[1]).toBe(keys[0])
    expect(api.cooks).toHaveLength(1)
    expect(panel(ctx)).not.toBeNull()
  })

  it('ログインしていない：押すとログイン画面へ（戻り先は詳細）。何も記録されない。ログインして戻っても、自動では記録しない', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api })
    expect(ctx.find(CK.GOOD), 'ボタンは出ている').not.toBeNull()
    await ctx.press(CK.GOOD)
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.query().redirect).toBe(urlOf(r1))
    expect(api.cooks).toHaveLength(0)
    await ctx.logIn(me)
    expect(ctx.pathname()).toBe(urlOf(r1))
    await settle(6)
    expect(api.cooks, '黙って記録しない').toHaveLength(0)
    expect(panel(ctx)).toBeNull()
    await ctx.press(CK.GOOD) // 対：押せば記録される
    expect(api.cooks).toHaveLength(1)
  })

  it('リフレッシュも切れた（別のタブでログアウト）：ログイン画面へ。同じ人がログインして戻ると、押し直せて 1 件になる', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    api.revokeAllSessions()
    await ctx.press(CK.GOOD)
    expect(ctx.pathname()).toBe('/login')
    expect(api.cooks).toHaveLength(0)
    await ctx.logIn(me)
    expect(ctx.pathname()).toBe(urlOf(r1))
    expect(byTestId(ctx, 'cook-result')).toBeNull()
    await ctx.press(CK.GOOD)
    expect(api.cooks).toHaveLength(1)
  })
})
