// アレンジして作る画面（PR⑬）：直しの差分の再レビュー（推奨 A〜D の画面側）。落ちるテストを先に書いた
// A：親の読み込みの間に人が変わった（switched）とき、印を「もう一度読み込む」へ（body に飛ばさない）
// B：別の人がログイン中に「もう一度読み込む」を何度押しても、ログイン画面用の預かりの入力が消えない
// D：分岐を通すテスト（/recipes/new で detached を戻す・openParent の switched・retry のログアウト後〈預かりあり・なし〉・
//    rewrite の「返事に parent なし」かつ人が変わった）
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, type Ctx, type RecipeInput } from './testing/harness'
import { createFakeApi, isCreateCall, isDetailGet, MSG, type FakeApi, type FakeRecipe, type FakeUser } from './testing/fakeApi'
import { COOKSHARE } from './context'
import type { CookShare } from './context'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.restoreAllMocks()
})

const RETRY = 'もう一度読み込む'
const REWRITE = '最新の元に合わせて書き直す'
const RESTORED = '前に書いていた内容を戻しました'
const SWITCHED = 'ログインが切りかわったため、読み込んだ内容は使いませんでした。もう一度お試しください'
const PARENT_FIELDS = ['parentRecipeId', 'parentVersion', 'parentCopy'] as const
const active = () => document.activeElement as HTMLElement | null

type World = { api: FakeApi; me: FakeUser; parent: FakeRecipe }
function world(): World {
  const api = createFakeApi()
  const me = api.seedUser()
  const mio = api.seedUser({ displayName: 'みお' })
  const parent = api.seedRecipe({
    author: mio,
    title: '鶏肉の肉じゃが',
    ingredients: [{ name: '鶏もも肉', amount: '300g' }],
    steps: ['鶏肉を切る'],
    version: 3,
    arrange: {},
  })
  return { api, me, parent }
}
const urlOf = (r: { id: number }) => `/recipes/new?parent=${r.id}`
const EDITED: RecipeInput = { title: '鶏肉・カレー風味', ingredients: [['カレー粉', '小さじ2']], steps: ['カレー粉を炒める'] }
const lastPost = (api: FakeApi) => api.createCalls()[api.createCalls().length - 1]
/** 画面の共通の部品（テストの中から人を差しかえるため。本物の画面でこの状態を作るには別のタブのログインが要る） */
const csOf = (ctx: Ctx): CookShare => (ctx.container as any).__vue_app__._context.provides[COOKSHARE as any]
/** 一覧への移動だけを止める（ログアウトしても画面が外れない状態＝「このまま書く」を選んだのと同じにする） */
const blockList = (ctx: Ctx) => ctx.router.beforeEach((to: { path: string }) => to.path !== '/')
async function logout(ctx: Ctx) {
  await ctx.openMenu()
  await ctx.press('ログアウト')
  await settle(6)
}

/** 親の欄が読めない預かりを戻し、親の読み込みも失敗した画面（keepInput の失敗の画面）。how：投稿の預かり／ログイン画面用の預かり */
async function keptErrorScreen(w: World, how: 'pending' | 'draft') {
  const ctx = await mountAt(urlOf(w.parent), { api: w.api, user: w.me })
  await ctx.fill(EDITED)
  if (how === 'pending') {
    w.api.networkDown(isCreateCall)
    await ctx.press('投稿する')
    await settle(4)
    const list = JSON.parse(ctx.sessionStorage.getItem('cookshare.pendingPost')!)
    ctx.sessionStorage.setItem('cookshare.pendingPost', JSON.stringify(list.map((e: any) => ({ ...e, parentCopy: 'こわれている' }))))
    w.api.replyError(isDetailGet(w.parent.id), 500, 'internal', MSG.server) // 1 回だけ失敗（次は読める）
    await ctx.reload(urlOf(w.parent))
  } else {
    w.api.revokeAllSessions()
    await ctx.press('投稿する')
    await settle(6)
    const d = JSON.parse(ctx.sessionStorage.getItem('cookshare.draft')!)
    ctx.sessionStorage.setItem('cookshare.draft', JSON.stringify({ ...d, parentCopy: 'こわれている' }))
    w.api.replyError(isDetailGet(w.parent.id), 500, 'internal', MSG.server) // 1 回だけ失敗（次は読める）
    await ctx.logIn(w.me)
  }
  expect(ctx.has('読み込めませんでした')).toBe(true)
  return ctx
}

// ================================================================ D：/recipes/new で detached を戻す
describe('D：「新しいレシピとして投稿する」のあとの預かりを、親なしの /recipes/new で戻す（組み合わせ表の「印なし・detached」の行）', () => {
  it('入力・同じ番号札が戻り、一言が出る。親の欄なしで送り、2 件にならない', async () => {
    const w = world()
    const ctx = await mountAt(urlOf(w.parent), { api: w.api, user: w.me })
    await ctx.fill(EDITED)
    w.api.replyCreate(404, 'not_found', MSG.notFound, { parentRecipeId: '元のレシピが見つかりませんでした' })
    await ctx.press('投稿する')
    await settle(4)
    await ctx.press('新しいレシピとして投稿する')
    w.api.lostReply(isCreateCall)
    await ctx.press('投稿する')
    await settle(4)
    const key = lastPost(w.api).headers['idempotency-key']
    await ctx.reload('/recipes/new')
    expect(ctx.read().title).toBe('鶏肉・カレー風味')
    expect(ctx.has(RESTORED)).toBe(true)
    await ctx.press('投稿する')
    await settle(6)
    expect(lastPost(w.api).headers['idempotency-key']).toBe(key)
    for (const k of PARENT_FIELDS) expect(lastPost(w.api).body?.[k] ?? null, k).toBeNull()
    expect(w.api.recipes.filter((r) => r.title === '鶏肉・カレー風味')).toHaveLength(1)
  })
})

// ================================================================ A・D：openParent の switched
describe('A・D：「もう一度読み込む」を待つ間に人が変わった（openParent の switched）', () => {
  it('返事は使わず一言を出し、失敗の画面に戻る。キーボードで押していたら、印は出し直した「もう一度読み込む」へ（body に飛ばさない）', async () => {
    const w = world()
    w.api.networkDown(isDetailGet(w.parent.id))
    const ctx = await mountAt(urlOf(w.parent), { api: w.api, user: w.me })
    blockList(ctx)
    const gate = w.api.hold(isDetailGet(w.parent.id))
    const btn = ctx.get(RETRY)
    btn.focus()
    btn.click()
    await settle()
    await logout(ctx)
    expect(ctx.pathname()).toBe('/recipes/new')
    gate.release()
    await settle(6)
    expect(ctx.has(SWITCHED)).toBe(true)
    expect(ctx.has('鶏肉の肉じゃが')).toBe(false) // 返事は使っていない
    expect(active()).toBe(ctx.get(RETRY))
  })
})

// ================================================================ D：retry のログアウト後
describe('D：ログアウトしたまま「もう一度読み込む」を押す', () => {
  it('預かりの入力がない画面：入力は預けず（空の入力で上書きしない）、ログイン画面へ。ログインすると親の中身で開く', async () => {
    const w = world()
    w.api.networkDown(isDetailGet(w.parent.id))
    const ctx = await mountAt(urlOf(w.parent), { api: w.api, user: w.me })
    blockList(ctx)
    await logout(ctx)
    await ctx.press(RETRY)
    await settle(6)
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.sessionStorage.getItem('cookshare.draft')).toBeNull()
    await ctx.logIn(w.me)
    expect(ctx.read().title).toBe('鶏肉の肉じゃが')
  })

  it('預かりの入力を戻した画面：入力を預けてログイン画面へ。ログインすると入力が戻る', async () => {
    const w = world()
    const ctx = await keptErrorScreen(w, 'pending')
    blockList(ctx)
    await logout(ctx)
    await ctx.press(RETRY)
    await settle(6)
    expect(ctx.pathname()).toBe('/login')
    await ctx.logIn(w.me)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.read().title).toBe('鶏肉・カレー風味') // 親は今度は読めて、入力は預かりのもの
  })
})

// ================================================================ B
describe('B：別の人がログインしている間に「もう一度読み込む」を押しても、預かりの入力が消えない', () => {
  it.each<['pending' | 'draft']>([['pending'], ['draft']])('預かりの置き場：%s。何度押しても、一言だけ出て、移らず、預かりは残る', async (how) => {
    const w = world()
    const ctx = await keptErrorScreen(w, how)
    const taro = w.api.seedUser({ displayName: 'たろう' })
    csOf(ctx).session.state.user = { id: taro.id, username: taro.username, displayName: taro.displayName, email: taro.email, createdAt: taro.createdAt }
    for (let i = 0; i < 3; i++) {
      await ctx.press(RETRY)
      await settle(4)
    }
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.has(SWITCHED)).toBe(true)
    expect(ctx.sessionStorage.holds('カレー粉を炒める')).toBe(true)
  })
})

// ================================================================ D：rewrite の「返事に parent なし」かつ人が変わった
describe('D：409 の返事に parent がなく、ログアウトしたまま「書き直す」を押す', () => {
  it('親を読まず、入力を預けてログイン画面へ。同じ人がログインすると入力が戻る', async () => {
    const w = world()
    const ctx = await mountAt(urlOf(w.parent), { api: w.api, user: w.me })
    await ctx.fill(EDITED)
    w.api.replyCreate(409, 'conflict', '元のレシピが先に更新されました', undefined, { parent: null })
    await ctx.press('投稿する')
    await settle(4)
    blockList(ctx)
    await logout(ctx)
    w.api.clearCalls()
    await ctx.press(REWRITE)
    await settle(6)
    expect(w.api.detailGets(w.parent.id)).toHaveLength(0)
    expect(ctx.pathname()).toBe('/login')
    await ctx.logIn(w.me)
    expect(ctx.read().title).toBe('鶏肉・カレー風味')
  })
})
