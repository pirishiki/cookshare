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
// 軸：画面（投稿・編集）× 送る前の預かり（なし・送っていない・送った）× 古い画面への返事（投稿 13：201・200 の中身ちがい・400・404・札切れ・通信切れ・
// 409（番号札の食いちがい）・500・502・時間切れ・読めない 2xx・code のない 4xx・429／編集 13：200・400・404・札切れ・403・通信切れ・
// 409（送った中身と同じ）・409（ちがう）・500・502・時間切れ・読めない 2xx・code のない 4xx）× 新しい画面（開かない・開いて直した）。
// 投稿 3 × 13 × 2 ＝ 78、編集 3 × 13 × 2 ＝ 78、合わせて 156 マス。除く行はない
// （編集の 429 は、道が返さないので軸に入れない。理由と確かめは下の REPLIES の注）。
// 出来事の並びは 1 つ（送る → 隠れる → 離れる →〔新しい画面が開いて直す〕→ 古い画面への返事 → 開き直す）。
// 期待：新しい画面が直したら、古い画面の後始末（送る前に戻す・外す・送っていない書きかけとして残す・成功で外す・403 で空にする）は、その直しを書きかえも外しもしない
// （受付が「ほかの画面がその枠の中身を変えていないときだけ」に限る＝screen-design.md の 2.4 節）。新しい画面が開かなければ、今までどおり（表 1・U13・U14）。
// 落ちる理由（直す前）：確かな失敗の後始末（undoSendingStash）と 403 の空にするが、新しい画面の直しを、送った中身・空で上書きした。
const NEWEST = '新しく開いた画面で直した書きかけ'
// 2026-12-01、C-F6 の再レビュー 3 回目の推奨 4（型「軸の取りこぼし」）：返事の軸に、409・429・5xx（500・502）・時間切れ（30 秒）・
// 読めない 2xx・code のない 4xx（HTML の 400）を足した。429 は投稿だけ（返らない：PUT /api/recipes/{id} は上限の確かめ writeLimit を通らない
// ＝編集の道の関数 updateRecipe から、429 を返しうる所〔writeLimit・StatusTooManyRequests・429〕にたどれない。確かめ：
// backend/limit_routes_static_test.go の TestLimitRoutes_EditHandlerReaches429Never（と、道の名前の TestLimitRoutes_EditNeverReturns429）。
// 画面のテストは Go のソースを字で読まない決まり（source-readers.test.ts）なので、確かめは Go の側に置く）
// 2026-12-01、C-F6 の再レビュー 4 回目の推奨 4（R-4）：409 は本物の形にした。投稿の 409 は番号札の食いちがい（fields.idempotencyKey つき。
// backend/handler.go）。編集の 409 は「いまの詳細」（recipe）つきで、送った中身と同じ（409same＝前の送信で保存されていた＝成功と同じ）と
// ちがう（409diff＝食いちがい）の 2 つ（backend/recipes.go の conflictBody。画面は EditView.vue の theirs409 で分ける）。
// 429 は本物の code（post_rate）と Retry-After（小さい S-3）
type Reply2 = '2xx' | '200differs' | '400' | '404' | 'expired' | '403' | 'network' | '409key' | '409same' | '409diff' | '429' | '500' | '502' | 'timeout' | 'unreadable2xx' | 'nocode4xx'
const MORE_REPLIES: Reply2[] = ['500', '502', 'timeout', 'unreadable2xx', 'nocode4xx']
const POST_REPLIES: Reply2[] = ['2xx', '200differs', '400', '404', 'expired', 'network', '409key', ...MORE_REPLIES, '429']
const EDIT_REPLIES: Reply2[] = ['2xx', '400', '404', 'expired', '403', 'network', '409same', '409diff', ...MORE_REPLIES]
// 新しい画面：開かない／開いて直した／開いて直さない（newOpened。2026-12-01、再レビュー 5 回目の推奨 4＝型「軸の取りこぼし」：
// 世代で比べると、新しい画面が開いたときに同じ中身を書き戻すだけでも、古い画面の後始末は止まる。その並びを画面から通す）
type After = 'none' | 'newEdited' | 'newOpened'
const cells2 = (['post', 'edit'] as const).flatMap((screen) =>
  (['none', 'unsent', 'sent'] as const).flatMap((before) =>
    (screen === 'post' ? POST_REPLIES : EDIT_REPLIES).flatMap((reply) => (['none', 'newEdited', 'newOpened'] as const).map((after) => ({ screen: screen as Screen, before: before as Before, reply, after: after as After }))),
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
  return stateAfter(screen, 'none', reply) !== 'removed'
}
/**
 * 新しい画面が開かないときに、古い画面の返事のあと、枠がどの状態になるか（表 1・U13・U14 のとおり。2026-12-01、C-F6 の再レビュー 4 回目の推奨 5：
 * 前は「B が残るか」しか見ず、結果が分からない失敗を確かな失敗と取りちがえて「送った」の印を落としても落ちなかった。落とすと、開き直して送り直すと 2 件になる）。
 * removed＝外す／unsent＝送っていない書きかけ（サーバーに記録されていない）／sentBefore＝送る前の「送った」預かり（A）に戻す／sentNow＝今の送信を「送った」として残す
 */
type SlotState = 'removed' | 'unsent' | 'sentBefore' | 'sentNow'
function stateAfter(screen: Screen, before: Before, reply: Reply2): SlotState {
  if (reply === '2xx' || reply === '409same') return 'removed' // 成功（409 でも送った中身と同じなら成功と同じ）：外す
  if (screen === 'edit' && reply === '403') return 'removed' // 編集できない：空にする（U13）
  if (screen === 'post' && reply === '200differs') return 'removed' // 編集の預かりに引き継いで、投稿の枠からは外す（U3）
  // 確かな失敗（code のある 4xx・札切れ）：この送信はサーバーに記録されていない。送る前の状態に戻す
  if (['400', '404', 'expired', '409key', '409diff', '429'].includes(reply)) return before === 'sent' ? 'sentBefore' : 'unsent'
  // 結果が分からない（通信切れ・5xx・時間切れ・読めない 2xx・code のない 4xx）：保存が済んでいることがあるので、送ったものとして残す（B2）
  return 'sentNow'
}
/** 枠の状態の確かめ（stored は B の入った預かり） */
function expectState(w: World, screen: Screen, s: SlotState) {
  const p = stored(w)
  if (s === 'removed') return
  expect(p, '入力は預かりに残る').not.toBeNull()
  if (s === 'unsent') {
    if (screen === 'post') expect(p.sent, '送っていない書きかけ（期限を当てない）').toBe(false)
    else expect(p.sentBody, '送っていない書きかけ（送った中身を付けない）').toBeUndefined()
  } else if (screen === 'post') expect(p.sent, '送ったものとして残る').not.toBe(false)
  else expect(p.sentBody?.title, s === 'sentBefore' ? '前に送った中身を残す' : '今送った中身を残す').toBe(s === 'sentBefore' ? A_TITLE : B_TITLE)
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
  else if (reply === '409key')
    gate.respond(409, { code: 'conflict', detail: 'この番号札は、別のレシピの操作ですでに使われています。もう一度、やり直してください', fields: { idempotencyKey: '番号札が別のレシピで使われています' } })
  else if (reply === '409same' || reply === '409diff') {
    // いまの詳細：same は送った中身のまま版だけ進んだ（前の送信で保存されていた）、diff は別の中身
    const now = w.api.detailOf(w.recipeId!) as Record<string, unknown>
    const sent = (gate.requests[0]?.body ?? {}) as Record<string, unknown>
    const recipe = reply === '409same' ? { ...now, ...sent, id: w.recipeId, version: Number(now.version) + 1 } : { ...now, title: '先に保存された別の中身', version: Number(now.version) + 1 }
    gate.respond(409, { code: 'conflict', detail: 'ほかの画面で先に変更されました。開き直してください', recipe })
  } else if (reply === '429')
    gate.respond(429, { code: 'post_rate', detail: '短い間に、たくさん投稿されました。1 時間に投稿できるのは 30 件までです。しばらくしてから、もう一度投稿してください' }, { 'Retry-After': '120' })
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
  it('マスは 投稿 3 × 13 × 3 ＝ 117 ＋ 編集 3 × 13 × 3 ＝ 117、合わせて 234（ちょうど）', () => expect(cells2).toHaveLength(234))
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
    } else if (c.after === 'newOpened') {
      // 同じ URL を新しく開くだけ（直さない）。開いたときに預かりを書き戻すかは画面の作りしだい
      await w.ctx.router.push(w.url)
      await settle(6)
      expect(w.ctx.field('タイトル').value, '前提：新しい画面に預かりが戻った').toBe(B_TITLE)
    }
    if (gate) respond2(w, gate, c.reply)
    else {
      await vi.advanceTimersByTimeAsync(30_001)
      // 偽の合格を防ぐ：偽の時計が効かずに要求が止まったままでも、「入力は預かりに残る」の期待は通ってしまうので、本当に時間切れで中止されたかを見る
      expect(w.api.calls.filter(match).some((r: FakeRequest) => r.signal?.aborted), '前提：古い画面の送信が、時間切れで中止された').toBe(true)
    }
    await settle(8)
    const titles = slotTitles(w)
    if (c.after === 'newOpened') {
      // 開いている新しい画面の入力は消えない。編集の画面は開いたときに同じ中身を預かりに書き戻すが、中身が変わらない書きこみは世代を進めない
      // （受付の lastFp。2026-12-02、再レビュー 5 回目の推奨 4・ユーザー決定）ので、古い画面の後始末は「開かない」と同じに効く（成功・403・引き継ぎは外す。ほかは残す）。
      // lastFp を外して、書き戻しのたびに世代を進める形にすると、編集の成功・403・409same の 9 マスが落ちる（2026-12-01 に見た）
      expect(w.ctx.field('タイトル').value, '新しい画面の入力は消えない').toBe(B_TITLE)
      if (keepsB(c.screen, c.reply)) expect(titles, '入力は預かりに残る').toContain(B_TITLE)
      else expect(titles, '開いただけでは枠を書かないので、古い画面の後始末が効く').not.toContain(B_TITLE)
      return
    }
    if (c.after === 'newEdited') {
      expect(titles, '新しい画面の直しは消えない').toContain(NEWEST)
      expect(titles, '古い画面の送った中身で書き戻さない').not.toContain(B_TITLE)
    } else if (keepsB(c.screen, c.reply)) {
      expect(titles, '入力は預かりに残る').toContain(B_TITLE)
      // 残るときは、送ったものとして残るか、送っていない書きかけになるかまで見る（R-5）
      expectState(w, c.screen, stateAfter(c.screen, c.before, c.reply))
    } else expect(titles, '預かりから外す').not.toContain(B_TITLE)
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
