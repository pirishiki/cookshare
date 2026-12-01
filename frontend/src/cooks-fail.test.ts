// 第 3 段階 3-1・作ってみた（画面）：😅 ちょっと失敗 の記録。SC4・SC5・SC14 と、足した場面。
// 実装が守る名前の一覧は src/testing/cooksScenes.ts の先頭。
// 仕様：docs/screen-design-stage3.md の 3 節（😅 を押す・失敗の記録のあと）・6 節の SC4・SC5・SC14／docs/api-design-stage3.md の 3 節（reasons・note の規則）。
// 足した場面：2 回押し・理由なし／メモなし・メモの長さ（500 字ちょうど〔絵文字〕・501 字・使えない字・空白だけ）・結果が分からない失敗（6 通り）・
//   ログイン切れ（同じ人は戻る・別の人は捨てる）・消えたレシピ（SC10）・次の記録に前のメモが残らない・本人以外にメモが見えない（別の人・作者）。
// チェックリスト C1（入力は消さない・預かり）・B2/C2（番号札・結果が分からない失敗）・B3（画面とサーバーの規則）。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, click, isDisabled, messageBelow, type Ctx } from './testing/harness'
import { isCookPost, MSG } from './testing/fakeApi'
import { CK, world, urlOf, panel, panelText, failForm, alertText, domHas, isOn, byTestId, switchUser, UNCERTAIN_KINDS } from './testing/cooksScenes'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

const MEMO = '塩が多かった'
const reason = (ctx: Ctx, code: string) => ctx.get(CK.REASONS[code])
const keysOf = (api: ReturnType<typeof world>['api']) => api.cookCalls().map((r) => r.headers['idempotency-key'])
/** 「😅」を押して、理由とメモを入れる（まだ送らない） */
async function fill(ctx: Ctx, codes: string[], memo?: string) {
  await ctx.press(CK.FAIL)
  for (const c of codes) await ctx.press(CK.REASONS[c])
  if (memo !== undefined) await ctx.type(CK.MEMO_LABEL, memo)
}
const memoField = (ctx: Ctx) => ctx.field(CK.MEMO_LABEL)

describe('SC4：😅 → 理由を 2 つ → メモ → 記録する', () => {
  it('😅 を押しただけでは送らず、フォームが開く（理由 4 つ・メモ・「自分だけに見えます」・「記録する」）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    expect(failForm(ctx), '押す前はない').toBeNull()
    await ctx.press(CK.FAIL)
    expect(api.cookCalls(), '押した瞬間には保存しない').toHaveLength(0)
    expect(failForm(ctx)).not.toBeNull()
    for (const code of ['taste', 'moisture', 'heat', 'other']) expect(isOn(reason(ctx, code)), `${code} は最初は外れている`).toBe(false)
    expect(memoField(ctx).value).toBe('')
    expect(ctx.has(CK.MEMO_PRIVATE)).toBe(true)
    expect(ctx.find(CK.RECORD)).not.toBeNull()
  })

  it('理由ボタンは押すと aria-pressed が切りかわり、もう一度押すと外れる（色だけに頼らない）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.FAIL)
    await ctx.press(CK.REASONS.taste)
    await ctx.press(CK.REASONS.heat)
    expect(isOn(reason(ctx, 'taste'))).toBe(true)
    expect(isOn(reason(ctx, 'heat'))).toBe(true)
    expect(isOn(reason(ctx, 'moisture'))).toBe(false)
    await ctx.press(CK.REASONS.taste)
    expect(isOn(reason(ctx, 'taste'))).toBe(false)
    expect(isOn(reason(ctx, 'heat'))).toBe(true)
  })

  it('記録する：POST { result:fail, reasons:[選んだ 2 つ], note }。「記録しました」だけを言い、リベンジの誘導は出ない。フォームは閉じ、メモは預かりにも残らない', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste', 'heat'], MEMO)
    await ctx.press(CK.RECORD)
    expect(api.cookCalls()).toHaveLength(1)
    const body = api.cookCalls()[0].body
    expect(body.result).toBe('fail')
    expect(new Set(body.reasons)).toEqual(new Set(['taste', 'heat']))
    expect(body.reasons).toHaveLength(2)
    expect(body.note).toBe(MEMO)
    expect(api.cookCalls()[0].headers['idempotency-key']).toBe(ctx.randomIds[0])
    expect(panel(ctx)!.getAttribute('data-result')).toBe('fail')
    expect(panelText(ctx), '「記録しました」とだけ言う').toBe(CK.RECORDED)
    expect(ctx.has('リベンジ')).toBe(false)
    expect(ctx.find(CK.NEXT), '失敗のあとに「次は変えてみる」を出さない').toBeNull()
    expect(ctx.container.querySelector('a[href*="revenge"]')).toBeNull()
    expect(failForm(ctx), 'フォームは閉じる').toBeNull()
    expect(ctx.sessionStorage.holds(MEMO), '本人だけのメモを預かりに残さない').toBe(false)
    expect(ctx.localStorage.holds(MEMO)).toBe(false)
    expect(api.cooks[0]).toMatchObject({ userId: me.id, result: 'fail', note: MEMO })
  })

  it('理由もメモも選ばなくても記録できる（理由なし・メモなし）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.FAIL)
    await ctx.press(CK.RECORD)
    const body = api.cookCalls()[0].body
    expect(body.result).toBe('fail')
    expect(body.reasons ?? []).toEqual([])
    expect((body.note ?? '').replace(/[\s​]/g, '')).toBe('')
    expect(panelText(ctx)).toBe(CK.RECORDED)
  })

  it('次の記録のとき、前のメモ・理由が残っていない（フォームは空から）。番号札は新しい', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['moisture'], MEMO)
    await ctx.press(CK.RECORD)
    await ctx.press(CK.FAIL)
    expect(memoField(ctx).value).toBe('')
    expect(isOn(reason(ctx, 'moisture'))).toBe(false)
    await ctx.press(CK.RECORD)
    const keys = keysOf(api)
    expect(keys).toHaveLength(2)
    expect(keys[1]).not.toBe(keys[0])
    expect(api.cooks).toHaveLength(2)
  })

  it('「記録する」の 2 回押し：送っている間は aria-disabled・POST は 1 回・記録は 1 件。返事のあとは対として、また記録できる', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    const gate = api.hold(isCookPost)
    const btn = ctx.get(CK.RECORD)
    click(btn)
    click(btn)
    await settle(4)
    expect(isDisabled(ctx.get(CK.RECORD))).toBe(true)
    expect(api.cookCalls()).toHaveLength(1)
    gate.release()
    await settle(6)
    expect(api.cooks).toHaveLength(1)
    expect(ctx.container.querySelectorAll('[data-testid="cook-result"]')).toHaveLength(1)
    await ctx.press(CK.FAIL)
    expect(isDisabled(ctx.get(CK.RECORD))).toBe(false)
  })
})

describe('SC5：400・429', () => {
  it('400（fields.note・fields.reasons）：理由は欄の下に出し、入力（理由・メモ）は残す。記録されない。直して送り直せる', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    api.replyError(isCookPost, 400, 'invalid', MSG.invalid, { note: 'メモに問題があります', reasons: '理由に問題があります' })
    await ctx.press(CK.RECORD)
    expect(messageBelow(ctx.container, memoField(ctx), 'メモに問題があります'), 'メモの欄の下').toBe(true)
    expect(ctx.has('理由に問題があります')).toBe(true)
    expect(memoField(ctx).value).toBe(MEMO)
    expect(isOn(reason(ctx, 'taste'))).toBe(true)
    expect(api.cooks).toHaveLength(0)
    expect(failForm(ctx)).not.toBeNull()
    await ctx.press(CK.RECORD) // 対：直して（偽のサーバーの 400 は 1 回きり）送れば記録される
    expect(api.cooks).toHaveLength(1)
  })

  it('400 で、対応する欄がない理由（idempotencyKey）も捨てず帯に出す。「記録できませんでした。入力は残してあります。」', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, [], MEMO)
    api.replyError(isCookPost, 400, 'invalid', MSG.invalid, { idempotencyKey: '番号札が長すぎます' })
    await ctx.press(CK.RECORD)
    expect(alertText(ctx)).toContain('番号札が長すぎます')
    expect(alertText(ctx)).toContain(CK.CERTAIN)
    expect(alertText(ctx)).toContain(CK.KEPT)
    expect(alertText(ctx)).not.toContain(CK.UNSURE)
    expect(memoField(ctx).value).toBe(MEMO)
  })

  it.each([
    ['write_rate', '短い間に、たくさん記録されました。1 時間に「作ってみた」を記録できるのは 30 件までです。しばらくしてから、もう一度記録してください'],
    ['storage_full', 'いまは新しく書き込めません。しばらくしてから、もう一度お試しください'],
  ])('429（%s）：detail を帯に出し、メモ・理由を消さない。「分かりません」と言わない。ボタンはまた押せる', async (code, detail) => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['heat'], MEMO)
    api.replyError(isCookPost, 429, code, detail)
    await ctx.press(CK.RECORD)
    expect(alertText(ctx)).toContain(detail.replace(/\s/g, ''))
    expect(alertText(ctx)).not.toContain(CK.UNSURE)
    expect(memoField(ctx).value).toBe(MEMO)
    expect(isOn(reason(ctx, 'heat'))).toBe(true)
    expect(isDisabled(ctx.get(CK.RECORD))).toBe(false)
  })

  it('SC10：レシピが消えていた（404）→「このレシピか、前の記録は削除されています」。メモ・理由は消さない。フォームは開いたまま', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['other'], MEMO)
    api.removeBehindTheScenes(r1.id)
    await ctx.press(CK.RECORD)
    expect(alertText(ctx)).toContain(CK.GONE)
    expect(memoField(ctx).value).toBe(MEMO)
    expect(isOn(reason(ctx, 'other'))).toBe(true)
    await ctx.press(CK.RECORD)
    expect(api.cookCalls(), '押したら送る（何も起きない形にしない）').toHaveLength(2)
    expect(alertText(ctx)).toContain(CK.GONE)
  })
})

// R7（3-5 のレビュー 2 回目）：409（fields.idempotencyKey＝番号札が別の記録で使われた）は、確かな失敗だが、札は使えない。
// 同じ札のままだと、何度押しても 409 になる。札を捨て（cookPlan の「札はもう使えない」＝gone の計画）、次の押下は新しい札・入力は残す
describe('R7：409（番号札の重なり）のあと、札を捨てる', () => {
  const KEY_TAKEN = { idempotencyKey: '番号札が別の記録で使われています' }
  it('😅：409 のあと、「記録できませんでした。入力は残してあります。」・入力は残り、次の「記録する」は新しい札で送る', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    api.replyError(isCookPost, 409, 'conflict', MSG.conflict, KEY_TAKEN)
    await ctx.press(CK.RECORD)
    expect(alertText(ctx)).toContain(CK.CERTAIN)
    expect(alertText(ctx)).toContain(CK.KEPT)
    expect(alertText(ctx)).toContain('番号札が別の記録で使われています')
    expect(alertText(ctx)).not.toContain(CK.UNSURE)
    expect(memoField(ctx).value).toBe(MEMO)
    expect(isOn(reason(ctx, 'taste'))).toBe(true)
    expect(api.cooks).toHaveLength(0)
    await ctx.press(CK.RECORD) // 対：偽のサーバーの 409 は 1 回きり。新しい札なら通って記録される
    const keys = keysOf(api)
    expect(keys).toHaveLength(2)
    expect(keys[1], '409 のあとの次の押下は、新しい札').not.toBe(keys[0])
    expect(api.cooks).toHaveLength(1)
    expect(api.cooks[0]).toMatchObject({ result: 'fail', note: MEMO })
  })

  it('対：確かな失敗でも 409 でない（400）なら、次の押下は同じ札（札を捨てるのは番号札の重なりだけ）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    api.replyError(isCookPost, 400, 'invalid', MSG.invalid, { note: 'メモに問題があります' })
    await ctx.press(CK.RECORD)
    await ctx.press(CK.RECORD)
    const keys = keysOf(api)
    expect(keys).toHaveLength(2)
    expect(keys[1]).toBe(keys[0])
  })

  it('対：fields.idempotencyKey のない別の 409 は、番号札の重なりではない確かな失敗。札を残す（次の押下は同じ札）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    api.replyError(isCookPost, 409, 'conflict', MSG.conflict) // fields なし
    await ctx.press(CK.RECORD)
    expect(alertText(ctx)).toContain(CK.CERTAIN)
    expect(memoField(ctx).value).toBe(MEMO)
    await ctx.press(CK.RECORD)
    const keys = keysOf(api)
    expect(keys).toHaveLength(2)
    expect(keys[1], 'fields.idempotencyKey のない 409 では、札を捨てない').toBe(keys[0])
  })

  it('送っている間に別のレシピへ離れて 409：離れた先に「保存できませんでした」の一言。戻ると入力が戻り、次の「記録する」は新しい札', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.RECORD))
    await settle(4)
    await ctx.router.push(urlOf(r2))
    await settle(6)
    gate.respond(409, { code: 'conflict', detail: MSG.conflict, fields: KEY_TAKEN })
    await settle(6)
    expect(ctx.has(CK.leftFail('肉じゃが'))).toBe(true)
    expect(ctx.has('確かめられませんでした')).toBe(false)
    expect(api.cooks).toHaveLength(0)
    await ctx.router.push(urlOf(r1))
    await settle(8)
    expect(memoField(ctx).value, '書いたものは新しい札の書きかけとして戻る').toBe(MEMO)
    await ctx.press(CK.RECORD)
    const keys = keysOf(api)
    expect(keys).toHaveLength(2)
    expect(keys[1], '409 のあとの次の押下は、新しい札').not.toBe(keys[0])
    expect(api.cooks).toHaveLength(1)
  })

  it('😋：結果が分からない失敗のあと（札は残る）に 409 が返ったら、札を捨てる。次の押下は新しい札', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    api.networkDown(isCookPost)
    await ctx.press(CK.GOOD)
    expect(alertText(ctx)).toContain(CK.UNSURE)
    api.replyError(isCookPost, 409, 'conflict', MSG.conflict, KEY_TAKEN)
    await ctx.press(CK.GOOD) // 同じ札で送り直し → 409
    expect(alertText(ctx)).toContain(CK.CERTAIN)
    await ctx.press(CK.GOOD)
    const keys = keysOf(api)
    expect(keys).toHaveLength(3)
    expect(keys[1], '結果が分からない失敗のあとは、同じ札').toBe(keys[0])
    expect(keys[2], '409 のあとは、新しい札').not.toBe(keys[1])
    expect(api.cooks).toHaveLength(1)
  })
})

describe('メモの規則：画面とサーバーで同じ（B3）', () => {
  it('500 字ちょうど（絵文字 500 個＝UTF-16 で 1000 だが 500 字）は通る。501 字は欄の下に理由を出して送らない／断られ、メモは消えない', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, [], '🍙'.repeat(500))
    await ctx.press(CK.RECORD)
    expect(api.cooks, '500 字は通る').toHaveLength(1)
    expect(api.cooks[0].note).toBe('🍙'.repeat(500))

    await ctx.press(CK.FAIL)
    await ctx.type(CK.MEMO_LABEL, '🍙'.repeat(501))
    await ctx.press(CK.RECORD)
    expect(api.cooks, '501 字は記録されない').toHaveLength(1)
    expect(messageBelow(ctx.container, memoField(ctx), MSG.cookNoteLong)).toBe(true)
    expect(memoField(ctx).value).toBe('🍙'.repeat(501))
  })

  it('使えない字（U+0000）：欄の下に理由。記録されず、メモは消えない', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, [], 'a\u0000b')
    await ctx.press(CK.RECORD)
    expect(api.cooks).toHaveLength(0)
    expect(messageBelow(ctx.container, memoField(ctx), MSG.badChars)).toBe(true)
    expect(memoField(ctx).value).toBe('a\u0000b')
  })

  it('空白・見えない字だけのメモは「空」：400 にせず、記録できる（メモなしとして）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], '  ​  ')
    await ctx.press(CK.RECORD)
    expect(api.cooks).toHaveLength(1)
    expect(api.cooks[0].note).toBe('')
    expect(panelText(ctx)).toBe(CK.RECORDED)
  })
})

describe('SC2 の失敗の記録版：結果が分からない失敗は「分かりません」。入力を残し、同じ番号札・同じ本文で送り直す', () => {
  it.each(UNCERTAIN_KINDS)('$name', async ({ saved, arm }) => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['moisture', 'heat'], MEMO)
    arm(api, isCookPost)
    await ctx.press(CK.RECORD)
    const band = alertText(ctx)
    expect(band).toContain(CK.UNSURE)
    expect(band).toContain(CK.KEPT)
    expect(band).not.toContain(CK.CERTAIN)
    expect(panel(ctx)).toBeNull()
    expect(memoField(ctx).value).toBe(MEMO)
    expect(isOn(reason(ctx, 'moisture'))).toBe(true)
    expect(isOn(reason(ctx, 'heat'))).toBe(true)
    expect(api.cooks).toHaveLength(saved ? 1 : 0)
    expect(isDisabled(ctx.get(CK.RECORD))).toBe(false)
    await ctx.press(CK.RECORD)
    const keys = keysOf(api)
    expect(keys[1], '同じ番号札').toBe(keys[0])
    expect(api.cookCalls()[1].body).toEqual(api.cookCalls()[0].body)
    expect(api.cooks, '2 件にならない').toHaveLength(1)
    expect(panelText(ctx)).toBe(CK.RECORDED)
  })
})

describe('預かり：ログインが切れても入力を消さない（C1・C5）', () => {
  it('同じ人がログインし直して詳細へ戻ると、フォームが開いて理由・メモが戻る。自動では送らない。押せば記録される', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste', 'other'], MEMO)
    api.revokeAllSessions()
    await ctx.press(CK.RECORD)
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.query().redirect).toBe(urlOf(r1))
    const sent = api.cookCalls().length
    await ctx.logIn(me)
    await settle(6)
    expect(ctx.pathname()).toBe(urlOf(r1))
    expect(failForm(ctx), 'フォームが開き直る').not.toBeNull()
    expect(memoField(ctx).value).toBe(MEMO)
    expect(isOn(reason(ctx, 'taste'))).toBe(true)
    expect(isOn(reason(ctx, 'other'))).toBe(true)
    expect(isOn(reason(ctx, 'heat')), '選ばなかった理由は外れたまま（対）').toBe(false)
    expect(api.cookCalls().length, '自動では送らない').toBe(sent)
    expect(api.cooks).toHaveLength(0)
    await ctx.press(CK.RECORD)
    expect(api.cooks).toHaveLength(1)
    expect(api.cooks[0].note).toBe(MEMO)
  })

  it('別の人がログインしたら戻さず捨て、「別のアカウントのもの」の一言。メモはどこにも残らない', async () => {
    const { api, me, other, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    api.revokeAllSessions()
    await ctx.press(CK.RECORD)
    expect(ctx.pathname()).toBe('/login')
    await ctx.logIn(other)
    await settle(6)
    expect(ctx.has(CK.MISMATCH)).toBe(true)
    expect(failForm(ctx), '別の人にフォームを開かない').toBeNull()
    expect(domHas(ctx, MEMO)).toBe(false)
    expect(ctx.sessionStorage.holds(MEMO)).toBe(false)
    expect(ctx.localStorage.holds(MEMO)).toBe(false)
    expect(api.cooks).toHaveLength(0)
  })
})

describe('SC14：メモは本人の画面にだけ出る', () => {
  async function recordAsMe() {
    const w = world()
    const ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me })
    await fill(ctx, ['moisture'], MEMO)
    await ctx.press(CK.RECORD)
    return { ...w, ctx }
  }

  it('本人が詳細を開くと、メモが折りたたみ（閉じたまま）で出る。別の人でログインし直して同じ URL を開くと、メモは DOM のどこにもない。本人に戻すと、また出る（対）', async () => {
    const { ctx, me, other, r1 } = await recordAsMe()
    await ctx.reload(urlOf(r1))
    const note = byTestId(ctx, 'cook-note')
    expect(note, '本人の画面にはメモがある').not.toBeNull()
    expect(note!.tagName).toBe('DETAILS')
    expect((note as HTMLDetailsElement).open, '閉じたまま').toBe(false)
    expect(note!.textContent).toContain(MEMO)
    expect(ctx.has(MEMO), '閉じている間は見えない').toBe(false)

    await switchUser(ctx, other, urlOf(r1))
    await settle(6)
    expect(domHas(ctx, MEMO), '別の人の画面にメモがない').toBe(false)
    expect(byTestId(ctx, 'cook-note')).toBeNull()
    expect(byTestId(ctx, 'cook-last'), '別の人に「前回の一言」も出ない').toBeNull()
    expect(ctx.sessionStorage.holds(MEMO)).toBe(false)

    await switchUser(ctx, me, urlOf(r1))
    await settle(6)
    expect(byTestId(ctx, 'cook-note')?.textContent).toContain(MEMO)
  })

  it('作者（元の投稿者）にも、ほかの人のメモは見えない（作者の画面に失敗の理由の数は出ても、メモの文字はない）', async () => {
    const { api, owner, r1 } = await recordAsMe()
    const ctx = await mountAt(urlOf(r1), { api, user: owner })
    expect(byTestId(ctx, 'cook-fail-reasons'), '理由のまとめは出る（対）').not.toBeNull()
    expect(domHas(ctx, MEMO)).toBe(false)
    expect(byTestId(ctx, 'cook-note')).toBeNull()
  })
})
