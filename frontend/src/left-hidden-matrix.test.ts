// 送っている間にタブが隠れて預け、「入力は預かってあります」で離れたあとに、サーバーが確かに断った（400・404・札切れ・編集の 403）ときの全マスの表
// （2026-12-01、4-1 の C-F6 のレビューの必須 M1・ユーザー決定 A）。決まりの本体は docs/screen-design.md の 2.4 節「タブが隠れたとき・閉じるときの書きかけの預かり」。
// 状態を持つ：はい。軸：画面（投稿・編集）× 送る前の預かり（なし・送っていない書きかけ・送ったことのある）× 返事（400・404・札切れ・編集だけ 403）。
// 投稿 3 × 3 ＝ 9、編集 3 × 4 ＝ 12、合わせて 21 マス。どのマスも起きる（除く行はない）。出来事の並びは 1 つ（送る → 隠れる → 離れる → 返事 → 開き直す）。
// 期待：離れた画面の入力は、もう預かりにしか残っていない。確かに断られても（サーバーには記録されていない）、預かりは外さず「送っていない書きかけ」として残し、
// 開き直すと戻る（作ってみたの欄の「離れた × 400・429」と同じ考え）。403（編集できない）だけは、戻す先がないので空にする（U13）。
// 落ちる理由（直す前）：送る前の預かりがないと、確かな失敗の後始末（undoSendingStash）が預かりを外し、入力が黙って消えた。
import { afterEach, describe, it, expect, vi } from 'vitest'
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

// ---------------------------------------------------------------- 表 2：離れたあと、新しく開いた画面が同じ預かりを直した（2026-12-01、C-F6 の再レビュー 1 回目の必須）
// 決まりの本体は docs/screen-design.md の 2.4 節「預かりの受付（離れた画面の後始末）」。状態を持つ：はい。
// 軸：画面（投稿・編集）× 送る前の預かり（なし・送っていない・送った）× 古い画面への返事（投稿 6：201・200 の中身ちがい・400・404・札切れ・通信切れ／
// 編集 6：200・400・404・札切れ・403・通信切れ）× 新しい画面（開かない・開いて直した）。投稿 3 × 6 × 2 ＝ 36、編集 3 × 6 × 2 ＝ 36、合わせて 72 マス。除く行はない。
// 出来事の並びは 1 つ（送る → 隠れる → 離れる →〔新しい画面が開いて直す〕→ 古い画面への返事 → 開き直す）。
// 期待：新しい画面が直したら、古い画面の後始末（送る前に戻す・外す・送っていない書きかけとして残す・成功で外す・403 で空にする）は、その直しを書きかえも外しもしない
// （受付が「その枠の中身が、自分が最後に書いた中身のときだけ」に限る）。新しい画面が開かなければ、今までどおり（表 1・U13・U14）。
// 落ちる理由（直す前）：確かな失敗の後始末（undoSendingStash）と 403 の空にするが、新しい画面の直しを、送った中身・空で上書きした。
const NEWEST = '新しく開いた画面で直した書きかけ'
// 2026-12-01、C-F6 の再レビュー 3 回目の推奨 4（型「軸の取りこぼし」）：返事の軸に、409・429・5xx（500・502）・時間切れ（30 秒）・
// 読めない 2xx・code のない 4xx（HTML の 400）を足した。429 は投稿だけ（返らない：PUT /api/recipes/{id} は上限の確かめ writeLimit を通らない
// ＝backend/recipes.go の writeLimit は POST の 1 か所だけ。確かめ：「投稿：上限の 429」）
type Reply2 = '2xx' | '200differs' | '400' | '404' | 'expired' | '403' | 'network' | '409' | '429' | '500' | '502' | 'timeout' | 'unreadable2xx' | 'nocode4xx'
const MORE_REPLIES: Reply2[] = ['409', '500', '502', 'timeout', 'unreadable2xx', 'nocode4xx']
const POST_REPLIES: Reply2[] = ['2xx', '200differs', '400', '404', 'expired', 'network', ...MORE_REPLIES, '429']
const EDIT_REPLIES: Reply2[] = ['2xx', '400', '404', 'expired', '403', 'network', ...MORE_REPLIES]
type After = 'none' | 'newEdited'
const cells2 = (['post', 'edit'] as const).flatMap((screen) =>
  (['none', 'unsent', 'sent'] as const).flatMap((before) =>
    (screen === 'post' ? POST_REPLIES : EDIT_REPLIES).flatMap((reply) => (['none', 'newEdited'] as const).map((after) => ({ screen: screen as Screen, before: before as Before, reply, after: after as After }))),
  ),
)
/** 預かりの枠（投稿は title で探す・編集はレシピの枠）の中身のタイトル */
function slotTitles(w: World): string[] {
  const text = w.ctx.sessionStorage.getItem(w.recipeId === null ? PENDING_POST_KEY : PENDING_EDIT_KEY)
  if (!text) return []
  const all = JSON.parse(text)
  if (w.recipeId === null) return Array.isArray(all) ? all.map((p: any) => p?.form?.title) : []
  const p = all[String(w.recipeId)]
  return p ? [p.form?.title] : []
}
/** 新しい画面が開かないときに、古い画面の返事のあと、枠に B が残るか（表 1・U13・U14 のとおり） */
function keepsB(screen: Screen, reply: Reply2): boolean {
  if (reply === '2xx') return false // 成功：外す
  if (screen === 'edit' && reply === '403') return false // 編集できない：空にする（U13）
  if (screen === 'post' && reply === '200differs') return false // 編集の預かりに引き継いで、投稿の枠からは外す（U3）
  return true
}
function respond2(w: World, gate: ReturnType<FakeApi['hold']>, reply: Reply2) {
  if (reply === '2xx') gate.release()
  else if (reply === '200differs')
    gate.respond(200, { recipe: { id: 999, title: '先に保存された別の中身', description: '', ingredients: [{ name: '卵', amount: '2 個' }], steps: ['焼く'], version: 1 } })
  else if (reply === 'expired') {
    w.api.expireRefreshTokens()
    gate.respond(401, { code: 'unauthorized', detail: 'ログインし直してください' })
  } else if (reply === '400') gate.respond(400, { code: 'validation', detail: '入力にまちがいがあります', fields: { title: '長すぎます' } })
  else if (reply === '404') gate.respond(404, { code: 'not_found', detail: '見つかりませんでした' })
  else if (reply === '403') gate.respond(403, { code: 'forbidden', detail: 'このレシピは編集できません' })
  else if (reply === '409') gate.respond(409, { code: 'conflict', detail: '先に別の内容が保存されました' })
  else if (reply === '429') gate.respond(429, { code: 'too_many', detail: '投稿が多すぎます。しばらくしてから試してください' })
  else if (reply === '500') gate.respond(500, { code: 'internal', detail: 'サーバーで問題が起きました' })
  else if (reply === '502') gate.respondRaw(502, '<html><body>502 Bad Gateway</body></html>', 'text/html')
  else if (reply === 'unreadable2xx') gate.respondRaw(200, '{ 読めない', 'application/json')
  else if (reply === 'nocode4xx') gate.respondRaw(400, '<html><body>400 Bad Request</body></html>', 'text/html')
  else gate.fail()
}

describe('表 2：送っている間に隠れて離れたあと、新しく開いた画面が直してから、古い画面に返事が届く', () => {
  afterEach(() => {
    vi.useRealTimers()
  })
  it('マスは 投稿 3 × 13 × 2 ＝ 78 ＋ 編集 3 × 12 × 2 ＝ 72、合わせて 150（ちょうど）', () => expect(cells2).toHaveLength(150))
  it('確かめ：投稿：上限の 429（投稿の道だけが 429 を返す。編集の道の返事の軸に 429 を入れない理由）', async () => {
    const { readFileSync } = await import('node:fs')
    const go = readFileSync(`${__dirname}/../../backend/recipes.go`, 'utf8')
    expect([...go.matchAll(/writeLimit\(w, "([A-Z]+ [^"]+)"/g)].map((m) => m[1])).toEqual(['POST /api/recipes'])
  })
  it.each(cells2.map((c) => [`${c.screen}・送る前 ${c.before}・${c.reply}・新しい画面 ${c.after}`, c] as const))('%s', async (_n, c) => {
    // 時間切れ（30 秒）は偽の時計で進める（hold は中止を受けないので、hangUntilTimeout で待たせる）
    if (c.reply === 'timeout') vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const w = await open(c.screen)
    await settle(6)
    await makeBefore(w, c.before)
    await fillTitle(w, B_TITLE)
    const match = c.screen === 'post' ? isPost : isPut
    const gate = c.reply === 'timeout' ? null : w.api.hold(match)
    if (c.reply === 'timeout') w.api.hangUntilTimeout(match)
    await w.ctx.press(c.screen === 'post' ? '投稿する' : '保存する')
    await settle(2)
    await hide()
    expect(w.ctx.sessionStorage.holds(B_TITLE), '前提：隠れて預けた').toBe(true)
    await leaveTo(w.ctx, '/')
    if (c.after === 'newEdited') {
      // 同じ URL を新しく開く：預かり（送った中身）が戻る。それを直す（受付が新しい中身を枠に書く）
      await w.ctx.router.push(w.url)
      await settle(6)
      expect(w.ctx.field('タイトル').value, '前提：新しい画面に預かりが戻った').toBe(B_TITLE)
      setValue(w.ctx.field('タイトル'), NEWEST)
      await settle(2)
      expect(slotTitles(w), '前提：新しい画面の直しが枠に入った').toContain(NEWEST)
    }
    if (gate) respond2(w, gate, c.reply)
    else {
      await vi.advanceTimersByTimeAsync(30_001)
      // 偽の合格を防ぐ：偽の時計が効かずに要求が止まったままでも、「入力は預かりに残る」の期待は通ってしまうので、本当に時間切れで中止されたかを見る
      expect(w.api.calls.filter(match).some((r: FakeRequest) => r.signal?.aborted), '前提：古い画面の送信が、時間切れで中止された').toBe(true)
    }
    await settle(8)
    const titles = slotTitles(w)
    if (c.after === 'newEdited') {
      expect(titles, '新しい画面の直しは消えない').toContain(NEWEST)
      expect(titles, '古い画面の送った中身で書き戻さない').not.toContain(B_TITLE)
    } else if (keepsB(c.screen, c.reply)) expect(titles, '入力は預かりに残る').toContain(B_TITLE)
    else expect(titles, '預かりから外す').not.toContain(B_TITLE)
    const want = c.after === 'newEdited' ? NEWEST : keepsB(c.screen, c.reply) ? B_TITLE : null
    if (want === null) return
    // 開き直すと戻る
    await w.ctx.reload(w.url)
    await settle(6)
    if (w.ctx.pathname() === '/login') await w.ctx.logIn(w.me)
    await settle(6)
    expect(w.ctx.field('タイトル').value, '開き直すと戻る').toBe(want)
  })
})
