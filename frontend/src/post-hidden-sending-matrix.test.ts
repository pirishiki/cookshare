// 投稿：送っている間に、タブが隠れる・閉じるときの預かりの全マスの表（U20。2026-11-29、4-1 全体の見直しの画面 C-F2b）。
// 決まりの本体は docs/screen-design.md の 2.4 節「タブが隠れたとき・閉じるときの書きかけの預かり」（ここに書き写さない）。
// 軸：送る前の預かり（なし・送っていない預かり・送ったことのある預かり）× 送っている間の出来事（hidden・pagehide・visible）×
// 返事（成功・結果が分からない・確かな失敗 400・札切れ・届かないまま開き直す）。出来事はいつも返事より前（送っている間の表なので、
// 返事のあとの隠れるは post-hidden-matrix.test.ts の表）。どのマスも起きる（除く行はない）。
// 落ちる理由（今）：送っている間に隠れても、何も預けない（OS にタブを殺されると、開き直して新しい札で送り直し、2 件になりうる）。
import { beforeEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, type Ctx, type RecipeInput } from './testing/harness'
import { createFakeApi, type FakeRequest } from './testing/fakeApi'
import { crossProduct } from './testing/matrixRows'
import { PENDING_POST_KEY, PENDING_RESTORED } from './draft'

const clock = vi.hoisted(() => ({ t: 0 }))
vi.mock('./createCookShare', async (importOriginal) => {
  const mod = await importOriginal<typeof import('./createCookShare')>()
  return { ...mod, createCookShare: (deps: any) => mod.createCookShare({ ...deps, now: () => clock.t }) }
})
const T0 = Date.parse('2026-11-09T09:00:00Z')
const DAY = 24 * 60 * 60 * 1000
const SEND_AT = T0 + DAY // 送る前の預かりを作ってから 1 日あとに送る（savedAt がどちらの時刻かを見分ける）
beforeEach(() => {
  clock.t = T0
})
vi.setConfig({ testTimeout: 30000 })

const isPost = (r: FakeRequest) => r.method === 'POST' && r.path === '/api/recipes'
const A: RecipeInput = { title: '前に預けた書きかけ', ingredients: [['じゃがいも', '3 個']], steps: ['切る'] }
const B: RecipeInput = { title: '送った書きかけ', description: '長い説明の途中', ingredients: [['牛肉', '200g']], steps: ['炒める', '煮る'] }

async function visibility(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  document.dispatchEvent(new Event('visibilitychange'))
  await settle()
}
async function fire(ev: 'hidden' | 'pagehide' | 'visible') {
  if (ev === 'pagehide') window.dispatchEvent(new Event('pagehide'))
  else await visibility(ev)
  await settle()
  Reflect.deleteProperty(document, 'visibilityState')
}
function pendingList(ctx: Ctx): any[] {
  const text = ctx.sessionStorage.getItem(PENDING_POST_KEY)
  return text ? JSON.parse(text) : []
}

const AXES = {
  before: ['none', 'unsent', 'sent'],
  event: ['hidden', 'pagehide', 'visible'],
  reply: ['ok', 'unsure', '400', 'expired', 'never'],
} as const
type Cell = { [K in keyof typeof AXES]: (typeof AXES)[K][number] }
const cells = crossProduct(AXES) as Cell[]
const name = (c: Cell) => `${c.before}・${c.event}・${c.reply}`

describe('U20：投稿を送っている間に隠れる（数え方）', () => {
  it('マスの数がちょうど（除く行はない）', () => {
    expect(cells).toHaveLength(3 * 3 * 5)
  })
})

describe('U20：投稿を送っている間に隠れる（画面に当てはめる）', () => {
  it.each(cells.map((c) => [name(c), c] as const))('%s', async (_n, c) => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    // 送る前の預かり
    if (c.before === 'unsent') {
      await ctx.fill(A)
      await fire('hidden')
    } else if (c.before === 'sent') {
      await ctx.fill(A)
      api.networkDown(isPost, { times: 1 })
      await ctx.press('投稿する')
      await settle(6)
    }
    await ctx.fill(B)
    await settle()
    // 送る直前の預かり（預けていれば、直した B で書き直されている）
    const pre = pendingList(ctx)
    expect(pre.length, '送る前の預かり（前提）').toBe(c.before === 'none' ? 0 : 1)
    clock.t = SEND_AT
    // 届かないまま開き直すときは、開き直しで古い画面が外れる（その要求は中止されてよい）
    const gate = api.hold(isPost, { mayAbort: c.reply === 'never' })
    await ctx.press('投稿する')
    expect(gate.pending, '送っている（前提）').toBe(1)
    const sentKey: string = gate.requests[0].headers['idempotency-key']
    await fire(c.event)
    const wrote = c.event !== 'visible'
    // 隠れた時点：送った札・送った中身で、届いたかもしれない預かり
    if (wrote) {
      const now = pendingList(ctx)
      expect(now.map((e) => e.idempotencyKey), '送った札の預かり').toEqual([sentKey])
      expect(now[0].sent, '届いたかもしれない（送ったもの）').toBeUndefined()
      expect(now[0].form.title, '送った中身').toBe(B.title)
      // 期限：前に送って結果が分からなかった札ならその時刻のまま、そうでなければ送った時刻
      expect(now[0].savedAt).toBe(c.before === 'sent' ? T0 : SEND_AT)
    } else {
      expect(pendingList(ctx), 'visible では書かない').toEqual(pre)
    }
    if (c.reply === 'never') {
      // OS にタブを殺された：開き直して、同じ札で送り直せる（届いていたら 2 件にならない）
      await ctx.reload('/recipes/new')
      await settle(6)
      if (!wrote && c.before === 'none') {
        expect(ctx.field('タイトル').value, '預けていないので戻らない').toBe('')
        return
      }
      expect(ctx.field('タイトル').value, '戻った入力').toBe(wrote ? B.title : B.title)
      expect(ctx.has(PENDING_RESTORED)).toBe(true)
      await ctx.press('投稿する')
      await settle(6)
      expect(api.calls.filter(isPost).at(-1)!.headers['idempotency-key'], '同じ札で送り直す').toBe(sentKey)
      return
    }
    if (c.reply === 'ok') gate.release()
    else if (c.reply === 'unsure') gate.fail()
    else if (c.reply === '400') gate.respond(400, { code: 'invalid', detail: '入力内容を確認してください', fields: { title: 'タイトルを確かめてください' } })
    else {
      api.expireRefreshTokens()
      gate.respond(401, { code: 'unauthorized', detail: 'もう一度ログインしてください' })
    }
    await settle(10)
    const after = pendingList(ctx)
    if (c.reply === 'ok') {
      expect(after, '成功は外す').toEqual([])
    } else if (c.reply === 'unsure') {
      expect(after.map((e) => e.idempotencyKey), '同じ札のまま').toEqual([sentKey])
      expect(after[0].sent, '送ったもの').toBeUndefined()
    } else if (wrote) {
      // 確かな失敗・札切れ：送る前の状態に戻す（なかったら外す・送っていないなら送っていないに戻す・送ったことのある預かりはそのまま）
      expect(after.map((e) => e.sent), '送る前の状態に戻す').toEqual(pre.map((e) => e.sent))
      expect(after.map((e) => e.savedAt), '送る前の時刻に戻す').toEqual(pre.map((e) => e.savedAt))
    }
  })
})
