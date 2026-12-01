// 結果が分からない失敗（U1〜U16）の Opus レビューの指摘：1〜6・(a)〜(e)。直す前に書いた落ちるテスト。
// まれでも、黙って消える・2 件になる・何も出ずに終わる・決まりが崩れるものを残さない（ユーザーの決まり）
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mountAt, settle, setValue, MemoryStorage, type Ctx } from './testing/harness'
import { createFakeApi, json, MSG, type FakeApi, type FakeRequest } from './testing/fakeApi'

const clock = vi.hoisted(() => ({ t: 0 }))
vi.mock('./createCookShare', async (importOriginal) => {
  const mod = await importOriginal<typeof import('./createCookShare')>()
  return {
    ...mod,
    createCookShare: (deps: any) => mod.createCookShare({ ...deps, now: () => clock.t }),
  }
})
const T0 = Date.parse('2026-11-09T09:00:00Z')
beforeEach(() => {
  clock.t = T0
})

const isPost = (r: FakeRequest) => r.method === 'POST' && r.path === '/api/recipes'
const isPut = (r: FakeRequest) => r.method === 'PUT' && /^\/api\/recipes\/\d+$/.test(r.path)
const isDelete = 'DELETE /api/recipes/:id'
const posts = (api: FakeApi) => api.calls.filter(isPost)

const KEPT_CONFIRM = '入力は預かってあります。移りますか？'
const LOSE_CONFIRM = '入力が消えます。移りますか？'
const RESTORED = '前に書いていた内容を戻しました'
const UNREADABLE = '前に書いていた内容を読み取れなかったので、戻せませんでした'
const ALREADY_SAVED = '前の送信がすでに保存されていました'
const NOT_STORED = '入力を預かれませんでした。この画面を閉じると消えます'
const SAVE_MINE = '自分の入力で保存する'
const REPOST = '新しいレシピとして投稿し直す'
const EDITED = '肉じゃが（直した）'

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
async function openEdit(api: FakeApi = createFakeApi(), opts: { sessionStorage?: MemoryStorage } = {}) {
  const me = api.users[0] ?? api.seedUser()
  const r = api.seedRecipe({ author: me, title: '肉じゃが', ingredients: [{ name: 'じゃがいも', amount: '3 個' }], steps: ['じゃがいもを切る'] })
  const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me, ...opts })
  return { api, me, r, ctx }
}
async function editAndFail(api: FakeApi, ctx: Ctx, arm: (api: FakeApi) => unknown = (a) => a.networkDown(isPut), title = EDITED) {
  setValue(ctx.field('タイトル'), title)
  await settle(1)
  arm(api)
  await ctx.press('保存する')
  await settle(4)
}
async function openNew(api: FakeApi = createFakeApi(), opts: { sessionStorage?: MemoryStorage } = {}) {
  const me = api.users[0] ?? api.seedUser()
  const ctx = await mountAt('/recipes/new', { api, user: me, ...opts })
  return { api, me, ctx }
}
const BASIC = { title: '卵焼き', ingredients: [['卵', '2 個']] as [string, string][], steps: ['焼く'] }
async function postAndCut(api: FakeApi, ctx: Ctx, arm: (api: FakeApi) => unknown = (a) => a.networkDown(isPost)) {
  arm(api)
  await ctx.press('投稿する')
  await settle(4)
}

// ------------------------------------------------------------------ 1
describe('1: 送っている間に離れ、返事が 200 で中身がちがった（前の送信がすでに保存されていた）', () => {
  it('1: 「投稿しました」とは言わず、「前の送信がすでに保存されていました」を出す。直した入力は預かりに残り、そのレシピの編集画面で 2 択として出る', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill(BASIC)
    await postAndCut(api, ctx, (a) => a.lostReply(isPost)) // 1 回目は保存済み
    setValue(ctx.field('タイトル'), '卵焼き（直した）')
    await settle(2)
    const gate = api.hold(isPost)
    await ctx.press('投稿する')
    expect(await goTo(ctx, '/')).toBe(KEPT_CONFIRM)
    gate.release()
    await settle(8)
    expect(api.recipes).toHaveLength(1)
    expect(ctx.has(ALREADY_SAVED)).toBe(true)
    expect(ctx.has('を投稿しました')).toBe(false)
    expect(ctx.sessionStorage.holds('卵焼き（直した）')).toBe(true)
    await goTo(ctx, `/recipes/${api.recipes[0].id}/edit`)
    expect(ctx.field('タイトル').value).toBe('卵焼き（直した）')
    expect(ctx.find(SAVE_MINE)).not.toBeNull()
  })
})

describe('1b: 結果が分からない預かりがあるまま押し直し、送っている間に離れて成功した（2026-11-30、4-1 の C-F6b）', () => {
  it('成功した札の預かりは外す：開き直しても投稿済みの入力が「戻しました」で戻らない（6 日後に新しい札で送り直して 2 件にしない）', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill(BASIC)
    await postAndCut(api, ctx) // 1 回目は届かない（預かりに残る）
    expect(ctx.sessionStorage.holds('卵焼き'), '前提：預かりに残った').toBe(true)
    const gate = api.hold(isPost)
    await ctx.press('投稿する')
    expect(await goTo(ctx, '/')).toBe(KEPT_CONFIRM)
    gate.release()
    await settle(8)
    expect(api.recipes, '前提：保存できた').toHaveLength(1)
    expect(ctx.has('を投稿しました'), '前提：離れた画面に結果の一言').toBe(true)
    expect(ctx.sessionStorage.holds('卵焼き'), '成功した札の預かりは外す').toBe(false)
    await goTo(ctx, '/recipes/new')
    expect(ctx.has(RESTORED), '投稿済みの入力を戻さない').toBe(false)
    expect(ctx.field('タイトル').value).toBe('')
  })
})

describe('1c: 編集の預かりの後始末（2026-11-30、4-1 の C-F6c。変異で見つけた穴）', () => {
  it('送っている間に離れて 403（編集できない）：このレシピの預かりは空にする（開き直しても、編集できない入力を戻さない）', async () => {
    const { api, ctx } = await openEdit()
    await editAndFail(api, ctx) // 1 回目は届かない（預かりに残る）
    expect(ctx.sessionStorage.holds(EDITED), '前提：預かりに残った').toBe(true)
    const gate = api.hold(isPut)
    await ctx.press('保存する')
    expect(await goTo(ctx, '/')).toBe(KEPT_CONFIRM)
    gate.respond(403, { code: 'forbidden', detail: 'このレシピは編集できません' })
    await settle(8)
    expect(ctx.sessionStorage.holds(EDITED), '編集できないと確かな預かりは空にする').toBe(false)
  })
  it('札切れでログイン画面へ預けた直しかけ（①）は、戻したら空にする：あとで開き直しても、古い直しかけが戻らない', async () => {
    const { api, ctx, r, me } = await openEdit()
    setValue(ctx.field('タイトル'), EDITED)
    await settle(1)
    api.expireAccessTokens()
    api.expireRefreshTokens()
    await ctx.press('保存する')
    await settle(6)
    expect(ctx.pathname(), '前提：ログイン画面へ').toBe('/login')
    await ctx.logIn(me)
    await settle(6)
    expect(ctx.field('タイトル').value, '前提：① を戻した').toBe(EDITED)
    await goTo(ctx, '/')
    await goTo(ctx, `/recipes/${r.id}/edit`)
    expect(ctx.field('タイトル').value, '戻した ① は空にしてある（読んだ内容で開く）').toBe('肉じゃが')
  })
})

describe('1f: 送っている間に離れ、新しく開いた投稿画面が同じ札の預かりを戻したあと、前の送信が成功した（2026-12-01、C-F6 のレビューの S3・ユーザー決定 A）', () => {
  async function scene() {
    const { api, ctx } = await openNew()
    await ctx.fill(BASIC)
    await postAndCut(api, ctx) // 1 回目は届かない（送ったことのある預かりに残る）
    const gate = api.hold(isPost)
    await ctx.press('投稿する')
    expect(await goTo(ctx, '/')).toBe(KEPT_CONFIRM)
    await goTo(ctx, '/recipes/new')
    expect(ctx.has(RESTORED), '前提：新しい画面が同じ札の預かりを戻した').toBe(true)
    gate.release() // 前の画面の送信が成功：その札の預かりを外す（新しい画面は入力を変えていない）
    await settle(8)
    expect(api.recipes, '前提：保存できた').toHaveLength(1)
    expect(ctx.sessionStorage.holds('卵焼き'), '前提：成功した札の預かりは外した').toBe(false)
    return { api, ctx }
  }
  it('新しい画面を隠しても、投稿済みの入力を預かりに書き戻さない（開き直して「戻しました」で出さない）', async () => {
    const { ctx } = await scene()
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    await settle(2)
    Reflect.deleteProperty(document, 'visibilityState')
    expect(ctx.sessionStorage.holds('卵焼き'), '投稿済みの入力を書き戻さない').toBe(false)
  })
  it('新しい画面で入力を直したら、送ったことのある預かりとして書く（同じ札で送ると、保存済みと中身がちがう＝編集に引き継ぐ道になる）', async () => {
    const { ctx } = await scene()
    setValue(ctx.field('タイトル'), '卵焼き（あとで直した）')
    await settle(2)
    const list = JSON.parse(ctx.sessionStorage.getItem('cookshare.pendingPost') ?? '[]')
    const p = list.find((e: any) => e?.form?.title === '卵焼き（あとで直した）')
    expect(p, '直した入力は預かる（黙って消さない）').toBeTruthy()
    expect(p.sent, '送ったことのある札として（送っていない書きかけにしない）').not.toBe(false)
  })
  it('新しい画面が戻したのが送っていない書きかけ（隠れて預けたもの）でも、札を使い終えたあとに直した入力は、送ったことのある札として書く', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill(BASIC)
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    await settle(2)
    Reflect.deleteProperty(document, 'visibilityState')
    const gate = api.hold(isPost)
    await ctx.press('投稿する')
    expect(await goTo(ctx, '/')).toBe(KEPT_CONFIRM)
    await goTo(ctx, '/recipes/new')
    expect(ctx.has(RESTORED), '前提：送っていない書きかけを戻した').toBe(true)
    gate.release()
    await settle(8)
    expect(api.recipes, '前提：保存できた').toHaveLength(1)
    setValue(ctx.field('タイトル'), '卵焼き（あとで直した）')
    await settle(2)
    const list = JSON.parse(ctx.sessionStorage.getItem('cookshare.pendingPost') ?? '[]')
    const p = list.find((e: any) => e?.form?.title === '卵焼き（あとで直した）')
    expect(p, '直した入力は預かる').toBeTruthy()
    expect(p.sent, 'その札はサーバーに届いているので、送ったことのある札として（期限を当てる）').not.toBe(false)
  })
})

describe('1e: 編集の ① の後始末（2026-12-01、C-F6 のレビューの推奨 R2。planEditLoginStayed・planEditRepost）', () => {
  it('札切れでログイン画面へ移ろうとして移れなかった：このとき預けた ① を外す（入力は画面に残っている）', async () => {
    const { api, ctx } = await openEdit()
    setValue(ctx.field('タイトル'), EDITED)
    await settle(1)
    api.expireAccessTokens()
    api.expireRefreshTokens()
    ctx.router.beforeEach((to: { path: string }) => to.path !== '/login') // ログイン画面へ移れない
    await ctx.press('保存する')
    await settle(6)
    expect(ctx.pathname(), '前提：移れなかった').not.toBe('/login')
    expect(ctx.field('タイトル').value, '前提：入力は画面にある').toBe(EDITED)
    expect(ctx.sessionStorage.getItem('cookshare.draft'), '預けた ① は外す').toBeNull()
  })
  it('「新しいレシピとして投稿し直す」で、投稿画面へ移れなかった：預けた ① を捨てる（入力は画面にある）', async () => {
    const { api, ctx, r } = await openEdit()
    setValue(ctx.field('タイトル'), EDITED)
    await settle(1)
    api.removeBehindTheScenes(r.id)
    await ctx.press('保存する')
    await settle(6)
    expect(ctx.find(REPOST), '前提：投稿し直すが出ている').not.toBeNull()
    ctx.router.beforeEach((to: { path: string }) => to.path !== '/recipes/new') // 投稿画面へ移れない
    await ctx.press(REPOST)
    await settle(6)
    expect(ctx.field('タイトル').value, '前提：入力は画面にある').toBe(EDITED)
    expect(ctx.sessionStorage.getItem('cookshare.draft'), '預けた ① は捨てる').toBeNull()
  })
  it('「新しいレシピとして投稿し直す」の移動が、別の画面へ変わった：預けた ① を捨てる（あとの投稿画面に急に出さない）', async () => {
    const { api, ctx, r } = await openEdit()
    setValue(ctx.field('タイトル'), EDITED)
    await settle(1)
    api.removeBehindTheScenes(r.id)
    await ctx.press('保存する')
    await settle(6)
    ctx.router.beforeEach((to: { path: string }) => (to.path === '/recipes/new' ? '/' : true)) // 投稿画面への移動が一覧に変わる
    await ctx.press(REPOST)
    await settle(6)
    // 一覧へ移るので、離れる確認が出る（利用者が「移る」を選んだのと同じにする）
    if (ctx.has(LOSE_CONFIRM) || ctx.has(KEPT_CONFIRM)) await ctx.press('移る')
    await settle(6)
    expect(ctx.pathname(), '前提：一覧へ移った').toBe('/')
    expect(ctx.sessionStorage.getItem('cookshare.draft'), '預けた ① は捨てる').toBeNull()
  })
})

describe('1d: 開いたら削除されていた：① が読めず、② が自分の読める預かり（2026-12-01、C-F6 のレビューの推奨 R3）', () => {
  it('② の入力で「このレシピは削除されました」の状態にする（② は空にするので、戻さないと入力が黙って消える）。① の一言も出す', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    const store = new MemoryStorage()
    // 別の人の ① は、ログインしたときに捨てられる（afterLogin）ので、ここで起きるのは「同じ人の ① が読めない」
    store.setItem('cookshare.draft', JSON.stringify({ userId: me.id, kind: 'edit', recipeId: r.id, version: 1, form: { title: '形の壊れた直しかけ' } }))
    store.setItem('cookshare.pendingEdit', JSON.stringify({ [r.id]: { userId: me.id, recipeId: r.id, version: 1, savedAt: Date.parse('2026-11-09T09:00:00Z'), form: { title: EDITED, description: '', ingredients: [{ name: 'じゃがいも', amount: '3 個' }], steps: ['切る'], minutes: '', servings: '' } } }))
    api.removeBehindTheScenes(r.id)
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me, sessionStorage: store })
    await settle(8)
    expect(ctx.has('前に書いていた内容を読み取れなかったので、戻せませんでした'), '① の一言').toBe(true)
    expect(ctx.has('このレシピは削除されました')).toBe(true)
    expect(ctx.field('タイトル').value, '② の入力を戻す').toBe(EDITED)
  })
})

// ------------------------------------------------------------------ 2
describe('2: 送っている間に離れた古い画面の失敗が、新しく開いた画面で直した預かりを上書きしない', () => {
  it('2: 編集。古い画面の失敗のあとも、新しい画面で直した入力が預かりに残る', async () => {
    const { api, r, ctx } = await openEdit()
    await editAndFail(api, ctx)
    setValue(ctx.field('タイトル'), '肉じゃが v2')
    await settle(2)
    const gate = api.hold(isPut)
    await ctx.press('保存する')
    await goTo(ctx, `/recipes/${r.id}`)
    await goTo(ctx, `/recipes/${r.id}/edit`)
    expect(ctx.field('タイトル').value).toBe('肉じゃが v2')
    setValue(ctx.field('タイトル'), '肉じゃが v3')
    await settle(2)
    gate.fail()
    await settle(6)
    expect(ctx.sessionStorage.holds('肉じゃが v3')).toBe(true)
    await ctx.reload(`/recipes/${r.id}/edit`)
    expect(ctx.field('タイトル').value).toBe('肉じゃが v3')
  })

  it('2: 投稿。古い画面の失敗のあとも、新しい画面で直した入力が預かりに残る', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill(BASIC)
    await postAndCut(api, ctx)
    setValue(ctx.field('タイトル'), '卵焼き v2')
    await settle(2)
    const gate = api.hold(isPost)
    await ctx.press('投稿する')
    await goTo(ctx, '/')
    await goTo(ctx, '/recipes/new')
    expect(ctx.field('タイトル').value).toBe('卵焼き v2')
    setValue(ctx.field('タイトル'), '卵焼き v3')
    await settle(2)
    gate.fail()
    await settle(6)
    expect(ctx.sessionStorage.holds('卵焼き v3')).toBe(true)
    await ctx.reload('/recipes/new')
    expect(ctx.field('タイトル').value).toBe('卵焼き v3')
  })
})

// ------------------------------------------------------------------ 2 と同じ形：離れた古い画面の返事が 404
describe('2 と同じ形：送っている間に離れた古い画面の返事が 404 でも、預かりは残す（入力は、もう預かりにしか残っていない）', () => {
  it('2-404: 編集。次に開くと読み込みが 404 で、入力が戻り「このレシピは削除されました」。そこで預かりが空になる', async () => {
    const { api, r, ctx } = await openEdit()
    await editAndFail(api, ctx)
    const gate = api.hold(isPut)
    await ctx.press('保存する')
    expect(await goTo(ctx, `/recipes/${r.id}`)).toBe(KEPT_CONFIRM)
    api.removeBehindTheScenes(r.id)
    gate.release() // サーバーは 404 を返す
    await settle(8)
    expect(ctx.sessionStorage.holds(EDITED)).toBe(true)
    await goTo(ctx, `/recipes/${r.id}/edit`)
    expect(ctx.has('このレシピは削除されました')).toBe(true)
    expect(ctx.field('タイトル').value).toBe(EDITED)
    expect(ctx.find(REPOST)).not.toBeNull()
    expect(ctx.sessionStorage.holds(EDITED)).toBe(false)
  })

  it('2-404: 投稿。次に開くと入力が戻り、自動では送らない。送ると 404 で新しい番号札に変わり、もう一度押すと新しい札で投稿できる', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill(BASIC)
    await postAndCut(api, ctx, (a) => a.lostReply(isPost)) // 1 回目は保存済み
    const key1 = posts(api)[0].headers['idempotency-key']
    const gate = api.hold(isPost)
    await ctx.press('投稿する')
    expect(await goTo(ctx, '/')).toBe(KEPT_CONFIRM)
    api.removeBehindTheScenes(api.recipes[0].id)
    gate.release() // 番号札のレシピが消されているので 404
    await settle(8)
    expect(ctx.sessionStorage.holds('卵焼き')).toBe(true)
    await goTo(ctx, '/recipes/new')
    expect(ctx.field('タイトル').value).toBe('卵焼き')
    await settle(6)
    expect(posts(api)).toHaveLength(2) // 自動では送らない
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(api)).toHaveLength(3)
    expect(posts(api)[2].headers['idempotency-key']).toBe(key1) // 戻した札で送る
    expect(api.recipes).toHaveLength(0)
    expect(ctx.has('前の投稿は削除されたので、新しい投稿として送ります')).toBe(true)
    expect(ctx.field('タイトル').value).toBe('卵焼き')
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(api)).toHaveLength(4)
    expect(posts(api)[3].headers['idempotency-key']).not.toBe(key1) // 新しい番号札
    expect(api.recipes).toHaveLength(1)
    expect(ctx.pathname()).toBe(`/recipes/${api.recipes[0].id}`)
  })
})

// ------------------------------------------------------------------ 3
describe('3: 登録を送っている間に画面を離れた', () => {
  const NEW_USER = { email: 'hanako@example.com', password: 'Zx9uniquePw42', username: 'hanako_1', displayName: 'はなこ' }
  const isRegister = 'POST /api/auth/register'
  async function registerHeld(api: FakeApi) {
    const gate = api.hold(isRegister)
    const ctx = await mountAt('/register', { api })
    setValue(ctx.field('メールアドレス'), NEW_USER.email)
    setValue(ctx.field('ユーザー名'), NEW_USER.username)
    setValue(ctx.field('表示名'), NEW_USER.displayName)
    setValue(ctx.field('パスワード'), NEW_USER.password)
    await settle(1)
    await ctx.press('登録する')
    expect(gate.pending).toBe(1)
    return { ctx, gate }
  }

  it('3: 結果が分からない失敗。自動のログインはせず、いまの画面に「通信が途中で切れました。ログインを試してください」', async () => {
    const api = createFakeApi()
    const { ctx, gate } = await registerHeld(api)
    await ctx.router.push('/')
    await settle(2)
    gate.fail()
    await settle(8)
    expect(api.callsTo('POST /api/auth/login')).toHaveLength(0)
    expect(ctx.pathname()).toBe('/')
    expect(ctx.has('通信が途中で切れました。ログインを試してください')).toBe(true)
  })

  it('3: 離れたあと別の人がログインしていたら、登録が成功しても切りかえない（移動もしない）。「登録できました。ログインしてください」を出す', async () => {
    const api = createFakeApi()
    const other = api.seedUser({ displayName: 'たろう' })
    const { ctx, gate } = await registerHeld(api)
    await ctx.router.push('/login')
    await settle(2)
    await ctx.logIn(other)
    expect(ctx.pathname()).toBe('/')
    gate.release()
    await settle(8)
    expect(api.callsTo('POST /api/auth/login')).toHaveLength(1) // たろうのログインだけ
    expect(ctx.pathname()).toBe('/')
    expect(ctx.has('たろう')).toBe(true)
    expect(ctx.has('登録できました。ログインしてください')).toBe(true)
  })

  it('3: 離れたあと別の人がログインしていたら、結果が分からない失敗でも自動のログインはしない', async () => {
    const api = createFakeApi()
    const other = api.seedUser({ displayName: 'たろう' })
    const { ctx, gate } = await registerHeld(api)
    await ctx.router.push('/login')
    await settle(2)
    await ctx.logIn(other)
    gate.respond(500, { code: 'internal', detail: MSG.server })
    await settle(8)
    expect(api.callsTo('POST /api/auth/login')).toHaveLength(1)
    expect(ctx.has('たろう')).toBe(true)
    expect(ctx.has('通信が途中で切れました。ログインを試してください')).toBe(true)
  })
})

// ------------------------------------------------------------------ Sonnet レビュー 1・3
describe('S1: 自動のログインの返事を待つ間に、別の人がログインした', () => {
  const NEW_USER = { email: 'hanako@example.com', password: 'Zx9uniquePw42', username: 'hanako_1', displayName: 'はなこ' }
  async function fillRegister(ctx: Ctx) {
    setValue(ctx.field('メールアドレス'), NEW_USER.email)
    setValue(ctx.field('ユーザー名'), NEW_USER.username)
    setValue(ctx.field('表示名'), NEW_USER.displayName)
    setValue(ctx.field('パスワード'), NEW_USER.password)
    await settle(1)
  }
  /** 自動のログインの返事を止めておき、その間にログイン画面へ移って別の人（たろう）でログインする */
  async function otherLogsInWhileAutoLogin(arm: (api: FakeApi) => unknown) {
    const api = createFakeApi()
    const other = api.seedUser({ displayName: 'たろう' })
    arm(api)
    const lg = api.hold('POST /api/auth/login') // 最初の 1 本（はなこの自動のログイン）だけ止める
    const ctx = await mountAt('/register', { api })
    await fillRegister(ctx)
    await ctx.press('登録する')
    await settle(4)
    expect(lg.pending).toBe(1)
    await ctx.router.push('/login')
    await settle(2)
    await ctx.logIn(other)
    expect(ctx.has('たろう')).toBe(true)
    lg.release() // はなこのログインの返事が、あとから戻る
    await settle(8)
    return { api, ctx }
  }

  it.each<[string, (api: FakeApi) => unknown]>([
    ['登録が成功したあとの自動のログイン', () => undefined],
    ['登録の結果が分からないときの 1 回の試し', (api) => api.lostReply('POST /api/auth/register')],
  ])('S1: %s。あとから戻った返事で、ログイン中の人（たろう）を切りかえない。「登録できました。ログインしてください」を出す', async (_n, arm) => {
    const { api, ctx } = await otherLogsInWhileAutoLogin(arm)
    expect(ctx.has('たろう')).toBe(true)
    expect(ctx.has('はなこ')).toBe(false)
    expect(ctx.has('登録できました。ログインしてください')).toBe(true)
    // 使わなかったはなこの札は、サーバーでも使えなくする（7 日間使える札を残さない）
    expect(api.callsTo('POST /api/auth/logout')).toHaveLength(1)
  })

  it('S3: ログイン中の人が登録画面から別のアカウントを登録した。切りかえず、だれでログイン中かと、切りかえ方を伝える', async () => {
    const api = createFakeApi()
    const other = api.seedUser({ displayName: 'たろう' })
    const ctx = await mountAt('/register', { api, user: other })
    await fillRegister(ctx)
    await ctx.press('登録する')
    await settle(8)
    expect(api.users).toHaveLength(2)
    expect(api.callsTo('POST /api/auth/login')).toHaveLength(0)
    expect(ctx.has('たろう')).toBe(true)
    expect(ctx.has('登録できました。いまは「たろう」でログイン中です。新しいアカウントで使うには、ログアウトしてからログインしてください')).toBe(true)
  })
})

// ------------------------------------------------------------------ Sonnet レビュー 2
describe('S2: U3 の引き継ぎ先のレシピに、結果の分からない編集の預かりがすでにある', () => {
  async function both() {
    const { api, ctx } = await openNew()
    await ctx.fill(BASIC)
    await postAndCut(api, ctx, (a) => a.lostReply(isPost)) // 1 回目は保存済み（レシピ X）
    const x = api.recipes[0]
    await goTo(ctx, `/recipes/${x.id}/edit`)
    await editAndFail(api, ctx, undefined, '卵焼き（編集の直し）')
    await goTo(ctx, '/recipes/new')
    expect(ctx.field('タイトル').value).toBe('卵焼き')
    setValue(ctx.field('タイトル'), '卵焼き（投稿の直し）')
    await settle(2)
    return { api, ctx, x }
  }

  it('S2: 画面にいるとき。前の編集の預かりを上書きせず、投稿の入力も預かったまま残す。どうすればよいかを出す', async () => {
    const { api, ctx } = await both()
    await ctx.press('投稿する')
    await settle(6)
    expect(api.recipes).toHaveLength(1)
    expect(ctx.sessionStorage.holds('卵焼き（編集の直し）')).toBe(true)
    expect(ctx.sessionStorage.holds('卵焼き（投稿の直し）')).toBe(true)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.field('タイトル').value).toBe('卵焼き（投稿の直し）')
    expect(ctx.has('引き継げませんでした')).toBe(true)
  })

  it('S2: 送っている間に離れたとき。どちらの入力も預かりに残り、どうすればよいかを出す', async () => {
    const { api, ctx } = await both()
    const gate = api.hold(isPost)
    await ctx.press('投稿する')
    await goTo(ctx, '/')
    gate.release()
    await settle(8)
    expect(ctx.sessionStorage.holds('卵焼き（編集の直し）')).toBe(true)
    expect(ctx.sessionStorage.holds('卵焼き（投稿の直し）')).toBe(true)
    expect(ctx.has('引き継げませんでした')).toBe(true)
    expect(ctx.has('を投稿しました')).toBe(false)
  })
})

// ------------------------------------------------------------------ 2.4 節 ⑩：「預かりを捨てる」
describe('⑩: 編集画面で預かりを戻したときの帯の「預かりを捨てる」', () => {
  const DISCARD = '預かりを捨てる'
  async function restored() {
    const { api, r, ctx } = await openEdit()
    await editAndFail(api, ctx)
    await ctx.reload(`/recipes/${r.id}/edit`)
    expect(ctx.field('タイトル').value).toBe(EDITED)
    expect(ctx.has(RESTORED)).toBe(true)
    return { api, r, ctx }
  }

  it('⑩: 戻したときの帯に「預かりを捨てる」がある（ボタンの形＝高さ 44px の .btn）', async () => {
    const { ctx } = await restored()
    const btn = ctx.get(DISCARD)
    expect(btn.tagName).toBe('BUTTON')
    expect(btn.classList.contains('btn')).toBe(true)
  })

  it('⑩: 押すと、入力は読み込んだ内容に戻り、預かりは空になり、帯が消える。離れても確認は出ず、開き直しても戻らない', async () => {
    const { r, ctx } = await restored()
    await ctx.press(DISCARD)
    expect(ctx.field('タイトル').value).toBe('肉じゃが')
    expect(ctx.sessionStorage.holds(EDITED)).toBe(false)
    expect(ctx.has(RESTORED)).toBe(false)
    expect(ctx.find(DISCARD)).toBeNull()
    expect(await goTo(ctx, `/recipes/${r.id}`)).toBe(null)
    await goTo(ctx, `/recipes/${r.id}/edit`)
    expect(ctx.field('タイトル').value).toBe('肉じゃが')
    expect(ctx.has(RESTORED)).toBe(false)
  })

  it('⑩: 続けて 2 回押しても壊れない（1 回目で帯ごと消える）', async () => {
    const { ctx } = await restored()
    const btn = ctx.get(DISCARD)
    btn.click()
    btn.click()
    await settle(4)
    expect(ctx.field('タイトル').value).toBe('肉じゃが')
    expect(ctx.sessionStorage.holds(EDITED)).toBe(false)
  })

  it('⑩: 捨てたあとに直してから離れると、確認は「入力が消えます」（預かりがないので）', async () => {
    const { ctx } = await restored()
    await ctx.press(DISCARD)
    setValue(ctx.field('タイトル'), '肉じゃが（捨てたあと）')
    await settle(2)
    expect(ctx.sessionStorage.holds('肉じゃが（捨てたあと）')).toBe(false) // 捨てたあとの直しは預けない
    await ctx.press('やめる')
    expect(ctx.has(LOSE_CONFIRM)).toBe(true)
    expect(ctx.has(KEPT_CONFIRM)).toBe(false)
  })

  it('⑩: 捨てたあとは、送った中身・読んだ version などの持ち物も捨てる。保存は読み込んだ version で送り、409 にならない', async () => {
    const { api, r, ctx } = await openEdit()
    await editAndFail(api, ctx, (a) => a.lostReply(isPut)) // 保存済み（version 2）
    setValue(ctx.field('タイトル'), '肉じゃが（もう一度直した）')
    await settle(2)
    await ctx.reload(`/recipes/${r.id}/edit`)
    expect(ctx.field('タイトル').value).toBe('肉じゃが（もう一度直した）')
    await ctx.press(DISCARD)
    expect(ctx.field('タイトル').value).toBe(EDITED) // 読み込んだ（保存済みの）内容
    setValue(ctx.field('タイトル'), '肉じゃが（捨てたあと）')
    await settle(1)
    api.clearCalls()
    await ctx.press('保存する')
    await settle(6)
    expect(api.calls.filter(isPut)[0].body.version).toBe(2)
    expect(ctx.find(SAVE_MINE)).toBeNull()
    expect(ctx.has(ALREADY_SAVED)).toBe(false)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
  })

  it('⑩・⑧: 引き継ぎが止まっていた（編集の預かりがあった）状態から、捨てたあとに投稿し直すと引き継げる', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill(BASIC)
    await postAndCut(api, ctx, (a) => a.lostReply(isPost))
    const x = api.recipes[0]
    await goTo(ctx, `/recipes/${x.id}/edit`)
    await editAndFail(api, ctx, undefined, '卵焼き（編集の直し）')
    await goTo(ctx, '/recipes/new')
    setValue(ctx.field('タイトル'), '卵焼き（投稿の直し）')
    await settle(2)
    await ctx.press('投稿する')
    await settle(6)
    expect(ctx.has('引き継げませんでした')).toBe(true)
    // 編集の書きかけを捨てる
    await goTo(ctx, `/recipes/${x.id}/edit`)
    expect(ctx.field('タイトル').value).toBe('卵焼き（編集の直し）')
    await ctx.press(DISCARD)
    expect(ctx.sessionStorage.holds('卵焼き（編集の直し）')).toBe(false)
    // 投稿画面に戻って押し直すと、引き継げる
    await goTo(ctx, '/recipes/new')
    expect(ctx.field('タイトル').value).toBe('卵焼き（投稿の直し）')
    await ctx.press('投稿する')
    await settle(6)
    expect(ctx.pathname()).toBe(`/recipes/${x.id}/edit`)
    expect(ctx.field('タイトル').value).toBe('卵焼き（投稿の直し）')
    expect(ctx.find(SAVE_MINE)).not.toBeNull()
    expect(api.recipes).toHaveLength(1)
  })
})

// ------------------------------------------------------------------ Sonnet レビュー 4
describe('S4: 投稿が成功したのに画面が移れなかった', () => {
  it('S4: 何も出ずに終わらず、「「卵焼き」を投稿しました」を出す', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill(BASIC)
    const stop = ctx.router.beforeEach((to: any) => !/^\/recipes\/\d+$/.test(to.path))
    await ctx.press('投稿する')
    await settle(6)
    stop()
    expect(api.recipes).toHaveLength(1)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.has('「卵焼き」を投稿しました')).toBe(true)
  })
})

// ------------------------------------------------------------------ 4
describe('4: 戻した編集の画面で、削除の合図が来た', () => {
  it('4: 「このレシピは削除されました」で入力は画面に残り、預かりは空になる。離れる確認は「入力が消えます」。「新しいレシピとして投稿し直す」で引き継げる', async () => {
    const { api, r, ctx } = await openEdit()
    await editAndFail(api, ctx)
    await goTo(ctx, `/recipes/${r.id}`)
    const gate = api.hold(isDelete)
    await ctx.press('削除する')
    await ctx.press('削除する')
    await ctx.router.push(`/recipes/${r.id}/edit`)
    await settle(4)
    expect(ctx.field('タイトル').value).toBe(EDITED)
    gate.release()
    await settle(8)
    expect(ctx.has('このレシピは削除されました')).toBe(true)
    expect(ctx.field('タイトル').value).toBe(EDITED)
    expect(ctx.sessionStorage.holds(EDITED)).toBe(false)
    await ctx.press('やめる')
    expect(ctx.has(LOSE_CONFIRM)).toBe(true)
    await ctx.press('このまま書く')
    await ctx.press(REPOST)
    await settle(4)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.field('タイトル').value).toBe(EDITED)
  })
})

// ------------------------------------------------------------------ 5
describe('5: 開き直したあとの 409 でも、前の送信が保存されていたと分かる', () => {
  it('5: 返事が消えて保存済み → 入力を直して開き直し → 保存で 409。「前の送信がすでに保存されていました」を出す', async () => {
    const { api, r, ctx } = await openEdit()
    await editAndFail(api, ctx, (a) => a.lostReply(isPut))
    setValue(ctx.field('タイトル'), '肉じゃが（もう一度直した）')
    await settle(2)
    await ctx.reload(`/recipes/${r.id}/edit`)
    expect(ctx.field('タイトル').value).toBe('肉じゃが（もう一度直した）')
    await ctx.press('保存する')
    await settle(6)
    expect(ctx.find(SAVE_MINE)).not.toBeNull()
    expect(ctx.has(ALREADY_SAVED)).toBe(true)
  })
})

// ------------------------------------------------------------------ 6
describe('6: 預かりがサーバーの内容と同じ（保存済み）なら戻さない', () => {
  it('6: 返事が消えて保存済みのまま開き直すと、「戻しました」は出ず、預かりは空になる', async () => {
    const { api, r, ctx } = await openEdit()
    await editAndFail(api, ctx, (a) => a.lostReply(isPut))
    await ctx.reload(`/recipes/${r.id}/edit`)
    expect(ctx.field('タイトル').value).toBe(EDITED)
    expect(ctx.has(RESTORED)).toBe(false)
    expect(ctx.sessionStorage.holds(EDITED)).toBe(false)
    // 何も変えていないので、離れても確認は出ない
    expect(await goTo(ctx, '/')).toBe(null)
  })
})

// ------------------------------------------------------------------ (a)
describe('(a): U3 の引き継ぎが、札切れの編集の直しかけを上書きしない', () => {
  it('(a): 編集の直しかけを預けたまま投稿で U3 になっても、あとで編集画面を開くと直しかけが戻る', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: 'カレー' })
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill(BASIC)
    await postAndCut(api, ctx, (a) => a.lostReply(isPost))
    await goTo(ctx, `/recipes/${r.id}/edit`)
    setValue(ctx.field('タイトル'), 'カレー（札切れの直し）')
    await settle(1)
    api.revokeAllSessions()
    await ctx.press('保存する')
    await settle(6)
    expect(ctx.pathname()).toBe('/login')
    // ログインせずに投稿画面へ向かい、そこでログインする（編集の直しかけは預かったまま）
    await ctx.router.push('/recipes/new')
    await settle(4)
    await ctx.logIn(me)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.field('タイトル').value).toBe('卵焼き')
    setValue(ctx.field('タイトル'), '卵焼き（直した）')
    await settle(1)
    await ctx.press('投稿する')
    await settle(6)
    const egg = api.recipes.find((x) => x.title === '卵焼き')!
    expect(ctx.pathname()).toBe(`/recipes/${egg.id}/edit`)
    await goTo(ctx, `/recipes/${r.id}/edit`)
    expect(ctx.field('タイトル').value).toBe('カレー（札切れの直し）')
  })
})

// ------------------------------------------------------------------ (b)
describe('(b): 投稿が成功したのに画面が移れなかった', () => {
  it('(b): 成功した分は預かりから外す', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill(BASIC)
    await postAndCut(api, ctx)
    expect(ctx.sessionStorage.holds('卵焼き')).toBe(true)
    const stop = ctx.router.beforeEach((to: any) => !/^\/recipes\/\d+$/.test(to.path))
    await ctx.press('投稿する')
    await settle(6)
    stop()
    expect(api.recipes).toHaveLength(1)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.sessionStorage.holds('卵焼き')).toBe(false)
  })
})

// ------------------------------------------------------------------ (c)
class FullStorage extends MemoryStorage {
  full = true
  setItem(k: string, v: string) {
    if (this.full) throw new DOMException('quota', 'QuotaExceededError')
    super.setItem(k, v)
  }
}
describe('(c): sessionStorage に書けず、この画面のメモリにしか預けられなかった', () => {
  it('(c): 投稿。「入力を預かれませんでした。この画面を閉じると消えます」を出し、離れる確認は「入力が消えます」', async () => {
    const { api, ctx } = await openNew(createFakeApi(), { sessionStorage: new FullStorage() })
    await ctx.fill(BASIC)
    await postAndCut(api, ctx)
    expect(ctx.has(NOT_STORED)).toBe(true)
    await ctx.press('やめる')
    expect(ctx.has(LOSE_CONFIRM)).toBe(true)
    expect(ctx.has(KEPT_CONFIRM)).toBe(false)
  })

  it('(c): 編集。同じ一言を出し、離れる確認は「入力が消えます」', async () => {
    const { api, ctx } = await openEdit(createFakeApi(), { sessionStorage: new FullStorage() })
    await editAndFail(api, ctx)
    expect(ctx.has(NOT_STORED)).toBe(true)
    await ctx.press('やめる')
    expect(ctx.has(LOSE_CONFIRM)).toBe(true)
  })
})

// ------------------------------------------------------------------ (d)
describe('(d): ログインしたとき、壊れた預かりを捨てたら、その場で一言を出す', () => {
  it('(d): 投稿・編集の画面を開かなくても、ログインの直後に「読み取れなかったので、戻せませんでした」が出る', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill(BASIC)
    await postAndCut(api, ctx)
    for (let i = 0; i < ctx.sessionStorage.length; i++) {
      const k = ctx.sessionStorage.key(i)!
      if ((ctx.sessionStorage.getItem(k) ?? '').includes('卵焼き')) ctx.sessionStorage.setItem(k, '{壊れた')
    }
    ctx.localStorage.clear()
    await ctx.reload('/login')
    await ctx.logIn(api.users[0])
    expect(ctx.pathname()).toBe('/')
    expect(ctx.has(UNREADABLE)).toBe(true)
  })
})

// ------------------------------------------------------------------ (e)
describe('(e): U3 で、返事のレシピに version がない', () => {
  it('(e): 編集画面で入力を失わず、2 択の画面（自分の入力を残す形）になる', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill(BASIC)
    await postAndCut(api, ctx, (a) => a.lostReply(isPost))
    setValue(ctx.field('タイトル'), '卵焼き（直した）')
    await settle(1)
    api.intercept(
      isPost,
      async (_r, next) => {
        const res = await next()
        const b = await res.json()
        delete b.recipe.version
        return json(res.status, b)
      },
      { times: 1 },
    )
    await ctx.press('投稿する')
    await settle(8)
    expect(ctx.pathname()).toBe(`/recipes/${api.recipes[0].id}/edit`)
    expect(ctx.has(UNREADABLE)).toBe(false)
    expect(ctx.field('タイトル').value).toBe('卵焼き（直した）')
    expect(ctx.find(SAVE_MINE)).not.toBeNull()
    expect(posts(api)).toHaveLength(2)
  })
})
