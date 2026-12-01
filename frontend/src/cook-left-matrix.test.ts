// 作ってみた：送っている間に隠れて離れたあと、同じレシピへ戻った新しい画面が預かりを書いてから、古い画面に返事が届く（画面からの通し）。
// 2026-12-01、4-1 の C-F6 の再レビュー 3 回目の推奨 5（型「軸の取りこぼし」：作ってみたは受付の単体の表 stash-cook-parts.test.ts だけで、
// 画面から通す表がなかった）。決まりの本体は docs/screen-design.md の 2.4 節「預かりの受付（離れた画面の後始末）」。状態を持つ：はい。
// 軸（2026-12-01、再レビュー 4 回目の推奨 6 で広げた：前は返事 6・新しい画面がしたこと 1 で、表 2 より狭く、同じ枠を書く並びがなかった）：
//  古い画面が送っている部分（コツ）× 古い画面への返事 11（成功・確かな失敗 400・上限 429・消えた 404・札切れ・通信切れ・500・502・時間切れ・
//  読めない 2xx・code のない 4xx）× 戻った画面がしたこと 2（記録のメモ＝ほかの部分／もう一度作った記録をつけて、その記録のコツを書く＝ほかの部分）＝ 22 マス。
//  除く行：同じコツを直す（押せない：送っている間は、戻った画面にそのコツの欄が出ない。確かめ：「押せない：コツを送っている間、戻った画面にそのコツの欄は出ない」）。
//  期待：戻った画面の書いたもの（メモ・別の記録のコツ）は、古い画面の後始末で消えない・書きかわらない。
//  メモだけなら、古い画面のコツの後始末は止まらない（成功・404 は外す。確かな失敗・結果が分からないは残す＝cooks-exec-matrix の決まり）。
//  もう一度作った記録をつけると、戻った画面が前の記録のコツを、文を一言に残して外す（CookSection.vue の「ほかの記録のコツ」）。
//  古い画面の後始末は、外されたコツを書き戻さない（受付の世代の守り）。
//  - 記録を送っている間：押せない（新しい画面の 😋・😅 は、送信中の旗で何もしない＝CookSection.vue の setSending）ので、新しい画面がほかの部分を
//    書く並びはない。下の「押せない」のテストで確かめる。
// 新しい画面が戻らないときの後始末は、cooks-leave.test.ts（画面）と cooks-exec-matrix.test.ts（計画の当てはめ）が見る（ここに書き写さない）。
// 出来事の並びは 1 つ（送る → 隠れる → 別のレシピへ移る → 同じレシピへ戻る → 書く → 隠れる〔預かりに書く〕→ 古い画面への返事）
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, click, type Ctx } from './testing/harness'
import { isCookPost, isTipPut, type FakeApi } from './testing/fakeApi'
import { CK, world, urlOf, failForm } from './testing/cooksScenes'
import { PENDING_COOK_KEY } from './cookStore'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  Reflect.deleteProperty(document, 'visibilityState')
  vi.useRealTimers()
})
async function hide() {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
  document.dispatchEvent(new Event('visibilitychange'))
  await settle(2)
  Reflect.deleteProperty(document, 'visibilityState')
}
function pendingOf(ctx: Ctx, userId: number, recipeId: number): any {
  const raw = ctx.sessionStorage.getItem(PENDING_COOK_KEY)
  return raw ? JSON.parse(raw)[`${userId}:${recipeId}`] ?? null : null
}
type Reply = '2xx' | '400' | '429' | '404' | 'expired' | 'network' | '500' | '502' | 'timeout' | 'unreadable2xx' | 'nocode4xx'
const REPLIES: Reply[] = ['2xx', '400', '429', '404', 'expired', 'network', '500', '502', 'timeout', 'unreadable2xx', 'nocode4xx']
type Act = 'memo' | 'otherRecord'
const ACTS: Act[] = ['memo', 'otherRecord']
const cells = REPLIES.flatMap((reply) => ACTS.map((act) => ({ reply, act })))
type Gate = ReturnType<FakeApi['hold']>
function respond(api: FakeApi, g: Gate, reply: Reply) {
  if (reply === '2xx') g.release()
  else if (reply === '400') g.respond(400, { code: 'validation', detail: '入力にまちがいがあります', fields: {} })
  // 本物の code（コツの道の 429 は書く回数の上限 write_rate。backend/cooks.go の replaceTip）と Retry-After（小さい S-3）
  else if (reply === '429') g.respond(429, { code: 'write_rate', detail: '短い間に、たくさんのコツが書かれました。1 時間に書けるコツは 20 件までです。しばらくしてから、もう一度書いてください' }, { 'Retry-After': '60' })
  else if (reply === '404') g.respond(404, { code: 'not_found', detail: '見つかりませんでした' })
  else if (reply === 'expired') {
    api.expireRefreshTokens()
    g.respond(401, { code: 'unauthorized', detail: 'ログインし直してください' })
  } else if (reply === '500') g.respond(500, { code: 'internal', detail: 'サーバーで問題が起きました' })
  else if (reply === '502') g.respondRaw(502, '<html><body>502 Bad Gateway</body></html>', 'text/html')
  else if (reply === 'unreadable2xx') g.respondRaw(200, '{ 読めない', 'application/json')
  else if (reply === 'nocode4xx') g.respondRaw(400, '<html><body>400 Bad Request</body></html>', 'text/html')
  else g.fail()
}
const TIP = '古い画面で送ったコツ'
const MEMO = '戻った画面で書いたメモ'
const OTHER_TIP = '戻った画面の別の記録のコツ'

describe('作ってみた：コツを送っている間に離れ、戻った画面が預かりを書いてから、古い画面にコツの返事が届く', () => {
  it('マスは 11 × 2 ＝ 22（ちょうど）', () => expect(cells).toHaveLength(22))
  it.each(cells.map((c) => [`${c.reply}・戻った画面 ${c.act}`, c] as const))('%s', async (_n, c) => {
    if (c.reply === 'timeout') vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD) // 記録は成功して、コツの欄が開く
    await ctx.type(CK.TIP_LABEL, TIP)
    const gate = c.reply === 'timeout' ? null : api.hold(isTipPut)
    if (c.reply === 'timeout') api.hangUntilTimeout(isTipPut)
    click(ctx.get(CK.TIP_SEND))
    await settle(4)
    await hide()
    const tips = () => (pendingOf(ctx, me.id, r1.id)?.tips ?? {}) as Record<string, string>
    const firstId = Object.keys(tips())[0]
    expect(tips()[firstId], '前提：送ったコツが預かりにある').toBe(TIP)
    await ctx.router.push(urlOf(r2))
    await settle(6)
    await ctx.router.push(urlOf(r1))
    await settle(8)
    if (c.act === 'memo') {
      // もう一度作った記録を始める（😅 を押してメモを書く）＝預かりの記録の部分に書く
      await ctx.press(CK.FAIL)
      await ctx.type(CK.MEMO_LABEL, MEMO)
    } else {
      // もう一度作った記録をつける（😋）→ 新しい記録のコツの欄が開く。そこにコツを書く＝別の記録のコツの枠
      await ctx.press(CK.GOOD)
      await ctx.type(CK.TIP_LABEL, OTHER_TIP)
    }
    // 送っていない書きかけは、隠れたとき・離れたときに預かりへ書く（cooks-visibility.test.ts）。戻った画面でも、もう一度隠れる
    await hide()
    const p0 = pendingOf(ctx, me.id, r1.id)
    if (c.act === 'memo') expect(p0?.cook?.note, '前提：戻った画面のメモが預かりに入った').toBe(MEMO)
    else expect(Object.entries(tips()).some(([id, b]) => id !== firstId && b === OTHER_TIP), '前提：別の記録のコツが預かりに入った').toBe(true)
    if (gate) respond(api, gate, c.reply)
    else {
      await vi.advanceTimersByTimeAsync(30_001)
      // 偽の合格を防ぐ：本当に時間切れで中止されたか
      expect(api.calls.filter(isTipPut).some((r) => r.signal?.aborted), '前提：古い画面のコツの送信が、時間切れで中止された').toBe(true)
    }
    await settle(8)
    // 戻った画面の書いたものは消えない・書きかわらない
    if (c.act === 'memo') expect(pendingOf(ctx, me.id, r1.id)?.cook?.note, '戻った画面のメモは、古い画面のコツの後始末で消えない').toBe(MEMO)
    if (c.act === 'otherRecord') {
      expect(Object.entries(tips()).some(([id, b]) => id !== firstId && b === OTHER_TIP), '別の記録のコツは消えない').toBe(true)
      // 返事で送信中の旗が下りると、戻った画面の「戻す」の計画（planRestore）が、いまの記録でない前の記録のコツを、文を一言に残して外す
      // （CookSection.vue の「ほかの記録のコツ」。前からの決まり）。成功・404 なら古い画面が外す。どちらでも枠に古いコツは残らない。
      // 札切れだけは、札が使えないので「戻す」の計画が動かず（ログインしている人の預かりだけを戻す）、コツは預かりに残る（入力は残る側）
      if (c.reply === 'expired') {
        expect(tips()[firstId], '札切れ：コツは預かりに残る').toBe(TIP)
        return
      }
      expect(tips()[firstId], '前の記録のコツは枠に残らない（書き戻さない）').toBeUndefined()
      if (c.reply !== '2xx' && c.reply !== '404') expect(ctx.text(), '保存されていないコツの文は、一言に残る（黙って消さない）').toContain(TIP)
      return
    }
    // メモだけなら、古い画面のコツの後始末は止まらない
    if (c.reply === '2xx' || c.reply === '404') expect(tips()[firstId], 'コツの後始末は止まらない（外す）').toBeUndefined()
    else expect(tips()[firstId], 'コツは残す（送っていない・結果が分からない）').toBe(TIP)
  })
})

describe('押せない：コツを送っている間、戻った画面にそのコツの欄は出ない（同じコツの枠を戻った画面が書く並びがない理由）', () => {
  it('送っているコツの欄は開かず、預かりのそのコツも書きかわらない。返事のあとは対：欄が戻る（成功なら外れる）', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    await ctx.type(CK.TIP_LABEL, TIP)
    const gate = api.hold(isTipPut)
    click(ctx.get(CK.TIP_SEND))
    await settle(4)
    await hide()
    await ctx.router.push(urlOf(r2))
    await settle(6)
    await ctx.router.push(urlOf(r1))
    await settle(8)
    const before = JSON.stringify(pendingOf(ctx, me.id, r1.id)?.tips ?? null)
    expect(() => ctx.field(CK.TIP_LABEL), 'コツの欄は出ない').toThrow()
    await hide()
    expect(JSON.stringify(pendingOf(ctx, me.id, r1.id)?.tips ?? null), '預かりのコツは書きかわらない').toBe(before)
    gate.release()
    await settle(8)
    expect(pendingOf(ctx, me.id, r1.id)?.tips ?? {}, '対：返事のあとはふつうに後始末する（成功なら外す）').toEqual({})
  })
})

describe('押せない：記録を送っている間、戻った画面の 😋・😅 は何もしない（新しい画面がほかの部分を書く並びがない理由）', () => {
  it('😅 を押しても、失敗の欄が開かず、預かりの記録も書きかわらない', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.FAIL)
    await ctx.type(CK.MEMO_LABEL, '送ったメモ')
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.RECORD))
    await settle(4)
    await hide()
    await ctx.router.push(urlOf(r2))
    await settle(6)
    await ctx.router.push(urlOf(r1))
    await settle(8)
    const before = JSON.stringify(pendingOf(ctx, me.id, r1.id))
    click(ctx.get(CK.FAIL))
    click(ctx.get(CK.GOOD))
    await settle(4)
    expect(failForm(ctx), '失敗の欄は開かない').toBeNull()
    expect(JSON.stringify(pendingOf(ctx, me.id, r1.id)), '預かりは書きかわらない').toBe(before)
    gate.release()
    await settle(6)
  })
})
