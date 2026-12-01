// 作ってみた：送っている間に隠れて離れたあと、同じレシピへ戻った新しい画面が預かりのほかの部分を書いてから、古い画面に返事が届く（画面からの通し）。
// 2026-12-01、4-1 の C-F6 の再レビュー 3 回目の推奨 5（型「軸の取りこぼし」：作ってみたは受付の単体の表 stash-cook-parts.test.ts だけで、
// 画面から通す表がなかった）。決まりの本体は docs/screen-design.md の 2.4 節「預かりの受付（離れた画面の後始末）」。状態を持つ：はい。
// 軸：古い画面が送っている部分 × 古い画面への返事 6（成功・確かな失敗 400・上限 429・消えた 404・通信切れ・500）× 新しい画面がしたこと。
//  - コツを送っている間：新しい画面は 😅 を押して記録のメモ（ほかの部分）を書ける ＝ 6 マス。
//    期待：メモは消えない（古い画面の後始末は、自分の部分＝コツにしか触らない）。コツの後始末は止まらない
//    （成功・404 は外す。確かな失敗・結果が分からないは残す＝cooks-exec-matrix の決まり）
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
type Reply = '2xx' | '400' | '429' | '404' | 'network' | '500'
const REPLIES: Reply[] = ['2xx', '400', '429', '404', 'network', '500']
type Gate = ReturnType<FakeApi['hold']>
function respond(g: Gate, reply: Reply) {
  if (reply === '2xx') g.release()
  else if (reply === '400') g.respond(400, { code: 'validation', detail: '入力にまちがいがあります', fields: {} })
  else if (reply === '429') g.respond(429, { code: 'too_many', detail: 'しばらくしてから試してください' })
  else if (reply === '404') g.respond(404, { code: 'not_found', detail: '見つかりませんでした' })
  else if (reply === '500') g.respond(500, { code: 'internal', detail: 'サーバーで問題が起きました' })
  else g.fail()
}
const TIP = '古い画面で送ったコツ'
const MEMO = '戻った画面で書いたメモ'

describe('作ってみた：コツを送っている間に離れ、戻った画面が記録のメモを書いてから、古い画面にコツの返事が届く', () => {
  it('マスは 6（ちょうど）', () => expect(REPLIES).toHaveLength(6))
  it.each(REPLIES)('%s', async (reply) => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD) // 記録は成功して、コツの欄が開く
    await ctx.type(CK.TIP_LABEL, TIP)
    const gate = api.hold(isTipPut)
    click(ctx.get(CK.TIP_SEND))
    await settle(4)
    await hide()
    const tipNow = () => Object.values(pendingOf(ctx, me.id, r1.id)?.tips ?? {})[0] ?? null
    expect(tipNow(), '前提：送ったコツが預かりにある').toBe(TIP)
    await ctx.router.push(urlOf(r2))
    await settle(6)
    await ctx.router.push(urlOf(r1))
    await settle(8)
    // 戻った画面で、もう一度作った記録を始める（😅 を押してメモを書く）＝預かりの記録の部分に書く
    await ctx.press(CK.FAIL)
    await ctx.type(CK.MEMO_LABEL, MEMO)
    // 送っていない書きかけは、隠れたとき・離れたときに預かりへ書く（cooks-visibility.test.ts）。戻った画面でも、もう一度隠れる
    await hide()
    expect(pendingOf(ctx, me.id, r1.id)?.cook?.note, '前提：戻った画面のメモが預かりに入った').toBe(MEMO)
    respond(gate, reply)
    await settle(8)
    expect(pendingOf(ctx, me.id, r1.id)?.cook?.note, '戻った画面のメモは、古い画面のコツの後始末で消えない').toBe(MEMO)
    if (reply === '2xx' || reply === '404') expect(tipNow(), 'コツの後始末は止まらない（外す）').toBeNull()
    else expect(tipNow(), 'コツは残す（送っていない・結果が分からない）').toBe(TIP)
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
