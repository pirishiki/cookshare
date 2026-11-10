// 札（トークン）とセッションの場面：F10・F11・F29（強制移動・ログアウト失敗）・F31・F32（画面設計書 2.1・2.4 節）
import { describe, it, expect } from 'vitest'
import { mountAt, settle, newTexts, textSet, type Ctx } from './testing/harness'
import { createFakeApi, MSG, type FakeApi, type FakeRequest } from './testing/fakeApi'

const isPost = (r: FakeRequest) => r.method === 'POST' && r.path === '/api/recipes'
const isPut = (r: FakeRequest) => r.method === 'PUT' && /^\/api\/recipes\/\d+$/.test(r.path)
const CONFIRM = '入力が消えます。移りますか？'
const FAIL_BANNER = '保存できませんでした。入力は残してあります。'

const INPUT = {
  title: '肉じゃが',
  description: 'しっかり味がしみる定番です。',
  minutes: 30,
  servings: 2,
  ingredients: [['じゃがいも', '3 個'], ['牛肉', '200g']] as [string, string][],
  steps: ['じゃがいもを切る', '肉を炒める'],
}

async function openNew(api = createFakeApi()) {
  const me = api.users[0] ?? api.seedUser()
  const ctx = await mountAt('/recipes/new', { api, user: me })
  return { api, me, ctx }
}

describe('F10: アクセストークンが切れたとき', () => {
  it('F10: 401（unauthorized）が返ったら、画面が気づかないうちに取り直して、同じ操作（同じキー・同じ内容）をやり直す。利用者には何も見えない', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill(INPUT)
    api.expireAccessTokens()
    const refreshBefore = api.issued.refresh[0]
    await ctx.press('投稿する')
    await settle(6)
    const seq = api.calls.map((c) => `${c.method} ${c.path}`)
    expect(seq).toEqual(['POST /api/recipes', 'POST /api/auth/refresh', 'POST /api/recipes'])
    const [first, refresh, second] = api.calls
    expect(refresh.body).toEqual({ refreshToken: refreshBefore })
    expect(second.headers['authorization']).not.toBe(first.headers['authorization'])
    expect(second.headers['authorization']).toBe(`Bearer ${api.issued.access[api.issued.access.length - 1]}`)
    expect(second.headers['idempotency-key']).toBe(first.headers['idempotency-key'])
    expect(second.body).toEqual(first.body)
    expect(api.recipes).toHaveLength(1)
    expect(ctx.pathname()).toBe(`/recipes/${api.recipes[0].id}`)
    expect(ctx.has('もう一度ログインしてください')).toBe(false)
    expect(ctx.has(FAIL_BANNER)).toBe(false)
  })

  it('F10: 取り直した新しい札は、画面のメモリだけに置く（localStorage・sessionStorage には入れない）', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill(INPUT)
    api.expireAccessTokens()
    await ctx.press('投稿する')
    await settle(6)
    for (const t of api.issued.access) {
      expect(ctx.localStorage.holds(t)).toBe(false)
      expect(ctx.sessionStorage.holds(t)).toBe(false)
    }
  })

  it('F10: 取り直しが 500・通信切れのときは札を捨てない。ログイン画面へは移らず、入力は残り、直ったあとの押し直しで成功する', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill(INPUT)
    api.expireAccessTokens()
    api.networkDown('POST /api/auth/refresh')
    const before = textSet(ctx.container)
    await ctx.press('投稿する')
    await settle(6)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.localStorage.holds(api.issued.refresh[0])).toBe(true)
    expect(newTexts(before, ctx.container).length).toBeGreaterThan(0) // 何か理由が出る
    expect(ctx.read().title).toBe('肉じゃが')
    api.replyError('POST /api/auth/refresh', 500, 'server_error', MSG.server)
    await ctx.press('投稿する')
    await settle(6)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.localStorage.holds(api.issued.refresh[0])).toBe(true)
    // 直ったあと
    await ctx.press('投稿する')
    await settle(6)
    expect(api.recipes).toHaveLength(1)
    expect(ctx.pathname()).toBe(`/recipes/${api.recipes[0].id}`)
  })
})

describe('F11: 取り直しもだめ（7 日たった・ログアウト済み）', () => {
  it('F11: ログイン画面に移り「もう一度ログインしてください」。書いていた材料・手順・番号札は画面の外の置き場（sessionStorage）に預かる。この強制的な移動では確認を出さない', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill(INPUT)
    const key = ctx.randomIds[0]
    api.revokeAllSessions()
    await ctx.press('投稿する')
    await settle(6)
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.query().redirect).toBe('/recipes/new')
    expect(ctx.has('もう一度ログインしてください')).toBe(true)
    expect(ctx.has(CONFIRM)).toBe(false)
    for (const kept of ['肉じゃが', 'しっかり味がしみる定番です。', 'じゃがいも', '3 個', '牛肉', '200g', 'じゃがいもを切る', '肉を炒める', key]) {
      expect(ctx.sessionStorage.holds(kept), kept).toBe(true)
    }
    // 預けた入力は、書いた内容のまま画面に出していない（ログイン画面）
    expect(ctx.has('じゃがいもを切る')).toBe(false)
  })

  it('F11: ログインして戻り先に帰ったら、入力と番号札が元に戻り、置き場は空になる。確認は出ない。そのまま同じキーで投稿できる', async () => {
    const { api, ctx, me } = await openNew()
    await ctx.fill(INPUT)
    const key = ctx.randomIds[0]
    api.revokeAllSessions()
    await ctx.press('投稿する')
    await settle(6)
    await ctx.logIn(me)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.has(CONFIRM)).toBe(false)
    const v = ctx.read()
    expect(v.title).toBe('肉じゃが')
    expect(v.description).toBe('しっかり味がしみる定番です。')
    expect(v.minutes).toBe('30')
    expect(v.servings).toBe('2')
    expect(v.ingredients).toEqual([['じゃがいも', '3 個'], ['牛肉', '200g']])
    expect(v.steps).toEqual([['じゃがいもを切る'], ['肉を炒める']])
    expect(ctx.sessionStorage.length).toBe(0)
    api.clearCalls()
    await ctx.press('投稿する')
    await settle(6)
    const post = api.calls.filter(isPost)
    expect(post).toHaveLength(1)
    expect(post[0].headers['idempotency-key']).toBe(key)
    expect(api.recipes).toHaveLength(1)
  })

  it('F11・F29: 編集画面でも同じ。読んだ version も預かり、ログイン後は変更中の内容に戻って、その version で保存できる', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({
      author: me,
      title: '肉じゃが',
      cookingMinutes: 30,
      servings: 2,
      ingredients: [{ name: 'じゃがいも', amount: '3 個' }],
      steps: ['切る'],
    })
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    await ctx.fill({ title: '直している途中' })
    api.revokeAllSessions()
    await ctx.press(ctx.submitButton())
    await settle(6)
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.has('もう一度ログインしてください')).toBe(true)
    expect(ctx.has(CONFIRM)).toBe(false)
    expect(ctx.sessionStorage.holds('直している途中')).toBe(true)
    await ctx.logIn(me)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
    expect(ctx.has(CONFIRM)).toBe(false)
    expect(ctx.field('タイトル').value).toBe('直している途中')
    expect(ctx.sessionStorage.length).toBe(0)
    await ctx.press(ctx.submitButton())
    await settle(6)
    const puts = api.calls.filter(isPut)
    expect(puts.pop()!.body.version).toBe(1)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
  })

  it('F11: 何も入力していないときは、預けるものはなく、ログインしたら戻り先の画面が空のまま開く', async () => {
    const { api, ctx, me } = await openNew()
    api.revokeAllSessions()
    await ctx.router.push('/')
    await settle()
    await ctx.press('＋ 投稿')
    expect(ctx.pathname()).toBe('/login')
    await ctx.logIn(me)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.read().title).toBe('')
  })
})

describe('F31: 再読み込み・開き直しのあともログインが続く（7 日以内）', () => {
  it('F31: ログインすると、リフレッシュトークンは localStorage に入り、アクセストークンはどちらの storage にも入らない', async () => {
    const { api, ctx } = await openNew()
    expect(ctx.localStorage.holds(api.issued.refresh[0])).toBe(true)
    for (const t of api.issued.access) {
      expect(ctx.localStorage.holds(t)).toBe(false)
      expect(ctx.sessionStorage.holds(t)).toBe(false)
    }
  })

  it('F31: 再読み込みすると、リフレッシュトークンで取り直してログインしたままになる（「＋ 投稿」が出て「ログイン」は出ない）', async () => {
    const { api, ctx } = await openNew()
    api.clearCalls()
    await ctx.reload('/')
    await settle(4)
    const refresh = api.callsTo('POST /api/auth/refresh')
    expect(refresh).toHaveLength(1)
    expect(refresh[0].body).toEqual({ refreshToken: api.issued.refresh[0] })
    expect(ctx.find('＋ 投稿')).not.toBeNull()
    expect(ctx.find('ログイン')).toBeNull()
    for (const t of api.issued.access) expect(ctx.localStorage.holds(t)).toBe(false)
  })

  it('F31: 投稿画面を開いたまま再読み込みしても、ログイン画面へ弾かれずに投稿画面にとどまる（取り直しを待ってから判断する）', async () => {
    const { ctx } = await openNew()
    await ctx.reload('/recipes/new')
    await settle(4)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.field('タイトル')).toBeTruthy()
  })

  it('F31: 再読み込みのあと、投稿もできる（取り直したアクセストークンで送る）', async () => {
    const { api, ctx } = await openNew()
    await ctx.reload('/recipes/new')
    await settle(4)
    await ctx.fill(INPUT)
    await ctx.press('投稿する')
    await settle(6)
    expect(api.recipes).toHaveLength(1)
    const post = api.calls.filter(isPost)
    expect(post[0].headers['authorization']).toBe(`Bearer ${api.issued.access[api.issued.access.length - 1]}`)
  })

  it('F31: 7 日たっていたら（リフレッシュトークンが使えない）開き直したあとはログアウトの状態。投稿画面を開くとログイン画面へ', async () => {
    const { api, ctx } = await openNew()
    api.expireRefreshTokens()
    await ctx.reload('/')
    await settle(4)
    expect(ctx.find('ログイン')).not.toBeNull()
    expect(ctx.find('＋ 投稿')).toBeNull()
    await ctx.router.push('/recipes/new')
    await settle()
    expect(ctx.pathname()).toBe('/login')
  })

  it('F31: 開き直したとき取り直しが通信切れ・500でも、リフレッシュトークンは捨てない（次の開き直しで使える）', async () => {
    const { api, ctx } = await openNew()
    const rt = api.issued.refresh[0]
    api.networkDown('POST /api/auth/refresh')
    await ctx.reload('/')
    await settle(4)
    expect(ctx.localStorage.holds(rt)).toBe(true)
    api.replyError('POST /api/auth/refresh', 500, 'server_error', MSG.server)
    await ctx.reload('/')
    await settle(4)
    expect(ctx.localStorage.holds(rt)).toBe(true)
    await ctx.reload('/')
    await settle(4)
    expect(ctx.find('＋ 投稿')).not.toBeNull()
  })
})

describe('F32: ログアウト', () => {
  async function menuLogout(ctx: Ctx) {
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await settle(4)
  }

  it.each(['desktop', 'mobile'] as const)('F32: ログアウトすると（%s）、リフレッシュトークンをサーバーに送って失効させ、画面の両方の札が消える。「ログイン」が出て、投稿画面は開けなくなる', async (viewport) => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/', { api, user: me, viewport })
    const rt = api.issued.refresh[0]
    await menuLogout(ctx)
    const logout = api.callsTo('POST /api/auth/logout')
    expect(logout).toHaveLength(1)
    expect(logout[0].body).toEqual({ refreshToken: rt })
    expect(ctx.localStorage.holds(rt)).toBe(false)
    expect(ctx.find('ログイン')).not.toBeNull()
    expect(ctx.find('＋ 投稿')).toBeNull()
    expect(ctx.has('サーバーに伝えられませんでした')).toBe(false)
    // 画面のメモリの札も消えている：投稿画面を開こうとするとログイン画面へ。取り直しにも使えない
    await ctx.router.push('/recipes/new')
    await settle()
    expect(ctx.pathname()).toBe('/login')
    // 再読み込みしてもログアウトのまま
    await ctx.reload('/')
    await settle(4)
    expect(ctx.find('ログイン')).not.toBeNull()
  })

  it('F29: ログアウトの送信が通信切れで失敗しても、画面の札は必ず消してログアウトの状態にし、「ログアウトしました。ただし、サーバーに伝えられませんでした（7 日で自動的に使えなくなります）」と一言出す', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/', { api, user: me })
    const rt = api.issued.refresh[0]
    api.networkDown('POST /api/auth/logout')
    await menuLogout(ctx)
    expect(ctx.has('ログアウトしました。ただし、サーバーに伝えられませんでした（7 日で自動的に使えなくなります）')).toBe(true)
    expect(ctx.localStorage.holds(rt)).toBe(false)
    expect(ctx.find('ログイン')).not.toBeNull()
    expect(ctx.find('＋ 投稿')).toBeNull()
  })

  it('F29: ログアウトの送信が 500 でも同じ（札は消え、一言が出る）', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/', { api, user: me })
    const rt = api.issued.refresh[0]
    api.replyError('POST /api/auth/logout', 500, 'server_error', MSG.server)
    await menuLogout(ctx)
    expect(ctx.has('サーバーに伝えられませんでした')).toBe(true)
    expect(ctx.localStorage.holds(rt)).toBe(false)
    expect(ctx.find('＋ 投稿')).toBeNull()
  })

  it('F32: 別のタブでログアウト済みなら、このタブの次の操作で取り直しが 401 になり、ログイン画面へ移る（F11）。入力は預かる', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill(INPUT)
    api.revokeAllSessions() // 別のタブでのログアウト
    await ctx.press('投稿する')
    await settle(6)
    expect(api.callsTo('POST /api/auth/refresh')).toHaveLength(1)
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.has('もう一度ログインしてください')).toBe(true)
    expect(ctx.sessionStorage.holds('じゃがいもを切る')).toBe(true)
    expect(api.recipes).toHaveLength(0)
  })
})
