// 送っている間にタブが隠れて預け、「入力は預かってあります」で離れたあとに、サーバーが確かに断った（400・404・札切れ・編集の 403）ときの全マスの表
// （2026-12-01、4-1 の C-F6 のレビューの必須 M1・ユーザー決定 A）。決まりの本体は docs/screen-design.md の 2.4 節「タブが隠れたとき・閉じるときの書きかけの預かり」。
// 状態を持つ：はい。軸：画面（投稿・編集）× 送る前の預かり（なし・送っていない書きかけ・送ったことのある）× 返事（400・404・札切れ・編集だけ 403）。
// 投稿 3 × 3 ＝ 9、編集 3 × 4 ＝ 12、合わせて 21 マス。どのマスも起きる（除く行はない）。出来事の並びは 1 つ（送る → 隠れる → 離れる → 返事 → 開き直す）。
// 期待：離れた画面の入力は、もう預かりにしか残っていない。確かに断られても（サーバーには記録されていない）、預かりは外さず「送っていない書きかけ」として残し、
// 開き直すと戻る（作ってみたの欄の「離れた × 400・429」と同じ考え）。403（編集できない）だけは、戻す先がないので空にする（U13）。
// 落ちる理由（直す前）：送る前の預かりがないと、確かな失敗の後始末（undoSendingStash）が預かりを外し、入力が黙って消えた。
import { describe, it, expect, vi } from 'vitest'
import { mountAt, settle, setValue, type Ctx } from './testing/harness'
import { createFakeApi, type FakeApi, type FakeRequest, type FakeUser } from './testing/fakeApi'
import { PENDING_EDIT_KEY, PENDING_POST_KEY } from './draft'

vi.setConfig({ testTimeout: 30000 })

const isPost = (r: FakeRequest) => r.method === 'POST' && r.path === '/api/recipes'
const isPut = (r: FakeRequest) => r.method === 'PUT' && /^\/api\/recipes\/\d+$/.test(r.path)
const KEPT_CONFIRM = '入力は預かってあります。移りますか？'
const A_TITLE = '前に預けた書きかけ'
const B_TITLE = '送って隠れたあとに離れた書きかけ'

async function hide() {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
  document.dispatchEvent(new Event('visibilitychange'))
  await settle()
  Reflect.deleteProperty(document, 'visibilityState')
}
async function leaveTo(ctx: Ctx, path: string) {
  const nav = ctx.router.push(path)
  await settle()
  expect(ctx.has(KEPT_CONFIRM), '前提：離れる確認は「預かってあります」').toBe(true)
  await ctx.press('移る')
  await nav
  await settle(4)
}

type Screen = 'post' | 'edit'
type Before = 'none' | 'unsent' | 'sent'
type Reply = '400' | '404' | 'expired' | '403'
const cells = [
  ...(['none', 'unsent', 'sent'] as const).flatMap((before) => (['400', '404', 'expired'] as const).map((reply) => ({ screen: 'post' as Screen, before, reply: reply as Reply }))),
  ...(['none', 'unsent', 'sent'] as const).flatMap((before) => (['400', '404', 'expired', '403'] as const).map((reply) => ({ screen: 'edit' as Screen, before, reply: reply as Reply }))),
]

type World = { api: FakeApi; me: FakeUser; ctx: Ctx; url: string; recipeId: number | null }
async function open(screen: Screen): Promise<World> {
  const api = createFakeApi()
  const me = api.seedUser()
  if (screen === 'post') return { api, me, ctx: await mountAt('/recipes/new', { api, user: me }), url: '/recipes/new', recipeId: null }
  const r = api.seedRecipe({ author: me, title: '肉じゃが' })
  const url = `/recipes/${r.id}/edit`
  return { api, me, ctx: await mountAt(url, { api, user: me }), url, recipeId: r.id }
}
async function fillTitle(w: World, title: string) {
  if (w.recipeId === null) await w.ctx.fill({ title, ingredients: [['卵', '2 個']], steps: ['焼く'] })
  else setValue(w.ctx.field('タイトル'), title)
  await settle(2)
}
/** 送る前の預かりを作る（送っていない＝書きかけで 1 回隠れる／送ったことのある＝送って通信切れ） */
async function makeBefore(w: World, before: Before) {
  if (before === 'none') return
  await fillTitle(w, A_TITLE)
  if (before === 'unsent') await hide()
  else {
    w.api.networkDown(w.recipeId === null ? isPost : isPut, { times: 1 })
    await w.ctx.press(w.recipeId === null ? '投稿する' : '保存する')
    await settle(6)
  }
  expect(w.ctx.sessionStorage.holds(A_TITLE), '前提：送る前の預かり').toBe(true)
}
function stored(w: World): any {
  const text = w.ctx.sessionStorage.getItem(w.recipeId === null ? PENDING_POST_KEY : PENDING_EDIT_KEY)
  if (!text) return null
  const all = JSON.parse(text)
  return w.recipeId === null ? (Array.isArray(all) ? all.find((p: any) => p?.form?.title === B_TITLE) ?? null : null) : (all[String(w.recipeId)] ?? null)
}

describe('送っている間に隠れて離れたあと、確かに断られた', () => {
  it('マスは 投稿 9 ＋ 編集 12 ＝ 21（ちょうど）', () => expect(cells).toHaveLength(21))
  it.each(cells.map((c) => [`${c.screen}・送る前 ${c.before}・${c.reply}`, c] as const))('%s', async (_n, c) => {
    const w = await open(c.screen)
    await settle(6)
    await makeBefore(w, c.before)
    await fillTitle(w, B_TITLE)
    const gate = w.api.hold(c.screen === 'post' ? isPost : isPut)
    await w.ctx.press(c.screen === 'post' ? '投稿する' : '保存する')
    await settle(2)
    await hide() // 送っている間に隠れる：送った中身で預ける
    expect(w.ctx.sessionStorage.holds(B_TITLE), '前提：隠れて預けた').toBe(true)
    await leaveTo(w.ctx, '/')
    if (c.reply === 'expired') {
      w.api.expireRefreshTokens()
      gate.respond(401, { code: 'unauthorized', detail: 'ログインし直してください' })
    } else if (c.reply === '400') gate.respond(400, { code: 'validation', detail: '入力にまちがいがあります', fields: { title: '長すぎます' } })
    else if (c.reply === '404') gate.respond(404, { code: 'not_found', detail: '見つかりませんでした' })
    else gate.respond(403, { code: 'forbidden', detail: 'このレシピは編集できません' })
    await settle(8)
    if (c.reply === '403') {
      // 編集できないと確か：戻す先がないので空にする（U13）
      expect(w.ctx.sessionStorage.holds(B_TITLE), '編集できない入力は預かりから外す').toBe(false)
      return
    }
    // 入力は預かりに残る（黙って消さない）。送っていない書きかけとして残す（サーバーには記録されていない）
    const p = stored(w)
    expect(p, '入力は預かりに残る').not.toBeNull()
    if (c.before === 'sent') {
      // 前に送って結果が分からなかった札の預かり：その前の送信は届いたかもしれないので、送る前の預かり（送ったもの）に戻す
      if (c.screen === 'post') expect(p.sent, '送ったものとして残る').not.toBe(false)
      else expect(p.sentBody?.title, '前に送った中身を残す').toBe(A_TITLE)
    } else if (c.screen === 'post') expect(p.sent, '送っていない書きかけ（期限を当てない）').toBe(false)
    else expect(p.sentBody, '送っていない書きかけ（送った中身を付けない）').toBeUndefined()
    // 開き直すと戻る
    await w.ctx.reload(w.url)
    await settle(6)
    if (w.ctx.pathname() === '/login') await w.ctx.logIn(w.me)
    await settle(6)
    expect(w.ctx.field('タイトル').value, '開き直すと戻る').toBe(B_TITLE)
  })
})
