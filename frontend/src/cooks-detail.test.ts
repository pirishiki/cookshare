// 第 3 段階 3-1・作ってみた（画面）：詳細の読み込み（cookers・failReasons・myLast）と、作者にだけ出るもの。SC13・SC14（失敗の理由のまとめ）・「前回の一言」。
// 実装が守る名前の一覧は src/testing/cooksScenes.ts の先頭。
// 仕様：docs/screen-design-stage3.md の 2 節の 2（前回の一言：reasons だけを静かに 1 行）・7（元の投稿者にだけ）・6 節の SC13／docs/api-design-stage3.md の 3 節「詳細の返事の形」（札の扱い・401）。
// 足した場面：札なし／札あり／札切れ（401→取り直し→やり直し）・形の外れた返事（cookers・myLast・failReasons）・
//   別の人でログインし直したあとの同じ URL・作者以外の返事・失敗の理由のまとめに人の名前・一言が出ない。
// 「ない」を確かめるテストには、同じ場面の「ある」の対を置く。
import { describe, it, expect } from 'vitest'
import { mountAt, settle } from './testing/harness'
import { CK, world, urlOf, seedCookers, countText, byTestId, domHas, switchUser } from './testing/cooksScenes'

const getsOf = (api: ReturnType<typeof world>['api'], id: number) => api.calls.filter((r) => r.method === 'GET' && r.path === `/api/recipes/${id}`)
const lastText = (ctx: Awaited<ReturnType<typeof mountAt>>) => byTestId(ctx, 'cook-last')?.textContent?.replace(/\s/g, '') ?? null

describe('作った人の数（cookers）', () => {
  it('ログインしていなくても出る（「12 人が作りました」）。0 のときも出る。札を付けずに読む', async () => {
    const { api, r1, r2 } = world()
    seedCookers(api, r1, 12)
    const ctx = await mountAt(urlOf(r1), { api })
    expect(countText(ctx)).toBe(CK.count(12).replace(/\s/g, ''))
    expect(getsOf(api, r1.id)[0].headers['authorization'], '札がなければ Authorization を付けない').toBeUndefined()
    await ctx.router.push(urlOf(r2))
    await settle(6)
    expect(countText(ctx)).toBe(CK.count(0).replace(/\s/g, ''))
  })

  it('ログイン中は、札を付けて詳細を読む（作者の failReasons・本人の myLast を受け取るため）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.router.push('/')
    await ctx.router.push(urlOf(r1))
    await settle(6)
    expect(getsOf(api, r1.id).length).toBeGreaterThan(0)
    for (const g of getsOf(api, r1.id)) expect(g.headers['authorization'], 'ログイン中は札つき').toMatch(/^Bearer /)
  })

  it.each([['"12"'], ['-1'], ['1.5'], ['null'], ['"abc"'], ['{}']])('形の外れた cookers（%s）は「なし」として扱い、数の行を出さない。ほかは壊れない', async (raw) => {
    const { api, me, r1 } = world()
    seedCookers(api, r1, 2)
    api.intercept((r) => r.method === 'GET' && r.path === `/api/recipes/${r1.id}`, async (_r, next) => {
      const res = await next()
      const body = (await res.clone().json()) as any
      body.cookers = JSON.parse(raw)
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    expect(byTestId(ctx, 'cook-count')).toBeNull()
    expect(ctx.has('肉じゃが')).toBe(true)
    expect(ctx.find(CK.GOOD), 'ボタンは出る').not.toBeNull()
    expect(ctx.find(CK.FAIL)).not.toBeNull()
  })
})

describe('前回の一言（myLast の reasons を、静かに 1 行）', () => {
  it('前回が失敗で理由が 2 つ：「前回は…」の 1 行に、選んだ理由の名前だけが出る。強調（アラート・バナー）にしない', async () => {
    const { api, me, r1 } = world()
    api.seedCook({ user: me, recipe: r1, result: 'fail', reasons: ['moisture', 'heat'], note: '' })
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    const el = byTestId(ctx, 'cook-last')
    expect(el, '「ある」の側').not.toBeNull()
    const t = lastText(ctx)!
    expect(t).toContain('前回は')
    expect(t).toContain('水分')
    expect(t).toContain('火加減')
    expect(t, '選んでいない理由は出ない').not.toContain('味')
    expect(t).not.toContain('その他')
    for (let n: Element | null = el; n && n !== ctx.container; n = n.parentElement) {
      expect(n.getAttribute('role'), '静かに：role なし').toBeNull()
      expect(n.className, '静かに：バナーにしない').not.toMatch(/banner|alert/)
    }
  })

  it('出さない場面（対）：前回が成功／失敗でも理由なし／記録なし／ログインなし／知らない理由のコードだけ', async () => {
    const { api, me, other, r1, r2 } = world()
    const r3 = api.seedRecipe({ author: me, title: '親子丼' })
    const r4 = api.seedRecipe({ author: me, title: 'カレー' })
    api.seedCook({ user: me, recipe: r2, result: 'good' })
    api.seedCook({ user: me, recipe: r3, result: 'fail', reasons: [] })
    api.seedCook({ user: me, recipe: r4, result: 'fail', reasons: ['salty', 'spicy'] })
    api.seedCook({ user: other, recipe: r1, result: 'fail', reasons: ['taste'] }) // 別の人の記録
    const r5 = api.seedRecipe({ author: other, title: 'シチュー' })
    api.seedCook({ user: me, recipe: r5, result: 'fail', reasons: ['taste'] })
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    expect(byTestId(ctx, 'cook-last'), '別の人の記録・記録なし').toBeNull()
    await ctx.router.push(urlOf(r5)) // 対：同じ作りで、理由のある自分の失敗があるレシピには出る（出ないテストが常に通る形でないことの確かめ）
    await settle(6)
    expect(lastText(ctx), '「ある」の対').toContain('味')
    for (const r of [r2, r3, r4]) {
      await ctx.router.push(urlOf(r))
      await settle(6)
      expect(byTestId(ctx, 'cook-last'), `${r.title}`).toBeNull()
    }
    const anon = await mountAt(urlOf(r1), { api })
    expect(byTestId(anon, 'cook-last')).toBeNull()
  })

  it('知らない理由のコードが混ざっても落ちない。知っている理由だけを出す。reasons が配列でない返事でも落ちない', async () => {
    const { api, me, r1, r2 } = world()
    api.seedCook({ user: me, recipe: r1, result: 'fail', reasons: ['taste', 'salty'] })
    api.seedCook({ user: me, recipe: r2, result: 'fail', reasons: ['heat'] })
    api.intercept((r) => r.method === 'GET' && r.path === `/api/recipes/${r2.id}`, async (_r, next) => {
      const body = (await (await next()).clone().json()) as any
      body.myLast.reasons = 'heat' // 配列でない
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    expect(lastText(ctx)).toContain('味')
    expect(lastText(ctx)).not.toContain('salty')
    await ctx.router.push(urlOf(r2))
    await settle(6)
    expect(byTestId(ctx, 'cook-last')).toBeNull()
    expect(ctx.has('卵焼き')).toBe(true)
  })

  it('札が切れていた（401）：取り直して 1 回やり直し、「前回の一言」が消えずに出る（黙って消えない）', async () => {
    const { api, me, r1, r2 } = world()
    api.seedCook({ user: me, recipe: r1, result: 'fail', reasons: ['taste'] })
    api.seedCook({ user: me, recipe: r2, result: 'fail', reasons: ['heat'] })
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    expect(lastText(ctx)).toContain('味') // 対：切れる前
    api.expireAccessTokens()
    await ctx.router.push(urlOf(r2))
    await settle(8)
    const gets = getsOf(api, r2.id)
    expect(gets.map((g) => g), '401 のあとにやり直した（2 回）').toHaveLength(2)
    expect(lastText(ctx)).toContain('火加減')
    expect(ctx.pathname()).toBe(urlOf(r2))
  })
})

describe('SC13：元の投稿者の詳細に、失敗の理由のまとめ（届いたこと）', () => {
  function seedFails(w: ReturnType<typeof world>) {
    const { api, me, other, r1 } = w
    api.seedCook({ user: me, recipe: r1, result: 'fail', reasons: ['moisture'], note: 'ひみつのメモ' })
    api.seedCook({ user: me, recipe: r1, result: 'fail', reasons: ['moisture'] }) // 同じ人の 2 回目は数えない
    api.seedCook({ user: other, recipe: r1, result: 'fail', reasons: ['moisture', 'heat'] })
  }

  it('作者：理由ごとの人の数が出る（人の数・0 の理由は出さない）。人の名前・メモは出ない', async () => {
    const w = world()
    seedFails(w)
    const ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.owner })
    expect(byTestId(ctx, 'cook-fail-reasons')).not.toBeNull()
    expect(ctx.has('届いたこと')).toBe(true)
    const row = (code: string) => byTestId(ctx, `fail-reason-${code}`)?.textContent?.replace(/\s/g, '') ?? null
    expect(row('moisture')).toContain('水分')
    expect(row('moisture')).toContain('2')
    expect(row('heat')).toContain('火加減')
    expect(row('heat')).toContain('1')
    expect(row('taste'), '0 人の理由は出さない').toBeNull()
    expect(row('other')).toBeNull()
    expect(domHas(ctx, w.me.displayName), '人の名前を出さない').toBe(false)
    expect(domHas(ctx, w.other.displayName)).toBe(false)
    expect(domHas(ctx, 'ひみつのメモ'), 'メモを出さない').toBe(false)
  })

  it('作者以外（記録した本人・別の人・ログインなし）の詳細には、まとめの欄がない。作者のときは出る（対）', async () => {
    const w = world()
    seedFails(w)
    const asMe = await mountAt(urlOf(w.r1), { api: w.api, user: w.me })
    expect(byTestId(asMe, 'cook-fail-reasons')).toBeNull()
    expect(asMe.has('届いたこと')).toBe(false)
    const asOther = await mountAt(urlOf(w.r1), { api: w.api, user: w.other })
    expect(byTestId(asOther, 'cook-fail-reasons')).toBeNull()
    const anon = await mountAt(urlOf(w.r1), { api: w.api })
    expect(byTestId(anon, 'cook-fail-reasons')).toBeNull()
    expect(byTestId(await mountAt(urlOf(w.r1), { api: w.api, user: w.owner }), 'cook-fail-reasons')).not.toBeNull()
  })

  it('作者が開いたままログアウト→別の人がログインして同じ URL：まとめは出ない。作者に戻すと、また出る', async () => {
    const w = world()
    seedFails(w)
    const ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.owner })
    expect(byTestId(ctx, 'cook-fail-reasons')).not.toBeNull()
    await switchUser(ctx, w.other, urlOf(w.r1))
    await settle(6)
    expect(byTestId(ctx, 'cook-fail-reasons')).toBeNull()
    expect(ctx.has('届いたこと')).toBe(false)
    await switchUser(ctx, w.owner, urlOf(w.r1))
    await settle(6)
    expect(byTestId(ctx, 'cook-fail-reasons')).not.toBeNull()
  })

  it('全部 0 のとき：0 人の行を出さない。形の外れた failReasons（配列・負の数・文字）でも落ちず、外れた分は出さない', async () => {
    const w = world()
    const { api, owner, r1 } = w
    const ctx = await mountAt(urlOf(r1), { api, user: owner })
    expect(ctx.container.querySelector('[data-testid^="fail-reason-"]')).toBeNull()
    expect(byTestId(ctx, 'cook-fail-reasons')?.textContent ?? '').not.toMatch(/\b0\s*人/)
    // 対：1 人の失敗があれば、その行は出る（出ない確かめが常に通る形でないことの確かめ）
    api.seedCook({ user: w.other, recipe: r1, result: 'fail', reasons: ['heat'] })
    await ctx.router.push('/')
    await ctx.router.push(urlOf(r1))
    await settle(6)
    expect(byTestId(ctx, 'fail-reason-heat'), '「ある」の対').not.toBeNull()
    for (const raw of ['[]', '"x"', '{"taste":-1,"heat":"3","moisture":1.5,"other":null}', 'null']) {
      api.intercept((r) => r.method === 'GET' && r.path === `/api/recipes/${r1.id}`, async (_r, next) => {
        const body = (await (await next()).clone().json()) as any
        body.failReasons = JSON.parse(raw)
        return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }, { times: 1 })
      await ctx.router.push('/')
      await ctx.router.push(urlOf(r1))
      await settle(6)
      expect(ctx.container.querySelector('[data-testid^="fail-reason-"]'), raw).toBeNull()
      expect(ctx.has('肉じゃが'), raw).toBe(true)
    }
  })
})

describe('SC10：開いたままの古い画面（レシピは別のタブで削除済み）', () => {
  it('😋・😅 の記録・コツのどれを押しても、「このレシピか、前の記録は削除されています」の一言が出る（黙らない）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD) // 先に 1 件記録して、コツ欄を出しておく（対として成功する）
    expect(byTestId(ctx, 'cook-result')).not.toBeNull()
    await ctx.type(CK.TIP_LABEL, 'コツ')
    api.removeBehindTheScenes(r1.id)
    await ctx.press(CK.GOOD)
    expect(ctx.text()).toContain(CK.GONE)
    await ctx.press(CK.FAIL)
    await ctx.press(CK.RECORD)
    expect(ctx.text()).toContain(CK.GONE)
    expect(api.cooks.filter((c) => c.recipeId === r1.id), '消えたレシピに記録は増えない').toHaveLength(1)
  })
})
