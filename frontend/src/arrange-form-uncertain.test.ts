// アレンジして作る画面（PR⑬）の預かり：FA8・FA8b・FA8c・FA9、期限（U8〜U10 のアレンジ版）、ログイン画面を経由する場合
// 設計書：screen-design-arrange.md 3 節（結果が分からない失敗の項）・8.2 節、scenarios-arrange.md FA8〜FA9、
//         screen-design.md 2.4 節、scenarios-uncertain-failure.md、frontend-test-contract.md 8 節「預かり」
// 時刻は uncertain.test.ts と同じく、createCookShare を包んで Deps.now を差しかえる（期限の場面があるため、このファイルに分けた）。
// 落ちるテストを先に書く（画面はまだない）。設計書だけから書く：実装（NewView.vue・draft.ts など）は見ていない。
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mountAt, settle, squash, isHidden, type Ctx, type RecipeInput } from './testing/harness'
import { createFakeApi, isCreateCall, isDetailGet, MSG, type FakeApi, type FakeRecipe, type FakeUser } from './testing/fakeApi'

const clock = vi.hoisted(() => ({ t: 0 }))
vi.mock('./createCookShare', async (importOriginal) => {
  const mod = await importOriginal<typeof import('./createCookShare')>()
  return {
    ...mod,
    createCookShare: (deps: any) => mod.createCookShare({ ...deps, now: () => clock.t }),
  }
})
// 偽のサーバーの時刻（2026-11-09 09:00Z）に合わせる
const T0 = Date.parse('2026-11-09T09:00:00Z')
const DAY = 24 * 60 * 60 * 1000
const SIX_DAYS = 6 * DAY
beforeEach(() => {
  clock.t = T0
})
afterEach(() => {
  vi.restoreAllMocks()
})
// 画面を何度も開き直す場面が多い（契約書 6 節）
vi.setConfig({ testTimeout: 30000 })

// ---------------------------------------------------------------- 設計書の文言
const NOT_FOUND = '元のレシピが見つかりませんでした'
const BAD_INFO = '元のレシピの情報が正しくありません'
const RELOAD_PARENT = '元を読み込み直す'
const POST_AS_NEW = '新しいレシピとして投稿する'
const DELETED_BAND = '書いている間に、元のレシピが削除されていました。アレンジとして投稿しました'
const BAND = (title: string) => `🌱「${title}」をアレンジして作ります`
const MISMATCH = '前に書いていた内容は別のアカウントのものなので、戻しませんでした'
const UNREADABLE = '前に書いていた内容を読み取れなかったので、戻せませんでした'
const EXPIRED_NOTICE = '前の投稿が保存されたか分かりません。一覧で確かめてから、もう一度「投稿する」を押してください'
const KEPT_CONFIRM = '入力は預かってあります。移りますか？'
const LOSE_CONFIRM = '入力が消えます。移りますか？'
const RESTORED = '前に書いていた内容を戻しました'
// 投稿の預かりのキー（screen-design.md 2.4 節に書いてある名前）
const DRAFT_KEY = 'cookshare.pendingPost'

const API_BAD_COPY = '元のレシピの写しが正しくありません。画面を読み込み直してください'

// ---------------------------------------------------------------- 道具
function bandOf(ctx: Ctx, role: 'status' | 'alert', text: string): HTMLElement | undefined {
  return Array.from(ctx.container.querySelectorAll<HTMLElement>(`[role="${role}"]`)).find(
    (e) => !isHidden(e) && squash(e.textContent ?? '').includes(squash(text)),
  )
}
const posts = (api: FakeApi) => api.createCalls()
const anyDetailGets = (api: FakeApi) => api.calls.filter((c) => c.method === 'GET' && /^\/api\/recipes\/[^/]+$/.test(c.path))
const copyOf = (r: FakeRecipe) => ({ ingredients: r.ingredients.map((i) => ({ name: i.name, amount: i.amount })), steps: [...r.steps] })
const childrenOf = (api: FakeApi, p: FakeRecipe) => api.recipes.filter((r) => r.arrange?.parentRecipeId === p.id)
/** 2xx なのに、本文が JSON として読めない返事（サーバーの処理は済ませる） */
const unreadableOk = (api: FakeApi) =>
  api.intercept(isCreateCall, async (_r, next) => {
    await next()
    return new Response('<html>Wi-Fi にログインしてください</html>', { status: 200, headers: { 'Content-Type': 'text/html' } })
  }, { times: 1 })

type World = { api: FakeApi; me: FakeUser; mio: FakeUser; parent: FakeRecipe }
function world(): World {
  const api = createFakeApi()
  const me = api.seedUser() // みどり：アレンジする人
  const mio = api.seedUser({ displayName: 'みお' }) // 親の作者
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
  return { api, me, mio, parent }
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
const NEW_PARENT = {
  title: '鶏肉の肉じゃが（改）',
  ingredients: [
    { name: '鶏もも肉', amount: '400g' },
    { name: 'みりん', amount: '大さじ1' },
  ],
  steps: ['鶏肉を一口大に切る', 'みりんで煮る'],
}
const openForm = (w: World) => mountAt(urlOf(w.parent), { api: w.api, user: w.me })
/** 入力を直して投稿し、結果が分からない失敗にする（既定は通信切れ＝サーバーには届いていない） */
async function failFirst(w: World, arm: (api: FakeApi) => unknown = (a) => a.networkDown(isCreateCall)) {
  const ctx = await openForm(w)
  await ctx.fill(EDITED)
  arm(w.api)
  await ctx.press('投稿する')
  await settle(4)
  return ctx
}

/** 預かりの中身を直す（形を壊す場面用）。キーの名前は設計書にある `cookshare.pendingPost` */
function mutateDraft(ctx: Ctx, fn: (v: any) => any) {
  const raw = ctx.sessionStorage.getItem(DRAFT_KEY)
  expect(raw, `預かり（${DRAFT_KEY}）が sessionStorage にない`).not.toBeNull()
  ctx.sessionStorage.setItem(DRAFT_KEY, JSON.stringify(fn(JSON.parse(raw!))))
}
/** 入れ子の中のどこにあっても、その名前の欄を取りのぞく */
function dropDeep(v: any, names: string[]): any {
  if (Array.isArray(v)) return v.map((x) => dropDeep(x, names))
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) if (!names.includes(k)) o[k] = dropDeep(x, names)
    return o
  }
  return v
}
/** 入れ子の中のどこにあっても、その名前の欄の値を差しかえる */
function setDeep(v: any, name: string, value: unknown): any {
  if (Array.isArray(v)) return v.map((x) => setDeep(x, name, value))
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) o[k] = k === name ? value : setDeep(x, name, value)
    return o
  }
  return v
}

/** アプリの中で移る。書きかけの確認が出たら「移る」を押す。出た確認の文言を返す（出なければ null） */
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

// ================================================================ FA8
describe('FA8: アレンジの投稿が結果の分からない失敗 → 再読み込み（親を読まず、預かりの値で開く）', () => {
  it('その場で、預かりに入力・番号札・savedAt に加えて、親の番号・版・写し・タイトルが入る（画面を離れていなくても）', async () => {
    const w = world()
    const ctx = await failFirst(w)
    const raw = ctx.sessionStorage.getItem(DRAFT_KEY)
    expect(raw).not.toBeNull()
    for (const k of ['parentRecipeId', 'parentVersion', 'parentCopy', 'parentTitle', 'savedAt']) expect(raw!, k).toContain(`"${k}"`)
    expect(raw!).toContain(ctx.randomIds[0])
    expect(raw!).toContain('カレー粉を炒める')
  })

  it.each<[string, (api: FakeApi) => unknown, number]>([
    ['通信切れ（届いていない）', (api) => api.networkDown(isCreateCall), 0],
    ['500', (api) => api.replyError(isCreateCall, 500, 'internal', MSG.server), 0],
    ['返事だけ消えた（保存済み）', (api) => api.lostReply(isCreateCall), 1],
    ['2xx なのに読めない返事（保存済み）', (api) => unreadableOk(api), 1],
  ])('%s：再読み込みしても親の詳細は読まず、入力・橙の帯・番号札が戻る。「投稿する」で同じ札・同じ本文を送り、2 件にならない', async (_n, arm, savedCount) => {
    const w = world()
    const ctx = await failFirst(w, arm)
    const first = posts(w.api)[0]
    expect(childrenOf(w.api, w.parent)).toHaveLength(savedCount)
    w.api.clearCalls()
    await ctx.reload(urlOf(w.parent))
    expect(anyDetailGets(w.api)).toHaveLength(0) // 親を読まない
    const v = ctx.read()
    expect(v.title).toBe('鶏肉・カレー風味')
    expect(v.ingredients).toEqual([
      ['鶏もも肉', '300g'],
      ['カレー粉', '小さじ2'],
    ])
    expect(v.steps).toEqual([['鶏肉を切る'], ['カレー粉を炒める']])
    expect(bandOf(ctx, 'status', BAND('鶏肉の肉じゃが'))).toBeTruthy() // parentTitle から
    expect(ctx.has(MISMATCH)).toBe(false)
    expect(ctx.has(EXPIRED_NOTICE)).toBe(false)
    await settle(6)
    expect(posts(w.api)).toHaveLength(0) // 自動では送らない
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(w.api)).toHaveLength(1)
    expect(posts(w.api)[0].headers['idempotency-key']).toBe(first.headers['idempotency-key'])
    expect(posts(w.api)[0].body).toEqual(first.body) // 親の番号・版・写しも、預かりのまま
    expect(childrenOf(w.api, w.parent)).toHaveLength(1) // 2 件にならない
    expect(ctx.pathname()).toBe(`/recipes/${w.api.recipes[w.api.recipes.length - 1].id}`)
    expect(anyDetailGets(w.api).filter((c) => c.path === `/api/recipes/${w.parent.id}`)).toHaveLength(0)
  })

  it('預かりを戻したあとに親が編集されていても、親の版は預かりのまま（読み直して新しくしない）。版のずれは 409 の画面が受け持つ', async () => {
    const w = world()
    const ctx = await failFirst(w)
    w.api.editBehindTheScenes(w.parent.id, NEW_PARENT) // version 4
    await ctx.reload(urlOf(w.parent))
    expect(bandOf(ctx, 'status', BAND('鶏肉の肉じゃが'))).toBeTruthy() // 古い親のタイトルのまま
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(w.api)[posts(w.api).length - 1].body.parentVersion).toBe(3)
    expect(posts(w.api)[posts(w.api).length - 1].body.parentCopy).toEqual({
      ingredients: [
        { name: '鶏もも肉', amount: '300g' },
        { name: '醤油', amount: '大さじ3' },
      ],
      steps: ['鶏肉を切る', '醤油で煮る'],
    })
  })

  it('戻した預かりの入力を直してから押しても、同じ番号札で、親の欄は預かりのまま（入力欄の写しにしない）', async () => {
    const w = world()
    const ctx = await failFirst(w)
    const first = posts(w.api)[0]
    await ctx.reload(urlOf(w.parent))
    await ctx.fill({ title: '直したタイトル', steps: ['まったくちがう手順'] })
    await ctx.press('投稿する')
    await settle(6)
    const last = posts(w.api)[posts(w.api).length - 1]
    expect(last.headers['idempotency-key']).toBe(first.headers['idempotency-key'])
    expect(last.body.title).toBe('直したタイトル')
    expect(last.body.parentCopy).toEqual(first.body.parentCopy)
    expect(last.body.parentVersion).toBe(first.body.parentVersion)
  })

  it('預かりがある画面を、アプリの中で離れるときの確認は「入力は預かってあります。移りますか？」', async () => {
    const w = world()
    const ctx = await failFirst(w)
    await ctx.reload(urlOf(w.parent))
    const shown = await goTo(ctx, '/')
    expect(shown).toBe(KEPT_CONFIRM)
  })
})

// ================================================================ FA8b
describe('FA8b: 預かりを戻すとき、親がもう削除されている（または親の読み込みが失敗する）', () => {
  const GONE: [string, (w: World) => void][] = [
    ['親が削除された', (w) => w.api.removeBehindTheScenes(w.parent.id)],
    ['親の読み込みが 500', (w) => w.api.replyError(isDetailGet(w.parent.id), 500, 'internal', MSG.server, undefined, { times: 99 })],
    ['親の読み込みが通信切れ', (w) => w.api.networkDown(isDetailGet(w.parent.id), { times: 99 })],
  ]

  it.each(GONE)('%s：預かりがあるので親を読まず、画面は開く（入力が使われなくなることがない）。帯・入力は預かりのまま', async (_n, gone) => {
    const w = world()
    const ctx = await failFirst(w)
    gone(w)
    w.api.clearCalls()
    await ctx.reload(urlOf(w.parent))
    expect(ctx.has(NOT_FOUND)).toBe(false)
    expect(ctx.has('読み込めませんでした')).toBe(false)
    expect(ctx.read().title).toBe('鶏肉・カレー風味')
    expect(bandOf(ctx, 'status', BAND('鶏肉の肉じゃが'))).toBeTruthy()
    expect(w.api.detailGets(w.parent.id)).toHaveLength(0)
  })

  it('親が削除されたあと、預かりから送る：親の欄は預かりのまま、同じ番号札。201 で parentDeleted が真でも「書いている間に…」の帯は出ない', async () => {
    const w = world()
    const ctx = await failFirst(w)
    const first = posts(w.api)[0]
    w.api.removeBehindTheScenes(w.parent.id)
    await ctx.reload(urlOf(w.parent))
    w.api.armCreated({ status: 201, arrange: { parentDeleted: true, parentTitle: null } })
    await ctx.press('投稿する')
    await settle(8)
    const last = posts(w.api)[posts(w.api).length - 1]
    expect(last.body.parentRecipeId).toBe(w.parent.id)
    expect(last.body.parentVersion).toBe(first.body.parentVersion)
    expect(last.body.parentCopy).toEqual(first.body.parentCopy)
    expect(last.headers['idempotency-key']).toBe(first.headers['idempotency-key'])
    expect(ctx.pathname()).toBe(`/recipes/${w.api.recipes[w.api.recipes.length - 1].id}`)
    expect(ctx.has('書いている間に')).toBe(false) // 預かりを戻した画面では出さない
    expect(bandOf(ctx, 'status', DELETED_BAND)).toBeUndefined()
  })

  it('保存済み（返事だけ消えた）で、そのあと親が削除された：預かりから送ると 200 が返り、2 件にならず、帯も出ない', async () => {
    const w = world()
    const ctx = await failFirst(w, (a) => a.lostReply(isCreateCall))
    const child = w.api.recipes[w.api.recipes.length - 1]
    w.api.removeBehindTheScenes(w.parent.id)
    w.api.setArrange(child.id, { parentDeleted: true, parentTitle: null })
    await ctx.reload(urlOf(w.parent))
    await ctx.press('投稿する')
    await settle(8)
    expect(childrenOf(w.api, w.parent)).toHaveLength(1)
    expect(ctx.pathname()).toBe(`/recipes/${child.id}`)
    expect(ctx.has('書いている間に')).toBe(false)
  })

  it('成功したら預かりは空になる。もう一度アレンジ画面を開いても、入力は戻らない（親の中身で開く）', async () => {
    const w = world()
    const ctx = await failFirst(w)
    await ctx.reload(urlOf(w.parent))
    await ctx.press('投稿する')
    await settle(8)
    expect(ctx.sessionStorage.holds('カレー粉')).toBe(false)
    await ctx.router.push(urlOf(w.parent))
    await settle(6)
    expect(ctx.read().title).toBe('鶏肉の肉じゃが')
  })
})

// ================================================================ FA8c
describe('FA8c: 預かりが壊れている（親の写しがない・読めない・形が古い）', () => {
  const DAMAGE: [string, (v: any) => any][] = [
    ['parentCopy がない', (v) => dropDeep(v, ['parentCopy'])],
    ['parentCopy が文字（読めない）', (v) => setDeep(v, 'parentCopy', 'こわれている')],
    ['parentCopy の ingredients が配列でない', (v) => setDeep(v, 'parentCopy', { ingredients: 'x', steps: [] })],
    ['parentVersion が数でない', (v) => setDeep(v, 'parentVersion', 'abc')],
    ['親の欄が全部ない（アレンジの預かりができる前の形）', (v) => dropDeep(v, ['parentRecipeId', 'parentVersion', 'parentCopy', 'parentTitle'])],
  ]

  it.each(DAMAGE)('%s：入力は消さず（預かりの入力がそのまま入る）、親を読み直して親の欄と橙の帯を作る。番号札は預かりのまま', async (_n, damage) => {
    const w = world()
    const ctx = await failFirst(w)
    const first = posts(w.api)[0]
    mutateDraft(ctx, damage)
    w.api.editBehindTheScenes(w.parent.id, NEW_PARENT) // 読み直すと version 4・新しい中身
    w.api.clearCalls()
    await ctx.reload(urlOf(w.parent))
    expect(w.api.detailGets(w.parent.id)).toHaveLength(1) // 親を読んだ
    // 入力は預かりのもの（親の中身で上書きしない）
    expect(ctx.read().title).toBe('鶏肉・カレー風味')
    expect(ctx.read().steps).toEqual([['鶏肉を切る'], ['カレー粉を炒める']])
    expect(bandOf(ctx, 'status', BAND('鶏肉の肉じゃが（改）'))).toBeTruthy()
    await ctx.press('投稿する')
    await settle(6)
    const body = posts(w.api)[0].body
    expect(body.parentRecipeId).toBe(w.parent.id)
    expect(body.parentVersion).toBe(4)
    expect(body.parentCopy).toEqual({ ingredients: NEW_PARENT.ingredients, steps: NEW_PARENT.steps })
    expect(body.title).toBe('鶏肉・カレー風味')
    expect(posts(w.api)[0].headers['idempotency-key']).toBe(first.headers['idempotency-key']) // 保存済みだったら 200 になるよう、札は変えない
  })

  it('親の写しのない預かりで、親がもう見つからない（404）：親を読めないので「元のレシピが見つかりませんでした」。預かりの入力は黙って消さない', async () => {
    const w = world()
    const ctx = await failFirst(w)
    mutateDraft(ctx, (v) => dropDeep(v, ['parentCopy']))
    w.api.removeBehindTheScenes(w.parent.id)
    await ctx.reload(urlOf(w.parent))
    expect(ctx.has(NOT_FOUND)).toBe(true)
    expect(ctx.container.querySelector('form')).toBeNull()
    expect(posts(w.api)).toHaveLength(1) // 最初の送信だけ（reload のあとは何も送らない）
    expect(ctx.sessionStorage.holds('カレー粉')).toBe(true) // 預かりは残っている（黙って捨てない）
  })

  it('戻した預かりが 400（fields.parentCopy）を返し続ける：入力は消さず、赤の帯と「元を読み込み直す」「新しいレシピとして投稿する」の 2 つ', async () => {
    const w = world()
    const ctx = await failFirst(w)
    await ctx.reload(urlOf(w.parent))
    w.api.replyCreate(400, 'invalid', MSG.invalid, { parentCopy: API_BAD_COPY })
    await ctx.press('投稿する')
    await settle(4)
    expect(bandOf(ctx, 'alert', BAD_INFO)).toBeTruthy()
    expect(ctx.find(RELOAD_PARENT)).not.toBeNull()
    expect(ctx.find(POST_AS_NEW)).not.toBeNull()
    expect(ctx.read().title).toBe('鶏肉・カレー風味')
    expect(ctx.sessionStorage.holds('カレー粉')).toBe(true) // まだ預かりのまま（入力が消えない）
    // 「元を読み込み直す」で親の欄だけ新しくして送れば通る。番号札は預かりのまま
    const key0 = posts(w.api)[0].headers['idempotency-key']
    w.api.editBehindTheScenes(w.parent.id, NEW_PARENT)
    await ctx.press(RELOAD_PARENT)
    await ctx.press('投稿する')
    await settle(6)
    const last = posts(w.api)[posts(w.api).length - 1]
    expect(last.body.parentVersion).toBe(4)
    expect(last.body.title).toBe('鶏肉・カレー風味')
    expect(last.headers['idempotency-key']).toBe(key0)
    expect(ctx.sessionStorage.holds('カレー粉')).toBe(false) // 成功したので預かりは空
  })

  it('戻した預かりが 400 のあと「新しいレシピとして投稿する」：親の欄を外し、番号札が新しくなる。入力は残る', async () => {
    const w = world()
    const ctx = await failFirst(w)
    const key0 = posts(w.api)[0].headers['idempotency-key']
    await ctx.reload(urlOf(w.parent))
    w.api.replyCreate(400, 'invalid', MSG.invalid, { parentCopy: API_BAD_COPY })
    await ctx.press('投稿する')
    await settle(4)
    await ctx.press(POST_AS_NEW)
    expect(ctx.has('アレンジして作ります')).toBe(false)
    await ctx.press('投稿する')
    await settle(6)
    const last = posts(w.api)[posts(w.api).length - 1]
    for (const k of ['parentRecipeId', 'parentVersion', 'parentCopy']) expect(last.body?.[k] ?? null, k).toBeNull()
    expect(last.headers['idempotency-key']).not.toBe(key0)
    expect(last.body.title).toBe('鶏肉・カレー風味')
  })
})

// ================================================================ 捨てるときの一言・期限
describe('預かりを捨てる・番号札を使わないときは、必ず一言（screen-design.md 2.4 節）', () => {
  it('別の人がログインした：戻さず捨て、「別のアカウントのものなので、戻しませんでした」。親の中身で開く（親を読む）。前の番号札・入力は残らない', async () => {
    const w = world()
    const taro = w.api.seedUser({ displayName: 'たろう' })
    const ctx = await failFirst(w)
    const oldKey = ctx.randomIds[0]
    ctx.localStorage.clear() // 別の人が使う端末になった
    w.api.clearCalls()
    await ctx.reload(urlOf(w.parent))
    expect(ctx.pathname()).toBe('/login')
    await ctx.logIn(taro)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.query().parent).toBe(String(w.parent.id))
    expect(ctx.has(MISMATCH)).toBe(true)
    expect(ctx.read().title).toBe('鶏肉の肉じゃが') // 前の人の入力ではなく、親の中身
    expect(w.api.detailGets(w.parent.id).length).toBeGreaterThanOrEqual(1)
    for (const gone of ['カレー粉', oldKey]) expect(ctx.sessionStorage.holds(gone), gone).toBe(false)
    await ctx.press('投稿する')
    await settle(6)
    const last = posts(w.api)[posts(w.api).length - 1]
    expect(last.headers['idempotency-key']).not.toBe(oldKey)
    expect(last.body.parentVersion).toBe(3)
  })

  it('預かりの中身が壊れている（JSON として読めない）：「読み取れなかったので、戻せませんでした」を出し、親の中身で開く', async () => {
    const w = world()
    const ctx = await failFirst(w)
    ctx.sessionStorage.setItem(DRAFT_KEY, '{壊れた')
    w.api.clearCalls()
    await ctx.reload(urlOf(w.parent))
    expect(ctx.has(UNREADABLE)).toBe(true)
    expect(ctx.read().title).toBe('鶏肉の肉じゃが')
    expect(bandOf(ctx, 'status', BAND('鶏肉の肉じゃが'))).toBeTruthy()
    expect(w.api.detailGets(w.parent.id)).toHaveLength(1)
  })

  it.each<[string, number]>([
    ['すぐあと（0 ミリ秒）', 0],
    ['1 日後', DAY],
    ['5 日と 23 時間 59 分後', SIX_DAYS - 60 * 1000],
    ['6 日ちょうど', SIX_DAYS],
  ])('期限内（%s）：同じ番号札・預かりの親の欄で送る。期限切れの知らせは出ない', async (_n, elapsed) => {
    const w = world()
    const ctx = await failFirst(w)
    const first = posts(w.api)[0]
    clock.t = T0 + elapsed
    w.api.clearCalls()
    await ctx.reload(urlOf(w.parent))
    expect(ctx.has(EXPIRED_NOTICE)).toBe(false)
    expect(ctx.read().title).toBe('鶏肉・カレー風味')
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(w.api)[0].headers['idempotency-key']).toBe(first.headers['idempotency-key'])
    expect(posts(w.api)[0].body.parentCopy).toEqual(first.body.parentCopy)
  })

  it.each<[string, number]>([
    ['6 日を 1 分過ぎた', SIX_DAYS + 60 * 1000],
    ['時計が戻った（いまが預けた時刻より前）', -60 * 1000],
  ])('期限切れ（%s）：入力は戻し、番号札は新しく作り、「前の投稿が保存されたか分かりません。一覧で確かめてから…」を出す。アレンジの画面のまま', async (_n, elapsed) => {
    const w = world()
    const ctx = await failFirst(w)
    const first = posts(w.api)[0]
    clock.t = T0 + elapsed
    await ctx.reload(urlOf(w.parent))
    expect(ctx.has(EXPIRED_NOTICE)).toBe(true)
    expect(ctx.read().title).toBe('鶏肉・カレー風味') // 入力は戻す
    expect(bandOf(ctx, 'status', '「鶏肉の肉じゃが」をアレンジして作ります')).toBeTruthy() // 親の情報は外さない（アレンジのまま）
    await ctx.press('投稿する')
    await settle(6)
    const last = posts(w.api)[posts(w.api).length - 1]
    expect(last.headers['idempotency-key']).not.toBe(first.headers['idempotency-key'])
    expect(last.body.parentRecipeId).toBe(w.parent.id)
    expect(Array.isArray(last.body.parentCopy?.ingredients)).toBe(true)
    expect(Array.isArray(last.body.parentCopy?.steps)).toBe(true)
    expect(typeof last.body.parentVersion).toBe('number')
  })
})

// ================================================================ FA9
describe('FA9: 送っている間に離れた画面の結果', () => {
  /** 送信を止めたまま（返事待ち）で、別の画面（一覧）へ移る */
  async function leaveWhileSending(w: World) {
    const ctx = await openForm(w)
    await ctx.fill(EDITED)
    const gate = w.api.hold(isCreateCall)
    void ctx.press('投稿する')
    await settle()
    expect(gate.pending).toBe(1)
    await goTo(ctx, '/')
    expect(ctx.pathname()).toBe('/')
    return { ctx, gate }
  }

  it('離れたあとに結果が分からない失敗（通信切れ）：預かりが残り、アレンジの親・版・写しも入っている。開き直すと、親を読まずに入力が戻る', async () => {
    const w = world()
    const { ctx, gate } = await leaveWhileSending(w)
    const first = posts(w.api)[0]
    gate.fail()
    await settle(6)
    const raw = ctx.sessionStorage.getItem(DRAFT_KEY)
    expect(raw).not.toBeNull()
    for (const k of ['parentRecipeId', 'parentVersion', 'parentCopy', 'parentTitle']) expect(raw!, k).toContain(`"${k}"`)
    expect(ctx.pathname()).toBe('/') // 離れた画面に移動しない
    // アレンジ画面の帯・ボタンは別の画面に出さない。結果が分からないことは、赤の知らせ（role="alert"）で黙らずに伝える（2026-11-18 決定）
    expect(ctx.has('アレンジして作ります')).toBe(false)
    expect(ctx.find('もう一度読み込む')).toBeNull()
    expect(bandOf(ctx, 'alert', '「鶏肉・カレー風味」は保存できたか確かめられませんでした')).toBeTruthy()
    w.api.clearCalls()
    await ctx.router.push(urlOf(w.parent))
    await settle(6)
    expect(w.api.detailGets(w.parent.id)).toHaveLength(0)
    expect(ctx.read().title).toBe('鶏肉・カレー風味')
    expect(ctx.has(RESTORED)).toBe(true)
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(w.api)[0].headers['idempotency-key']).toBe(first.headers['idempotency-key'])
    expect(posts(w.api)[0].body).toEqual(first.body)
  })

  it('離れたあとに 201 が届いた（成功）：画面は動かさず、預かりは空になる。「書いている間に…」の帯も出ない', async () => {
    const w = world()
    const { ctx, gate } = await leaveWhileSending(w)
    w.api.removeBehindTheScenes(w.parent.id)
    w.api.armCreated({ arrange: { parentDeleted: true, parentTitle: null } })
    gate.release()
    await settle(8)
    expect(ctx.pathname()).toBe('/')
    expect(ctx.has('書いている間に')).toBe(false)
    expect(ctx.sessionStorage.holds('カレー粉')).toBe(false)
    expect(childrenOf(w.api, w.parent)).toHaveLength(1)
  })

  it('離れたあとに 409 が届いた：離れた画面は動かさず、409 の帯の文言・ボタンは出さない。保存できなかったことは赤の知らせで伝える', async () => {
    const w = world()
    const { ctx, gate } = await leaveWhileSending(w)
    w.api.editBehindTheScenes(w.parent.id, NEW_PARENT)
    gate.respond(409, { code: 'conflict', detail: '元のレシピが先に更新されました', parent: w.api.detailOf(w.parent.id) })
    await settle(8)
    expect(ctx.pathname()).toBe('/')
    expect(ctx.has('元のレシピが先に更新されました')).toBe(false)
    expect(ctx.find('最新の元に合わせて書き直す')).toBeNull()
    expect(ctx.find('新しいレシピとして投稿する')).toBeNull()
    expect(bandOf(ctx, 'alert', '「鶏肉・カレー風味」は保存できませんでした')).toBeTruthy()
  })
})

// ================================================================ ログイン画面を経由する場合
describe('札切れ：ログイン画面へ移るときの入力の預かり（アレンジの画面でも入力が消えない）', () => {
  it('札が切れて取り直せない：ログイン画面へ移り、同じ人がログインすると、アレンジ画面に戻って入力が戻る。親の欄つきで同じ番号札で送れる', async () => {
    const w = world()
    const ctx = await openForm(w)
    await ctx.fill(EDITED)
    w.api.revokeAllSessions()
    await ctx.press('投稿する')
    await settle(6)
    expect(ctx.pathname()).toBe('/login')
    await ctx.logIn(w.me)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.query().parent).toBe(String(w.parent.id))
    expect(ctx.read().title).toBe('鶏肉・カレー風味')
    expect(ctx.read().steps).toEqual([['鶏肉を切る'], ['カレー粉を炒める']])
    expect(bandOf(ctx, 'status', '「鶏肉の肉じゃが」をアレンジして作ります')).toBeTruthy()
    await ctx.press('投稿する')
    await settle(6)
    const last = posts(w.api)[posts(w.api).length - 1]
    expect(last.body.parentRecipeId).toBe(w.parent.id)
    expect(typeof last.body.parentVersion).toBe('number')
    expect(Array.isArray(last.body.parentCopy?.ingredients)).toBe(true)
    expect(last.headers['idempotency-key']).toBe(ctx.randomIds[0])
    expect(childrenOf(w.api, w.parent)).toHaveLength(1)
  })

  it('札が切れたあとに別の人がログイン：前の人の入力は戻さず、「別のアカウントのものなので、戻しませんでした」。親の中身で開く', async () => {
    const w = world()
    const taro = w.api.seedUser({ displayName: 'たろう' })
    const ctx = await openForm(w)
    await ctx.fill(EDITED)
    w.api.revokeAllSessions()
    await ctx.press('投稿する')
    await settle(6)
    expect(ctx.pathname()).toBe('/login')
    await ctx.logIn(taro)
    expect(ctx.has(MISMATCH)).toBe(true)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.read().title).toBe('鶏肉の肉じゃが')
    expect(ctx.sessionStorage.holds('カレー粉')).toBe(false)
  })
})

// ================================================================ detached（「新しいレシピとして投稿する」のあと）の期限切れ
describe('「新しいレシピとして投稿する」のあとの預かり（detached）が期限切れ（組み合わせ表の「detached・切れた」の行）', () => {
  it('同じ URL で開き直す：親を読まず親なしの投稿として入力を戻し、番号札は新しく、「一覧で確かめてから…」を出す。親の欄は送らない', async () => {
    const w = world()
    const ctx = await openForm(w)
    await ctx.fill(EDITED)
    w.api.replyCreate(404, 'not_found', MSG.notFound, { parentRecipeId: NOT_FOUND })
    await ctx.press('投稿する')
    await settle(4)
    await ctx.press(POST_AS_NEW)
    w.api.networkDown(isCreateCall)
    await ctx.press('投稿する')
    await settle(4)
    const oldKey = posts(w.api)[posts(w.api).length - 1].headers['idempotency-key']
    clock.t = T0 + SIX_DAYS + 60 * 1000
    w.api.clearCalls()
    await ctx.reload(urlOf(w.parent))
    expect(w.api.detailGets(w.parent.id)).toHaveLength(0)
    expect(ctx.has(EXPIRED_NOTICE)).toBe(true)
    expect(ctx.read().title).toBe('鶏肉・カレー風味')
    expect(ctx.has('アレンジして作ります')).toBe(false)
    await ctx.press('投稿する')
    await settle(6)
    const last = posts(w.api)[posts(w.api).length - 1]
    expect(last.headers['idempotency-key']).not.toBe(oldKey)
    for (const k of ['parentRecipeId', 'parentVersion', 'parentCopy']) expect(last.body?.[k] ?? null, k).toBeNull()
  })
})
