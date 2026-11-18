// アレンジして作る画面（PR⑬）の場面：FA1〜FA7・FA5b・FA6b・FA6c・FA7b と、二重送信・送った本文・待つ間に変わる場面・フォーカス・?parent= の形
// 設計書：screen-design-arrange.md 1・3・8.2 節、scenarios-arrange.md 6 節、api-design-arrange.md 3 節、frontend-test-contract.md 8 節
// 預かり（FA8・FA8b・FA8c・FA9・期限）は、時計を差しかえるので arrange-form-uncertain.test.ts に分けた。
// 落ちるテストを先に書く（画面はまだない）。設計書だけから書く：実装（NewView.vue・draft.ts など）は見ていない。
// 要素は見える文言・ラベル・役割で探す。文言は 8.2 節のとおり。設計書にない文言は使わない。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, squash, isHidden, isDisabled, type Ctx, type RecipeInput } from './testing/harness'
import {
  createFakeApi,
  isCreateCall,
  isDetailGet,
  MSG,
  type FakeApi,
  type FakeRecipe,
  type FakeUser,
} from './testing/fakeApi'

// ---------------------------------------------------------------- 設計書の文言（8.2 節）
const LOADING = '元のレシピを読み込んでいます…'
const LOAD_FAIL = '読み込めませんでした'
const RETRY = 'もう一度読み込む'
const NOT_FOUND = '元のレシピが見つかりませんでした'
const NEW_LINK = '新しいレシピを書く'
const CONFLICT = '元のレシピが先に更新されました。入力は残してあります'
const REWRITE = '最新の元に合わせて書き直す'
const QUIT = 'やめる'
const POST_AS_NEW = '新しいレシピとして投稿する'
const BAD_INFO = '元のレシピの情報が正しくありません'
const RELOAD_PARENT = '元を読み込み直す'
const GEN_LIMIT = 'これ以上アレンジを重ねられません（10 世代までです）'
const DELETED_BAND = '書いている間に、元のレシピが削除されていました。アレンジとして投稿しました'
const FOLD = '直前の入力（コピーして使えます）'
const LOSE_CONFIRM = '入力が消えます。移りますか？'
const KEPT_CONFIRM = '入力は預かってあります。移りますか？'
const MISMATCH = '前に書いていた内容は別のアカウントのものなので、戻しませんでした'
/** 橙の帯の文言（○○＝親のタイトル） */
const BAND = (title: string) => `🌱「${title}」をアレンジして作ります`

// 画面を何度も開く場面が多い。Windows ではタイマーの細かさで 1 回の操作に約 50ms かかるので、時間切れを 30 秒にする（契約書 6 節）
vi.setConfig({ testTimeout: 30000 })

const active = () => document.activeElement as HTMLElement | null

// API 設計書 3.2 節の、本物のサーバーの文言（偽のサーバーが返す）
const API_MSG = {
  notFound: '元のレシピが見つかりませんでした',
  badCopy: '元のレシピの写しが正しくありません。画面を読み込み直してください',
  badVersion: '元のレシピの版が分かりません。画面を読み込み直してください',
  badParent: '元のレシピの指定が正しくありません',
}

// ---------------------------------------------------------------- 道具
/** role つきの帯（見えているもの）のうち、その文字をふくむもの */
function bandOf(ctx: Ctx, role: 'status' | 'alert', text: string): HTMLElement | undefined {
  return Array.from(ctx.container.querySelectorAll<HTMLElement>(`[role="${role}"]`)).find(
    (e) => !isHidden(e) && squash(e.textContent ?? '').includes(squash(text)),
  )
}
/** 帯の中のボタン（なければ画面全体から名前で）。「やめる」のように、フォームの下にも同じ名前があるものを帯のほうで選ぶ */
function bandButton(ctx: Ctx, name: string): HTMLElement {
  const all = ctx.buttons(name)
  const el = all.find((b) => b.closest('[role="alert"]')) ?? all[0]
  if (!el) throw new Error(`「${name}」が見つからない。画面の文字：${ctx.text().slice(0, 300)}`)
  return el
}
/** 印を置いてから押す（jsdom の click は印を動かさないので、本物のブラウザと同じく先に置く） */
function focusAndClick(el: HTMLElement) {
  el.focus()
  el.click()
}
/** 読み込みを待っている間に、画面の何もない所をクリックした（印は body に戻る） */
function clickAway() {
  document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
  ;(document.activeElement as HTMLElement | null)?.blur()
}
const folded = (ctx: Ctx) =>
  Array.from(ctx.container.querySelectorAll<HTMLDetailsElement>('details')).find((d) =>
    squash(d.querySelector('summary')?.textContent ?? '').includes(squash(FOLD)),
  )
/** 親の材料・手順の写し（親の詳細の ingredients・steps をそのまま） */
const copyOf = (r: FakeRecipe) => ({ ingredients: r.ingredients.map((i) => ({ name: i.name, amount: i.amount })), steps: [...r.steps] })
/** 親の詳細へ移ったあとの、任意の GET /api/recipes/<番号>（親の番号に限らない）の呼び出し */
const anyDetailGets = (api: FakeApi) => api.calls.filter((c) => c.method === 'GET' && /^\/api\/recipes\/[^/]+$/.test(c.path))
const posts = (api: FakeApi) => api.createCalls()
/** 親の番号の 3 つの欄（送った本文にあるべきもの） */
const PARENT_FIELDS = ['parentRecipeId', 'parentVersion', 'parentCopy'] as const
/** 画面が送ってはいけない欄（世代・元の番号・写しの別名・id・author など。サーバーが決める） */
const FORBIDDEN_FIELDS = ['rootRecipeId', 'generation', 'baseSnapshot', 'parent', 'id', 'author', 'rootDeleted', 'parentDeleted']

type World = { api: FakeApi; me: FakeUser; mio: FakeUser; parent: FakeRecipe; other: FakeRecipe }
function world(): World {
  const api = createFakeApi()
  const me = api.seedUser() // みどり：アレンジする人
  const mio = api.seedUser({ displayName: 'みお' }) // 親の作者
  const parent = api.seedRecipe({
    author: mio,
    title: '鶏肉の肉じゃが',
    description: '醤油で煮ます',
    ingredients: [
      { name: '鶏もも肉', amount: '300g' },
      { name: '醤油', amount: '大さじ3' },
    ],
    steps: ['鶏肉を切る', '醤油で煮る'],
    version: 3,
    arrange: {},
  })
  // 「別の親」（親を変える・古い返事の場面）
  const other = api.seedRecipe({
    author: mio,
    title: '豚肉のしょうが焼き',
    ingredients: [{ name: '豚ロース', amount: '200g' }],
    steps: ['豚肉を焼く'],
    version: 7,
    arrange: {},
  })
  return { api, me, mio, parent, other }
}
const urlOf = (r: { id: number }) => `/recipes/new?parent=${r.id}`

/** 利用者が直した入力（親とちがう） */
const EDITED: RecipeInput = {
  title: '鶏肉・カレー風味',
  ingredients: [
    ['鶏もも肉', '300g'],
    ['カレー粉', '小さじ2'],
  ],
  steps: ['鶏肉を切る', 'カレー粉を炒める'],
}
/** 別のタブで親が編集された中身（version は 3 → 4） */
const NEW_PARENT = {
  title: '鶏肉の肉じゃが（改）',
  ingredients: [
    { name: '鶏もも肉', amount: '400g' },
    { name: 'みりん', amount: '大さじ1' },
  ],
  steps: ['鶏肉を一口大に切る', 'みりんで煮る'],
}

async function openForm(w: World, opts: { viewport?: 'desktop' | 'mobile' } = {}) {
  return mountAt(urlOf(w.parent), { api: w.api, user: w.me, ...opts })
}
/** 入力を直して、親が編集され、投稿が 409 になるところまで */
async function conflictFlow(w: World) {
  const ctx = await openForm(w)
  await ctx.fill(EDITED)
  w.api.editBehindTheScenes(w.parent.id, NEW_PARENT)
  w.api.replyCreateConflict(w.api.detailOf(w.parent.id))
  await ctx.press('投稿する')
  await settle(4)
  return ctx
}

afterEach(() => {
  vi.restoreAllMocks()
})

// ================================================================ FA1・FA2
describe('FA1・FA2: アレンジ画面を開く（親を読んで入力欄に入れる）', () => {
  it('FA1: 詳細の「🌱 アレンジして作る」を押すと、/recipes/new?parent=<番号> が開き、親の中身が入る', async () => {
    const w = world()
    const ctx = await mountAt(`/recipes/${w.parent.id}`, { api: w.api, user: w.me })
    await ctx.press('🌱 アレンジして作る')
    await settle(4)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.query().parent).toBe(String(w.parent.id))
    expect(ctx.read().title).toBe('鶏肉の肉じゃが')
  })

  it('FA2: 親の詳細を 1 回読み、タイトル・材料・手順を親のまま入力欄に入れる（★A8）。上に橙の帯（role="status"）', async () => {
    const w = world()
    const ctx = await openForm(w)
    expect(w.api.detailGets(w.parent.id)).toHaveLength(1)
    const v = ctx.read()
    expect(v.title).toBe('鶏肉の肉じゃが')
    expect(v.ingredients).toEqual([
      ['鶏もも肉', '300g'],
      ['醤油', '大さじ3'],
    ])
    expect(v.steps).toEqual([['鶏肉を切る'], ['醤油で煮る']])
    expect(bandOf(ctx, 'status', BAND('鶏肉の肉じゃが'))).toBeTruthy()
    // 読み込めたあとは、読み込み中の文言も失敗の文言も出ない
    expect(ctx.has(LOADING)).toBe(false)
    expect(ctx.has(LOAD_FAIL)).toBe(false)
    expect(ctx.has(NOT_FOUND)).toBe(false)
  })

  it('FA2: 自分のレシピも親にできる（★A1）。スマホ幅でも同じ', async () => {
    const w = world()
    const mine = w.api.seedRecipe({ author: w.me, title: '自分の卵焼き', arrange: {} })
    const ctx = await mountAt(urlOf(mine), { api: w.api, user: w.me, viewport: 'mobile' })
    expect(ctx.read().title).toBe('自分の卵焼き')
    expect(bandOf(ctx, 'status', BAND('自分の卵焼き'))).toBeTruthy()
  })

  it('FA2: 帯は、読み込んだ親のタイトルそのまま（親が arrange を持たない第 1 段階の形でも開ける）', async () => {
    const w = world()
    const old = w.api.seedRecipe({ author: w.mio, title: '昔の卵焼き' }) // arrange なし
    const ctx = await mountAt(urlOf(old), { api: w.api, user: w.me })
    expect(ctx.read().title).toBe('昔の卵焼き')
    expect(bandOf(ctx, 'status', BAND('昔の卵焼き'))).toBeTruthy()
  })

  it('FA2: 「← 戻る」は親の詳細（/recipes/<親の番号>）へ', async () => {
    const w = world()
    const ctx = await openForm(w)
    expect(ctx.hrefOf(ctx.get('← 戻る'))).toBe(`/recipes/${w.parent.id}`)
  })

  it('FA2: 読み込み中は「元のレシピを読み込んでいます…」（role="status"）。「投稿する」は aria-disabled="true" で、押しても送らない', async () => {
    const w = world()
    const ctx = await mountAt('/', { api: w.api, user: w.me })
    const gate = w.api.hold(isDetailGet(w.parent.id))
    void ctx.router.push(urlOf(w.parent))
    await settle()
    expect(bandOf(ctx, 'status', LOADING)).toBeTruthy()
    const btn = ctx.get('投稿する')
    expect(btn.getAttribute('aria-disabled')).toBe('true')
    btn.click()
    await settle(4)
    expect(posts(w.api)).toHaveLength(0)
    gate.release()
    await settle(6)
    expect(ctx.has(LOADING)).toBe(false)
    expect(isDisabled(ctx.get('投稿する'))).toBe(false)
    expect(posts(w.api)).toHaveLength(0) // 読み込み中に押した分が、読み込み後に勝手に送られない
  })

  it('FA2: 番号札（Idempotency-Key）は、画面を開いたときに 1 つだけ作る（親を読んだあと・入力を直しても増えない）', async () => {
    const w = world()
    const ctx = await openForm(w)
    expect(ctx.randomIds).toHaveLength(1)
    await ctx.fill(EDITED)
    expect(ctx.randomIds).toHaveLength(1)
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(w.api)).toHaveLength(1)
    expect(posts(w.api)[0].headers['idempotency-key']).toBe(ctx.randomIds[0])
  })

  it('ログインなしで /recipes/new?parent=<番号> を直接開くと、ログイン画面へ移り、ログインしたらアレンジ画面が開く', async () => {
    const w = world()
    const ctx = await mountAt(urlOf(w.parent), { api: w.api })
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.query().redirect).toBe(urlOf(w.parent))
    await ctx.logIn(w.me)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.query().parent).toBe(String(w.parent.id))
    expect(ctx.read().title).toBe('鶏肉の肉じゃが')
  })

  it('対照：parent なしの /recipes/new は今までの投稿画面（帯なし・空の入力欄）。親の欄を送らない', async () => {
    const w = world()
    const ctx = await mountAt('/recipes/new', { api: w.api, user: w.me })
    expect(ctx.has('アレンジして作ります')).toBe(false)
    expect(ctx.read().title).toBe('')
    expect(anyDetailGets(w.api)).toHaveLength(0)
    await ctx.fill({ title: '卵焼き', ingredients: [['卵', '2 個']], steps: ['焼く'] })
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(w.api)).toHaveLength(1)
    for (const k of [...PARENT_FIELDS, ...FORBIDDEN_FIELDS]) expect(posts(w.api)[0].body, k).not.toHaveProperty(k)
  })
})

// ================================================================ FA3
describe('FA3: ?parent= が読めない・親が見つからない・読み込みに失敗', () => {
  // 設計書 1 節：正の整数でない（abc・0・1.5）と、空・配列。親の詳細は 1 回も読まない（読めない番号を送らない）
  it.each<[string, string]>([
    ['abc', 'abc'],
    ['0', '0'],
    ['1.5', '1.5'],
    ['空', ''],
    ['配列（parent が 2 つ）', '1&parent=2'],
  ])('?parent=%s：「元のレシピが見つかりませんでした」＋リンク「新しいレシピを書く」（/recipes/new）。入力欄は出さず、親の詳細も読まず、何も送らない', async (_n, p) => {
    const w = world()
    const ctx = await mountAt(`/recipes/new?parent=${p}`, { api: w.api, user: w.me })
    expect(ctx.has(NOT_FOUND)).toBe(true)
    expect(ctx.hrefOf(ctx.get(NEW_LINK))).toBe('/recipes/new')
    expect(ctx.container.querySelector('form')).toBeNull() // 親なしの投稿に化けさせない
    expect(ctx.find('投稿する')).toBeNull()
    expect(anyDetailGets(w.api)).toHaveLength(0)
    expect(posts(w.api)).toHaveLength(0)
    expect(ctx.has(LOAD_FAIL)).toBe(false) // 「読み込めませんでした」（やり直せば直る失敗）と取りちがえない
    expect(ctx.find(RETRY)).toBeNull()
  })

  it.each<[string]>([['-1'], ['1e3'], ['99999999999999999999']])('?parent=%s（正の整数でない・桁あふれ）：見つからない画面。500 や固まりにならない', async (p) => {
    const w = world()
    const ctx = await mountAt(`/recipes/new?parent=${p}`, { api: w.api, user: w.me })
    expect(ctx.has(NOT_FOUND)).toBe(true)
    expect(ctx.container.querySelector('form')).toBeNull()
    expect(posts(w.api)).toHaveLength(0)
  })

  it('親が存在しない番号：「元のレシピが見つかりませんでした」。「新しいレシピを書く」を押すと、空の通常の投稿画面になる', async () => {
    const w = world()
    const ctx = await mountAt('/recipes/new?parent=9999', { api: w.api, user: w.me })
    expect(ctx.has(NOT_FOUND)).toBe(true)
    expect(ctx.container.querySelector('form')).toBeNull()
    await ctx.press(NEW_LINK)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.query().parent).toBeUndefined()
    expect(ctx.read().title).toBe('')
    expect(ctx.has('アレンジして作ります')).toBe(false)
  })

  it('開く前から削除済みの親：親を読めないので画面は開かない（写しがない）。見つからない画面', async () => {
    const w = world()
    w.api.removeBehindTheScenes(w.parent.id)
    const ctx = await openForm(w)
    expect(ctx.has(NOT_FOUND)).toBe(true)
    expect(ctx.container.querySelector('form')).toBeNull()
    expect(posts(w.api)).toHaveLength(0)
  })

  it.each<[string, (api: FakeApi, id: number) => unknown]>([
    ['500', (api, id) => api.replyError(isDetailGet(id), 500, 'internal', MSG.server)],
    ['通信切れ', (api, id) => api.networkDown(isDetailGet(id))],
    ['2xx なのに読めない返事（HTML）', (api, id) => api.replyHtml(isDetailGet(id), 200)],
    ['4xx で code のない返事（HTML）', (api, id) => api.replyHtml(isDetailGet(id), 404)],
  ])('親の読み込みの失敗（%s）：「読み込めませんでした」＋「もう一度読み込む」。入力欄・「投稿する」は出さない。押すともう一度読んで開く', async (_n, arm) => {
    const w = world()
    arm(w.api, w.parent.id)
    const ctx = await openForm(w)
    expect(ctx.has(LOAD_FAIL)).toBe(true)
    expect(ctx.find(RETRY)).not.toBeNull()
    expect(ctx.has(NOT_FOUND)).toBe(false) // 「見つかりません」と言い切らない（番号は正しいかもしれない）
    expect(ctx.container.querySelector('form')).toBeNull()
    expect(ctx.find('投稿する')).toBeNull()
    expect(posts(w.api)).toHaveLength(0)
    await ctx.press(RETRY)
    await settle(4)
    expect(w.api.detailGets(w.parent.id)).toHaveLength(2)
    expect(ctx.read().title).toBe('鶏肉の肉じゃが')
    expect(ctx.has(LOAD_FAIL)).toBe(false)
    expect(bandOf(ctx, 'status', BAND('鶏肉の肉じゃが'))).toBeTruthy()
  })

  it('「もう一度読み込む」を続けて 2 回押しても、読み込みは 1 回だけ増える（2 回目は何もしない）', async () => {
    const w = world()
    w.api.networkDown(isDetailGet(w.parent.id))
    const ctx = await openForm(w)
    const gate = w.api.hold(isDetailGet(w.parent.id))
    const btn = ctx.get(RETRY)
    btn.click()
    btn.click()
    await settle(4)
    expect(gate.pending).toBe(1)
    gate.release()
    await settle(6)
    expect(w.api.detailGets(w.parent.id)).toHaveLength(2)
    expect(ctx.read().title).toBe('鶏肉の肉じゃが')
  })

  it('読み直しの失敗が続いたあとに成功する：失敗の文言が残らない。もう一度失敗したら、また「もう一度読み込む」が出る', async () => {
    const w = world()
    w.api.networkDown(isDetailGet(w.parent.id), { times: 2 })
    const ctx = await openForm(w)
    await ctx.press(RETRY)
    expect(ctx.has(LOAD_FAIL)).toBe(true)
    expect(ctx.find(RETRY)).not.toBeNull()
    await ctx.press(RETRY)
    await settle(4)
    expect(ctx.has(LOAD_FAIL)).toBe(false)
    expect(ctx.read().title).toBe('鶏肉の肉じゃが')
  })
})

// ================================================================ 送った本文
describe('FA2・二重送信：送る本文（parentRecipeId・parentVersion・parentCopy）', () => {
  it('「投稿する」の本文：親の番号・読んだときの親の version・親の材料・手順の写し（いつも送る。親が生きていても）。入力はそのまま', async () => {
    const w = world()
    const ctx = await openForm(w)
    const copy0 = copyOf(w.parent)
    const version0 = w.parent.version
    await ctx.fill(EDITED)
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(w.api)).toHaveLength(1)
    const body = posts(w.api)[0].body
    expect(body.parentRecipeId).toBe(w.parent.id)
    expect(typeof body.parentVersion).toBe('number') // 文字ではなく数
    expect(body.parentVersion).toBe(version0)
    expect(body.parentCopy).toEqual(copy0)
    // タイトル・材料・手順は入力欄の今の値
    expect(body.title).toBe('鶏肉・カレー風味')
    expect(body.ingredients).toEqual([
      { name: '鶏もも肉', amount: '300g' },
      { name: 'カレー粉', amount: '小さじ2' },
    ])
    expect(body.steps).toEqual(['鶏肉を切る', 'カレー粉を炒める'])
    // 世代・元の番号・写しの別名などは送らない（サーバーが決める）
    for (const k of FORBIDDEN_FIELDS) expect(body, k).not.toHaveProperty(k)
    // できた子の詳細へ移る
    expect(ctx.pathname()).toBe(`/recipes/${w.api.recipes[w.api.recipes.length - 1].id}`)
  })

  it('入力を何度変えても（材料を消す・手順を足す・並べかえる）、parentCopy は読んだときのまま（入力欄の写しにならない）', async () => {
    const w = world()
    const ctx = await openForm(w)
    const copy0 = copyOf(w.parent)
    await ctx.fill({ title: 'まったくちがう', ingredients: [['別の材料', '1 個']], steps: ['別の手順 1', '別の手順 2', '別の手順 3'] })
    // 手順を入れかえる（↓）
    await ctx.press(ctx.section('手順').rows[0].down)
    await ctx.press('投稿する')
    await settle(6)
    const body = posts(w.api)[0].body
    expect(body.parentCopy).toEqual(copy0)
    expect(body.parentCopy.ingredients).toHaveLength(2) // 入力欄は 1 行に減らしたが、写しは親の 2 行
    expect(body.steps).toEqual(['別の手順 2', '別の手順 1', '別の手順 3'])
  })

  it('写しは親の詳細の材料・手順の「そのまま」：絵文字・改行・前後の空白を含む文字も、直さずに送る', async () => {
    const w = world()
    const odd = w.api.seedRecipe({
      author: w.mio,
      title: '変わった文字の親',
      ingredients: [{ name: '🍳 たまご', amount: ' 2 個 ' }],
      steps: ['割る\n（殻に注意）', 'ZWJ 👨‍🍳 で焼く'],
      version: 2,
      arrange: {},
    })
    const ctx = await mountAt(urlOf(odd), { api: w.api, user: w.me })
    const copy0 = copyOf(odd)
    await ctx.fill({ title: '変わった文字のアレンジ' })
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(w.api)[0].body.parentCopy).toEqual(copy0)
    expect(posts(w.api)[0].body.parentVersion).toBe(2)
  })

  it('親が 30 行の材料・20 個の手順でも、写しは全部そのまま送る', async () => {
    const w = world()
    const big = w.api.seedRecipe({
      author: w.mio,
      title: '大きい親',
      ingredients: Array.from({ length: 30 }, (_, i) => ({ name: `材料${i + 1}`, amount: `${i + 1}g` })),
      steps: Array.from({ length: 20 }, (_, i) => `手順${i + 1}`),
      arrange: {},
    })
    const ctx = await mountAt(urlOf(big), { api: w.api, user: w.me })
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(w.api)[0].body.parentCopy.ingredients).toHaveLength(30)
    expect(posts(w.api)[0].body.parentCopy.steps).toHaveLength(20)
  })
})

// ================================================================ 二重送信
describe('二重送信：番号札', () => {
  it('2 回押し：送っている間は aria-disabled と「送っています…」。disabled にはせず、もう一度押しても送らない。送ったのは 1 件', async () => {
    const w = world()
    const ctx = await openForm(w)
    const gate = w.api.hold(isCreateCall)
    const btn = ctx.get('投稿する')
    focusAndClick(btn)
    await settle()
    expect(btn.textContent).toContain('送っています…')
    expect(btn.getAttribute('aria-disabled')).toBe('true')
    expect((btn as HTMLButtonElement).disabled).toBe(false)
    btn.click()
    btn.click()
    await settle()
    expect(posts(w.api)).toHaveLength(1)
    gate.release()
    await settle(6)
    expect(posts(w.api)).toHaveLength(1)
    expect(w.api.recipes.filter((r) => r.arrange?.parentRecipeId === w.parent.id)).toHaveLength(1)
  })

  it('入力欄で Enter を 2 回送っても、1 回だけ送る（印は「送っています…」のボタンへ移る）', async () => {
    const w = world()
    const ctx = await openForm(w)
    w.api.hold(isCreateCall)
    const title = ctx.field('タイトル')
    title.focus()
    const form = title.closest('form') as HTMLFormElement
    form.requestSubmit()
    await settle()
    expect(active()).toBe(ctx.get(/送っています/))
    form.requestSubmit()
    await settle()
    expect(posts(w.api)).toHaveLength(1)
  })

  it.each<[string, (api: FakeApi) => unknown]>([
    ['通信切れ', (api) => api.networkDown(isCreateCall)],
    ['500', (api) => api.replyError(isCreateCall, 500, 'internal', MSG.server)],
    ['返事だけ消えた（保存済み）', (api) => api.lostReply(isCreateCall)],
    ['2xx なのに読めない返事', (api) => api.replyHtml(isCreateCall, 200)],
  ])('結果が分からない失敗（%s）のあと、そのまま押し直す：同じ番号札・同じ本文で送る。子は 1 件', async (_n, arm) => {
    const w = world()
    const ctx = await openForm(w)
    await ctx.fill(EDITED)
    arm(w.api)
    await ctx.press('投稿する')
    await settle(4)
    expect(bandOf(ctx, 'alert', '保存できたか分かりません')).toBeTruthy() // 「できませんでした」と言い切らない
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(w.api)).toHaveLength(2)
    expect(posts(w.api)[1].headers['idempotency-key']).toBe(posts(w.api)[0].headers['idempotency-key'])
    expect(posts(w.api)[1].body).toEqual(posts(w.api)[0].body)
    expect(w.api.recipes.filter((r) => r.arrange?.parentRecipeId === w.parent.id)).toHaveLength(1)
    expect(ctx.pathname()).toBe(`/recipes/${w.api.recipes[w.api.recipes.length - 1].id}`)
  })

  it('「新しいレシピとして投稿する」を押すと番号札が新しくなる。押しただけでは送らない。もう一度「投稿する」で、親の欄のない本文を新しい札で送る', async () => {
    const w = world()
    const ctx = await openForm(w)
    await ctx.fill(EDITED)
    w.api.replyCreate(404, 'not_found', MSG.notFound, { parentRecipeId: API_MSG.notFound })
    await ctx.press('投稿する')
    await settle(4)
    const key0 = posts(w.api)[0].headers['idempotency-key']
    expect(ctx.randomIds).toHaveLength(1)
    await ctx.press(POST_AS_NEW)
    expect(posts(w.api)).toHaveLength(1) // 押しただけでは送らない
    expect(ctx.randomIds).toHaveLength(2) // 新しい札
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(w.api)).toHaveLength(2)
    const second = posts(w.api)[1]
    expect(second.headers['idempotency-key']).toBe(ctx.randomIds[1])
    expect(second.headers['idempotency-key']).not.toBe(key0)
    for (const k of [...PARENT_FIELDS, ...FORBIDDEN_FIELDS]) expect(second.body?.[k] ?? null, k).toBeNull()
    expect(second.body.title).toBe('鶏肉・カレー風味') // 入力は消えていない
  })

  it('別のタブで同じ親を開いて、両方で投稿：番号札がちがうので 2 件できる（同じ親に何件でもよい。D5）', async () => {
    const w = world()
    const tab1 = await openForm(w)
    const tab2 = await openForm(w)
    await tab1.fill({ title: 'タブ 1 のアレンジ' })
    await tab2.fill({ title: 'タブ 2 のアレンジ' })
    await tab1.press('投稿する')
    await tab2.press('投稿する')
    await settle(6)
    expect(posts(w.api)).toHaveLength(2)
    expect(posts(w.api)[0].headers['idempotency-key']).not.toBe(posts(w.api)[1].headers['idempotency-key'])
    expect(w.api.recipes.filter((r) => r.arrange?.parentRecipeId === w.parent.id)).toHaveLength(2)
    expect(tab1.pathname()).not.toBe(tab2.pathname())
  })
})

// ================================================================ 待つ間に変わる場面（親の読み込み）
describe('FA4: 親の読み込み中に変わる（古い返事を使わない）', () => {
  it('別の親へ変えて、返事が「新しい親 → 古い親」の順に遅れて届く：入力は新しい親のまま。本文の version・写しも新しい親', async () => {
    const w = world()
    const ctx = await mountAt('/', { api: w.api, user: w.me })
    const gateA = w.api.hold(isDetailGet(w.parent.id))
    const gateB = w.api.hold(isDetailGet(w.other.id))
    void ctx.router.push(urlOf(w.parent))
    await settle()
    void ctx.router.push(urlOf(w.other))
    await settle()
    gateB.release()
    await settle(4)
    expect(ctx.read().title).toBe('豚肉のしょうが焼き')
    gateA.release() // 古い親の返事があとから届く
    await settle(6)
    expect(ctx.read().title).toBe('豚肉のしょうが焼き')
    expect(ctx.read().ingredients).toEqual([['豚ロース', '200g']])
    expect(ctx.has('鶏肉の肉じゃが')).toBe(false)
    expect(bandOf(ctx, 'status', BAND('豚肉のしょうが焼き'))).toBeTruthy()
    expect(ctx.container.querySelectorAll('[role="alert"]')).toHaveLength(0)
    await ctx.press('投稿する')
    await settle(6)
    const body = posts(w.api)[0].body
    expect(body.parentRecipeId).toBe(w.other.id)
    expect(body.parentVersion).toBe(7)
    expect(body.parentCopy).toEqual(copyOf(w.other))
  })

  it('返事が「古い親 → 新しい親」の順に届く場合も、古い親の中身は使わない（古いほうが先に届いても捨てる）', async () => {
    const w = world()
    const ctx = await mountAt('/', { api: w.api, user: w.me })
    const gateA = w.api.hold(isDetailGet(w.parent.id))
    const gateB = w.api.hold(isDetailGet(w.other.id))
    void ctx.router.push(urlOf(w.parent))
    await settle()
    void ctx.router.push(urlOf(w.other))
    await settle()
    gateA.release()
    await settle(4)
    expect(ctx.has('鶏肉の肉じゃが')).toBe(false)
    expect(ctx.find('投稿する') === null || isDisabled(ctx.get('投稿する'))).toBe(true) // 新しい親の読み込み中は、押して送れない
    gateB.release()
    await settle(6)
    expect(ctx.read().title).toBe('豚肉のしょうが焼き')
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(w.api)[0].body.parentRecipeId).toBe(w.other.id)
    expect(posts(w.api)[0].body.parentVersion).toBe(7)
  })

  it('読み込み中に離れる（一覧へ）：返事が届いても、移動も帯も入力もない', async () => {
    const w = world()
    const ctx = await mountAt('/', { api: w.api, user: w.me })
    const gate = w.api.hold(isDetailGet(w.parent.id))
    void ctx.router.push(urlOf(w.parent))
    await settle()
    expect(gate.pending).toBe(1) // 親の読み込みを待っている最中に離れる（これがないと、何も読まない作りでも通ってしまう）
    await ctx.router.push('/')
    await settle(4)
    gate.release()
    await settle(8)
    expect(ctx.pathname()).toBe('/')
    expect(ctx.has('アレンジして作ります')).toBe(false)
    expect(ctx.container.querySelectorAll('[role="alert"]')).toHaveLength(0)
    expect(posts(w.api)).toHaveLength(0)
  })

  it('読み込み中に、ふつうの投稿画面（親なし）へ移る：あとから届いた親の中身が、その空の入力欄に入らない', async () => {
    const w = world()
    const ctx = await mountAt('/', { api: w.api, user: w.me })
    const gate = w.api.hold(isDetailGet(w.parent.id))
    void ctx.router.push(urlOf(w.parent))
    await settle()
    expect(gate.pending).toBe(1) // 親の読み込みを待っている最中に、親なしの投稿画面へ移る
    await ctx.router.push('/recipes/new')
    await settle(4)
    gate.release()
    await settle(8)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.read().title).toBe('')
    expect(ctx.read().ingredients).toEqual([['', '']])
    expect(ctx.has('アレンジして作ります')).toBe(false)
    await ctx.fill({ title: '卵焼き', ingredients: [['卵', '2 個']], steps: ['焼く'] })
    await ctx.press('投稿する')
    await settle(6)
    for (const k of PARENT_FIELDS) expect(posts(w.api)[0].body?.[k] ?? null, k).toBeNull() // 前の親の欄を持ちこまない
  })

  it('読み込み中に、ログアウト→別の人がログイン：古い返事で入力・帯を作らず、ログインし直したあとは新しい読み込みの中身で開く', async () => {
    const w = world()
    const taro = w.api.seedUser({ displayName: 'たろう' })
    const ctx = await mountAt('/', { api: w.api, user: w.me })
    const gate = w.api.hold(isDetailGet(w.parent.id))
    void ctx.router.push(urlOf(w.parent))
    await settle()
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await settle(6)
    // 古い返事（ふるい中身）があとから届く
    const stale = { ...w.api.detailOf(w.parent.id), title: 'ふるい親の中身', version: 99 }
    gate.respond(200, { recipe: stale })
    await settle(8)
    expect(ctx.has('ふるい親の中身')).toBe(false)
    expect(ctx.container.querySelectorAll('[role="alert"]')).toHaveLength(0) // 古い返事で、別の人の画面に帯を出さない
    await ctx.router.push(`/login?redirect=${encodeURIComponent(urlOf(w.parent))}`)
    await ctx.logIn(taro)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.read().title).toBe('鶏肉の肉じゃが')
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(w.api)[0].body.parentVersion).toBe(3) // 古い返事の version（99）ではない
  })

  it('投稿を送っている間に画面が変わらなければ、親の詳細の読み直しは起きない（投稿の前後で親の読み込みは増えない）', async () => {
    const w = world()
    const ctx = await openForm(w)
    await ctx.fill(EDITED)
    await ctx.press('投稿する')
    await settle(6)
    expect(w.api.detailGets(w.parent.id)).toHaveLength(1)
  })
})

// ================================================================ FA5（409）・FA5b
describe('FA5: 投稿して 409（親が先に更新）', () => {
  it('入力は消さない。赤の帯（role="alert"）＋「最新の元に合わせて書き直す」「やめる」。黙って最新の親で送り直さない', async () => {
    const w = world()
    const ctx = await conflictFlow(w)
    expect(bandOf(ctx, 'alert', CONFLICT)).toBeTruthy()
    expect(ctx.find(REWRITE)).not.toBeNull()
    expect(ctx.find(QUIT)).not.toBeNull()
    const v = ctx.read()
    expect(v.title).toBe('鶏肉・カレー風味')
    expect(v.ingredients).toEqual([
      ['鶏もも肉', '300g'],
      ['カレー粉', '小さじ2'],
    ])
    expect(v.steps).toEqual([['鶏肉を切る'], ['カレー粉を炒める']])
    await settle(8)
    expect(posts(w.api)).toHaveLength(1) // 自動では送り直さない
    // 親のいまの内容は、まだ入力欄に入れない（「書き直す」を押すまで）
    expect(ctx.has('鶏肉の肉じゃが（改）')).toBe(false)
    expect(folded(ctx)).toBeUndefined()
  })

  it('409 のあと、入力は預かりに入らない（サーバーが断ったと確かな失敗）。「やめる」→ 確認「入力が消えます。移りますか？」→「移る」で親の詳細へ', async () => {
    const w = world()
    const ctx = await conflictFlow(w)
    expect(ctx.sessionStorage.holds('カレー粉')).toBe(false)
    await ctx.press(bandButton(ctx, QUIT))
    expect(ctx.has(LOSE_CONFIRM)).toBe(true)
    await ctx.press('移る')
    await settle(4)
    expect(ctx.pathname()).toBe(`/recipes/${w.parent.id}`)
    expect(ctx.sessionStorage.holds('カレー粉')).toBe(false)
  })

  it('「やめる」のあと確認で「このまま書く」を選ぶと、画面と入力・409 の帯が残る', async () => {
    const w = world()
    const ctx = await conflictFlow(w)
    await ctx.press(bandButton(ctx, QUIT))
    await ctx.press('このまま書く')
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.read().title).toBe('鶏肉・カレー風味')
    expect(ctx.find(REWRITE)).not.toBeNull()
  })
})

describe('FA5b: 「最新の元に合わせて書き直す」（そろって置きかわる）', () => {
  it('入力欄・親の帯が、返事の parent の中身に置きかわり、赤の帯は消える。前の入力は下の折りたたみ（直前の入力）に文字で残る', async () => {
    const w = world()
    const ctx = await conflictFlow(w)
    await ctx.press(REWRITE)
    await settle(4)
    const v = ctx.read()
    expect(v.title).toBe('鶏肉の肉じゃが（改）')
    expect(v.ingredients).toEqual([
      ['鶏もも肉', '400g'],
      ['みりん', '大さじ1'],
    ])
    expect(v.steps).toEqual([['鶏肉を一口大に切る'], ['みりんで煮る']])
    expect(bandOf(ctx, 'alert', CONFLICT)).toBeUndefined()
    expect(ctx.find(REWRITE)).toBeNull()
    expect(bandOf(ctx, 'status', BAND('鶏肉の肉じゃが（改）'))).toBeTruthy() // 帯の親のタイトルも新しくなる
    expect(bandOf(ctx, 'status', BAND('鶏肉の肉じゃが'))).toBeUndefined()
    const d = folded(ctx)
    expect(d).toBeTruthy()
    expect(d!.open).toBe(false) // 折りたたんである
    const t = squash(d!.textContent ?? '')
    for (const keep of ['鶏肉・カレー風味', 'カレー粉', '小さじ2', 'カレー粉を炒める']) expect(t, keep).toContain(squash(keep))
    // 親から勝手に読み直していない（返事の parent を使う。409 の返事の中身で十分）
    expect(posts(w.api)).toHaveLength(1)
  })

  it('書き直したあとの「投稿する」：parentVersion・parentCopy・タイトル・材料・手順・親のタイトルが全部、新しい親の中身。番号札は同じ', async () => {
    const w = world()
    const ctx = await conflictFlow(w)
    const key0 = posts(w.api)[0].headers['idempotency-key']
    await ctx.press(REWRITE)
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(w.api)).toHaveLength(2)
    const body = posts(w.api)[1].body
    expect(body.parentRecipeId).toBe(w.parent.id)
    expect(body.parentVersion).toBe(4)
    expect(body.parentCopy).toEqual({
      ingredients: NEW_PARENT.ingredients,
      steps: NEW_PARENT.steps,
    })
    expect(body.title).toBe('鶏肉の肉じゃが（改）')
    expect(body.ingredients).toEqual(NEW_PARENT.ingredients)
    expect(body.steps).toEqual(NEW_PARENT.steps)
    expect(posts(w.api)[1].headers['idempotency-key']).toBe(key0)
  })

  it('書き直したあとで入力を変えても、parentCopy は新しい親のまま（入力欄の写しにならない）', async () => {
    const w = world()
    const ctx = await conflictFlow(w)
    await ctx.press(REWRITE)
    await ctx.fill({ title: '書き直したあとにまた直した', steps: ['まったくちがう手順'] })
    await ctx.press('投稿する')
    await settle(6)
    const body = posts(w.api)[1].body
    expect(body.parentCopy.steps).toEqual(NEW_PARENT.steps)
    expect(body.parentVersion).toBe(4)
    expect(body.title).toBe('書き直したあとにまた直した')
  })

  it('書き直したあとに親が削除されても、そのまま 201（FA6）。写しは新しい親の中身で送り、「書いている間に…」の橙の帯が出る', async () => {
    const w = world()
    const ctx = await conflictFlow(w)
    await ctx.press(REWRITE)
    w.api.removeBehindTheScenes(w.parent.id)
    w.api.armCreated({ arrange: { parentDeleted: true, parentTitle: null } })
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(w.api)[1].body.parentCopy.steps).toEqual(NEW_PARENT.steps)
    const child = w.api.recipes[w.api.recipes.length - 1]
    expect(ctx.pathname()).toBe(`/recipes/${child.id}`)
    expect(bandOf(ctx, 'status', DELETED_BAND)).toBeTruthy()
  })

  it('2 回続けて 409 になっても、2 回目の「書き直す」で最新の親に置きかわる。直前の入力の折りたたみは、その直前のものになる', async () => {
    const w = world()
    const ctx = await conflictFlow(w)
    await ctx.press(REWRITE)
    await ctx.fill({ title: '2 回目に直したタイトル' })
    w.api.editBehindTheScenes(w.parent.id, { title: '三度目の親', ingredients: [{ name: '三度目の材料', amount: '1 個' }], steps: ['三度目の手順'] })
    w.api.replyCreateConflict(w.api.detailOf(w.parent.id))
    await ctx.press('投稿する')
    await settle(4)
    expect(bandOf(ctx, 'alert', CONFLICT)).toBeTruthy()
    await ctx.press(REWRITE)
    expect(ctx.read().title).toBe('三度目の親')
    expect(squash(folded(ctx)!.textContent ?? '')).toContain(squash('2 回目に直したタイトル'))
    await ctx.press('投稿する')
    await settle(6)
    const last = posts(w.api)[posts(w.api).length - 1].body
    expect(last.parentVersion).toBe(5)
    expect(last.parentCopy.steps).toEqual(['三度目の手順'])
  })
})

// ================================================================ FA6
describe('FA6: 書いている間に親が削除された（201 で parentDeleted が真のときだけ橙の帯）', () => {
  const afterPost = async (w: World, reply: Parameters<FakeApi['armCreated']>[0], beforePost?: (ctx: Ctx) => Promise<void> | void) => {
    const ctx = await openForm(w)
    await ctx.fill(EDITED)
    await beforePost?.(ctx)
    w.api.armCreated(reply)
    await ctx.press('投稿する')
    await settle(8)
    return ctx
  }

  it('親を読んだあとに親が削除され、投稿が 201（parentDeleted が真）：子の詳細へ移り、詳細の上に橙の帯（role="status"）。本文には parentCopy が付いている', async () => {
    const w = world()
    const copy0 = copyOf(w.parent)
    const ctx = await afterPost(w, { status: 201, arrange: { parentDeleted: true, parentTitle: null } }, () => w.api.removeBehindTheScenes(w.parent.id))
    const child = w.api.recipes[w.api.recipes.length - 1]
    expect(ctx.pathname()).toBe(`/recipes/${child.id}`)
    const band = bandOf(ctx, 'status', DELETED_BAND)
    expect(band).toBeTruthy()
    expect(bandOf(ctx, 'alert', DELETED_BAND)).toBeUndefined() // 失敗の赤ではない
    // 詳細の上（子のタイトルより前）に出る
    const title = ctx.exact('鶏肉・カレー風味').find((e) => !band!.contains(e))
    expect(title).toBeTruthy()
    expect(!!(band!.compareDocumentPosition(title!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
    expect(posts(w.api)[0].body.parentCopy).toEqual(copy0)
  })

  it('ふつうの 201（親は生きている・parentDeleted が偽）：帯を出さない', async () => {
    const w = world()
    const ctx = await afterPost(w, { status: 201, arrange: { parentDeleted: false } })
    expect(ctx.pathname()).toBe(`/recipes/${w.api.recipes[w.api.recipes.length - 1].id}`)
    expect(ctx.has('書いている間に')).toBe(false)
    expect(ctx.has('アレンジとして投稿しました')).toBe(false)
  })

  it('200（同じ番号札の再送）で parentDeleted が真：帯を出さない（親が生きているうちに保存されたかもしれず、「書いている間に」は嘘になる）', async () => {
    const w = world()
    const ctx = await afterPost(w, { status: 200, arrange: { parentDeleted: true, parentTitle: null } }, () => w.api.removeBehindTheScenes(w.parent.id))
    expect(ctx.pathname()).toBe(`/recipes/${w.api.recipes[w.api.recipes.length - 1].id}`) // 成功として移る
    expect(ctx.has('書いている間に')).toBe(false)
  })

  it('通信切れのあとの押し直しが 200（保存済み）で、そのあと親が削除されていても、帯を出さない', async () => {
    const w = world()
    const ctx = await openForm(w)
    await ctx.fill(EDITED)
    w.api.lostReply(isCreateCall) // 保存はされたが、返事が届かない
    await ctx.press('投稿する')
    await settle(4)
    const child = w.api.recipes[w.api.recipes.length - 1]
    w.api.removeBehindTheScenes(w.parent.id)
    w.api.setArrange(child.id, { parentDeleted: true, parentTitle: null })
    await ctx.press('投稿する') // 同じ番号札 → 200
    await settle(6)
    expect(ctx.pathname()).toBe(`/recipes/${child.id}`)
    expect(ctx.has('書いている間に')).toBe(false)
  })

  it('FA6c：削除済みの同じ親から、別のタブで開いていた 2 つの画面が、別の番号札で続けて投稿：2 件とも 201 で、どちらも帯が出る', async () => {
    const w = world()
    const tab1 = await openForm(w)
    const tab2 = await openForm(w)
    await tab1.fill({ title: 'アレンジ 1' })
    await tab2.fill({ title: 'アレンジ 2' })
    w.api.removeBehindTheScenes(w.parent.id)
    w.api.armCreated({ arrange: { parentDeleted: true, parentTitle: null }, times: 2 })
    await tab1.press('投稿する')
    await tab2.press('投稿する')
    await settle(8)
    expect(posts(w.api)).toHaveLength(2)
    expect(posts(w.api)[0].headers['idempotency-key']).not.toBe(posts(w.api)[1].headers['idempotency-key'])
    expect(w.api.recipes.filter((r) => r.arrange?.parentRecipeId === w.parent.id)).toHaveLength(2)
    expect(bandOf(tab1, 'status', DELETED_BAND)).toBeTruthy()
    expect(bandOf(tab2, 'status', DELETED_BAND)).toBeTruthy()
    for (const p of posts(w.api)) expect(p.body.parentCopy).toEqual(copyOf({ ...w.parent, ingredients: w.parent.ingredients, steps: w.parent.steps }))
  })

  it('帯は、返事が届いたとき画面がまだこの投稿画面のときだけ出す：離れたあとに 201 が届いても、あとで子の詳細を開いても出ない', async () => {
    const w = world()
    const ctx = await openForm(w)
    await ctx.fill(EDITED)
    w.api.removeBehindTheScenes(w.parent.id)
    w.api.armCreated({ arrange: { parentDeleted: true, parentTitle: null } })
    const gate = w.api.hold(isCreateCall)
    void ctx.press('投稿する')
    await settle()
    // 確認の枠が出たら「移る」を押す
    const nav = ctx.router.push('/')
    await settle()
    if (ctx.has(LOSE_CONFIRM) || ctx.has(KEPT_CONFIRM)) await ctx.press('移る')
    await nav
    await settle(4)
    expect(ctx.pathname()).toBe('/')
    gate.release()
    await settle(8)
    expect(ctx.pathname()).toBe('/') // 返事が届いても、移動させない
    expect(ctx.has('書いている間に')).toBe(false)
    expect(ctx.container.querySelectorAll('[role="alert"]')).toHaveLength(0)
    const child = w.api.recipes[w.api.recipes.length - 1]
    await ctx.router.push(`/recipes/${child.id}`)
    await settle(6)
    expect(ctx.has('書いている間に')).toBe(false)
  })
})

// ================================================================ FA6b・FA7・FA7b
describe('FA6b: 投稿して 404（元の番号が使われたことがない）', () => {
  const NOT_FOUND_REPLY = (api: FakeApi) => api.replyCreate(404, 'not_found', MSG.notFound, { parentRecipeId: API_MSG.notFound })

  it('入力は消さない。赤の帯「元のレシピが見つかりませんでした」（role="alert"）＋「新しいレシピとして投稿する」。預かりには入らない', async () => {
    const w = world()
    const ctx = await openForm(w)
    await ctx.fill(EDITED)
    NOT_FOUND_REPLY(w.api)
    await ctx.press('投稿する')
    await settle(4)
    expect(bandOf(ctx, 'alert', NOT_FOUND)).toBeTruthy()
    expect(ctx.find(POST_AS_NEW)).not.toBeNull()
    expect(ctx.read().title).toBe('鶏肉・カレー風味')
    expect(ctx.read().ingredients).toEqual([
      ['鶏もも肉', '300g'],
      ['カレー粉', '小さじ2'],
    ])
    expect(ctx.sessionStorage.holds('カレー粉')).toBe(false)
  })

  it('「新しいレシピとして投稿する」：橙の帯が消え、入力は残り、番号札が新しくなる。押しただけでは送らない。ボタンも消える', async () => {
    const w = world()
    const ctx = await openForm(w)
    await ctx.fill(EDITED)
    NOT_FOUND_REPLY(w.api)
    await ctx.press('投稿する')
    await settle(4)
    await ctx.press(POST_AS_NEW)
    expect(posts(w.api)).toHaveLength(1)
    expect(bandOf(ctx, 'status', BAND('鶏肉の肉じゃが'))).toBeUndefined()
    expect(ctx.has('アレンジして作ります')).toBe(false)
    expect(bandOf(ctx, 'alert', NOT_FOUND)).toBeUndefined()
    expect(ctx.find(POST_AS_NEW)).toBeNull()
    expect(ctx.read().title).toBe('鶏肉・カレー風味')
    expect(ctx.read().steps).toEqual([['鶏肉を切る'], ['カレー粉を炒める']])
    expect(ctx.randomIds).toHaveLength(2)
  })

  it('そのあと「投稿する」：親の欄を外した本文を新しい番号札で送り、成功したら子の詳細へ。「書いている間に…」の帯は出ない', async () => {
    const w = world()
    const ctx = await openForm(w)
    await ctx.fill(EDITED)
    NOT_FOUND_REPLY(w.api)
    await ctx.press('投稿する')
    await settle(4)
    await ctx.press(POST_AS_NEW)
    await ctx.press('投稿する')
    await settle(6)
    const body = posts(w.api)[1].body
    for (const k of [...PARENT_FIELDS, ...FORBIDDEN_FIELDS]) expect(body?.[k] ?? null, k).toBeNull()
    expect(posts(w.api)[1].headers['idempotency-key']).toBe(ctx.randomIds[1])
    expect(ctx.pathname()).toBe(`/recipes/${w.api.recipes[w.api.recipes.length - 1].id}`)
    expect(w.api.recipes[w.api.recipes.length - 1].arrange).toBeUndefined() // 親のないレシピとして作られた（偽のサーバーは親の番号があれば arrange に写す）
    expect(ctx.has('書いている間に')).toBe(false)
  })

  it('通常の投稿画面にしたあとの送信が通信切れ：再読み込みしても入力が戻り、親の欄はなく、同じ（新しい）番号札で押し直せる', async () => {
    const w = world()
    const ctx = await openForm(w)
    await ctx.fill(EDITED)
    NOT_FOUND_REPLY(w.api)
    await ctx.press('投稿する')
    await settle(4)
    await ctx.press(POST_AS_NEW)
    w.api.networkDown(isCreateCall)
    await ctx.press('投稿する')
    await settle(4)
    const newKey = posts(w.api)[1].headers['idempotency-key']
    await ctx.reload('/recipes/new')
    expect(ctx.read().title).toBe('鶏肉・カレー風味')
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(w.api)).toHaveLength(3)
    expect(posts(w.api)[2].headers['idempotency-key']).toBe(newKey)
    for (const k of PARENT_FIELDS) expect(posts(w.api)[2].body?.[k] ?? null, k).toBeNull()
    expect(w.api.recipes.filter((r) => r.title === '鶏肉・カレー風味')).toHaveLength(1)
  })
})

describe('FA7: 世代の上限（400）', () => {
  it('欄の下ではなく見える所に、サーバーの文言「これ以上アレンジを重ねられません（10 世代までです）」。入力は消さず、「情報が正しくありません」の帯にはしない', async () => {
    const w = world()
    const ctx = await openForm(w)
    await ctx.fill(EDITED)
    w.api.replyCreate(400, 'invalid', MSG.invalid, { parentRecipeId: GEN_LIMIT })
    await ctx.press('投稿する')
    await settle(4)
    expect(ctx.has(GEN_LIMIT)).toBe(true)
    expect(ctx.has(BAD_INFO)).toBe(false)
    expect(ctx.find(RELOAD_PARENT)).toBeNull()
    expect(ctx.read().title).toBe('鶏肉・カレー風味')
    expect(ctx.sessionStorage.holds('カレー粉')).toBe(false) // 確かな失敗は預けない
  })

  it('世代の上限のあと、入力を直してもう一度押すと、同じ番号札で送る（400 では番号札を使い切らない）', async () => {
    const w = world()
    const ctx = await openForm(w)
    w.api.replyCreate(400, 'invalid', MSG.invalid, { parentRecipeId: GEN_LIMIT })
    await ctx.press('投稿する')
    await settle(4)
    await ctx.fill({ title: '直した' })
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(w.api)).toHaveLength(2)
    expect(posts(w.api)[1].headers['idempotency-key']).toBe(posts(w.api)[0].headers['idempotency-key'])
  })
})

describe('FA7b: 400（fields.parentCopy・fields.parentVersion・fields.parentRecipeId の形のまちがい）', () => {
  const FIELD_CASES: [string, Record<string, string>][] = [
    ['parentCopy', { parentCopy: API_MSG.badCopy }],
    ['parentVersion', { parentVersion: API_MSG.badVersion }],
    ['parentRecipeId', { parentRecipeId: API_MSG.badParent }],
    ['parentVersion と parentCopy の両方', { parentVersion: API_MSG.badVersion, parentCopy: API_MSG.badCopy }],
  ]
  async function badInfo(w: World, fields: Record<string, string>) {
    const ctx = await openForm(w)
    await ctx.fill(EDITED)
    w.api.replyCreate(400, 'invalid', MSG.invalid, fields)
    await ctx.press('投稿する')
    await settle(4)
    return ctx
  }

  it.each(FIELD_CASES)('%s：入力は消さず、赤の帯「元のレシピの情報が正しくありません」（role="alert"）＋「元を読み込み直す」「新しいレシピとして投稿する」の 2 つが押せる', async (_n, fields) => {
    const w = world()
    const ctx = await badInfo(w, fields)
    expect(bandOf(ctx, 'alert', BAD_INFO)).toBeTruthy()
    const reload = ctx.get(RELOAD_PARENT)
    const asNew = ctx.get(POST_AS_NEW)
    expect(isDisabled(reload)).toBe(false)
    expect(isDisabled(asNew)).toBe(false)
    expect(ctx.read().title).toBe('鶏肉・カレー風味')
    expect(ctx.sessionStorage.holds('カレー粉')).toBe(false) // 確かな失敗は預けない
    expect(ctx.has(GEN_LIMIT)).toBe(false)
  })

  it('「元を読み込み直す」：親をもう一度読み、parentVersion・parentCopy・親のタイトル（帯）だけ新しくする。入力欄は書き換えない。番号札は同じ', async () => {
    const w = world()
    const ctx = await badInfo(w, { parentCopy: API_MSG.badCopy })
    const key0 = posts(w.api)[0].headers['idempotency-key']
    w.api.editBehindTheScenes(w.parent.id, NEW_PARENT)
    await ctx.press(RELOAD_PARENT)
    await settle(4)
    expect(w.api.detailGets(w.parent.id)).toHaveLength(2)
    expect(posts(w.api)).toHaveLength(1) // 押しただけでは送らない
    // 入力は書き換えない（利用者が直した中身のまま）
    expect(ctx.read().title).toBe('鶏肉・カレー風味')
    expect(ctx.read().steps).toEqual([['鶏肉を切る'], ['カレー粉を炒める']])
    expect(bandOf(ctx, 'alert', BAD_INFO)).toBeUndefined()
    expect(bandOf(ctx, 'status', BAND('鶏肉の肉じゃが（改）'))).toBeTruthy()
    expect(folded(ctx)).toBeUndefined() // 入力を置きかえないので、直前の入力の折りたたみは作らない
    await ctx.press('投稿する')
    await settle(6)
    const body = posts(w.api)[1].body
    expect(body.parentVersion).toBe(4)
    expect(body.parentCopy).toEqual({ ingredients: NEW_PARENT.ingredients, steps: NEW_PARENT.steps })
    expect(body.title).toBe('鶏肉・カレー風味')
    expect(body.steps).toEqual(['鶏肉を切る', 'カレー粉を炒める'])
    expect(posts(w.api)[1].headers['idempotency-key']).toBe(key0)
  })

  it.each<[string, (api: FakeApi, id: number) => unknown]>([
    ['500', (api, id) => api.replyError(isDetailGet(id), 500, 'internal', MSG.server)],
    ['通信切れ', (api, id) => api.networkDown(isDetailGet(id))],
  ])('「元を読み込み直す」の読み込みが失敗（%s）：赤の帯はそのまま。「読み込めませんでした」を一言出す。もう一度押せる', async (_n, arm) => {
    const w = world()
    const ctx = await badInfo(w, { parentCopy: API_MSG.badCopy })
    arm(w.api, w.parent.id)
    await ctx.press(RELOAD_PARENT)
    await settle(4)
    expect(bandOf(ctx, 'alert', BAD_INFO)).toBeTruthy()
    expect(ctx.has(LOAD_FAIL)).toBe(true)
    expect(ctx.find(RELOAD_PARENT)).not.toBeNull()
    expect(ctx.read().title).toBe('鶏肉・カレー風味')
    await ctx.press(RELOAD_PARENT) // 今度は読める
    await settle(4)
    expect(bandOf(ctx, 'alert', BAD_INFO)).toBeUndefined()
    expect(ctx.has(LOAD_FAIL)).toBe(false)
  })

  it('「元を読み込み直す」を続けて 2 回押しても、読み込みは 1 回だけ増える', async () => {
    const w = world()
    const ctx = await badInfo(w, { parentCopy: API_MSG.badCopy })
    const gate = w.api.hold(isDetailGet(w.parent.id))
    const btn = ctx.get(RELOAD_PARENT)
    btn.click()
    btn.click()
    await settle(4)
    expect(gate.pending).toBe(1)
    gate.release()
    await settle(6)
    expect(w.api.detailGets(w.parent.id)).toHaveLength(2)
  })

  it('「元を読み込み直す」の返事が遅れている間に「新しいレシピとして投稿する」を押す：あとから届いた親の中身で、親の欄・帯を作り直さない', async () => {
    const w = world()
    const ctx = await badInfo(w, { parentCopy: API_MSG.badCopy })
    const gate = w.api.hold(isDetailGet(w.parent.id))
    void ctx.press(RELOAD_PARENT)
    await settle()
    await ctx.press(POST_AS_NEW)
    gate.release()
    await settle(8)
    expect(ctx.has('アレンジして作ります')).toBe(false)
    expect(ctx.read().title).toBe('鶏肉・カレー風味')
    await ctx.press('投稿する')
    await settle(6)
    const last = posts(w.api)[posts(w.api).length - 1].body
    for (const k of PARENT_FIELDS) expect(last?.[k] ?? null, k).toBeNull()
  })

  it('「元を読み込み直す」の返事が遅れている間に画面を離れる：届いても、移動も帯もない', async () => {
    const w = world()
    const ctx = await badInfo(w, { parentCopy: API_MSG.badCopy })
    const gate = w.api.hold(isDetailGet(w.parent.id))
    void ctx.press(RELOAD_PARENT)
    await settle()
    const nav = ctx.router.push('/')
    await settle()
    if (ctx.has(LOSE_CONFIRM) || ctx.has(KEPT_CONFIRM)) await ctx.press('移る')
    await nav
    await settle(4)
    gate.release()
    await settle(8)
    expect(ctx.pathname()).toBe('/')
    expect(ctx.container.querySelectorAll('[role="alert"]')).toHaveLength(0)
  })

  it('「新しいレシピとして投稿する」（400 のとき）：404 のときと同じ。親の欄を外し、番号札が新しくなる', async () => {
    const w = world()
    const ctx = await badInfo(w, { parentVersion: API_MSG.badVersion })
    await ctx.press(POST_AS_NEW)
    expect(ctx.randomIds).toHaveLength(2)
    expect(ctx.has('アレンジして作ります')).toBe(false)
    expect(ctx.has(BAD_INFO)).toBe(false)
    await ctx.press('投稿する')
    await settle(6)
    const body = posts(w.api)[1].body
    for (const k of PARENT_FIELDS) expect(body?.[k] ?? null, k).toBeNull()
    expect(posts(w.api)[1].headers['idempotency-key']).toBe(ctx.randomIds[1])
  })
})

// ================================================================ フォーカス
describe('フォーカス：押したボタンが消えたとき、印を行き場のない所（body）へ飛ばさない', () => {
  const lost = () => active() === document.body || active() === null

  it('送っている間：「投稿する」は aria-disabled になっても印はボタンに残る（disabled にしない）', async () => {
    const w = world()
    const ctx = await openForm(w)
    w.api.hold(isCreateCall)
    const btn = ctx.get('投稿する')
    focusAndClick(btn)
    await settle()
    expect(btn.getAttribute('aria-disabled')).toBe('true')
    expect(active()).toBe(btn)
  })

  it('409 の「最新の元に合わせて書き直す」：ボタンが消えても、印は画面の中の押せる所にある（body・先頭へ飛ばない）', async () => {
    const w = world()
    const ctx = await conflictFlow(w)
    focusAndClick(ctx.get(REWRITE))
    await settle(6)
    expect(ctx.find(REWRITE)).toBeNull()
    expect(lost()).toBe(false)
    expect(ctx.container.contains(active())).toBe(true)
  })

  it('404 の「新しいレシピとして投稿する」：ボタンが消えても、印は画面の中にある', async () => {
    const w = world()
    const ctx = await openForm(w)
    w.api.replyCreate(404, 'not_found', MSG.notFound, { parentRecipeId: API_MSG.notFound })
    await ctx.press('投稿する')
    await settle(4)
    focusAndClick(ctx.get(POST_AS_NEW))
    await settle(6)
    expect(ctx.find(POST_AS_NEW)).toBeNull()
    expect(lost()).toBe(false)
    expect(ctx.container.contains(active())).toBe(true)
  })

  it('400 の「元を読み込み直す」「新しいレシピとして投稿する」：帯が消えても、印は画面の中にある', async () => {
    for (const name of [RELOAD_PARENT, POST_AS_NEW]) {
      const w = world()
      const ctx = await openForm(w)
      w.api.replyCreate(400, 'invalid', MSG.invalid, { parentCopy: API_MSG.badCopy })
      await ctx.press('投稿する')
      await settle(4)
      focusAndClick(ctx.get(name))
      await settle(6)
      expect(lost(), name).toBe(false)
      expect(ctx.container.contains(active()), name).toBe(true)
      ctx.dispose()
    }
  })

  it('「もう一度読み込む」（親の読み込みの失敗）：ボタンが消えても、印は画面の中にある', async () => {
    const w = world()
    w.api.networkDown(isDetailGet(w.parent.id))
    const ctx = await openForm(w)
    focusAndClick(ctx.get(RETRY))
    await settle(6)
    expect(ctx.find(RETRY)).toBeNull()
    expect(lost()).toBe(false)
    expect(ctx.container.contains(active())).toBe(true)
  })

  it('待っている間に別の場所をクリックして印が外れたら、「もう一度読み込む」が終わっても印を奪わない', async () => {
    const w = world()
    w.api.networkDown(isDetailGet(w.parent.id))
    const ctx = await openForm(w)
    const gate = w.api.hold(isDetailGet(w.parent.id))
    focusAndClick(ctx.get(RETRY))
    await settle()
    clickAway()
    gate.release()
    await settle(6)
    expect(active()).toBe(document.body)
  })

  it('待っている間に別の場所をクリックして印が外れたら、「元を読み込み直す」が終わっても印を奪わない', async () => {
    const w = world()
    const ctx = await openForm(w)
    w.api.replyCreate(400, 'invalid', MSG.invalid, { parentCopy: API_MSG.badCopy })
    await ctx.press('投稿する')
    await settle(4)
    const gate = w.api.hold(isDetailGet(w.parent.id))
    focusAndClick(ctx.get(RELOAD_PARENT))
    await settle()
    clickAway()
    gate.release()
    await settle(6)
    expect(active()).toBe(document.body)
  })

  it('印を移すときは、どこでも preventScroll を付ける（画面が飛ばない）', async () => {
    const w = world()
    const ctx = await conflictFlow(w)
    const spy = vi.spyOn(HTMLElement.prototype, 'focus')
    const press = async (el: HTMLElement) => {
      el.focus()
      spy.mockClear()
      el.click()
      await settle(6)
      for (const call of spy.mock.calls) expect(call[0], el.textContent ?? '').toEqual({ preventScroll: true })
      return spy.mock.calls.length
    }
    expect(await press(ctx.get(REWRITE))).toBeGreaterThan(0)
  })
})
