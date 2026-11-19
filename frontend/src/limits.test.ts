// 上限（L1〜L4）の 429 を、画面が正しく受ける場面：LF1〜LF13（docs/scenarios-limits.md 5 節。LM32・LM33 の画面側）
// 決まりの本体は docs/api-design-limits.md の 3 節（返事の形）と 8 節（画面）。この表の文言は 3 節の表の detail と同じ。
// 画面は detail をそのまま出す（同じ文を別に持たない）。LF3 が、サーバー（backend/limits.go）・テスト・画面の 3 点を比べる。
import { readFileSync, readdirSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { mountAt, settle, setValue, isDisabled, isHidden, squash, type Ctx, type RecipeInput } from './testing/harness'
import { createFakeApi, isCreateCall, type FakeApi } from './testing/fakeApi'
import { ApiError, NetworkError, SessionExpiredError } from './session'
import { isUncertain, leftSaveMessage, FAIL_BANNER, UNSURE_BANNER } from './saveError'

// ---------------------------------------------------------------- 3 節の表（サーバーの detail）
const LIMITS = {
  storage_full: 'いま、保存の場所がいっぱいで、新しい登録・投稿を受け付けられません。運営が対応するまで、しばらくお待ちください',
  recipe_limit: '1 人が持てるレシピは 200 件までです。いらないレシピを削除してから、もう一度投稿してください',
  post_rate: '短い間に、たくさん投稿されました。1 時間に投稿できるのは 30 件までです。しばらくしてから、もう一度投稿してください',
  signup_rate: 'いま、登録が混み合っています。しばらくしてから、もう一度登録してください',
} as const
type Code = keyof typeof LIMITS
const POST_CODES: Code[] = ['storage_full', 'recipe_limit', 'post_rate']
const REGISTER_CODES: Code[] = ['storage_full', 'signup_rate']

const REGISTER_CUT = '通信が途中で切れました。ログインを試してください'
const REGISTER_NOT_DONE = '登録できていませんでした。もう一度「登録する」を押してください'
const PENDING_RESTORED = '前に書いていた内容を戻しました'
const CONFLICT = '元のレシピが先に更新されました。入力は残してあります'
const POST_AS_NEW = '新しいレシピとして投稿する'

const isPost = isCreateCall
const isRegisterCall = (r: { method: string; path: string }) => r.method === 'POST' && r.path === '/api/auth/register'
const isLoginCall = (r: { method: string; path: string }) => r.method === 'POST' && r.path === '/api/auth/login'
const REGISTER = 'POST /api/auth/register'

/** 429 を 1 回返す（サーバーと同じ：状態は変えず、番号札も記録しない。fakeApi は成功したときだけ番号札を覚える） */
const limit = (api: FakeApi, code: Code, match: Parameters<FakeApi['replyError']>[0], times = 1) =>
  api.replyError(match, 429, code, LIMITS[code], undefined, { times })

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

/** 見えている role="alert" の帯の文字（空白をつぶす） */
const alerts = (ctx: Ctx) =>
  Array.from(ctx.container.querySelectorAll<HTMLElement>('[role="alert"]'))
    .filter((e) => !isHidden(e))
    .map((e) => squash(e.textContent ?? ''))
    .join('|')
const inAlert = (ctx: Ctx, text: string) => alerts(ctx).includes(squash(text))

async function openNew() {
  const api = createFakeApi()
  const me = api.seedUser()
  const ctx = await mountAt('/recipes/new', { api, user: me })
  await ctx.fill(BASIC)
  return { api, me, ctx }
}
async function openArrange() {
  const api = createFakeApi()
  const me = api.seedUser()
  const other = api.seedUser({ email: 'other@example.com', username: 'other_1', displayName: 'ほかの人' })
  const parent = api.seedRecipe({ author: other, title: '親の肉じゃが', ingredients: [{ name: 'じゃがいも', amount: '3 個' }], steps: ['切る'] })
  const ctx = await mountAt(`/recipes/new?parent=${parent.id}`, { api, user: me })
  await settle(4)
  return { api, me, parent, ctx }
}
const posts = (api: FakeApi) => api.calls.filter(isPost)

// ================================================================ 投稿（新規）
describe('LF1: 新規の投稿が 429（3 つの code）', () => {
  it.each(POST_CODES)('LF1: %s：帯に detail がそのまま出る・入力は残る・押し直せる・預かりに入れない', async (code) => {
    const { api, ctx } = await openNew()
    limit(api, code, isPost)
    await ctx.press('投稿する')
    await settle(4)
    expect(inAlert(ctx, FAIL_BANNER)).toBe(true) // 確かな失敗の 1 行目
    expect(inAlert(ctx, LIMITS[code])).toBe(true) // サーバーの detail がそのまま
    expect(ctx.has(UNSURE_BANNER)).toBe(false) // 「分かりません」とは言わない
    expect(ctx.has('保存できたか分かりません')).toBe(false)
    expect(ctx.read().title).toBe('肉じゃが') // 入力は消えない
    expect(ctx.read().steps).toEqual([['じゃがいもを切る'], ['肉を炒める']])
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(isDisabled(ctx.get('投稿する'))).toBe(false) // 押せる形に戻る
    expect(ctx.has('送っています…')).toBe(false)
    expect(api.recipes).toHaveLength(0)
    // サーバーが断ったのは確か（保存されていない）ので、結果が分からない失敗の預かりには入れない
    expect(ctx.sessionStorage.holds('じゃがいもを切る')).toBe(false)
  })
})

// ================================================================ アレンジ付きの投稿
describe('LF2: アレンジ付きの投稿が 429（3 つの code）。409 の「親が変わった」の分岐に入らない', () => {
  it.each(POST_CODES)('LF2: %s：帯に detail・親の欄と入力は残る・409 の帯もボタンも出ない・押し直せる', async (code) => {
    const { api, ctx, parent } = await openArrange()
    expect(ctx.read().title).toBe('親の肉じゃが')
    limit(api, code, isPost)
    await ctx.press('投稿する')
    await settle(4)
    expect(inAlert(ctx, FAIL_BANNER)).toBe(true)
    expect(inAlert(ctx, LIMITS[code])).toBe(true)
    // 409（親が変わった）・404・400 の赤の帯には入らない
    expect(ctx.has(CONFLICT)).toBe(false)
    expect(ctx.has('最新の元に合わせて書き直す')).toBe(false)
    expect(ctx.buttons(POST_AS_NEW)).toHaveLength(0)
    expect(ctx.has('元のレシピが見つかりませんでした')).toBe(false)
    expect(ctx.has('元のレシピの情報が正しくありません')).toBe(false)
    // 「アレンジして作ります」の橙の帯は残り、入力は消えない
    expect(ctx.has('「親の肉じゃが」をアレンジして作ります')).toBe(true)
    expect(ctx.read().title).toBe('親の肉じゃが')
    expect(isDisabled(ctx.get('投稿する'))).toBe(false)
    expect(ctx.has('送っています…')).toBe(false)
    expect(ctx.sessionStorage.holds('parentRecipeId')).toBe(false) // 確かな失敗：預かりに入れない
    // 押し直すと、親の欄が付いた同じ形で送られ、アレンジとして保存される
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(api)).toHaveLength(2)
    expect(posts(api)[1].body.parentRecipeId).toBe(parent.id)
    expect(posts(api)[1].body).toEqual(posts(api)[0].body)
    expect(api.recipes).toHaveLength(2) // 親 1 件＋できた子 1 件
  })
})

// ================================================================ 文言は 1 か所（サーバーの detail）
describe('LF3: 4 つの文は、サーバー（backend/limits.go）・設計書・テストで同じで、画面のコードには持たない', () => {
  const goSrc = readFileSync(`${__dirname}/../../backend/limits.go`, 'utf8')
  const design = readFileSync(`${__dirname}/../../docs/api-design-limits.md`, 'utf8')

  it.each(Object.keys(LIMITS) as Code[])('LF3: %s の文が、設計書の表と backend/limits.go にそのままある', (code) => {
    expect(design.includes(LIMITS[code])).toBe(true)
    expect(goSrc.includes(`"${LIMITS[code]}"`)).toBe(true)
  })

  it('LF3: 画面のコード（src の .ts・.vue。テスト以外）に、4 つの文の写しがない（detail をそのまま出す）', () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? (e.name === 'testing' ? [] : walk(`${dir}/${e.name}`)) : /\.(ts|vue)$/.test(e.name) && !/\.test\.ts$/.test(e.name) ? [`${dir}/${e.name}`] : [],
      )
    for (const f of walk(__dirname)) {
      const src = readFileSync(f, 'utf8')
      for (const text of Object.values(LIMITS)) expect(src.includes(text), `${f}: ${text.slice(0, 12)}`).toBe(false)
    }
  })
})

// ================================================================ 送り直し・2 回押し
describe('LF4〜LF6: 断られたあとの送り直し（番号札）', () => {
  it('LF4: 断られたあとも番号札は同じまま（新しい札にしない）。直したあとの送り直しは 1 件だけ作られる（LM30 の画面側）', async () => {
    const { api, ctx } = await openNew()
    limit(api, 'recipe_limit', isPost)
    await ctx.press('投稿する')
    await settle(4)
    expect(ctx.randomIds).toHaveLength(1)
    // 「1 件削除したあと」に当たる：サーバーが通す状態（偽のサーバーは 429 を 1 回だけ返し、次からは通す）
    await ctx.press('投稿する')
    await settle(6)
    const keys = posts(api).map((p) => p.headers['idempotency-key'])
    expect(keys).toHaveLength(2)
    expect(keys[1]).toBe(keys[0]) // 断られた札はサーバーが覚えていないので、同じ札で送り直してよい（普通の新しい投稿になる）
    expect(ctx.randomIds).toHaveLength(1) // 札を作り直していない
    expect(api.recipes).toHaveLength(1)
    expect(ctx.pathname()).toBe(`/recipes/${api.recipes[0].id}`)
  })

  it.each(POST_CODES)('LF5: %s で断られたあと、続けて 2 回押しても 1 件だけ（送っている間は押せない）', async (code) => {
    const { api, ctx } = await openNew()
    limit(api, code, isPost)
    await ctx.press('投稿する')
    await settle(4)
    const gate = api.hold(isPost)
    await ctx.press('投稿する')
    const sending = ctx.get('送っています…')
    expect(isDisabled(sending)).toBe(true)
    await ctx.press(sending)
    await ctx.press(sending)
    expect(posts(api)).toHaveLength(2) // 断られた 1 回＋送っている 1 回（押し直した分は送らない）
    gate.release()
    await settle(6)
    expect(api.recipes).toHaveLength(1)
    expect(posts(api)).toHaveLength(2)
  })

  it('LF5: 断られ続けても（2 回とも 429）、そのつど押せる形に戻り、入力は残る。どこかで通れば 1 件', async () => {
    const { api, ctx } = await openNew()
    limit(api, 'post_rate', isPost, 2)
    await ctx.press('投稿する')
    await settle(4)
    await ctx.press('投稿する')
    await settle(4)
    expect(posts(api)).toHaveLength(2)
    expect(inAlert(ctx, LIMITS.post_rate)).toBe(true)
    expect(ctx.read().title).toBe('肉じゃが')
    expect(isDisabled(ctx.get('投稿する'))).toBe(false)
    await ctx.press('投稿する')
    await settle(6)
    expect(api.recipes).toHaveLength(1)
    expect(new Set(posts(api).map((p) => p.headers['idempotency-key'])).size).toBe(1)
  })

  it('LF6: アレンジでも、断られたあとの送り直しは同じ札・同じ本文で、1 件だけ作られる', async () => {
    const { api, ctx } = await openArrange()
    limit(api, 'recipe_limit', isPost)
    await ctx.press('投稿する')
    await settle(4)
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(api)).toHaveLength(2)
    expect(posts(api)[1].headers['idempotency-key']).toBe(posts(api)[0].headers['idempotency-key'])
    expect(api.recipes).toHaveLength(2) // 親 1 件＋子 1 件
  })
})

// ================================================================ 預かり（書きかけ）
describe('LF7: 預かり（結果が分からない失敗のあとの書きかけ）は、429 で消えない（LM33 の画面側）', () => {
  it('LF7: 通信切れで預かる→押し直して 429→預かりは残り、開き直すと入力が戻って、同じ札で送れて 1 件', async () => {
    const { api, ctx } = await openNew()
    api.networkDown(isPost)
    await ctx.press('投稿する')
    await settle(4)
    expect(ctx.has(UNSURE_BANNER)).toBe(true)
    const key = posts(api)[0].headers['idempotency-key']
    expect(ctx.sessionStorage.holds('じゃがいもを切る')).toBe(true)
    // 押し直したら 429（前の送信は届いていなかった）
    limit(api, 'recipe_limit', isPost)
    await ctx.press('投稿する')
    await settle(4)
    expect(inAlert(ctx, LIMITS.recipe_limit)).toBe(true)
    expect(inAlert(ctx, FAIL_BANNER)).toBe(true)
    expect(ctx.sessionStorage.holds('じゃがいもを切る')).toBe(true) // 預かりは消えない
    expect(ctx.sessionStorage.holds(key)).toBe(true)
    // 画面を開き直す：入力が戻る
    await ctx.reload('/recipes/new')
    await settle(4)
    expect(ctx.has(PENDING_RESTORED)).toBe(true)
    expect(ctx.read().title).toBe('肉じゃが')
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(api)[posts(api).length - 1].headers['idempotency-key']).toBe(key)
    expect(api.recipes).toHaveLength(1)
    expect(ctx.sessionStorage.holds('じゃがいもを切る')).toBe(false) // 成功したので外れる
  })

  it('LF7: 429 だけで終わった書きかけは、開き直すと消える（確かな失敗は預かりに入れない。入力は画面に残るため）', async () => {
    const { api, ctx } = await openNew()
    limit(api, 'post_rate', isPost)
    await ctx.press('投稿する')
    await settle(4)
    expect(ctx.sessionStorage.holds('じゃがいもを切る')).toBe(false)
    expect(api.recipes).toHaveLength(0)
  })
})

// ================================================================ 429 と結果が分からない失敗を取りちがえない
describe('LF8: 429 と結果が分からない失敗の見分け（isUncertain）', () => {
  it('LF8: 429（code あり）は確かな失敗。code のない 429（途中の機械の HTML）・5xx・通信切れは結果が分からない', async () => {
    expect(isUncertain(new ApiError(429, 'recipe_limit', LIMITS.recipe_limit, {}, {}))).toBe(false)
    expect(isUncertain(new ApiError(500, 'internal', 'x', {}, {}))).toBe(true)
    expect(isUncertain(new ApiError(503, 'unavailable', 'x', {}, {}))).toBe(true)
    expect(isUncertain(new NetworkError())).toBe(true)
    expect(isUncertain(new SessionExpiredError())).toBe(false)
  })

  it('LF8: 画面でも：code のない 429（HTML）は「保存できたか分かりません」（対）。サーバーの 429 は「保存できませんでした」', async () => {
    const { api, ctx } = await openNew()
    api.replyHtml(isPost, 429)
    await ctx.press('投稿する')
    await settle(4)
    expect(ctx.has(UNSURE_BANNER)).toBe(true)
    expect(ctx.has('保存できませんでした。入力は残してあります。')).toBe(false)
    expect(ctx.sessionStorage.holds('じゃがいもを切る')).toBe(true) // 結果が分からないので預かる
    expect(ctx.has('分かりません') || inAlert(ctx, '分かりません')).toBe(true)
  })

  it('LF8: 500 の帯は「分かりません」のまま（対。429 の変更で壊れていない）', async () => {
    const { api, ctx } = await openNew()
    api.replyError(isPost, 500, 'internal', 'サーバーでエラーが起きました')
    await ctx.press('投稿する')
    await settle(4)
    expect(ctx.has(UNSURE_BANNER)).toBe(true)
    expect(ctx.has('保存できませんでした。入力は残してあります。')).toBe(false)
  })
})

// ================================================================ 送っている間に離れた
describe('LF9: 送っている間に別の画面へ移ったあとに 429 が届く', () => {
  async function sendingThenLeave() {
    const { api, ctx } = await openNew()
    const gate = api.hold(isPost)
    await ctx.press('投稿する')
    const nav = ctx.router.push('/')
    await settle()
    await ctx.press('移る')
    await nav
    await settle(2)
    return { api, ctx, gate }
  }

  it.each(POST_CODES)('LF9: %s：いまの画面に「…は保存できませんでした」と理由（detail）が出る（理由の出ない失敗にしない）', async (code) => {
    const { api, ctx, gate } = await sendingThenLeave()
    gate.respond(429, { code, detail: LIMITS[code] })
    await settle(8)
    expect(ctx.pathname()).toBe('/')
    expect(ctx.has('「肉じゃが」は保存できませんでした')).toBe(true)
    expect(ctx.has(LIMITS[code])).toBe(true)
    expect(ctx.has('確かめられませんでした')).toBe(false)
    expect(api.recipes).toHaveLength(0)
  })

  it('LF9: leftSaveMessage：429 は detail を足す。400 などは今までどおり（detail を足さない）。5xx は確かめられませんでした', () => {
    const e429 = new ApiError(429, 'post_rate', LIMITS.post_rate, {}, {})
    expect(leftSaveMessage(e429, '肉じゃが', 'new')).toBe(`「肉じゃが」は保存できませんでした。${LIMITS.post_rate}`)
    expect(leftSaveMessage(new ApiError(400, 'invalid', '入力内容を確認してください', {}, {}), '肉じゃが', 'new')).toBe('「肉じゃが」は保存できませんでした')
    expect(leftSaveMessage(new ApiError(500, 'internal', 'x', {}, {}), '肉じゃが', 'new')).toContain('確かめられませんでした')
  })
})

// ================================================================ 登録
const NEW_USER = { email: 'taro@example.com', password: 'password1', username: 'taro_1', displayName: 'たろう' }
async function openRegister(api: FakeApi = createFakeApi()) {
  const ctx = await mountAt('/register', { api })
  setValue(ctx.field('メールアドレス'), NEW_USER.email)
  setValue(ctx.field('ユーザー名'), NEW_USER.username)
  setValue(ctx.field('表示名'), NEW_USER.displayName)
  setValue(ctx.field('パスワード'), NEW_USER.password)
  await settle(1)
  return { api, ctx }
}
const registerCalls = (api: FakeApi) => api.calls.filter(isRegisterCall)

describe('LF10: 登録が 429（storage_full・signup_rate）', () => {
  it.each(REGISTER_CODES)('LF10: %s：理由（detail）が出る・入力は全部残る・押し直せる・「ログインを試してください」には入らない', async (code) => {
    const { api, ctx } = await openRegister()
    limit(api, code, REGISTER)
    await ctx.press('登録する')
    await settle(8)
    expect(inAlert(ctx, LIMITS[code])).toBe(true)
    // 登録は済んでいない：結果が分からない失敗の扱い・自動ログインには入らない
    expect(ctx.has(REGISTER_CUT)).toBe(false)
    expect(ctx.has(REGISTER_NOT_DONE)).toBe(false)
    expect(ctx.has('ログインしてください')).toBe(false)
    expect(ctx.has('ログインはこちら')).toBe(false) // メール重複（409）の案内も出さない
    expect(api.calls.filter(isLoginCall)).toHaveLength(0)
    expect(registerCalls(api)).toHaveLength(1)
    expect(api.users).toHaveLength(0)
    expect(ctx.pathname()).toBe('/register')
    // 入力は残す（パスワードも：待てば通るので、打ち直させない）
    expect(ctx.field('メールアドレス').value).toBe(NEW_USER.email)
    expect(ctx.field('ユーザー名').value).toBe(NEW_USER.username)
    expect(ctx.field('表示名').value).toBe(NEW_USER.displayName)
    expect(ctx.field('パスワード').value).toBe(NEW_USER.password)
    expect(isDisabled(ctx.get('登録する'))).toBe(false)
    expect(ctx.has('送っています…')).toBe(false)
    // パスワードは画面の外（sessionStorage・localStorage）に書かない
    expect(ctx.sessionStorage.holds(NEW_USER.password)).toBe(false)
    expect(ctx.localStorage.holds(NEW_USER.password)).toBe(false)
  })

  it('LF11: 429 のあと押し直すと通り、登録されて一覧へ。登録は 1 人だけ（送るのは 2 回）', async () => {
    const { api, ctx } = await openRegister()
    limit(api, 'signup_rate', REGISTER)
    await ctx.press('登録する')
    await settle(6)
    await ctx.press('登録する')
    await settle(10)
    expect(registerCalls(api)).toHaveLength(2)
    expect(api.users).toHaveLength(1)
    expect(ctx.pathname()).toBe('/')
  })

  it('LF11: 429 のあと続けて 2 回押しても、送っている間は押せず、登録は 1 人だけ', async () => {
    const { api, ctx } = await openRegister()
    limit(api, 'signup_rate', REGISTER)
    await ctx.press('登録する')
    await settle(6)
    const gate = api.hold(isRegisterCall)
    await ctx.press('登録する')
    const sending = ctx.get('送っています…')
    await ctx.press(sending)
    await ctx.press(sending)
    expect(registerCalls(api)).toHaveLength(2)
    gate.release()
    await settle(10)
    expect(api.users).toHaveLength(1)
  })

  it('LF12: 自動ログインの途中の 429（登録は済んでいる）とは混ぜない：登録は 1 回で、「ログインを試してください」を出す（対）', async () => {
    const api = createFakeApi()
    api.lostReply(REGISTER) // 登録は済んでいるが返事は消えた
    api.replyError('POST /api/auth/login', 429, 'too_many_requests', 'ログインの失敗が続いたため、しばらく待ってからやり直してください')
    const { ctx } = await openRegister(api)
    await ctx.press('登録する')
    await settle(10)
    expect(registerCalls(api)).toHaveLength(1)
    expect(api.users).toHaveLength(1) // 登録は済んでいる
    expect(ctx.has(REGISTER_CUT)).toBe(true)
  })

  it.each(REGISTER_CODES)('LF13: 送っている間に別の画面へ移ったあとに 429（%s）が届く：いまの画面に理由（detail）が出る', async (code) => {
    const { api, ctx } = await openRegister()
    const gate = api.hold(isRegisterCall)
    await ctx.press('登録する')
    await ctx.router.push('/login')
    await settle(4)
    gate.respond(429, { code, detail: LIMITS[code] })
    await settle(8)
    expect(ctx.has(LIMITS[code])).toBe(true)
    expect(api.users).toHaveLength(0)
  })

  it('LF13: 5xx は今までどおり、ログインを試す側（対。429 の変更で壊れていない）', async () => {
    const api = createFakeApi()
    api.replyError(REGISTER, 500, 'internal', 'サーバーでエラーが起きました')
    const { ctx } = await openRegister(api)
    await ctx.press('登録する')
    await settle(10)
    // 登録は済んでいないので、自動のログインは 401 → 「登録できていませんでした」
    expect(ctx.has(REGISTER_NOT_DONE)).toBe(true)
    expect(registerCalls(api)).toHaveLength(1)
  })
})

