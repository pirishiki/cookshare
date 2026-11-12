// 札（トークン）とセッションの場面：F10・F11・F29（強制移動・ログアウト失敗）・F31・F32・F36（別の人のログイン）（画面設計書 2.1・2.4 節）
import { describe, it, expect } from 'vitest'
import { mountAt, settle, newTexts, textSet, squash, type Ctx } from './testing/harness'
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

/**
 * 記録を空にする（clearCalls）前に、それまでの書きこみが「札切れで断られた 1 本だけ」だったことを確かめる。
 * 記録ごと消すと、余分に送った 1 本（2 件になる元）を見のがすため。断られた 1 本を返す
 */
function expectOnly401(api: FakeApi, match: (r: FakeRequest) => boolean): FakeRequest {
  const sent = api.calls.filter(match)
  expect(sent).toHaveLength(1)
  // 送った 1 本は、使えなくなった札を付けていた（取り直しのあとのやり直しは出ていない）
  expect(api.callsTo('POST /api/auth/refresh').length).toBeLessThanOrEqual(1)
  return sent[0]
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
    // 一覧などの GET が間にいくつ入ってもよいので、GET 以外の呼び出しだけを順に比べる
    const writes = api.calls.filter((c) => c.method !== 'GET')
    expect(writes.map((c) => `${c.method} ${c.path}`)).toEqual(['POST /api/recipes', 'POST /api/auth/refresh', 'POST /api/recipes'])
    const [first, refresh, second] = writes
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

describe('F10: 取り直しは成功するのに、やり直した要求がまた 401', () => {
  it('F10: 取り直しは 1 回までで、そのあとはログイン画面へ移る（取り直しとやり直しを繰り返さない）。入力は預かる', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill(INPUT)
    // 取り直しは成功するが、投稿の要求は何度でも 401（札が効かない）
    api.replyError(isPost, 401, 'unauthorized', MSG.unauthorized, undefined, { times: Infinity })
    await ctx.press('投稿する')
    await settle(10)
    expect(api.callsTo('POST /api/auth/refresh')).toHaveLength(1)
    expect(api.calls.filter(isPost)).toHaveLength(2) // 最初の 1 本と、取り直したあとのやり直し 1 本だけ
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.has('もう一度ログインしてください')).toBe(true)
    expect(ctx.sessionStorage.holds('じゃがいもを切る')).toBe(true)
    // そのあと落ち着いている（呼び出しが増え続けない）
    const n = api.calls.length
    await settle(8)
    expect(api.calls.length).toBe(n)
    expect(api.recipes).toHaveLength(0)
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
    // 記録を空にする前に、それまでの投稿が「401 になった 1 本だけ」だったことを確かめる
    expectOnly401(api, isPost)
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
    await ctx.press('保存する')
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
    await ctx.press('保存する')
    await settle(6)
    const puts = api.calls.filter(isPut)
    expect(puts.pop()!.body.version).toBe(1)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
  })

  it('F11: ログイン画面にいる間に別の場所で編集されて version が進んでいたら、ログイン後の保存は「預かった version（1）」で送られ、409 の画面になる（新しい version で黙って上書きしない）', async () => {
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
    await ctx.press('保存する')
    await settle(6)
    expect(ctx.pathname()).toBe('/login')
    // ログイン画面にいる間に、別の場所で編集された（version が 2 になる）
    api.editBehindTheScenes(r.id, { cookingMinutes: 35 })
    await ctx.logIn(me)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
    expect(ctx.field('タイトル').value).toBe('直している途中')
    expectOnly401(api, isPut)
    api.clearCalls()
    await ctx.press('保存する')
    await settle(6)
    const puts = api.calls.filter(isPut)
    expect(puts).toHaveLength(1)
    expect(puts[0].body.version).toBe(1) // 読み直した version（2）ではなく、預かった version
    expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
    expect(ctx.has('保存する前に、別の場所で変更')).toBe(true) // 409 の画面
    expect(ctx.has('調理時間 35 分')).toBe(true)
    expect(api.recipes[0].title).toBe('肉じゃが') // サーバーの内容は上書きされていない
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

// 2.4 節：預けるときに預けた人の id も一緒に預け、同じ人がログインしたときだけ戻す。
// 預ける場所（sessionStorage）のキー名は設計書にないので、キー名は読まず、画面の動きと「値が残っているか」だけで確かめる
describe('F36: ログイン画面へ移ったあと、別の人がログインする', () => {
  const MISMATCH = '前に書いていた内容は別のアカウントのものなので、戻しませんでした'
  /** 投稿画面で書いていて、札が使えなくなってログイン画面へ移ったところまで */
  async function movedToLogin() {
    const { api, ctx, me } = await openNew()
    await ctx.fill(INPUT)
    const oldKey = ctx.randomIds[0]
    api.revokeAllSessions()
    await ctx.press('投稿する')
    await settle(6)
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.sessionStorage.holds('じゃがいもを切る')).toBe(true)
    const other = api.seedUser({ displayName: 'たろう' })
    return { api, ctx, me, other, oldKey }
  }

  it('F36: 別の人がログインしたら、預かった下書きは戻らず、「前に書いていた内容は別のアカウントのものなので、戻しませんでした」が出る。投稿画面は空', async () => {
    const { ctx, other } = await movedToLogin()
    await ctx.logIn(other)
    expect(ctx.pathname()).toBe('/recipes/new') // 行き先はそのまま（開こうとしていた画面）
    expect(ctx.has(MISMATCH)).toBe(true)
    expect(ctx.has(CONFIRM)).toBe(false)
    const v = ctx.read()
    expect(v.title).toBe('')
    expect(v.description).toBe('')
    expect(v.minutes).toBe('')
    expect(v.servings).toBe('')
    expect(v.ingredients).toEqual([['', '']])
    expect(v.steps).toEqual([['']])
  })

  it('F36: 預かった下書きは捨てられる（置き場に書いた内容も番号札も残らない）。別の人の名前で、前の人の番号札も内容も送られない', async () => {
    const { api, ctx, other, oldKey } = await movedToLogin()
    await ctx.logIn(other)
    for (const gone of ['肉じゃが', 'しっかり味がしみる定番です。', 'じゃがいも', '3 個', '牛肉', '200g', 'じゃがいもを切る', '肉を炒める', oldKey]) {
      expect(ctx.sessionStorage.holds(gone), gone).toBe(false)
    }
    expect(ctx.sessionStorage.length).toBe(0)
    // 別の人が書いて投稿する：前の人の番号札は使わない
    expectOnly401(api, isPost)
    api.clearCalls()
    await ctx.fill({ title: 'たろうの卵焼き', ingredients: [['卵', '2 個']], steps: ['焼く'] })
    await ctx.press('投稿する')
    await settle(6)
    const post = api.calls.filter(isPost)
    expect(post).toHaveLength(1)
    expect(post[0].headers['idempotency-key']).toBeTruthy()
    expect(post[0].headers['idempotency-key']).not.toBe(oldKey)
    expect(post[0].body.title).toBe('たろうの卵焼き')
    expect(api.recipes).toHaveLength(1)
    expect(api.recipes[0].authorId).toBe(other.id)
  })

  it('F36: 別の人がログインしたあと、前の人がまたログインしても、捨てた下書きは戻らない', async () => {
    const { api, ctx, me, other } = await movedToLogin()
    await ctx.logIn(other)
    expect(ctx.has(MISMATCH)).toBe(true)
    // たろうがログアウトして、みどりがログインし直す
    await ctx.router.push('/')
    await settle()
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await settle(4)
    await ctx.router.push('/login?redirect=%2Frecipes%2Fnew')
    await settle()
    await ctx.logIn(me)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.read().title).toBe('')
    expect(ctx.has(MISMATCH)).toBe(false)
    expect(api.recipes).toHaveLength(0)
  })

  it('F36: ログイン画面で再読み込みしたあとでも、別の人がログインしたら戻らず捨てられる（預けた人の id は再読み込みで消えない）', async () => {
    const { ctx, other } = await movedToLogin()
    await ctx.reload()
    expect(ctx.pathname()).toBe('/login')
    await ctx.logIn(other)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.has(MISMATCH)).toBe(true)
    expect(ctx.read().title).toBe('')
    expect(ctx.sessionStorage.length).toBe(0)
  })

  it('F36: 同じ人がログインしたら、下書きは戻り、別のアカウントの知らせは出ない。置き場は空になる', async () => {
    const { ctx, me, oldKey } = await movedToLogin()
    await ctx.logIn(me)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.has(MISMATCH)).toBe(false)
    expect(ctx.has(CONFIRM)).toBe(false)
    const v = ctx.read()
    expect(v.title).toBe('肉じゃが')
    expect(v.description).toBe('しっかり味がしみる定番です。')
    expect(v.minutes).toBe('30')
    expect(v.servings).toBe('2')
    expect(v.ingredients).toEqual([['じゃがいも', '3 個'], ['牛肉', '200g']])
    expect(v.steps).toEqual([['じゃがいもを切る'], ['肉を炒める']])
    expect(ctx.sessionStorage.length).toBe(0)
    // 番号札も戻る：そのまま投稿すると、預ける前と同じ番号札で送る
    // （ログイン画面へ移る前に送って 401 になった 1 本は数えない。F11 の同じ形のテストと同じく、ここで記録を空にする）
    // 空にする前に、それまでの投稿が「401 になった 1 本だけ」だったことを確かめる（ほかの投稿を記録ごと消して見のがさない）
    const before = expectOnly401(ctx.api, isPost)
    expect(before.headers['idempotency-key']).toBe(oldKey)
    expect(ctx.api.recipes).toHaveLength(0)
    ctx.api.clearCalls()
    const post = await (async () => {
      await ctx.press('投稿する')
      await settle(6)
      return ctx.api.calls.filter(isPost)
    })()
    expect(post).toHaveLength(1)
    expect(post[0].headers['idempotency-key']).toBe(oldKey)
  })

  it('F36: 編集画面で書いていたときも同じ。別の人がログインしたら、直していた内容は戻らず、置き場は空になる', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const other = api.seedUser({ displayName: 'たろう' })
    const r = api.seedRecipe({ author: me, title: '肉じゃが', ingredients: [{ name: 'じゃがいも', amount: '3 個' }], steps: ['切る'] })
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    await ctx.fill({ title: '直している途中' })
    api.revokeAllSessions()
    await ctx.press('保存する')
    await settle(6)
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.sessionStorage.holds('直している途中')).toBe(true)
    expectOnly401(api, isPut)
    api.clearCalls()
    await ctx.logIn(other)
    // たろうは他人のレシピを直せない（5 節）ので詳細へ移る。みどりの直していた内容はどこにも出ず、送られず、残らない
    expect(ctx.has(MISMATCH)).toBe(true) // 移った先の画面で、戻さなかった理由が出る
    expect(ctx.has('直している途中')).toBe(false)
    expect(ctx.sessionStorage.holds('直している途中')).toBe(false)
    expect(ctx.sessionStorage.length).toBe(0)
    expect(api.calls.filter(isPut)).toHaveLength(0)
    expect(api.recipes[0].title).toBe('肉じゃが')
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

  describe('再読み込みのあと（取り直しは accessToken しか返さない）でも、ログイン中の人として扱われる', () => {
    async function mine() {
      const api = createFakeApi()
      const me = api.seedUser()
      const r = api.seedRecipe({ author: me, title: '肉じゃが' })
      const other = api.seedUser({ displayName: 'たろう' })
      const theirs = api.seedRecipe({ author: other, title: '鶏のさっぱり煮' })
      const ctx = await mountAt('/', { api, user: me })
      return { api, me, r, theirs, ctx }
    }
    const headerText = (ctx: Ctx) => squash(ctx.container.querySelector('header')?.textContent ?? '')

    it('F31: ヘッダーに自分のユーザー名（表示名）が出る', async () => {
      const { ctx, me } = await mine()
      await ctx.reload('/')
      await settle(4)
      expect(headerText(ctx)).toContain(squash(me.displayName))
      expect(ctx.find('アカウントのメニュー')).not.toBeNull()
    })

    it('F31: 自分のレシピの詳細に「編集する」「削除する」が出る。他人のレシピには出ない', async () => {
      const { ctx, r, theirs } = await mine()
      await ctx.reload(`/recipes/${r.id}`)
      await settle(4)
      expect(ctx.find('編集する')).not.toBeNull()
      expect(ctx.find('削除する')).not.toBeNull()
      await ctx.reload(`/recipes/${theirs.id}`)
      await settle(4)
      expect(ctx.has('鶏のさっぱり煮')).toBe(true)
      expect(ctx.find('編集する')).toBeNull()
      expect(ctx.find('削除する')).toBeNull()
    })

    it('F31: 自分のレシピの編集画面を開いたまま再読み込みしても、編集画面が開ける（「編集できません」にならない）', async () => {
      const { ctx, r } = await mine()
      await ctx.reload(`/recipes/${r.id}/edit`)
      await settle(4)
      expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
      expect(ctx.field('タイトル').value).toBe('肉じゃが')
      expect(ctx.has('このレシピは編集できません')).toBe(false)
    })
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

  it('F32: ログアウトしたあと、古いアクセストークンを付けた要求は出ない（一覧を読み直しても、投稿画面を開こうとしても）', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    api.seedMany(3, me)
    const ctx = await mountAt('/', { api, user: me })
    const olds = [...api.issued.access]
    expect(olds.length).toBeGreaterThan(0)
    await menuLogout(ctx)
    api.clearCalls()
    await ctx.press('更新順')
    await ctx.router.push('/recipes/new')
    await settle(4)
    await ctx.router.push('/')
    await settle(4)
    expect(api.calls.length).toBeGreaterThan(0) // 一覧の読み直しは出ている
    for (const c of api.calls) {
      const auth = c.headers['authorization'] ?? ''
      for (const t of olds) expect(auth, `${c.method} ${c.path}`).not.toContain(t)
    }
    expect(api.callsTo('POST /api/auth/refresh')).toHaveLength(0) // 消した札で取り直しもしない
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

// PR③ から持ち越し（#2）：編集中に札が切れてログイン画面へ移り、その間に別のタブでレシピが削除された。
// ログインし直したとき、「見つかりませんでした」だけにして預けた直しかけを黙って消さない
describe('F40: ログイン画面にいる間に、編集していたレシピが削除された', () => {
  it('F40: ログインし直すと、「このレシピは削除されました」が出て、預けた入力が画面に残る。「新しいレシピとして投稿し直す」で引き継げる', async () => {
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
    await ctx.press('保存する')
    await settle(6)
    expect(ctx.pathname()).toBe('/login')
    api.removeBehindTheScenes(r.id) // ログイン画面にいる間に、別のタブで削除された
    await ctx.logIn(me)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
    expect(ctx.has('このレシピは削除されました')).toBe(true)
    expect(ctx.has(MSG.notFound)).toBe(false) // 「見つかりませんでした」のページに切りかえて入力を失わない
    expect(ctx.field('タイトル').value).toBe('直している途中')
    expect(ctx.sessionStorage.length).toBe(0) // 預かりは戻したので、置き場には残らない
    await ctx.press('新しいレシピとして投稿し直す')
    await settle(4)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.field('タイトル').value).toBe('直している途中')
  })
})
