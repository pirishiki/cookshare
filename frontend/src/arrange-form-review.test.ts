// アレンジして作る画面（PR⑬）の PR 前レビューの指摘への直し（落ちるテストを先に書いた）
// 必須 1：「新しいレシピとして投稿する」のあとの預かりを、同じ URL で開き直したとき「親なしの投稿」として戻す（arrangeOf＋detached）
// 必須 2：「書き直す」のあと、折りたたみ（直前の入力）があるときの離れる確認は「入力が消えます」
// 必須 4：読み込み中に人が変わっても、ボタンが押せないまま固まらない（ログアウト後に押せばログイン画面へ）
// 推奨 1：世代の上限のあとに「新しいレシピとして投稿する」
// 推奨 2：移れなかったとき、橙の知らせを次の画面へ持ちこさない
// 推奨 3：決めたこと 15 の移しかえた預かりが、「新しいレシピを書く」で確実に戻る
// 推奨 4：親の読み込みの失敗の画面で、預かりが残ることを一言で伝える
// 推奨 5：ログイン画面へ移るときの預かり（1 件だけ）を、別の画面の札切れで黙って上書きしない
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, squash, isHidden, isDisabled, type Ctx, type RecipeInput } from './testing/harness'
import { createFakeApi, isCreateCall, isDetailGet, MSG, type FakeApi, type FakeRecipe, type FakeUser } from './testing/fakeApi'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.restoreAllMocks()
})

const NOT_FOUND = '元のレシピが見つかりませんでした'
const POST_AS_NEW = '新しいレシピとして投稿する'
const BAD_INFO = '元のレシピの情報が正しくありません'
const RELOAD_PARENT = '元を読み込み直す'
const REWRITE = '最新の元に合わせて書き直す'
const GEN_LIMIT = 'これ以上アレンジを重ねられません（10 世代までです）'
const DELETED_BAND = '書いている間に、元のレシピが削除されていました。アレンジとして投稿しました'
const RESTORED = '前に書いていた内容を戻しました'
const LOSE_CONFIRM = '入力が消えます。移りますか？'
const KEPT_CONFIRM = '入力は預かってあります。移りますか？'
const SWITCHED = 'ログインが切りかわったため、読み込んだ内容は使いませんでした。もう一度お試しください'
const HANDED_OVER = '前に書いていた内容は、「新しいレシピを書く」から開くと戻ります'
const KEPT_ON_ERROR = '前に書いていた内容は預かってあります。「もう一度読み込む」で読み込めると戻ります'
const BAND = (t: string) => `🌱「${t}」をアレンジして作ります`
const PARENT_FIELDS = ['parentRecipeId', 'parentVersion', 'parentCopy'] as const

const posts = (api: FakeApi) => api.createCalls()
const lastPost = (api: FakeApi) => posts(api)[posts(api).length - 1]
function bandOf(ctx: Ctx, role: 'status' | 'alert', text: string) {
  return Array.from(ctx.container.querySelectorAll<HTMLElement>(`[role="${role}"]`)).find(
    (e) => !isHidden(e) && squash(e.textContent ?? '').includes(squash(text)),
  )
}

type World = { api: FakeApi; me: FakeUser; parent: FakeRecipe }
function world(): World {
  const api = createFakeApi()
  const me = api.seedUser()
  const mio = api.seedUser({ displayName: 'みお' })
  const parent = api.seedRecipe({
    author: mio,
    title: '鶏肉の肉じゃが',
    ingredients: [
      { name: '鶏もも肉', amount: '300g' },
      { name: '醤油', amount: '大さじ3' },
    ],
    steps: ['鶏肉を切る', '醤油で煮る'],
    version: 3,
    arrange: {},
  })
  return { api, me, parent }
}
const urlOf = (r: { id: number }) => `/recipes/new?parent=${r.id}`
const EDITED: RecipeInput = {
  title: '鶏肉・カレー風味',
  ingredients: [
    ['鶏もも肉', '300g'],
    ['カレー粉', '小さじ2'],
  ],
  steps: ['鶏肉を切る', 'カレー粉を炒める'],
}
const openForm = (w: World) => mountAt(urlOf(w.parent), { api: w.api, user: w.me })
async function goTo(ctx: Ctx, path: string): Promise<string | null> {
  const nav = ctx.router.push(path)
  await settle()
  let shown: string | null = null
  if (ctx.has(KEPT_CONFIRM)) shown = KEPT_CONFIRM
  else if (ctx.has(LOSE_CONFIRM)) shown = LOSE_CONFIRM
  if (shown) await ctx.press('移る')
  await nav
  await settle(4)
  return shown
}
/** 404 で「新しいレシピとして投稿する」を押した、ふつうの投稿の状態まで */
async function detached(w: World) {
  const ctx = await openForm(w)
  await ctx.fill(EDITED)
  w.api.replyCreate(404, 'not_found', MSG.notFound, { parentRecipeId: NOT_FOUND })
  await ctx.press('投稿する')
  await settle(4)
  await ctx.press(POST_AS_NEW)
  return ctx
}

// ================================================================ 必須 1
describe('必須 1：「新しいレシピとして投稿する」のあとの預かりを、同じ URL（?parent= のまま）で開き直す', () => {
  it.each<[string, (api: FakeApi) => unknown, number]>([
    ['通信切れ（届いていない）', (api) => api.networkDown(isCreateCall), 0],
    ['返事だけ消えた（保存済み）', (api) => api.lostReply(isCreateCall), 1],
  ])('%s：再読み込みすると、親を読まずに「親なしの投稿」として入力が戻り、一言が出る。同じ札で送れて 2 件にならない', async (_n, arm, saved) => {
    const w = world()
    const ctx = await detached(w)
    arm(w.api)
    await ctx.press('投稿する')
    await settle(4)
    const key = lastPost(w.api).headers['idempotency-key']
    expect(w.api.recipes.filter((r) => r.title === '鶏肉・カレー風味')).toHaveLength(saved)
    w.api.clearCalls()
    await ctx.reload(urlOf(w.parent))
    expect(w.api.detailGets(w.parent.id)).toHaveLength(0)
    expect(ctx.read().title).toBe('鶏肉・カレー風味')
    expect(ctx.has(RESTORED)).toBe(true)
    expect(ctx.has('アレンジして作ります')).toBe(false) // 親なしの投稿のまま
    await ctx.press('投稿する')
    await settle(6)
    expect(lastPost(w.api).headers['idempotency-key']).toBe(key)
    for (const k of PARENT_FIELDS) expect(lastPost(w.api).body?.[k] ?? null, k).toBeNull()
    expect(w.api.recipes.filter((r) => r.title === '鶏肉・カレー風味')).toHaveLength(1)
    expect(ctx.pathname()).toBe(`/recipes/${w.api.recipes[w.api.recipes.length - 1].id}`)
  })

  it('札が切れてログイン画面へ移り、同じ人がログインすると、同じ URL に戻って「親なしの投稿」として入力が戻る。新しい札で、親の欄なしで送る', async () => {
    const w = world()
    const ctx = await detached(w)
    const newKey = ctx.randomIds[1]
    w.api.revokeAllSessions()
    await ctx.press('投稿する')
    await settle(6)
    expect(ctx.pathname()).toBe('/login')
    await ctx.logIn(w.me)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.query().parent).toBe(String(w.parent.id))
    expect(ctx.read().title).toBe('鶏肉・カレー風味')
    expect(ctx.has('アレンジして作ります')).toBe(false)
    await ctx.press('投稿する')
    await settle(6)
    expect(lastPost(w.api).headers['idempotency-key']).toBe(newKey)
    for (const k of PARENT_FIELDS) expect(lastPost(w.api).body?.[k] ?? null, k).toBeNull()
  })

  it('別の親の URL（?parent=<別の番号>）では、その預かりを戻さない（その親の中身で開く）。消しもしない', async () => {
    const w = world()
    const other = w.api.seedRecipe({ title: '豚肉のしょうが焼き', arrange: {} })
    const ctx = await detached(w)
    w.api.networkDown(isCreateCall)
    await ctx.press('投稿する')
    await settle(4)
    await ctx.reload(urlOf(other))
    expect(ctx.read().title).toBe('豚肉のしょうが焼き')
    expect(ctx.has(RESTORED)).toBe(false)
    expect(ctx.sessionStorage.holds('カレー粉')).toBe(true)
  })
})

// ================================================================ 必須 2
describe('必須 2：「書き直す」のあと、直前の入力の折りたたみがあるときの離れる確認', () => {
  it('預かりがない：「入力が消えます」', async () => {
    const w = world()
    const ctx = await openForm(w)
    await ctx.fill(EDITED)
    w.api.editBehindTheScenes(w.parent.id, { title: '改' })
    w.api.replyCreateConflict(w.api.detailOf(w.parent.id))
    await ctx.press('投稿する')
    await settle(4)
    await ctx.press(REWRITE)
    expect(await goTo(ctx, '/')).toBe(LOSE_CONFIRM)
  })

  it('結果が分からない失敗で預けたあと 409 →書き直す：預かりは親の中身に書きかわるので、利用者の入力を「預かってあります」と言わない', async () => {
    const w = world()
    const ctx = await openForm(w)
    await ctx.fill(EDITED)
    w.api.networkDown(isCreateCall)
    await ctx.press('投稿する')
    await settle(4)
    w.api.editBehindTheScenes(w.parent.id, { title: '改' })
    w.api.replyCreateConflict(w.api.detailOf(w.parent.id))
    await ctx.press('投稿する')
    await settle(4)
    await ctx.press(REWRITE)
    await settle(4)
    expect(await goTo(ctx, '/')).toBe(LOSE_CONFIRM)
  })
})

// ================================================================ 必須 4
describe('必須 4：親の読み直しの間に人が変わっても、ボタンが固まらない', () => {
  /** 400 の帯で「元を読み込み直す」を押し、返事を待っている間にログアウト→「このまま書く」 */
  async function reloadThenLogout(w: World) {
    const ctx = await openForm(w)
    await ctx.fill(EDITED)
    w.api.replyCreate(400, 'invalid', MSG.invalid, { parentCopy: '元のレシピの写しが正しくありません。画面を読み込み直してください' })
    await ctx.press('投稿する')
    await settle(4)
    const gate = w.api.hold(isDetailGet(w.parent.id))
    await ctx.press(RELOAD_PARENT)
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await settle(4)
    await ctx.press('このまま書く')
    await settle(4)
    expect(ctx.pathname()).toBe('/recipes/new')
    gate.release()
    await settle(6)
    return ctx
  }

  it('「元を読み込み直す」：返事は使わず、一言を出し、ボタンは押せる形に戻る。帯・入力はそのまま', async () => {
    const w = world()
    const ctx = await reloadThenLogout(w)
    expect(ctx.has(SWITCHED)).toBe(true)
    expect(isDisabled(ctx.get(RELOAD_PARENT))).toBe(false)
    expect(bandOf(ctx, 'alert', BAD_INFO)).toBeTruthy()
    expect(ctx.read().title).toBe('鶏肉・カレー風味')
  })

  it('ログアウトしたまま押す：ログイン画面へ移り、同じ人がログインすると入力が戻る', async () => {
    const w = world()
    const ctx = await reloadThenLogout(w)
    await ctx.press(RELOAD_PARENT)
    await settle(6)
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.query().redirect).toBe(urlOf(w.parent))
    await ctx.logIn(w.me)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.read().title).toBe('鶏肉・カレー風味')
    expect(bandOf(ctx, 'status', BAND('鶏肉の肉じゃが'))).toBeTruthy()
  })

  it('「書き直す」（409 の返事に parent がなく、親を読む）も同じ：一言を出し、ボタンは押せる形に戻る。入力は書きかえない', async () => {
    const w = world()
    const ctx = await openForm(w)
    await ctx.fill(EDITED)
    w.api.replyCreate(409, 'conflict', '元のレシピが先に更新されました', undefined, { parent: null })
    await ctx.press('投稿する')
    await settle(4)
    const gate = w.api.hold(isDetailGet(w.parent.id))
    await ctx.press(REWRITE)
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await settle(4)
    await ctx.press('このまま書く')
    await settle(4)
    gate.release()
    await settle(6)
    expect(ctx.has(SWITCHED)).toBe(true)
    expect(isDisabled(ctx.get(REWRITE))).toBe(false)
    expect(ctx.read().title).toBe('鶏肉・カレー風味')
  })
})

// ================================================================ 推奨 1
describe('推奨 1：世代の上限のあとに「新しいレシピとして投稿する」', () => {
  it('文言のそばにボタンが出る。押すと親の欄を外し、新しい札で、押しただけでは送らない。入力は残る', async () => {
    const w = world()
    const ctx = await openForm(w)
    await ctx.fill(EDITED)
    w.api.replyCreate(400, 'invalid', MSG.invalid, { parentRecipeId: GEN_LIMIT })
    await ctx.press('投稿する')
    await settle(4)
    const msg = ctx.containing(GEN_LIMIT)[0]
    const btn = ctx.get(POST_AS_NEW)
    expect(msg.parentElement!.contains(btn)).toBe(true) // 文言のそば（同じ枠の中）
    await ctx.press(btn)
    expect(posts(w.api)).toHaveLength(1)
    expect(ctx.randomIds).toHaveLength(2)
    expect(ctx.has(GEN_LIMIT)).toBe(false)
    expect(ctx.has('アレンジして作ります')).toBe(false)
    expect(ctx.read().title).toBe('鶏肉・カレー風味')
    await ctx.press('投稿する')
    await settle(6)
    for (const k of PARENT_FIELDS) expect(lastPost(w.api).body?.[k] ?? null, k).toBeNull()
    expect(lastPost(w.api).headers['idempotency-key']).toBe(ctx.randomIds[1])
  })
})

// ================================================================ 推奨 2
describe('推奨 2：成功したのに移れなかったとき、橙の帯を次の画面へ持ちこさない', () => {
  it('子の詳細への移動が止められた：「投稿しました」は出し、そのあと別の画面へ移っても「書いている間に…」は出ない', async () => {
    const w = world()
    const ctx = await openForm(w)
    await ctx.fill(EDITED)
    w.api.removeBehindTheScenes(w.parent.id)
    w.api.armCreated({ arrange: { parentDeleted: true, parentTitle: null } })
    const stop = ctx.router.beforeEach((to: { path: string }) => !/^\/recipes\/\d+$/.test(to.path))
    await ctx.press('投稿する')
    await settle(6)
    stop()
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.has('を投稿しました')).toBe(true)
    await goTo(ctx, '/')
    expect(ctx.has('書いている間に')).toBe(false)
  })
})

// ================================================================ 推奨 3・4
/** 預かりの一覧の中の親の写しを全部壊す（親の欄が読めない預かりにする） */
function breakCopies(ctx: Ctx) {
  const raw = ctx.sessionStorage.getItem('cookshare.pendingPost')!
  const list = JSON.parse(raw).map((e: any) => (e.parentCopy ? { ...e, parentCopy: 'こわれている' } : e))
  ctx.sessionStorage.setItem('cookshare.pendingPost', JSON.stringify(list))
}

describe('推奨 3：決めたこと 15 で移しかえた預かりが、「新しいレシピを書く」で確実に戻る', () => {
  it('ふつうの投稿の預かりがほかにあっても、移しかえたもの（いま見つからなかった画面の入力）を先に戻す', async () => {
    const w = world()
    const ctx = await openForm(w)
    await ctx.fill(EDITED)
    w.api.networkDown(isCreateCall)
    await ctx.press('投稿する')
    await settle(4)
    // そのあと、ふつうの投稿画面でも結果が分からない失敗（こちらのほうが新しい預かり）
    await goTo(ctx, '/recipes/new')
    await ctx.fill({ title: '別の卵焼き', ingredients: [['卵', '2 個']], steps: ['焼く'] })
    w.api.networkDown(isCreateCall)
    await ctx.press('投稿する')
    await settle(4)
    breakCopies(ctx)
    w.api.removeBehindTheScenes(w.parent.id)
    await ctx.reload(urlOf(w.parent))
    expect(ctx.has(NOT_FOUND)).toBe(true)
    expect(ctx.has(HANDED_OVER)).toBe(true)
    await ctx.press('新しいレシピを書く')
    await settle(4)
    expect(ctx.read().title).toBe('鶏肉・カレー風味')
  })
})

describe('推奨 4：親の読み込みの失敗の画面で、預かりが残ることを伝える', () => {
  it('預かりの親の欄が読めず、親の読み込みも失敗：「読み込めませんでした」に加えて一言。預かりは残り、読み込めると戻る', async () => {
    const w = world()
    const ctx = await openForm(w)
    await ctx.fill(EDITED)
    w.api.networkDown(isCreateCall)
    await ctx.press('投稿する')
    await settle(4)
    breakCopies(ctx)
    w.api.replyError(isDetailGet(w.parent.id), 500, 'internal', MSG.server)
    await ctx.reload(urlOf(w.parent))
    expect(ctx.has('読み込めませんでした')).toBe(true)
    expect(ctx.has(KEPT_ON_ERROR)).toBe(true)
    expect(ctx.sessionStorage.holds('カレー粉')).toBe(true)
    await ctx.press('もう一度読み込む')
    await settle(4)
    expect(ctx.read().title).toBe('鶏肉・カレー風味')
  })
})

// ================================================================ 推奨 5
describe('推奨 5：ログイン画面へ移るときの預かり（1 件）を、別の画面の札切れで黙って上書きしない', () => {
  it('アレンジの預かりが残ったまま、編集の札切れで預かりが書かれる：アレンジの入力は投稿の預かりの一覧に移って残る', async () => {
    const w = world()
    const mine = w.api.seedRecipe({ author: w.me, title: '自分の卵焼き', arrange: {} })
    const ctx = await openForm(w)
    await ctx.fill(EDITED)
    w.api.revokeAllSessions()
    await ctx.press('投稿する')
    await settle(6)
    expect(ctx.pathname()).toBe('/login')
    // 預かりの親の写しを壊し、親の読み込みも失敗させる（親を読めるまで預かりは空にしない）
    const d = JSON.parse(ctx.sessionStorage.getItem('cookshare.draft')!)
    ctx.sessionStorage.setItem('cookshare.draft', JSON.stringify({ ...d, parentCopy: 'こわれている' }))
    w.api.replyError(isDetailGet(w.parent.id), 500, 'internal', MSG.server, undefined, { times: 99 })
    await ctx.logIn(w.me)
    expect(ctx.has('読み込めませんでした')).toBe(true)
    // 別の画面（自分のレシピの編集）で札切れ
    await goTo(ctx, `/recipes/${mine.id}/edit`)
    await settle(4)
    await ctx.type('タイトル', '直した卵焼き')
    w.api.revokeAllSessions()
    await ctx.press('保存する')
    await settle(6)
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.sessionStorage.getItem('cookshare.draft') ?? '').toContain('直した卵焼き')
    expect(ctx.sessionStorage.getItem('cookshare.pendingPost') ?? '').toContain('カレー粉を炒める')
  })
})
