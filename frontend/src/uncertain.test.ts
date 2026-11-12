// 結果が分からない失敗のあとの扱い：U1〜U12（docs/scenarios-uncertain-failure.md、画面設計書 2.2・2.4・4・5・6 節と 9 節 2026-11-13、frontend-test-contract.md の now）
// 実装より先に書いた落ちるテスト。設計書の約束（見える文言・ラベル・役割）だけで要素を探す。
//
// 時刻：Deps の now を差しかえる。harness.ts の mountAt は now を渡せないので、createCookShare を包んで
// deps に now（clock.t を返す関数）を足す（harness は変えない）。clock.t を動かして時間の経過・時計の戻りを作る。
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mountAt, settle, setValue, isDisabled, squash, type Ctx, type RecipeInput } from './testing/harness'
import { createFakeApi, MSG, type FakeApi, type FakeRequest } from './testing/fakeApi'

const clock = vi.hoisted(() => ({ t: 0 }))
vi.mock('./createCookShare', async (importOriginal) => {
  const mod = await importOriginal<typeof import('./createCookShare')>()
  return {
    ...mod,
    createCookShare: (deps: any) => mod.createCookShare({ ...deps, now: () => clock.t }),
  }
})

// 偽のサーバーの時刻（2026-11-09 09:00Z）に合わせる。札の期限（偽のサーバーが付ける exp）と食いちがわないようにするため
const T0 = Date.parse('2026-11-09T09:00:00Z')
const DAY = 24 * 60 * 60 * 1000
const SIX_DAYS = 6 * DAY

beforeEach(() => {
  clock.t = T0
})

const isPost = (r: FakeRequest) => r.method === 'POST' && r.path === '/api/recipes'
const isPut = (r: FakeRequest) => r.method === 'PUT' && /^\/api\/recipes\/\d+$/.test(r.path)
const posts = (api: FakeApi) => api.calls.filter(isPost)

// 設計書の文言
const UNCERTAIN_BANNER = '保存できたか分かりません。入力は残してあります。'
const CERTAIN_BANNER = '保存できませんでした。入力は残してあります。'
const MISMATCH = '前に書いていた内容は別のアカウントのものなので、戻しませんでした'
const EXPIRED_NOTICE = '前の投稿が保存されたか分かりません。一覧で確かめてから、もう一度「投稿する」を押してください'
const REGISTER_NOT_DONE = '登録できていませんでした。もう一度「登録する」を押してください'
const REGISTER_CUT = '通信が途中で切れました。ログインを試してください'
const DELETE_CUT = '通信が途中で切れました。削除できたか分かりません。もう一度「削除する」を押してください'
const FRAME = 'このレシピを削除しますか？'

const BASIC: RecipeInput = {
  title: '肉じゃが',
  description: 'しっかり味がしみる定番です。',
  minutes: 30,
  servings: 2,
  ingredients: [
    ['じゃがいも', '3 個'],
    ['牛肉', '200g'],
  ],
  steps: ['じゃがいもを切る', '肉を炒める'],
}

/** 2xx なのに、本文が JSON として読めない返事（無料 Wi-Fi のログイン画面など）を返す。サーバーの処理は済ませる */
const unreadableOk = (api: FakeApi, match: (r: FakeRequest) => boolean) =>
  api.intercept(match, async (_r, next) => {
    await next()
    return new Response('<html>Wi-Fi にログインしてください</html>', { status: 200, headers: { 'Content-Type': 'text/html' } })
  }, { times: 1 }) // 1 回だけ（2 回目の送り直しは、本物の返事に戻る）
/** 4xx なのに code のない返事（プロキシの HTML）。サーバーが断ったとは言えない */
const proxy403 = (api: FakeApi, match: (r: FakeRequest) => boolean) =>
  api.intercept(match, () => new Response('<html>blocked</html>', { status: 403, headers: { 'Content-Type': 'text/html' } }))

async function openNew(api: FakeApi = createFakeApi()) {
  const me = api.users[0] ?? api.seedUser()
  const ctx = await mountAt('/recipes/new', { api, user: me })
  return { api, me, ctx }
}
/** 投稿を送って、返事が消える（サーバーには保存される）ところまで */
async function postAndLoseReply(api: FakeApi, ctx: Ctx, input: RecipeInput = BASIC) {
  await ctx.fill(input)
  api.lostReply(isPost)
  await ctx.press('投稿する')
  await settle(4)
}
const emptyForm = (ctx: Ctx) => {
  const v = ctx.read()
  expect(v.title).toBe('')
  expect(v.ingredients).toEqual([['', '']])
  expect(v.steps).toEqual([['']])
}

// ------------------------------------------------------------------ U1・U10
describe('U1: 投稿の通信が切れ、再読み込みした（入力と番号札が戻る）', () => {
  it.each<[string, (api: FakeApi) => unknown, number]>([
    ['返事だけ消えた（保存済み）', (api) => api.lostReply(isPost), 1],
    ['通信切れ（届いていない）', (api) => api.networkDown(isPost), 0],
    ['500', (api) => api.replyError(isPost, 500, 'internal', MSG.server), 0],
    ['2xx なのに読めない返事（保存済み）', (api) => unreadableOk(api, isPost), 1],
  ])('U1: %s。再読み込みしても入力が戻り、「投稿する」は同じ番号札で送る。2 件にならない', async (_n, arm, savedCount) => {
    const { api, ctx } = await openNew()
    await ctx.fill(BASIC)
    arm(api)
    await ctx.press('投稿する')
    await settle(4)
    const firstKey = posts(api)[0].headers['idempotency-key']
    expect(firstKey).toBe(ctx.randomIds[0])
    expect(api.recipes).toHaveLength(savedCount)

    await ctx.reload('/recipes/new')
    // 入力が戻っている
    const v = ctx.read()
    expect(v.title).toBe('肉じゃが')
    expect(v.description).toBe('しっかり味がしみる定番です。')
    expect(v.minutes).toBe('30')
    expect(v.servings).toBe('2')
    expect(v.ingredients).toEqual([['じゃがいも', '3 個'], ['牛肉', '200g']])
    expect(v.steps).toEqual([['じゃがいもを切る'], ['肉を炒める']])
    expect(ctx.has(MISMATCH)).toBe(false)
    expect(ctx.has(EXPIRED_NOTICE)).toBe(false)
    // 自動では送らない
    await settle(6)
    expect(posts(api)).toHaveLength(1)

    await ctx.press('投稿する')
    await settle(6)
    expect(posts(api)).toHaveLength(2)
    expect(posts(api)[1].headers['idempotency-key']).toBe(firstKey) // 同じ番号札
    expect(posts(api)[1].body).toEqual(posts(api)[0].body)
    expect(api.recipes).toHaveLength(1) // 2 件にならない
    expect(ctx.pathname()).toBe(`/recipes/${api.recipes[0].id}`)
  })

  it('U1: 結果が分からない失敗の「その場で」、入力・番号札・savedAt が sessionStorage に預けられる（画面を離れていなくても）', async () => {
    const { api, ctx } = await openNew()
    await postAndLoseReply(api, ctx)
    expect(ctx.sessionStorage.holds('じゃがいもを切る')).toBe(true)
    expect(ctx.sessionStorage.holds(ctx.randomIds[0])).toBe(true)
    expect(ctx.sessionStorage.holds('savedAt')).toBe(true)
  })

  it('U1: 成功して番号札を捨てたら、預かりも空になる。もう一度投稿画面を開いても入力は戻らない', async () => {
    const { api, ctx } = await openNew()
    await postAndLoseReply(api, ctx)
    const key = ctx.randomIds[0]
    await ctx.reload('/recipes/new')
    await ctx.press('投稿する')
    await settle(6)
    expect(ctx.pathname()).toBe(`/recipes/${api.recipes[0].id}`)
    expect(ctx.sessionStorage.holds('じゃがいもを切る')).toBe(false)
    expect(ctx.sessionStorage.holds(key)).toBe(false)
    await ctx.router.push('/recipes/new')
    await settle(4)
    emptyForm(ctx)
  })

  it('U1: 戻した入力を直してから「投稿する」を押しても、同じ番号札で送る（直した内容で送る）', async () => {
    const { api, ctx } = await openNew()
    api.networkDown(isPost)
    await ctx.fill(BASIC)
    await ctx.press('投稿する')
    await settle(4)
    const firstKey = posts(api)[0].headers['idempotency-key']
    await ctx.reload('/recipes/new')
    await ctx.fill({ title: '肉じゃが（直した）' })
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(api)).toHaveLength(2)
    expect(posts(api)[1].headers['idempotency-key']).toBe(firstKey)
    expect(posts(api)[1].body.title).toBe('肉じゃが（直した）')
    expect(api.recipes).toHaveLength(1)
  })
})

describe('U10: 預けて 6 日以内なら、U1 と同じ（同じ番号札を使う）', () => {
  it.each<[string, number]>([
    ['すぐあと（0 ミリ秒。いまが savedAt と同じ時刻）', 0],
    ['1 日後', DAY],
    ['5 日と 23 時間 59 分後', SIX_DAYS - 60 * 1000],
    ['6 日ちょうど', SIX_DAYS],
  ])('U10: %s。入力と同じ番号札が戻り、期限切れの知らせは出ない', async (_n, elapsed) => {
    const { api, ctx } = await openNew()
    await postAndLoseReply(api, ctx)
    const firstKey = ctx.randomIds[0]
    clock.t = T0 + elapsed
    await ctx.reload('/recipes/new')
    expect(ctx.read().title).toBe('肉じゃが')
    expect(ctx.has(EXPIRED_NOTICE)).toBe(false)
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(api)[1].headers['idempotency-key']).toBe(firstKey)
    expect(api.recipes).toHaveLength(1)
  })
})

// ------------------------------------------------------------------ U2
describe('U2: 預けた人とちがう人がログインしている', () => {
  it('U2: 戻さずに捨て、「前に書いていた内容は別のアカウントのものなので、戻しませんでした」を出す。投稿画面は空で、前の番号札も内容も残らない', async () => {
    const { api, ctx } = await openNew()
    await postAndLoseReply(api, ctx)
    const oldKey = ctx.randomIds[0]
    const other = api.seedUser({ displayName: 'たろう' })
    // 別の人が使う端末になった：前の人の札を消して開き直す（ログイン画面へ移る）
    ctx.localStorage.clear()
    await ctx.reload('/recipes/new')
    expect(ctx.pathname()).toBe('/login')
    await ctx.logIn(other)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.has(MISMATCH)).toBe(true)
    emptyForm(ctx)
    for (const gone of ['肉じゃが', 'じゃがいもを切る', '牛肉', oldKey]) {
      expect(ctx.sessionStorage.holds(gone), gone).toBe(false)
    }
    // 別の人が書いて投稿する：前の人の番号札は使わない
    api.clearCalls()
    await ctx.fill({ title: 'たろうの卵焼き', ingredients: [['卵', '2 個']], steps: ['焼く'] })
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(api)).toHaveLength(1)
    expect(posts(api)[0].headers['idempotency-key']).toBeTruthy()
    expect(posts(api)[0].headers['idempotency-key']).not.toBe(oldKey)
  })
})

// ------------------------------------------------------------------ U3・U4
describe('U3: 通信が切れたあと誤字を直して押し直したら、1 回目は保存済みだった（中身がちがう）', () => {
  it('U3: 直した入力は捨てられず、保存済みの編集画面に引き継がれる（「自分の入力で保存する」「先に保存された内容を使う」が出る）', async () => {
    const { api, ctx } = await openNew()
    await postAndLoseReply(api, ctx)
    await ctx.fill({ title: '肉じゃが（直した版）', steps: ['じゃがいもを切る', '肉を炒める', '煮る'] })
    await ctx.press('投稿する')
    await settle(6)
    expect(api.recipes).toHaveLength(1)
    const saved = api.recipes[0]
    expect(ctx.pathname()).toBe(`/recipes/${saved.id}/edit`)
    // 409 の画面と同じ作り：2 択のボタンが出ている
    expect(ctx.find('自分の入力で保存する')).not.toBeNull()
    expect(ctx.find('先に保存された内容を使う')).not.toBeNull()
    // 直した入力が画面に残っている（入力欄の値か、見える文字のどちらか）
    expect(ctx.field('タイトル').value === '肉じゃが（直した版）' || ctx.has('肉じゃが（直した版）')).toBe(true)
  })

  it('U3: 「自分の入力で保存する」で、直した内容がそのまま保存済みのレシピに入る（保存済みの version で PUT。2 件にならない）', async () => {
    const { api, ctx } = await openNew()
    await postAndLoseReply(api, ctx)
    await ctx.fill({ title: '肉じゃが（直した版）', steps: ['じゃがいもを切る', '肉を炒める', '煮る'] })
    await ctx.press('投稿する')
    await settle(6)
    const saved = api.recipes[0]
    const savedVersion = saved.version // PUT のあとで偽サーバー側の version が進むので、先に控える
    api.clearCalls()
    await ctx.press('自分の入力で保存する')
    await settle(6)
    const puts = api.calls.filter(isPut)
    expect(puts).toHaveLength(1)
    expect(puts[0].body.version).toBe(savedVersion)
    expect(puts[0].body.title).toBe('肉じゃが（直した版）')
    expect(api.recipes).toHaveLength(1)
    expect(api.recipes[0].title).toBe('肉じゃが（直した版）')
    expect(api.recipes[0].steps).toEqual(['じゃがいもを切る', '肉を炒める', '煮る'])
    expect(ctx.pathname()).toBe(`/recipes/${saved.id}`)
  })
})

describe('U4: U3 で、中身が入力と同じ', () => {
  it('U4: そのまま成功として扱う。詳細へ移り、編集画面・「内容がちがう」の知らせは出ない', async () => {
    const { api, ctx } = await openNew()
    await postAndLoseReply(api, ctx)
    await ctx.press('投稿する')
    await settle(6)
    expect(api.recipes).toHaveLength(1)
    expect(ctx.pathname()).toBe(`/recipes/${api.recipes[0].id}`)
    expect(ctx.has('前の送信がすでに保存されていました')).toBe(false)
    expect(ctx.find('自分の入力で保存する')).toBeNull()
  })

  it('U4: 前後の空白・空の行があっても、整えた形が同じなら成功として扱う', async () => {
    const { api, ctx } = await openNew()
    await postAndLoseReply(api, ctx, {
      ...BASIC,
      title: ' 肉じゃが ',
      ingredients: [['じゃがいも', '3 個'], ['', ''], ['牛肉', '200g']],
    })
    await ctx.press('投稿する')
    await settle(6)
    expect(api.recipes).toHaveLength(1)
    expect(ctx.pathname()).toBe(`/recipes/${api.recipes[0].id}`)
    expect(ctx.find('自分の入力で保存する')).toBeNull()
  })
})

// ------------------------------------------------------------------ U5・U6・U7
const PW = 'Zx9uniquePw42'
const NEW_USER = { email: 'hanako@example.com', password: PW, username: 'hanako_1', displayName: 'はなこ' }
const isLogin = (api: FakeApi) => api.callsTo('POST /api/auth/login')
const isRegister = (api: FakeApi) => api.callsTo('POST /api/auth/register')

async function submitRegister(api: FakeApi) {
  const ctx = await mountAt('/register', { api })
  setValue(ctx.field('メールアドレス'), NEW_USER.email)
  setValue(ctx.field('ユーザー名'), NEW_USER.username)
  setValue(ctx.field('表示名'), NEW_USER.displayName)
  setValue(ctx.field('パスワード'), NEW_USER.password)
  await settle(1)
  await ctx.press('登録する')
  await settle(8)
  return ctx
}
/** パスワードが、画面の外の置き場（sessionStorage・localStorage）に書かれていない */
const expectPasswordNotStored = (ctx: Ctx) => {
  expect(ctx.sessionStorage.holds(PW)).toBe(false)
  expect(ctx.localStorage.holds(PW)).toBe(false)
}

describe('U5: 登録の通信が切れた（サーバーでは登録が済んでいた）', () => {
  it.each<[string, (api: FakeApi) => unknown]>([
    ['返事だけ消えた', (api) => api.lostReply('POST /api/auth/register')],
    ['2xx なのに読めない返事', (api) => unreadableOk(api, (r) => r.method === 'POST' && r.path === '/api/auth/register')],
  ])('U5: %s。送った同じメール・パスワードで 1 回だけログインを試し、入れたら一覧へ移る', async (_n, arm) => {
    const api = createFakeApi()
    arm(api)
    const ctx = await submitRegister(api)
    expect(api.users).toHaveLength(1) // 登録は済んでいる
    expect(isRegister(api)).toHaveLength(1) // 登録は送り直さない
    const logins = isLogin(api)
    expect(logins).toHaveLength(1) // 自動のログインは 1 回だけ（ログインのロックの回数に数えられる）
    expect(logins[0].body.email).toBe(NEW_USER.email)
    expect(logins[0].body.password).toBe(PW)
    expect(ctx.pathname()).toBe('/')
    expect(api.issued.refresh).toHaveLength(1)
    expect(ctx.localStorage.holds(api.issued.refresh[0])).toBe(true)
    expect(ctx.has('サーバーに届きませんでした')).toBe(false)
  })

  it('U5: パスワードは sessionStorage にも localStorage にも書かれない（成功したあと）', async () => {
    const api = createFakeApi()
    api.lostReply('POST /api/auth/register')
    const ctx = await submitRegister(api)
    expect(ctx.pathname()).toBe('/')
    expectPasswordNotStored(ctx)
    // 一覧から別の画面へ動いて、再読み込みしても書かれない
    await ctx.reload('/')
    expectPasswordNotStored(ctx)
  })

  it('U5: 登録が通信切れ（登録は届いていない）でも、まず同じ値で 1 回ログインを試す（結果が分からないため）', async () => {
    const api = createFakeApi()
    api.networkDown('POST /api/auth/register')
    await submitRegister(api)
    expect(isLogin(api)).toHaveLength(1)
    expect(isLogin(api)[0].body.password).toBe(PW)
  })
})

describe('U6: U5 のログインが 401（登録できていなかった）', () => {
  it.each<[string, (api: FakeApi) => unknown]>([
    ['通信切れ', (api) => api.networkDown('POST /api/auth/register')],
    ['500', (api) => api.replyError('POST /api/auth/register', 500, 'internal', MSG.server)],
  ])('U6: 登録が%s。「登録できていませんでした。もう一度「登録する」を押してください」を出し、入力は残る', async (_n, arm) => {
    const api = createFakeApi()
    arm(api)
    const ctx = await submitRegister(api)
    expect(api.users).toHaveLength(0)
    expect(ctx.has(REGISTER_NOT_DONE)).toBe(true)
    expect(ctx.pathname()).toBe('/register')
    expect(ctx.field('メールアドレス').value).toBe(NEW_USER.email)
    expect(ctx.field('ユーザー名').value).toBe(NEW_USER.username)
    expect(ctx.field('表示名').value).toBe(NEW_USER.displayName)
    // パスワード欄も残す（「もう一度「登録する」を押してください」で、打ち直さずに押せる。欄の値は画面の入力欄にあるだけで、別には持たない）
    expect(ctx.field('パスワード').value).toBe(PW)
    // ログインの 401 の文言（パスワード欄の下）は、この場面では「登録できていませんでした」に置きかわる
    expect(ctx.has(MSG.badCredentials)).toBe(false)
  })

  it('U6: ログインの試しは 1 回だけ。登録も自動では送り直さない。パスワードは持ち越さない（置き場に書かない）', async () => {
    const api = createFakeApi()
    api.networkDown('POST /api/auth/register')
    const ctx = await submitRegister(api)
    await settle(10)
    expect(isLogin(api)).toHaveLength(1)
    expect(isRegister(api)).toHaveLength(1)
    expectPasswordNotStored(ctx)
  })
})

describe('U7: U5 のログインも通信切れ・429 など', () => {
  it.each<[string, (api: FakeApi) => unknown]>([
    ['通信切れ', (api) => api.networkDown('POST /api/auth/login')],
    ['429', (api) => api.replyError('POST /api/auth/login', 429, 'too_many_requests', MSG.tooMany)],
    ['500', (api) => api.replyError('POST /api/auth/login', 500, 'internal', MSG.server)],
  ])('U7: ログインが%s。「通信が途中で切れました。ログインを試してください」を出し、2 回目の自動の試しはしない', async (_n, armLogin) => {
    const api = createFakeApi()
    api.lostReply('POST /api/auth/register') // 登録は済んでいるが、返事は消えた
    armLogin(api)
    const ctx = await submitRegister(api)
    await settle(10) // 待っても、画面が勝手に 2 回目を試さない
    expect(api.users).toHaveLength(1)
    expect(isRegister(api)).toHaveLength(1)
    expect(isLogin(api)).toHaveLength(1) // 偽のサーバーが受けたログインは 1 回だけ（2 回目なら通ってしまう）
    expect(ctx.has(REGISTER_CUT)).toBe(true)
    expect(ctx.pathname()).toBe('/register') // ログインできていないので、登録画面に留まる（一覧には移らない）
    expect(api.issued.refresh).toHaveLength(0)
    expect(ctx.has(REGISTER_NOT_DONE)).toBe(false) // 登録の結果は分からないので「できていなかった」とは言わない
    expectPasswordNotStored(ctx)
  })
})

// ------------------------------------------------------------------ U8・U9
describe('U8: 預かりの savedAt から 6 日を過ぎている', () => {
  it.each<[string, number]>([
    ['6 日と 1 ミリ秒', SIX_DAYS + 1],
    ['6 日と 1 分', SIX_DAYS + 60 * 1000],
    ['7 日', 7 * DAY],
    ['30 日', 30 * DAY],
  ])('U8: %s。番号札を使わず、期限切れの知らせを出す。入力は残す', async (_n, elapsed) => {
    const { api, ctx } = await openNew()
    await postAndLoseReply(api, ctx)
    const oldKey = ctx.randomIds[0]
    clock.t = T0 + elapsed
    await ctx.reload('/recipes/new')
    expect(ctx.has(EXPIRED_NOTICE)).toBe(true)
    // 入力は戻っている
    const v = ctx.read()
    expect(v.title).toBe('肉じゃが')
    expect(v.ingredients).toEqual([['じゃがいも', '3 個'], ['牛肉', '200g']])
    expect(v.steps).toEqual([['じゃがいもを切る'], ['肉を炒める']])
    expect(ctx.has(MISMATCH)).toBe(false)
    // 自動では送らない
    await settle(6)
    expect(posts(api)).toHaveLength(1)
    // 押すと、新しい番号札で送る（古い札は使わない）
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(api)).toHaveLength(2)
    const newKey = posts(api)[1].headers['idempotency-key']
    expect(newKey).toBeTruthy()
    expect(newKey).not.toBe(oldKey)
    expect(posts(api)[1].body).toEqual(posts(api)[0].body)
  })

  it('U8: 古い番号札は置き場に残らない', async () => {
    const { api, ctx } = await openNew()
    await postAndLoseReply(api, ctx)
    const oldKey = ctx.randomIds[0]
    clock.t = T0 + 8 * DAY
    await ctx.reload('/recipes/new')
    expect(ctx.read().title).toBe('肉じゃが') // 入力は戻した（預かりを読んだ）うえで
    expect(ctx.sessionStorage.holds(oldKey)).toBe(false) // 古い番号札は捨てている
  })
})

describe('U9: 時計が戻って、いまが savedAt より前', () => {
  it.each<[string, number]>([
    ['1 ミリ秒戻った', -1],
    ['1 分戻った', -60 * 1000],
    ['1 日戻った', -DAY],
    ['1 年戻った', -365 * DAY],
  ])('U9: %s。U8 と同じ（番号札を使わず、期限切れの知らせを出し、入力は残す）', async (_n, delta) => {
    const { api, ctx } = await openNew()
    await postAndLoseReply(api, ctx)
    const oldKey = ctx.randomIds[0]
    clock.t = T0 + delta
    await ctx.reload('/recipes/new')
    expect(ctx.has(EXPIRED_NOTICE)).toBe(true)
    expect(ctx.read().title).toBe('肉じゃが')
    await settle(6)
    expect(posts(api)).toHaveLength(1)
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(api)).toHaveLength(2)
    expect(posts(api)[1].headers['idempotency-key']).not.toBe(oldKey)
  })
})

// ------------------------------------------------------------------ U11
describe('U11: 削除の通信が切れた（詳細の画面にいる）', () => {
  async function openDetail() {
    const api = createFakeApi()
    const me = api.seedUser()
    const mine = api.seedRecipe({ author: me, title: '肉じゃが' })
    const ctx = await mountAt(`/recipes/${mine.id}`, { api, user: me })
    return { api, me, mine, ctx }
  }
  const frameButton = (ctx: Ctx, name: string) => {
    const frame = ctx.box(FRAME)
    return frame ? (Array.from(frame.querySelectorAll('button')).find((b) => squash(b.textContent ?? '') === squash(name)) as HTMLElement | undefined) : undefined
  }
  /** 確認の枠を出して（出ていなければ）、枠の中の「削除する」を押す */
  async function confirmDelete(ctx: Ctx) {
    if (!ctx.has(FRAME)) await ctx.press('削除する')
    await ctx.press(frameButton(ctx, '削除する')!)
  }
  const isDelete = 'DELETE /api/recipes/:id'

  it.each<[string, (api: FakeApi) => unknown]>([
    ['通信切れ', (api) => api.networkDown(isDelete)],
    ['500', (api) => api.replyError(isDelete, 500, 'internal', MSG.server)],
    ['返事だけ消えた', (api) => api.lostReply(isDelete)],
  ])('U11: %s。「通信が途中で切れました。削除できたか分かりません。もう一度「削除する」を押してください」を出し、詳細に残る。もう一度押せる', async (_n, arm) => {
    const { api, mine, ctx } = await openDetail()
    arm(api)
    await ctx.press('削除する')
    await ctx.press(frameButton(ctx, '削除する')!)
    await settle(4)
    expect(ctx.has(DELETE_CUT)).toBe(true)
    expect(ctx.has('削除できませんでした。もう一度お試しください')).toBe(false) // 確かな失敗の言い方は使わない
    expect(ctx.pathname()).toBe(`/recipes/${mine.id}`)
    expect(ctx.has('削除しています…')).toBe(false) // 送り終わって、押せる状態に戻った
    // もう一度押せる
    if (!ctx.has(FRAME)) await ctx.press('削除する')
    const again = frameButton(ctx, '削除する')
    expect(again).toBeTruthy()
    expect(isDisabled(again)).toBe(false)
  })

  it('U11: 通信切れのあと、もう一度押すと削除できて、一覧へ戻り「削除しました」が出る', async () => {
    const { api, ctx } = await openDetail()
    api.networkDown(isDelete)
    await confirmDelete(ctx)
    await settle(4)
    expect(ctx.has(DELETE_CUT)).toBe(true)
    await confirmDelete(ctx)
    await settle(6)
    expect(api.recipes).toHaveLength(0)
    expect(ctx.pathname()).toBe('/')
    expect(ctx.has('削除しました')).toBe(true)
  })

  it('U11: 返事だけ消えて削除は済んでいた。もう一度押すと 404 になり、今のとおり成功扱い（「すでに削除されています」を出して一覧へ）', async () => {
    const { api, ctx } = await openDetail()
    api.lostReply(isDelete)
    await confirmDelete(ctx)
    await settle(4)
    expect(api.recipes).toHaveLength(0) // サーバーでは削除済み
    expect(ctx.has(DELETE_CUT)).toBe(true)
    await confirmDelete(ctx)
    await settle(6)
    expect(ctx.has('すでに削除されています')).toBe(true)
    expect(ctx.pathname()).toBe('/')
  })

  it('U11: 4xx で code のない返事（プロキシの HTML）も結果が分からない側。確かな失敗の言い方（「削除できませんでした」）にしない', async () => {
    const { api, mine, ctx } = await openDetail()
    proxy403(api, (r) => r.method === 'DELETE')
    await confirmDelete(ctx)
    await settle(4)
    expect(ctx.has(DELETE_CUT)).toBe(true)
    expect(ctx.has('このレシピは削除できません')).toBe(false)
    expect(ctx.pathname()).toBe(`/recipes/${mine.id}`)
  })
})

// ------------------------------------------------------------------ U12
describe('U12: 帯の 1 行目', () => {
  it.each<[string, (api: FakeApi) => unknown]>([
    ['返事だけ消えた', (api) => api.lostReply(isPost)],
    ['通信切れ', (api) => api.networkDown(isPost)],
    ['500', (api) => api.replyError(isPost, 500, 'internal', MSG.server)],
    ['2xx なのに読めない返事', (api) => unreadableOk(api, isPost)],
    ['4xx で code のない返事（プロキシの HTML）', (api) => proxy403(api, isPost)],
  ])('U12: 投稿で%s。1 行目は「保存できたか分かりません。入力は残してあります。」。「保存できませんでした」とは言わず、入力は残る', async (_n, arm) => {
    const { api, ctx } = await openNew()
    await ctx.fill(BASIC)
    arm(api)
    await ctx.press('投稿する')
    await settle(4)
    expect(ctx.has(UNCERTAIN_BANNER)).toBe(true)
    expect(ctx.has('保存できませんでした')).toBe(false)
    expect(ctx.read().title).toBe('肉じゃが')
  })

  it.each<[string, number, string, Record<string, string> | undefined]>([
    ['400', 400, 'invalid', { title: MSG.titleEmpty }],
    ['403', 403, 'forbidden', undefined],
    ['422', 422, 'invalid', undefined],
  ])('U12: 投稿で本物のサーバーの %s（確かな失敗）は、今のまま「保存できませんでした。入力は残してあります。」。「保存できたか分かりません」とは言わない', async (_n, status, code, fields) => {
    const { api, ctx } = await openNew()
    await ctx.fill(BASIC)
    api.replyError(isPost, status, code, MSG.invalid, fields)
    await ctx.press('投稿する')
    await settle(4)
    expect(ctx.has(CERTAIN_BANNER)).toBe(true)
    expect(ctx.has('保存できたか分かりません')).toBe(false)
    expect(ctx.read().title).toBe('肉じゃが')
  })

  it.each<[string, (api: FakeApi) => unknown]>([
    ['返事だけ消えた', (api) => api.lostReply(isPut)],
    ['通信切れ', (api) => api.networkDown(isPut)],
    ['500', (api) => api.replyError(isPut, 500, 'internal', MSG.server)],
  ])('U12: 編集の保存でも、%s ときの 1 行目は「保存できたか分かりません。入力は残してあります。」', async (_n, arm) => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    setValue(ctx.field('タイトル'), '肉じゃが（直した）')
    await settle(1)
    arm(api)
    await ctx.press('保存する')
    await settle(4)
    expect(ctx.has(UNCERTAIN_BANNER)).toBe(true)
    expect(ctx.has('保存できませんでした')).toBe(false)
    expect(ctx.field('タイトル').value).toBe('肉じゃが（直した）')
  })

  it('U12: 編集の保存で 400（確かな失敗）は今のまま「保存できませんでした。入力は残してあります。」', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    setValue(ctx.field('タイトル'), '肉じゃが（直した）')
    await settle(1)
    api.replyError(isPut, 400, 'invalid', MSG.invalid, { title: MSG.titleLong })
    await ctx.press('保存する')
    await settle(4)
    expect(ctx.has(CERTAIN_BANNER)).toBe(true)
    expect(ctx.has('保存できたか分かりません')).toBe(false)
  })
})
