// 第 3 段階 3-1・作ってみた（画面）：コツ（成功の画面の「うまくいったコツ」）。SC7 と足した場面。
// 実装が守る名前の一覧は src/testing/cooksScenes.ts の先頭。
// 仕様：docs/screen-design-stage3.md の 3 節（成功の画面・入力は消さない）・6 節の SC7／docs/api-design-stage3.md の 4 節（PUT /api/cooks/{id}/tip）・3 節（tip の 200 字）。
// **コツを「記録と一緒に付ける」入り口（😋 を押す前にコツを書く欄）は、3-1 の画面には置かない**（2026-11-20。screen-design-stage3.md の 3 節「作ってみたの動き」）ので、
//   このファイルでは「あとから PUT」だけを確かめる。POST に tip を付ける API の動きは偽のサーバーのテスト（fakeApi-cooks.test.ts）が確かめている。
// 足した場面：2 回押し・空・長さ（200 字ちょうど〔絵文字〕・201 字・使えない字）・結果が分からない失敗（6 通り）・確かな失敗・429・404・
//   ログイン切れ（同じ人は戻る・別の人は捨てる）・別のレシピの成功の画面に前のコツが残らない・2 回記録したときの送り先・失敗の記録にはコツ欄がない。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, click, isDisabled, messageBelow, fieldByLabel, type Ctx } from './testing/harness'
import { isTipPut, MSG } from './testing/fakeApi'
import { CK, world, urlOf, panel, panelText, alertText, domHas, UNCERTAIN_KINDS } from './testing/cooksScenes'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

const TIP = '水を少なめに'
const tipField = (ctx: Ctx) => ctx.field(CK.TIP_LABEL)
const lastCookId = (api: ReturnType<typeof world>['api']) => api.cooks[api.cooks.length - 1].id
/** 開いて、😋 を押して、成功の画面まで */
async function recorded() {
  const w = world()
  const ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me })
  await ctx.press(CK.GOOD)
  return { ...w, ctx }
}
const send = async (ctx: Ctx, text: string) => {
  await ctx.type(CK.TIP_LABEL, text)
  await ctx.press(CK.TIP_SEND)
}

describe('SC7：記録のあとにコツを足す（PUT /api/cooks/{id}/tip）', () => {
  it('「公開されます」と書いてある。送ると、その記録へ PUT { body }。「コツを公開しました」と言い、入力欄の文字は残す', async () => {
    const { api, ctx } = await recorded()
    expect(panelText(ctx)).toContain(CK.TIP_PUBLIC)
    expect(api.tipCalls(), '送る前は何も送らない').toHaveLength(0)
    await send(ctx, TIP)
    expect(api.tipCalls()).toHaveLength(1)
    const put = api.tipCalls()[0]
    expect(put.path).toBe(`/api/cooks/${lastCookId(api)}/tip`)
    expect(put.body).toEqual({ body: TIP })
    expect(ctx.has(CK.TIP_OK)).toBe(true)
    expect(tipField(ctx).value).toBe(TIP)
    expect(api.cooks[0].tip).toBe(TIP)
    expect(alertText(ctx), '赤の帯は出ない').toBe('')
  })

  it('もう一度直して送ると置きかえ（同じ記録へ 2 回目の PUT）', async () => {
    const { api, ctx } = await recorded()
    await send(ctx, TIP)
    await send(ctx, '水をもっと少なめに')
    expect(api.tipCalls()).toHaveLength(2)
    expect(api.tipCalls()[1].path).toBe(api.tipCalls()[0].path)
    expect(api.cooks[0].tip).toBe('水をもっと少なめに')
  })

  it('送っている間は aria-disabled。2 回押しても PUT は 1 回。返事のあとはまた押せる（対）', async () => {
    const { api, ctx } = await recorded()
    await ctx.type(CK.TIP_LABEL, TIP)
    const gate = api.hold(isTipPut)
    const btn = ctx.get(CK.TIP_SEND)
    click(btn)
    click(btn)
    await settle(4)
    expect(isDisabled(ctx.get(CK.TIP_SEND))).toBe(true)
    expect(api.tipCalls()).toHaveLength(1)
    gate.release()
    await settle(6)
    expect(isDisabled(ctx.get(CK.TIP_SEND))).toBe(false)
    expect(api.tipCalls()).toHaveLength(1)
  })

  it('2 回記録したあとは、いまの（2 件目の）記録へ送る。1 件目の番号を使わない', async () => {
    const { api, ctx } = await recorded()
    await ctx.press(CK.GOOD)
    expect(api.cooks).toHaveLength(2)
    await send(ctx, TIP)
    expect(api.tipCalls()[0].path).toBe(`/api/cooks/${api.cooks[1].id}/tip`)
    expect(api.cooks[0].tip).toBe('')
    expect(api.cooks[1].tip).toBe(TIP)
  })

  it('別のレシピで 😋 を押したとき、前のレシピに書きかけたコツは、新しい成功の画面に残らない', async () => {
    const { api, ctx, r2 } = await recorded()
    await ctx.type(CK.TIP_LABEL, '前のレシピのコツ（まだ送っていない）')
    await ctx.router.push(urlOf(r2))
    await settle(6)
    await ctx.press(CK.GOOD)
    expect(tipField(ctx).value).toBe('')
    expect(api.tipCalls()).toHaveLength(0)
  })

  it('失敗の記録のあとは、コツ欄を出さない（対：成功のあとは出る）', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.FAIL)
    await ctx.press(CK.RECORD)
    expect(panel(ctx)).not.toBeNull()
    expect(fieldByLabel(ctx.container, CK.TIP_LABEL)).toBeNull()
    expect(ctx.find(CK.TIP_SEND)).toBeNull()
    await ctx.router.push(urlOf(r2))
    await settle(6) // 移った先の詳細を読み終えるまで待つ（実装の PR で足した。待たないと「読み込んでいます…」の間にボタンを探して落ちる）
    await ctx.press(CK.GOOD)
    expect(fieldByLabel(ctx.container, CK.TIP_LABEL)).not.toBeNull()
  })
})

describe('コツの入力の規則：画面とサーバーで同じ（B3）', () => {
  it('空・空白だけ・見えない字だけ：送らず、欄の下に「コツを入れてください」。入れれば送れる（対）', async () => {
    const { api, ctx } = await recorded()
    for (const t of ['', '   ', ' ​ ­ ']) {
      await send(ctx, t)
      expect(api.tipCalls(), JSON.stringify(t)).toHaveLength(0)
      expect(messageBelow(ctx.container, tipField(ctx), CK.TIP_EMPTY), JSON.stringify(t)).toBe(true)
    }
    await send(ctx, TIP)
    expect(api.tipCalls()).toHaveLength(1)
  })

  it('200 字ちょうど（絵文字 200 個）は通る。201 字は欄の下に理由・送らない（または断られる）・入力は消えない。使えない字も同じ', async () => {
    const { api, ctx } = await recorded()
    await send(ctx, '🍙'.repeat(200))
    expect(api.cooks[0].tip).toBe('🍙'.repeat(200))
    await send(ctx, '🍙'.repeat(201))
    expect(api.cooks[0].tip, '201 字では置きかわらない').toBe('🍙'.repeat(200))
    expect(messageBelow(ctx.container, tipField(ctx), MSG.cookTipLong)).toBe(true)
    expect(tipField(ctx).value).toBe('🍙'.repeat(201))
    await send(ctx, 'a\u0000b')
    expect(messageBelow(ctx.container, tipField(ctx), MSG.badChars)).toBe(true)
    expect(tipField(ctx).value).toBe('a\u0000b')
  })

  it('サーバーの 400（fields.body）も、コツの欄の下に出す。入力は消えない', async () => {
    const { api, ctx } = await recorded()
    api.replyError(isTipPut, 400, 'invalid', MSG.invalid, { body: 'コツに問題があります' })
    await send(ctx, TIP)
    expect(messageBelow(ctx.container, tipField(ctx), 'コツに問題があります')).toBe(true)
    expect(tipField(ctx).value).toBe(TIP)
    expect(alertText(ctx)).toContain(CK.TIP_FAIL)
  })
})

describe('失敗したとき：コツの文は残す（SC7）', () => {
  it.each(UNCERTAIN_KINDS)('結果が分からない失敗：$name →「保存できたか分かりません」。同じ本文を同じ記録へ送り直せる', async ({ saved, arm }) => {
    const { api, ctx } = await recorded()
    arm(api, isTipPut)
    await send(ctx, TIP)
    const band = alertText(ctx)
    expect(band).toContain(CK.TIP_UNSURE)
    expect(band).toContain(CK.KEPT)
    expect(band).not.toContain(CK.TIP_FAIL)
    expect(tipField(ctx).value).toBe(TIP)
    expect(isDisabled(ctx.get(CK.TIP_SEND))).toBe(false)
    expect(api.cooks[0].tip, '返事だけ消えたときはサーバーには入っている').toBe(saved ? TIP : '')
    await ctx.press(CK.TIP_SEND)
    expect(api.tipCalls()).toHaveLength(2)
    expect(api.tipCalls()[1].path).toBe(api.tipCalls()[0].path)
    expect(api.tipCalls()[1].body).toEqual({ body: TIP })
    expect(api.cooks[0].tip).toBe(TIP)
    expect(ctx.has(CK.TIP_OK)).toBe(true)
    expect(alertText(ctx)).not.toContain(CK.TIP_UNSURE)
  })

  it('確かな失敗（code のある 400）：「保存できませんでした。入力は残してあります。」。「分かりません」と言わない', async () => {
    const { api, ctx } = await recorded()
    api.replyError(isTipPut, 400, 'invalid', MSG.invalid)
    await send(ctx, TIP)
    expect(alertText(ctx)).toContain(CK.TIP_FAIL)
    expect(alertText(ctx)).toContain(CK.KEPT)
    expect(alertText(ctx)).not.toContain(CK.TIP_UNSURE)
    expect(tipField(ctx).value).toBe(TIP)
  })

  it('上限（429）：detail を帯に出す。コツの文は消えない', async () => {
    const { api, ctx } = await recorded()
    const detail = '短い間に、たくさんのコツが書かれました。1 時間に書けるコツは 20 件までです。しばらくしてから、もう一度書いてください'
    api.replyError(isTipPut, 429, 'write_rate', detail)
    await send(ctx, TIP)
    expect(alertText(ctx)).toContain(detail.replace(/\s/g, ''))
    expect(alertText(ctx)).not.toContain(CK.TIP_UNSURE)
    expect(tipField(ctx).value).toBe(TIP)
  })

  it('404（レシピか記録が消えていた）：「削除」を含む一言を出し、コツの文は消さない。押せば、また送って同じ一言（何も起きない形にしない）', async () => {
    const { api, ctx } = await recorded()
    api.replyError(isTipPut, 404, 'not_found', MSG.notFound, undefined, { times: 2 })
    await send(ctx, TIP)
    expect(alertText(ctx)).toContain('削除')
    expect(alertText(ctx)).not.toContain(CK.TIP_UNSURE)
    expect(tipField(ctx).value).toBe(TIP)
    await ctx.press(CK.TIP_SEND)
    expect(api.tipCalls()).toHaveLength(2)
    expect(alertText(ctx)).toContain('削除')
  })
})

describe('預かり：ログインが切れても、コツを消さない（C1・C5）', () => {
  it('同じ人がログインし直して詳細へ戻ると、コツ欄が開き直って文が戻る。自動では送らない。押せば、同じ記録へ送られる', async () => {
    const { api, me, r1, ctx } = await recorded()
    const cookId = lastCookId(api)
    await ctx.type(CK.TIP_LABEL, TIP)
    api.revokeAllSessions()
    await ctx.press(CK.TIP_SEND)
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.query().redirect).toBe(urlOf(r1))
    const sent = api.tipCalls().length
    await ctx.logIn(me)
    await settle(6)
    expect(ctx.pathname()).toBe(urlOf(r1))
    expect(tipField(ctx).value, '文が戻る').toBe(TIP)
    expect(api.tipCalls().length, '自動では送らない').toBe(sent)
    expect(api.cooks[0].tip).toBe('')
    await ctx.press(CK.TIP_SEND)
    expect(api.tipCalls()[api.tipCalls().length - 1].path).toBe(`/api/cooks/${cookId}/tip`)
    expect(api.cooks[0].tip).toBe(TIP)
  })

  it('別の人がログインしたら戻さず捨て、「別のアカウントのもの」の一言。コツの文はどこにも残らない', async () => {
    const { api, other, ctx } = await recorded()
    await ctx.type(CK.TIP_LABEL, TIP)
    api.revokeAllSessions()
    await ctx.press(CK.TIP_SEND)
    expect(ctx.pathname()).toBe('/login')
    await ctx.logIn(other)
    await settle(6)
    expect(ctx.has(CK.MISMATCH)).toBe(true)
    expect(domHas(ctx, TIP)).toBe(false)
    expect(fieldByLabel(ctx.container, CK.TIP_LABEL), '別の人にコツ欄を開かない').toBeNull()
    expect(ctx.sessionStorage.holds(TIP)).toBe(false)
    expect(ctx.localStorage.holds(TIP)).toBe(false)
    expect(api.cooks[0].tip).toBe('')
  })
})
