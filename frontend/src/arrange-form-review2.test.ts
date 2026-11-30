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
/** 押した時点で別の人がログインしている（何も読んでいない）ときの一言（推奨 5。screen-design-arrange.md の「人が変わったとき」の表） */
const BLOCKED = 'ログインが切りかわっているため、この画面ではいまの操作はできません。画面を開き直してください'
const NOT_STORED = '入力を預かれませんでした。この画面を閉じると消えます'
const UNREADABLE = '前に書いていた内容を読み取れなかったので、戻せませんでした'
const DROPPED = '古い書きかけを 1 件、保存できませんでした'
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
  it.each<['pending' | 'draft']>([['pending'], ['draft']])('預かりの置き場：%s。何度押しても、事実どおりの一言だけ出て、移らず、預かりには一度も書かない', async (how) => {
    const w = world()
    const ctx = await keptErrorScreen(w, how)
    const taro = w.api.seedUser({ displayName: 'たろう' })
    csOf(ctx).session.state.user = { id: taro.id, username: taro.username, displayName: taro.displayName, email: taro.email, createdAt: taro.createdAt }
    // 預かりの置き場への書きこみ・消しこみを数える（「触らない」を確かめる。書いてから消す形も見のがさない）
    const touched: string[] = []
    const realSet = ctx.sessionStorage.setItem.bind(ctx.sessionStorage)
    const realRemove = ctx.sessionStorage.removeItem.bind(ctx.sessionStorage)
    ctx.sessionStorage.setItem = (k: string, v: string) => {
      touched.push(`set:${k}`)
      realSet(k, v)
    }
    ctx.sessionStorage.removeItem = (k: string) => {
      touched.push(`remove:${k}`)
      realRemove(k)
    }
    for (let i = 0; i < 3; i++) {
      await ctx.press(RETRY)
      await settle(4)
    }
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.has(BLOCKED)).toBe(true)
    expect(ctx.has(SWITCHED)).toBe(false) // 押した時点では何も読んでいないので「読み込んだ内容は使いませんでした」とは言わない
    expect(touched.filter((t) => ['cookshare.draft', 'cookshare.pendingPost', 'cookshare.pendingEdit'].some((k) => t.includes(k)))).toEqual([])
    expect(ctx.sessionStorage.holds('カレー粉を炒める')).toBe(true)
  })
})

// ================================================================ 推奨 2：待つ間に別の人がログインして、ログイン画面へ移れなかった
describe('推奨 2：ログアウトしたまま押してログイン画面へ移ろうとしたが、移れなかった', () => {
  /** ログイン画面への移動を止める（待つ間に別の人がログインして、goLogin が移らなかったのと同じ結果にする） */
  const blockLogin = (ctx: Ctx) => ctx.router.beforeEach((to: { path: string }) => to.path !== '/login')

  it('ログイン画面用の預かりにしか入力がない画面（draftPending）：移れなかったあとも、その預かりを消さない', async () => {
    const w = world()
    const ctx = await keptErrorScreen(w, 'draft')
    blockList(ctx)
    await logout(ctx)
    blockLogin(ctx)
    await ctx.press(RETRY)
    await settle(6)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.sessionStorage.getItem('cookshare.draft') ?? '').toContain('カレー粉を炒める')
  })

  it('投稿の預かりの画面：このとき預けたもの（ログイン画面用の預かり）だけを外し、投稿の預かりは残す', async () => {
    const w = world()
    const ctx = await keptErrorScreen(w, 'pending')
    blockList(ctx)
    await logout(ctx)
    blockLogin(ctx)
    await ctx.press(RETRY)
    await settle(6)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.sessionStorage.getItem('cookshare.draft')).toBeNull()
    expect(ctx.sessionStorage.getItem('cookshare.pendingPost') ?? '').toContain('カレー粉を炒める')
  })

  it('書けずにメモリにしか預けられなかった一言は、移れなかったら外す（預けたものを外したので、もう当てはまらない）', async () => {
    const w = world()
    const ctx = await keptErrorScreen(w, 'pending')
    blockList(ctx)
    await logout(ctx)
    blockLogin(ctx)
    const realSet = ctx.sessionStorage.setItem.bind(ctx.sessionStorage)
    ctx.sessionStorage.setItem = (k: string, v: string) => {
      if (k === 'cookshare.draft') throw new Error('いっぱい')
      realSet(k, v)
    }
    await ctx.press(RETRY)
    await settle(6)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.has(NOT_STORED)).toBe(false)
  })
})

// ================================================================ 3 回目の再レビューの必須 1：外す一言が、別の出来事の同じ文言まで外さない
/** 別の画面（ふつうの投稿）のログイン画面用の預かりを、sessionStorage に置いておく（これが上書きで「移される」側） */
function putOtherDraft(ctx: Ctx, userId: number) {
  const form = { title: '別の画面の書きかけ', description: '', minutes: '', servings: '', ingredients: [{ name: '卵', amount: '2 個' }], steps: ['焼く'] }
  ctx.sessionStorage.setItem('cookshare.draft', JSON.stringify({ userId, kind: 'new', idempotencyKey: 'other-key', form }))
}
/** sessionStorage がいっぱい：預かりの置き場はどれも書けない */
function fillUp(ctx: Ctx) {
  const realSet = ctx.sessionStorage.setItem.bind(ctx.sessionStorage)
  ctx.sessionStorage.setItem = (k: string, v: string) => {
    if (k.startsWith('cookshare.draft') || k.startsWith('cookshare.pending')) throw new Error('いっぱい')
    realSet(k, v)
  }
}

describe('3 回目の必須 1：前の預かり（別の画面）も移せず、自分の預かりも書けず、移れなかった', () => {
  it('アレンジ画面（ログアウト後の「もう一度読み込む」）：自分の分を外しても、前の預かりについての「入力を預かれませんでした…」は残す', async () => {
    const w = world()
    const ctx = await keptErrorScreen(w, 'pending')
    putOtherDraft(ctx, w.me.id)
    blockList(ctx)
    await logout(ctx)
    ctx.router.beforeEach((to: { path: string }) => to.path !== '/login')
    fillUp(ctx)
    await ctx.press(RETRY)
    await settle(6)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.has(NOT_STORED)).toBe(true)
  })

  it('編集画面（「新しいレシピとして投稿し直す」）：自分の分を外しても、前の預かりについての一言は残す', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    await ctx.fill({ title: '直している途中' })
    api.removeBehindTheScenes(r.id)
    await ctx.press('保存する')
    await settle(4)
    putOtherDraft(ctx, me.id)
    fillUp(ctx)
    ctx.router.beforeEach((to: { path: string }) => to.path !== '/recipes/new')
    await ctx.press('新しいレシピとして投稿し直す')
    await settle(6)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
    expect(ctx.has(NOT_STORED)).toBe(true)
  })
})

// ================================================================ 推奨 3・好み 4：投稿し直しの道の一言
describe('推奨 3・好み 4：「新しいレシピとして投稿し直す」で前の預かりを移せなかった一言', () => {
  it('移った投稿画面に出て、そこからもう 1 回移ると消える（残すのは 1 回）', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    await ctx.fill({ title: '直している途中' })
    api.removeBehindTheScenes(r.id)
    await ctx.press('保存する')
    await settle(4)
    // 別のレシピ（999）の編集の預かりが、ログイン画面用の置き場と、編集の預かりの両方にある（移す先がふさがっている）
    const form = { title: '999 の直しかけ', description: '', minutes: '', servings: '', ingredients: [{ name: '卵', amount: '2 個' }], steps: ['焼く'] }
    ctx.sessionStorage.setItem('cookshare.draft', JSON.stringify({ userId: me.id, kind: 'edit', recipeId: 999, version: 1, form }))
    ctx.sessionStorage.setItem('cookshare.pendingEdit', JSON.stringify({ '999': { userId: me.id, recipeId: 999, version: 1, savedAt: 1, form } }))
    await ctx.press('新しいレシピとして投稿し直す')
    await settle(6)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.has(DROPPED)).toBe(true)
    const nav = ctx.router.push('/')
    await settle()
    if (ctx.has('入力が消えます。移りますか？') || ctx.has('入力は預かってあります。移りますか？')) await ctx.press('移る')
    await nav
    await settle(4)
    expect(ctx.pathname()).toBe('/')
    expect(ctx.has(DROPPED)).toBe(false)
  })
})

// ================================================================ 必須 1（画面側）
describe('必須 1：別の画面の預かりで上書きしたときの一言が、ログイン画面に見える', () => {
  it('アレンジ画面のログイン用の預かりが残っている（読めない形）まま、ふつうの投稿画面で札が切れる：ログイン画面に「読み取れなかった」の一言', async () => {
    const w = world()
    const ctx = await keptErrorScreen(w, 'draft')
    const d = JSON.parse(ctx.sessionStorage.getItem('cookshare.draft')!)
    ctx.sessionStorage.setItem('cookshare.draft', JSON.stringify({ ...d, form: 'こわれている' }))
    await ctx.router.push('/recipes/new')
    await settle(4)
    await ctx.fill({ title: '卵焼き', ingredients: [['卵', '2 個']], steps: ['焼く'] })
    w.api.revokeAllSessions()
    await ctx.press('投稿する')
    await settle(6)
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.has(UNREADABLE)).toBe(true)
  })
})

// ================================================================ 推奨 6
describe('推奨 6：編集画面の「新しいレシピとして投稿し直す」で、書けなかった一言を出したあと、移れなかった', () => {
  it('一言を外す（入力は画面に残っているので、「閉じると消えます」を持ちこさない）', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    await ctx.fill({ title: '直している途中' })
    api.removeBehindTheScenes(r.id)
    await ctx.press('保存する')
    await settle(4)
    const realSet = ctx.sessionStorage.setItem.bind(ctx.sessionStorage)
    ctx.sessionStorage.setItem = (k: string, v: string) => {
      if (k === 'cookshare.draft') throw new Error('いっぱい')
      realSet(k, v)
    }
    ctx.router.beforeEach((to: { path: string }) => to.path !== '/recipes/new')
    await ctx.press('新しいレシピとして投稿し直す')
    await settle(6)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
    expect(ctx.has(NOT_STORED)).toBe(false)
    expect(ctx.field('タイトル').value).toBe('直している途中')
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

// ================================================================ 2026-12-01、C-F6 のレビューの推奨 R2：親を読めたあとの後始末（planPostParent）
describe('親の欄が読めない預かりで開き、「もう一度読み込む」で親を読めた', () => {
  it('ログイン画面用の預かり（①）：入力欄に移し終えたので空にする（あとで開き直しても、古い入力が戻らない）', async () => {
    const w = world()
    const ctx = await keptErrorScreen(w, 'draft')
    expect(ctx.sessionStorage.getItem('cookshare.draft'), '前提：親を読めるまで ① を残している').not.toBeNull()
    await ctx.press(RETRY)
    await settle(6)
    expect(ctx.read().title, '前提：入力は画面にある').toBe('鶏肉・カレー風味')
    expect(ctx.sessionStorage.getItem('cookshare.draft'), '① は空にする').toBeNull()
  })
  it('期限切れの札の投稿の預かり（②）：親を読めたら外す（入力は画面にあり、札は新しくした）', async () => {
    const w = world()
    const ctx = await mountAt(urlOf(w.parent), { api: w.api, user: w.me })
    await ctx.fill(EDITED)
    w.api.networkDown(isCreateCall)
    await ctx.press('投稿する')
    await settle(4)
    // 送ったことのある札の預かりを 7 日前のものにし、親の欄を壊す（親を読めるまで外さない＝expiredKey）
    const list = JSON.parse(ctx.sessionStorage.getItem('cookshare.pendingPost')!)
    ctx.sessionStorage.setItem('cookshare.pendingPost', JSON.stringify(list.map((e: any) => ({ ...e, parentCopy: 'こわれている', savedAt: Date.now() - 7 * 24 * 60 * 60 * 1000 }))))
    w.api.replyError(isDetailGet(w.parent.id), 500, 'internal', MSG.server) // 1 回だけ失敗（次は読める）
    await ctx.reload(urlOf(w.parent))
    expect(ctx.has('読み込めませんでした'), '前提：親を読めない').toBe(true)
    expect(ctx.sessionStorage.getItem('cookshare.pendingPost') ?? '', '前提：親を読めるまで ② を残している').toContain('カレー粉を炒める')
    await ctx.press(RETRY)
    await settle(6)
    expect(ctx.read().title, '前提：入力は画面にある').toBe('鶏肉・カレー風味')
    expect(ctx.sessionStorage.getItem('cookshare.pendingPost') ?? '', '期限切れの ② は外す').not.toContain('カレー粉を炒める')
  })
})
