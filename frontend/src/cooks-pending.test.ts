// 第 3 段階 3-1・作ってみた（画面）：実装の PR でユーザーが決めた分かれ道 F2〜F6 の場面（docs/screen-design-stage3.md 6 節の SC21〜SC26）。
// - F2：結果が分からない失敗のあと同じ番号札で送り直し、記録されていた中身（結果・理由・メモ）が送った中身とちがえば一言（SC22）
// - F3：番号札と入力を sessionStorage に預け、開き直しても同じ札で送り直せる。成功が確かになったら捨てる・別のレシピの札を混ぜない・
//       別の人がログインしたら捨てる・期限は投稿の預かりと同じ 6 日（SC21・SC23）
// - F4：「12 → 13」の前の数は、詳細を読んだときの cookers（SC24）
// - F5：前回の一言は理由ボタンの名前（「前回は水分・火加減が気になりました」。SC25）
// - F6：😅 のメモを書いて送っている間に離れ、そのあと確かな失敗（400・429）→ 預かりに入れ、戻ったとき開き直す（SC26）
// 名前の一覧は src/testing/cooksScenes.ts の先頭。実装（CookSection.vue・cookStore.ts）のあとに書いたので「落ちるのを見ていない」。
// 実装をわざと壊す変異で落ちることを確かめた（PR の説明文に結果を書く）。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, click, type Ctx } from './testing/harness'
import { isCookPost, isTipPut } from './testing/fakeApi'
import { CK, world, urlOf, seedCookers, panel, panelText, failForm, alertText, isOn, byTestId, switchUser } from './testing/cooksScenes'
import { PENDING_RESTORED, DRAFT_MISMATCH } from './draft'
import { COOK_DIFFERENT, COOK_PENDING_EXPIRED, COOK_REPLAYED } from './cookText'
import { FLASH_OWNERS, MAX_FLASH_OWNERS } from './flash'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

const MEMO = '塩が多かった'
const TIP = '水を少なめに'
const keysOf = (api: ReturnType<typeof world>['api']) => api.cookCalls().map((r) => r.headers['idempotency-key'])
const memoField = (ctx: Ctx) => ctx.field(CK.MEMO_LABEL)
async function fill(ctx: Ctx, codes: string[], memo: string) {
  await ctx.press(CK.FAIL)
  for (const c of codes) await ctx.press(CK.REASONS[c])
  await ctx.type(CK.MEMO_LABEL, memo)
}

describe('F3（SC21）：結果が分からない失敗のあと、開き直しても同じ番号札で送り直せる', () => {
  it('😅：通信切れ → 開き直す → フォームが開いて理由・メモが戻る（一言つき・自動では送らない）。押すと同じ札で 1 件。成功したら預かりは消える', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['moisture'], MEMO)
    api.networkDown(isCookPost)
    await ctx.press(CK.RECORD)
    expect(alertText(ctx)).toContain(CK.UNSURE)
    expect(ctx.sessionStorage.holds(MEMO), '預けた').toBe(true)
    await ctx.reload(urlOf(r1))
    expect(failForm(ctx), 'フォームが開き直る').not.toBeNull()
    expect(memoField(ctx).value).toBe(MEMO)
    expect(isOn(ctx.get(CK.REASONS.moisture))).toBe(true)
    expect(isOn(ctx.get(CK.REASONS.taste)), '選ばなかった理由は外れたまま（対）').toBe(false)
    expect(ctx.has(PENDING_RESTORED)).toBe(true)
    expect(api.cookCalls(), '自動では送らない').toHaveLength(1)
    await ctx.press(CK.RECORD)
    const keys = keysOf(api)
    expect(keys).toHaveLength(2)
    expect(keys[1], '開き直しても同じ札').toBe(keys[0])
    expect(api.cooks).toHaveLength(1)
    expect(panelText(ctx)).toBe(CK.RECORDED)
    expect(ctx.sessionStorage.holds(MEMO), '成功したら預かりを捨てる').toBe(false)
  })

  it('😋：返事だけ消えた → 開き直して押す → 同じ札（最初の記録）。成功が確かになったあとの押下は新しい札＝本当にもう 1 回作ったら 2 件', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    api.lostReply(isCookPost)
    await ctx.press(CK.GOOD)
    expect(api.cooks).toHaveLength(1)
    await ctx.reload(urlOf(r1))
    expect(panel(ctx), '開き直しただけでは成功の画面を出さない').toBeNull()
    await ctx.press(CK.GOOD)
    expect(keysOf(api)[1], '開き直しても同じ札').toBe(keysOf(api)[0])
    expect(api.cooks, '2 件にならない').toHaveLength(1)
    expect(panel(ctx)).not.toBeNull()
    await ctx.press(CK.GOOD) // 本当にもう 1 回作った
    expect(keysOf(api)[2], '成功のあとは新しい札').not.toBe(keysOf(api)[0])
    expect(api.cooks).toHaveLength(2)
    await ctx.reload(urlOf(r1))
    await ctx.press(CK.GOOD) // 開き直しても、捨てた札は戻らない
    expect(new Set(keysOf(api)).size).toBe(3)
    expect(api.cooks).toHaveLength(3)
  })

  it('別のレシピの札を混ぜない：肉じゃがの結果が分からないまま卵焼きで押すと、別の札。肉じゃがへ戻ると、肉じゃがの札で送る', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    api.networkDown(isCookPost)
    await ctx.press(CK.GOOD)
    await ctx.router.push(urlOf(r2))
    await settle(6)
    await ctx.press(CK.GOOD)
    expect(keysOf(api)[1]).not.toBe(keysOf(api)[0])
    await ctx.router.push(urlOf(r1))
    await settle(6)
    await ctx.press(CK.GOOD)
    expect(keysOf(api)[2]).toBe(keysOf(api)[0])
    expect(api.cooks.filter((c) => c.recipeId === r1.id)).toHaveLength(1)
    expect(api.cooks.filter((c) => c.recipeId === r2.id)).toHaveLength(1)
  })

  it('預けているあいだにメモを直して開き直すと、直したメモが戻る（古い中身で戻さない）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    api.networkDown(isCookPost)
    await ctx.press(CK.RECORD)
    await ctx.type(CK.MEMO_LABEL, '塩が多かった。次は半分に')
    await ctx.reload(urlOf(r1))
    expect(memoField(ctx).value).toBe('塩が多かった。次は半分に')
  })

  it('別の人がログインしたら、預かりを捨てて「別のアカウント」の一言。その人が押しても前の人の札を使わない。前の人に戻っても戻らない', async () => {
    const { api, me, other, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    api.networkDown(isCookPost)
    await ctx.press(CK.RECORD)
    await switchUser(ctx, other, urlOf(r1))
    await settle(6)
    expect(ctx.has(DRAFT_MISMATCH)).toBe(true)
    expect(failForm(ctx)).toBeNull()
    expect(ctx.sessionStorage.holds(MEMO)).toBe(false)
    await ctx.press(CK.GOOD)
    expect(keysOf(api)[1]).not.toBe(keysOf(api)[0])
    await switchUser(ctx, me, urlOf(r1))
    await settle(6)
    expect(failForm(ctx), '捨てた預かりは戻らない').toBeNull()
  })

  it('期限切れ（7 日後に開き直した）：預かりの札は使わず新しい札。「保存されたか分かりません」の一言。メモは戻す。対：6 日以内なら同じ札', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-20T00:00:00Z'))
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['heat'], MEMO)
    api.networkDown(isCookPost, { times: 2 })
    await ctx.press(CK.RECORD)
    // 対：r2 は 5 日後に開き直す
    await ctx.router.push(urlOf(r2))
    await settle(6)
    await ctx.press(CK.GOOD)
    vi.setSystemTime(new Date('2026-11-25T00:00:00Z'))
    await ctx.reload(urlOf(r2))
    await ctx.press(CK.GOOD)
    expect(keysOf(api)[2], '5 日後は同じ札').toBe(keysOf(api)[1])
    vi.setSystemTime(new Date('2026-11-27T00:00:01Z'))
    await ctx.reload(urlOf(r1))
    expect(ctx.has(COOK_PENDING_EXPIRED)).toBe(true)
    expect(memoField(ctx).value, '書いたものは戻す').toBe(MEMO)
    expect(isOn(ctx.get(CK.REASONS.heat))).toBe(true)
    await ctx.press(CK.RECORD)
    expect(keysOf(api)[3], '7 日後は新しい札').not.toBe(keysOf(api)[0])
  })

  it('期限切れ（再読み込みせず、別のレシピへ移って 7 日後に戻る＝A→B→A）：メモリに残った札も使わず新しい札（2026-11-30、4-1 の C-F6a）', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-20T00:00:00Z'))
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['heat'], MEMO)
    api.networkDown(isCookPost)
    await ctx.press(CK.RECORD)
    await ctx.router.push(urlOf(r2))
    await settle(6)
    vi.setSystemTime(new Date('2026-11-27T00:00:01Z'))
    await ctx.router.push(urlOf(r1)) // 再読み込みしない：アプリのメモリに、前に送った札が残っている
    await settle(6)
    expect(ctx.has(COOK_PENDING_EXPIRED), '前提：期限切れの一言').toBe(true)
    expect(memoField(ctx).value, '書いたものは戻す').toBe(MEMO)
    await ctx.press(CK.RECORD)
    expect(keysOf(api)[1], 'メモリに残った古い札で送らない').not.toBe(keysOf(api)[0])
  })
})

describe('F2（SC22）：同じ札の送り直しで、記録されていた中身がちがう', () => {
  it('😅：返事だけ消えた → メモを直して送り直す → F2 の一言「…あとから変えた内容…」。対：直さずに送り直せば F2 の一言は出ない（Q1 の一言は出る）', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    api.lostReply(isCookPost)
    await ctx.press(CK.RECORD)
    await ctx.type(CK.MEMO_LABEL, '塩が多かった。直した')
    await ctx.press(CK.REASONS.heat)
    await ctx.press(CK.RECORD)
    expect(keysOf(api)[1]).toBe(keysOf(api)[0])
    expect(api.cooks).toHaveLength(1)
    expect(api.cooks[0].note, '記録されているのは前のメモ').toBe(MEMO)
    expect(ctx.has(COOK_DIFFERENT)).toBe(true)
    expect(panel(ctx)!.getAttribute('data-result')).toBe('fail')

    // 対：同じ中身の送り直し
    await ctx.router.push(urlOf(r2))
    await settle(6)
    await fill(ctx, ['taste'], MEMO)
    api.lostReply(isCookPost)
    await ctx.press(CK.RECORD)
    await ctx.press(CK.RECORD)
    expect(api.cooks.filter((c) => c.recipeId === r2.id)).toHaveLength(1)
    expect(ctx.has(COOK_DIFFERENT), 'F2 の一言は出ない').toBe(false)
    expect(ctx.has(COOK_REPLAYED), 'Q1 の一言は出る（中身が同じでも、今回の分は新しく記録していない）').toBe(true)
  })

  it('😋 が結果の分からないまま、😅 で記録し直した（同じ札）：記録されていたのは 😋 なので一言', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    api.lostReply(isCookPost)
    await ctx.press(CK.GOOD)
    await fill(ctx, [], MEMO)
    await ctx.press(CK.RECORD)
    expect(api.cooks).toHaveLength(1)
    expect(api.cooks[0].result).toBe('good')
    expect(ctx.has(COOK_DIFFERENT)).toBe(true)
  })

  it('離れた画面：「「肉じゃが」は、前の送信がすでに記録されていました…」。「保存しました」とは言わない', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    api.lostReply(isCookPost)
    await ctx.press(CK.RECORD)
    await ctx.type(CK.MEMO_LABEL, '直したメモ')
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.RECORD))
    await settle(4)
    await ctx.router.push(urlOf(r2))
    await settle(6)
    gate.release()
    await settle(6)
    expect(ctx.has(`「肉じゃが」は、${COOK_DIFFERENT}`)).toBe(true)
    expect(ctx.has(CK.leftOk('肉じゃが'))).toBe(false)
  })
})

describe('F6（SC26）：😅 のメモを書いて送っている間に離れ、そのあと確かな失敗', () => {
  it.each([
    [400, { code: 'invalid', detail: '入力内容を確認してください', fields: { note: 'メモに問題があります' } }],
    [429, { code: 'write_rate', detail: 'しばらくしてから、もう一度記録してください' }],
  ])('%s：離れた画面に「保存できませんでした」。戻るとフォームが開き直して、理由・メモが戻る（自動では送らない）', async (status, body) => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['moisture', 'heat'], MEMO)
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.RECORD))
    await settle(4)
    await ctx.router.push(urlOf(r2))
    await settle(6)
    gate.respond(status, body)
    await settle(6)
    expect(ctx.has(CK.leftFail('肉じゃが'))).toBe(true)
    await ctx.router.push(urlOf(r1))
    await settle(6)
    expect(failForm(ctx)).not.toBeNull()
    expect(memoField(ctx).value).toBe(MEMO)
    expect(isOn(ctx.get(CK.REASONS.moisture))).toBe(true)
    expect(isOn(ctx.get(CK.REASONS.heat))).toBe(true)
    expect(api.cookCalls()).toHaveLength(1)
    await ctx.press(CK.RECORD)
    expect(api.cooks).toHaveLength(1)
    expect(api.cooks[0].note).toBe(MEMO)
  })

  it('対：離れたあとに成功したら、戻ってもフォームは開かず、メモはどこにも残らない', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.RECORD))
    await settle(4)
    await ctx.router.push(urlOf(r2))
    await settle(6)
    gate.release()
    await settle(6)
    await ctx.router.push(urlOf(r1))
    await settle(6)
    expect(failForm(ctx)).toBeNull()
    expect(ctx.sessionStorage.holds(MEMO)).toBe(false)
  })

  it('A→B→A で戻ってから失敗が届いた：いま開いている同じレシピの画面が、その場でフォームを開き直す', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['other'], MEMO)
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.RECORD))
    await settle(4)
    await ctx.router.push(urlOf(r2))
    await settle(6)
    await ctx.router.push(urlOf(r1))
    await settle(6)
    expect(failForm(ctx), 'まだ失敗が分からないので開いていない').toBeNull()
    gate.respond(400, { code: 'invalid', detail: '入力内容を確認してください', fields: {} })
    await settle(6)
    expect(failForm(ctx)).not.toBeNull()
    expect(memoField(ctx).value).toBe(MEMO)
  })

  it('コツ：送っている間に離れて結果が分からない → 戻ると成功の画面のコツ欄に文が戻る。押すと同じ記録へ', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    const cookId = api.cooks[0].id
    await ctx.type(CK.TIP_LABEL, TIP)
    const gate = api.hold(isTipPut)
    click(ctx.get(CK.TIP_SEND))
    await settle(4)
    await ctx.router.push(urlOf(r2))
    await settle(6)
    gate.fail()
    await settle(6)
    expect(ctx.has('「肉じゃが」のコツは保存できたか確かめられませんでした')).toBe(true)
    await ctx.router.push(urlOf(r1))
    await settle(6)
    expect(ctx.field(CK.TIP_LABEL).value).toBe(TIP)
    await ctx.press(CK.TIP_SEND)
    expect(api.tipCalls()[api.tipCalls().length - 1].path).toBe(`/api/cooks/${cookId}/tip`)
    expect(api.cooks[0].tip).toBe(TIP)
    expect(ctx.sessionStorage.holds(TIP), '成功したら預かりを捨てる').toBe(false)
  })

  it('コツ：結果が分からないまま開き直す → コツ欄が開き直って文が戻る（F3 のコツ版）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    await ctx.type(CK.TIP_LABEL, TIP)
    api.networkDown(isTipPut)
    await ctx.press(CK.TIP_SEND)
    expect(alertText(ctx)).toContain(CK.TIP_UNSURE)
    await ctx.reload(urlOf(r1))
    expect(ctx.field(CK.TIP_LABEL).value).toBe(TIP)
    expect(api.tipCalls(), '自動では送らない').toHaveLength(1)
  })
})

describe('F4（SC24）：「12 → 13」の前の数は、詳細を読んだときの数', () => {
  it('読んだあとに別の人が 3 人作っていた：返事の数（16）に合わせ、前の数は読んだときの 12', async () => {
    const { api, me, r1 } = world()
    seedCookers(api, r1, 12)
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    seedCookers(api, r1, 3)
    await ctx.press(CK.GOOD)
    expect(panelText(ctx)).toContain('12→16')
    expect(byTestId(ctx, 'cook-count')!.textContent!.replace(/\s/g, '')).toBe(CK.count(16).replace(/\s/g, ''))
  })
})

describe('F5（SC25）：前回の一言は理由ボタンの名前', () => {
  it('「前回は水分・火加減が気になりました」（決まった順・「・」でつなぐ）', async () => {
    const { api, me, r1 } = world()
    api.seedCook({ user: me, recipe: r1, result: 'fail', reasons: ['heat', 'moisture'] })
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    expect(byTestId(ctx, 'cook-last')!.textContent!.trim()).toBe('前回は水分・火加減が気になりました')
  })
})

describe('SC3 の足し：返事の前に別の人がログインし、サーバーが前の人の札を断った（401）', () => {
  it('どのレシピの記録かを一言で伝える。預かりに触らない。前の人の記録はできていない（「保存しました」と言わない）', async () => {
    const { api, me, other, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    const gate = api.hold(isCookPost) // release の時点で処理する＝ログアウトで無効になった me の札は 401
    click(ctx.get(CK.GOOD))
    await settle(4)
    await switchUser(ctx, other, urlOf(r2))
    const before = ctx.sessionStorage.dumpValues()
    gate.release()
    await settle(6)
    expect(ctx.has('「肉じゃが」の記録')).toBe(true)
    expect(ctx.has(CK.leftOk('肉じゃが'))).toBe(false)
    expect(ctx.sessionStorage.dumpValues()).toEqual(before)
    expect(api.cooks).toHaveLength(0)
    expect(ctx.pathname()).toBe(urlOf(r2))
  })
})

describe('C6：知らせの出し手の数', () => {
  it(`出し手は ${MAX_FLASH_OWNERS} 個まで（超えたら、文言で数える作りを、出来事の ID で持つ作りに変える）`, () => {
    expect(FLASH_OWNERS.length).toBeLessThanOrEqual(MAX_FLASH_OWNERS)
    expect(new Set(FLASH_OWNERS).size, '重なりがない').toBe(FLASH_OWNERS.length)
  })
})
