// 投稿：送っていないときに、タブが隠れる・閉じるときの書きかけの預かりの全マスの表（U18・U19。2026-11-29、4-1 全体の見直しの画面 C-F2a）。
// 決まりの本体は docs/screen-design.md の 2.4 節「タブが隠れたとき・閉じるときの書きかけの預かり」（ここに書き写さない）。
// 軸：隠れる前の預かり（なし・送っていない預かり＝前に 1 回隠れた・送ったことのある預かり＝送って通信切れ）×
// 出来事の時点の入力（変えていない形・書きかけ）× 出来事（hidden・pagehide・visible）× 人（同じ・ログアウトして「このまま書く」）×
// 開き直す時刻（すぐ・7 日後）。除くのは「変えていない形 × ログアウト」だけ（理由は表の行）。出来事は 1 つで、時点の入る並びはない
// （返事を待たない表。送っている間は post-hidden-sending の表）。
// 別の人がログインしている画面：投稿画面はログインが要るので、同じ画面のまま別の人になる道は製品にない（ログイン画面へ移ると部品が外れる）。
// 落ちる理由（今）：NewView.vue が visibilitychange・pagehide を聞いていない（送っていない書きかけは、どこにも預からない）。
import { beforeEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, type Ctx, type RecipeInput } from './testing/harness'
import { createFakeApi, type FakeApi, type FakeRequest, type FakeUser } from './testing/fakeApi'
import { classify, crossProduct, type Row } from './testing/matrixRows'
import { PENDING_POST_KEY, PENDING_RESTORED, PENDING_EXPIRED } from './draft'

const clock = vi.hoisted(() => ({ t: 0 }))
vi.mock('./createCookShare', async (importOriginal) => {
  const mod = await importOriginal<typeof import('./createCookShare')>()
  return { ...mod, createCookShare: (deps: any) => mod.createCookShare({ ...deps, now: () => clock.t }) }
})
// 偽のサーバーの時刻に合わせる（uncertain.test.ts と同じ）
const T0 = Date.parse('2026-11-09T09:00:00Z')
const DAY = 24 * 60 * 60 * 1000
beforeEach(() => {
  clock.t = T0
})
vi.setConfig({ testTimeout: 30000 })

const isPost = (r: FakeRequest) => r.method === 'POST' && r.path === '/api/recipes'
const A: RecipeInput = { title: '最初の書きかけ', ingredients: [['じゃがいも', '3 個']], steps: ['切る'] }
const B: RecipeInput = { title: '隠れる前に直した書きかけ', description: '長い説明の途中', ingredients: [['牛肉', '200g']], steps: ['炒める', '煮る'] }
const EMPTY: RecipeInput = { title: '', description: '', minutes: '', servings: '', ingredients: [['', '']], steps: [''] }

// jsdom の document.visibilityState は 'visible' 固定なので、テストの間だけ書きかえる（cooks-visibility.test.ts と同じ）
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

const AXES = {
  before: ['none', 'unsent', 'sent'],
  input: ['clean', 'dirty'],
  event: ['hidden', 'pagehide', 'visible'],
  person: ['same', 'loggedOut'],
  later: ['now', 'week'],
} as const
type Cell = { [K in keyof typeof AXES]: (typeof AXES)[K][number] }

/** 預かりの置き場の中身（番号札ごとの一覧） */
function pendingList(ctx: Ctx): any[] {
  const text = ctx.sessionStorage.getItem(PENDING_POST_KEY)
  return text ? JSON.parse(text) : []
}

/** 答えの決まり（設計書の文を軸で書いたもの。画面は見ない） */
function expected(c: Cell) {
  // 開き直したとき預かりがあるか：送ったことのある預かりは残る。送っていない預かりは、変えていない形に戻すと外れる。
  // 預かりがなかったら、書きかけのまま hidden・pagehide が来たときだけ書く
  const held = c.before === 'sent' || (c.before === 'unsent' && c.input === 'dirty') || (c.before === 'none' && c.input === 'dirty' && c.event !== 'visible')
  const sent = c.before === 'sent'
  return {
    held,
    sent,
    // 戻る入力：書きかけなら B、送ったことのある預かりで変えていない形に戻したなら空の形
    form: !held ? null : c.input === 'dirty' ? B : EMPTY,
    // 送ったことのある預かりだけが期限を持つ
    expired: held && sent && c.later === 'week',
  }
}

const all = crossProduct(AXES) as Cell[]
const ROWS: Row[] = [
  { name: '書きかけ', m: { input: ['dirty'] } },
  { name: '変えていない形・同じ人', m: { input: ['clean'], person: ['same'] } },
  {
    name: '変えていない形・ログアウト',
    m: { input: ['clean'], person: ['loggedOut'] },
    impossible:
      '押せない：入力が変えていない形のときにログアウトすると、離れる確認を出さずに一覧へ移り、投稿画面が外れるので、「このまま書く」で残った画面に隠れる・閉じるは来ない（確かめ：「入力がないときは確認を出さずに一覧へ移る」）',
  },
]
const { byRow, unmatched, multi, unusedRows } = classify(all, ROWS, { timed: [], untimed: Object.keys(AXES) })
const cells = all.filter((c) => !byRow.get('変えていない形・ログアウト')!.includes(c))
const name = (c: Cell) => `${c.before}・${c.input}・${c.event}・${c.person}・${c.later}`

describe('U18・U19：投稿の送っていない書きかけ（数え方）', () => {
  it('どのマスもちょうど 1 行に当たり、流すマスの数がちょうど', () => {
    expect({ unmatched, multi, unusedRows }).toEqual({ unmatched: [], multi: [], unusedRows: [] })
    expect(all).toHaveLength(3 * 2 * 3 * 2 * 2)
    // 除くのは、変えていない形 × ログアウトの 3 × 3 × 2＝18 マス
    expect(cells).toHaveLength(72 - 18)
  })
  it('ログアウトすると、入力がないときは確認を出さずに一覧へ移る（入力があるときは確認が出る＝対）', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await open(api, me)
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await settle(6)
    expect(ctx.find('このまま書く')).toBeNull()
    expect(ctx.pathname()).toBe('/')
    const ctx2 = await open(api, me)
    await ctx2.fill(B)
    await ctx2.openMenu()
    await ctx2.press('ログアウト')
    await settle(6)
    expect(ctx2.find('このまま書く')).not.toBeNull()
  })
})

// U19 の残り：送っていない預かりの札を送ったとき（返事の全部：成功・結果が分からない・確かな失敗・札切れ）。
// 返事を 1 つ返すだけの小さな表（出来事は 1 つ）。期限の起点（送った時刻）は、送ってから 6 日と 7 日で開き直して確かめる
describe('U19：送っていない預かりの札を送ったとき', () => {
  const SEND_AT = T0 + 3 * DAY // 預けてから 3 日後に送る（預けた時刻から数えると、送ってから 4 日で 7 日になる）
  it.each(['ok', 'unsure', '400', 'expired'] as const)('%s', async (r) => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await open(api, me)
    await ctx.fill(B)
    await fire('hidden')
    const key = pendingList(ctx)[0]?.idempotencyKey
    expect(pendingList(ctx).map((e) => e.sent), '送っていない預かり（前提）').toEqual([false])
    clock.t = SEND_AT
    if (r === 'unsure') api.networkDown(isPost, { times: 1 })
    if (r === '400') api.replyError(isPost, 400, 'invalid', '入力内容を確認してください', { title: 'タイトルを確かめてください' })
    if (r === 'expired') {
      api.expireAccessTokens()
      api.expireRefreshTokens()
    }
    await ctx.press('投稿する')
    await settle(8)
    const list = pendingList(ctx)
    if (r === 'ok') {
      expect(list, '成功は外す').toEqual([])
      return
    }
    expect(list.map((e) => e.idempotencyKey), '同じ札の預かりが 1 件').toEqual([key])
    if (r === 'unsure') {
      expect(list[0].sent, '送ったものになる').toBeUndefined()
      expect(list[0].savedAt, '期限は送った時刻から').toBe(SEND_AT)
      // 送ってから 6 日：まだ使える。7 日：期限切れ（預けた時刻から数えると、どちらも期限切れになる）
      clock.t = SEND_AT + 6 * DAY
      await ctx.reload('/recipes/new')
      await settle(6)
      expect(ctx.has(PENDING_EXPIRED), '送ってから 6 日は期限内').toBe(false)
      clock.t = SEND_AT + 7 * DAY
      await ctx.reload('/recipes/new')
      await settle(6)
      expect(ctx.has(PENDING_EXPIRED), '送ってから 7 日は期限切れ').toBe(true)
    } else {
      // 確かな失敗・札切れ：この送信はサーバーに記録されていないので、送っていないまま
      expect(list[0].sent, '送っていないまま').toBe(false)
    }
  })
})

async function open(api: FakeApi, me: FakeUser) {
  return mountAt('/recipes/new', { api, user: me })
}

describe('U18・U19：投稿の送っていない書きかけ（画面に当てはめる）', () => {
  it.each(cells.map((c) => [name(c), c] as const))('%s', async (_n, c) => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await open(api, me)
    // 隠れる前の預かり
    if (c.before === 'unsent') {
      await ctx.fill(A)
      await fire('hidden')
      expect(pendingList(ctx).map((e) => e.sent), '送っていない預かり（前提）').toEqual([false])
    } else if (c.before === 'sent') {
      await ctx.fill(A)
      api.networkDown(isPost, { times: 1 })
      await ctx.press('投稿する')
      await settle(6)
      expect(pendingList(ctx), '送ったことのある預かり（前提）').toHaveLength(1)
    }
    // 出来事の時点の入力
    if (c.input === 'dirty') await ctx.fill(B)
    else if (c.before !== 'none') await ctx.fill(EMPTY)
    await settle()
    // 人：ログアウトして「このまま書く」（画面は残り、だれもログインしていない）
    if (c.person === 'loggedOut') {
      await ctx.openMenu()
      await ctx.press('ログアウト')
      await settle(6)
      if (ctx.find('このまま書く')) await ctx.press('このまま書く')
      await settle(4)
      expect(ctx.pathname(), 'このまま書く（前提）').toBe('/recipes/new')
    }
    await fire(c.event)
    const e = expected(c)
    const list = pendingList(ctx)
    expect(list.length, '預かりの数').toBe(e.held ? 1 : 0)
    // 送っていない預かりは sent: false、送ったことのある預かりは送ったもの（sent: false でない）
    if (e.held) expect(list[0].sent === false, '送っていない預かりか').toBe(!e.sent)
    const heldKey: string | undefined = list[0]?.idempotencyKey
    // 開き直す（再読み込み・OS がタブを殺したあと開き直す）
    clock.t = T0 + (c.later === 'week' ? 7 * DAY : 60 * 1000)
    await ctx.reload('/recipes/new')
    await settle(6)
    if (ctx.pathname() === '/login') await ctx.logIn(me)
    await settle(6)
    expect(ctx.pathname()).toBe('/recipes/new')
    if (!e.form) {
      expect(ctx.field('タイトル').value, '戻すものはない').toBe('')
      expect(ctx.has(PENDING_RESTORED)).toBe(false)
      return
    }
    expect(ctx.field('タイトル').value, '戻った入力').toBe(e.form.title)
    if (e.expired) {
      expect(ctx.has(PENDING_EXPIRED), '期限切れの一言').toBe(true)
    } else {
      expect(ctx.has(PENDING_EXPIRED), '送っていない預かりに期限切れの一言は出さない').toBe(false)
      if (e.form !== EMPTY) expect(ctx.has(PENDING_RESTORED), '戻したの一言').toBe(true)
    }
    // 同じ札で送る（期限切れなら新しい札）
    if (e.form === EMPTY) return // 空の形は送れない（入力の確かめで止まる）
    await ctx.press('投稿する')
    await settle(6)
    const last = api.calls.filter(isPost).at(-1)
    expect(last, '送った').toBeDefined()
    const sentKey = last!.headers['idempotency-key']
    if (e.expired) expect(sentKey, '期限切れは新しい札').not.toBe(heldKey)
    else expect(sentKey, '預かりと同じ札').toBe(heldKey)
  })
})
