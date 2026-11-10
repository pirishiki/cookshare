// 投稿・編集画面の場面：F7・F8・F9・F12・F15・F16・F22（編集）・F26・F29（編集）・F30（画面設計書 1・5 節）
import { describe, it, expect } from 'vitest'
import {
  mountAt,
  settle,
  isDisabled,
  fireBeforeUnload,
  newTexts,
  textSet,
  rowValues,
  squash,
  DESKTOP_QUERY,
  type Ctx,
  type RecipeInput,
} from './testing/harness'
import { createFakeApi, MSG, type FakeApi, type FakeRequest } from './testing/fakeApi'

const isPost = (r: FakeRequest) => r.method === 'POST' && r.path === '/api/recipes'
const isPut = (r: FakeRequest) => r.method === 'PUT' && /^\/api\/recipes\/\d+$/.test(r.path)
const CONFIRM = '入力が消えます。移りますか？'
const FAIL_BANNER = '保存できませんでした。入力は残してあります。'
const ZW = String.fromCodePoint(0x200b) // 幅のない空白（見えない字）
const IDEOGRAPHIC_SPACE = String.fromCodePoint(0x3000)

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
const BASIC_BODY = {
  title: '肉じゃが',
  description: 'しっかり味がしみる定番です。',
  ingredients: [
    { name: 'じゃがいも', amount: '3 個' },
    { name: '牛肉', amount: '200g' },
  ],
  steps: ['じゃがいもを切る', '肉を炒める'],
  cookingMinutes: 30,
  servings: 2,
}

async function openNew(opts: { api?: FakeApi; viewport?: 'desktop' | 'mobile' } = {}) {
  const api = opts.api ?? createFakeApi()
  const me = api.users[0] ?? api.seedUser()
  const ctx = await mountAt('/recipes/new', { api, user: me, viewport: opts.viewport })
  return { api, me, ctx }
}
async function openEdit(opts: { viewport?: 'desktop' | 'mobile' } = {}) {
  const api = createFakeApi()
  const me = api.seedUser()
  const r = api.seedRecipe({ author: me, ...recipeFor(BASIC) })
  const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me, viewport: opts.viewport })
  return { api, me, r, ctx }
}
function recipeFor(v: RecipeInput) {
  return {
    title: v.title!,
    description: v.description!,
    cookingMinutes: Number(v.minutes),
    servings: Number(v.servings),
    ingredients: v.ingredients!.map(([name, amount]) => ({ name, amount })),
    steps: v.steps!,
  }
}
const posts = (api: FakeApi) => api.calls.filter(isPost)
const follows = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)

describe('投稿の送信', () => {
  it('F9: 入れた内容が設計書の形で送られ（材料・手順は入れた順、数は数のまま）、成功したらできたレシピの詳細へ移る', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill(BASIC)
    await ctx.press('投稿する')
    await settle(4)
    expect(posts(api)).toHaveLength(1)
    expect(posts(api)[0].body).toEqual(BASIC_BODY)
    expect(posts(api)[0].headers['authorization']).toBe(`Bearer ${api.issued.access[0]}`)
    expect(api.recipes).toHaveLength(1)
    expect(ctx.pathname()).toBe(`/recipes/${api.recipes[0].id}`)
    expect(ctx.has('じゃがいもを切る')).toBe(true)
  })

  it('F9: 説明・調理時間・人数分を書かないときは、書かなかった形で送る（説明は空、あとの 2 つは null か欄なし）。空の行は送らない', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill({ title: '卵焼き', ingredients: [['卵', '2 個']], steps: ['焼く'] })
    // 空の行を足したままにしておく
    await ctx.press(ctx.section('材料').add!)
    await ctx.press(ctx.section('手順').add!)
    expect(ctx.section('材料').rows).toHaveLength(2)
    expect(ctx.section('手順').rows).toHaveLength(2)
    await ctx.press('投稿する')
    await settle(4)
    const b = posts(api)[0].body
    expect(b.title).toBe('卵焼き')
    expect(b.description ?? '').toBe('')
    expect(b.cookingMinutes ?? null).toBeNull()
    expect(b.servings ?? null).toBeNull()
    expect(b.ingredients).toEqual([{ name: '卵', amount: '2 個' }])
    expect(b.steps).toEqual(['焼く'])
  })

  it('F9: 番号札（Idempotency-Key）は投稿画面を開いたときに 1 つ作り、押すたびには作らない', async () => {
    const { api, ctx } = await openNew()
    expect(ctx.randomIds).toHaveLength(1)
    await ctx.fill(BASIC)
    api.networkDown(isPost, { times: 2 })
    await ctx.press('投稿する')
    await ctx.press('投稿する')
    expect(ctx.randomIds).toHaveLength(1)
    const keys = posts(api).map((p) => p.headers['idempotency-key'])
    expect(keys).toHaveLength(2)
    expect(keys[0]).toBe(ctx.randomIds[0])
    expect(keys[1]).toBe(ctx.randomIds[0])
  })

  it('F9: 「投稿する」を 2 回押しても、送っている間は押せず（「送っています…」）、レシピは 1 件だけ', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill(BASIC)
    const gate = api.hold(isPost)
    await ctx.press('投稿する')
    const sending = ctx.get('送っています…')
    expect(isDisabled(sending)).toBe(true)
    await ctx.press(sending)
    await ctx.press(sending)
    expect(posts(api)).toHaveLength(1)
    gate.release()
    await settle(6)
    expect(posts(api)).toHaveLength(1)
    expect(api.recipes).toHaveLength(1)
    expect(ctx.pathname()).toBe(`/recipes/${api.recipes[0].id}`)
  })

  it.each([
    ['通信切れ（届かなかった）', (api: FakeApi) => api.networkDown(isPost)],
    ['500', (api: FakeApi) => api.replyError(isPost, 500, 'server_error', MSG.server)],
    ['400（入力のまちがい）', (api: FakeApi) => api.replyError(isPost, 400, 'invalid', MSG.invalid, { title: 'サーバーが返したタイトルの理由' })],
  ])('F9: %s のあとに送り直すとき、番号札は同じまま（400 のときも変えない）。成功したら 1 件', async (_n, fail) => {
    const { api, ctx } = await openNew()
    await ctx.fill(BASIC)
    fail(api)
    await ctx.press('投稿する')
    await ctx.press('投稿する')
    await settle(4)
    expect(posts(api)).toHaveLength(2)
    expect(posts(api)[1].headers['idempotency-key']).toBe(posts(api)[0].headers['idempotency-key'])
    expect(api.recipes).toHaveLength(1)
    expect(ctx.randomIds).toHaveLength(1)
  })

  it('F9: 成功したら番号札を捨て、次に投稿画面を開くとき新しく作る', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill(BASIC)
    await ctx.press('投稿する')
    await settle(4)
    const first = posts(api)[0].headers['idempotency-key']
    await ctx.router.push('/recipes/new')
    await settle()
    await ctx.fill({ ...BASIC, title: '二つ目' })
    await ctx.press('投稿する')
    await settle(4)
    expect(posts(api)).toHaveLength(2)
    const second = posts(api)[1].headers['idempotency-key']
    expect(second).toBeTruthy()
    expect(second).not.toBe(first)
    expect(api.recipes).toHaveLength(2)
  })

  it('F10: 投稿でアクセストークンが切れていたら、取り直して同じキー・同じ内容でやり直す', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill(BASIC)
    api.expireAccessTokens()
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(api)).toHaveLength(2)
    expect(posts(api)[1].headers['idempotency-key']).toBe(posts(api)[0].headers['idempotency-key'])
    expect(posts(api)[1].body).toEqual(posts(api)[0].body)
    expect(api.recipes).toHaveLength(1)
  })
})

describe('F30: 結果が分からないまま送り直す', () => {
  it('F30: 実際は最初の送信が保存されていて、内容が同じなら、同じキーで 200 が返り、成功として詳細へ移る（二重にならない）', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill(BASIC)
    api.lostReply(isPost)
    await ctx.press('投稿する')
    await settle(4)
    expect(ctx.has(FAIL_BANNER)).toBe(true)
    expect(api.recipes).toHaveLength(1) // サーバーには保存されている
    await ctx.press('投稿する')
    await settle(4)
    expect(posts(api)[1].headers['idempotency-key']).toBe(posts(api)[0].headers['idempotency-key'])
    expect(api.recipes).toHaveLength(1)
    expect(ctx.pathname()).toBe(`/recipes/${api.recipes[0].id}`)
    expect(ctx.has('前の送信がすでに保存されていました')).toBe(false)
  })

  it('F30: 直した内容で送り直すと、200 で返った内容が入力とちがう。「前の送信がすでに保存されていました。内容がちがうので、編集して直してください」と出て、そのレシピの編集画面へ移る', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill(BASIC)
    api.lostReply(isPost)
    await ctx.press('投稿する')
    await settle(4)
    await ctx.fill({ title: '肉じゃが（直した版）', steps: ['じゃがいもを切る', '肉を炒める', '煮る'] })
    await ctx.press('投稿する')
    await settle(6)
    const saved = api.recipes[0]
    expect(api.recipes).toHaveLength(1)
    expect(ctx.pathname()).toBe(`/recipes/${saved.id}/edit`)
    expect(ctx.has('前の送信がすでに保存されていました。内容がちがうので、編集して直してください')).toBe(true)
    // 編集画面には、保存されている内容が入っている（直した内容は、ここから直せる）
    expect(ctx.field('タイトル').value).toBe('肉じゃが')
  })

  it('F30: 送り直した先で 404（そのキーのレシピが消されていた）なら、入力は残り、新しいキーで投稿し直せる', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill(BASIC)
    api.lostReply(isPost)
    await ctx.press('投稿する')
    await settle(4)
    api.removeBehindTheScenes(api.recipes[0].id)
    await ctx.press('投稿する')
    await settle(4)
    expect(posts(api)[1].headers['idempotency-key']).toBe(posts(api)[0].headers['idempotency-key'])
    expect(api.recipes).toHaveLength(0)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.read().title).toBe('肉じゃが')
    expect(rowValues(ctx.section('材料'))).toEqual([['じゃがいも', '3 個'], ['牛肉', '200g']])
    // 投稿し直す：新しいキー
    await ctx.press('投稿する')
    await settle(4)
    expect(posts(api)).toHaveLength(3)
    expect(posts(api)[2].headers['idempotency-key']).toBeTruthy()
    expect(posts(api)[2].headers['idempotency-key']).not.toBe(posts(api)[0].headers['idempotency-key'])
    expect(api.recipes).toHaveLength(1)
    expect(ctx.pathname()).toBe(`/recipes/${api.recipes[0].id}`)
  })
})

describe('F7: 保存に失敗したとき、入力は消えない', () => {
  it.each([
    ['通信切れ', (api: FakeApi) => api.networkDown(isPost)],
    ['500（サーバーが止まっている）', (api: FakeApi) => api.replyError(isPost, 500, 'server_error', MSG.server)],
  ])('F7: %s。赤の帯「保存できませんでした。入力は残してあります。」。入れたものは全部残り、また押せる', async (_n, fail) => {
    const { api, ctx } = await openNew()
    await ctx.fill({
      ...BASIC,
      ingredients: [['じゃがいも', '3 個'], ['牛肉', '200g'], ['玉ねぎ', '1 個']],
      steps: ['切る', '炒める', '煮る'],
    })
    fail(api)
    await ctx.press('投稿する')
    await settle(4)
    expect(ctx.has(FAIL_BANNER)).toBe(true)
    expect(ctx.pathname()).toBe('/recipes/new')
    const r = ctx.read()
    expect(r.title).toBe('肉じゃが')
    expect(r.description).toBe('しっかり味がしみる定番です。')
    expect(r.minutes).toBe('30')
    expect(r.servings).toBe('2')
    expect(r.ingredients).toEqual([['じゃがいも', '3 個'], ['牛肉', '200g'], ['玉ねぎ', '1 個']])
    expect(r.steps).toEqual([['切る'], ['炒める'], ['煮る']])
    expect(isDisabled(ctx.submitButton())).toBe(false)
    expect(ctx.has('送っています…')).toBe(false)
  })

  it('F7: サーバーが 400 で返した欄ごとの理由は、その欄の下に出る。入力は消えない', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill(BASIC)
    api.replyError(isPost, 400, 'invalid', MSG.invalid, {
      title: 'サーバーが返したタイトルの理由',
      cookingMinutes: 'サーバーが返した調理時間の理由',
    })
    await ctx.press('投稿する')
    await settle(4)
    const t = ctx.field('タイトル')
    const m = ctx.field('調理時間')
    expect(ctx.containing('サーバーが返したタイトルの理由').some((e) => follows(t, e) && !follows(ctx.field('説明'), e))).toBe(true)
    expect(ctx.containing('サーバーが返した調理時間の理由').some((e) => follows(m, e) && !follows(ctx.field('人数分'), e))).toBe(true)
    expect(ctx.read().title).toBe('肉じゃが')
    expect(ctx.has(FAIL_BANNER)).toBe(true)
  })

  it('F7: 入力欄に HTML の maxlength を使わない（貼りつけた字が黙って切れない）', async () => {
    const { ctx } = await openNew()
    for (const el of Array.from(ctx.container.querySelectorAll('input, textarea'))) {
      expect(el.hasAttribute('maxlength'), el.outerHTML).toBe(false)
    }
    await ctx.press(ctx.section('材料').add!)
    for (const el of Array.from(ctx.container.querySelectorAll('input, textarea'))) {
      expect(el.hasAttribute('maxlength'), el.outerHTML).toBe(false)
    }
  })
})

describe('F26: 欄のない理由・全体への理由・名前が空の行', () => {
  it('F26: 画面に欄がない fields（idempotencyKey・version・sort・before・refreshToken）は、捨てずに全部、画面に出す', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill(BASIC)
    const reasons = {
      idempotencyKey: '番号札についての理由',
      version: '版についての理由',
      sort: '並びについての理由',
      before: '続きの目印についての理由',
      refreshToken: '取り直しの札についての理由',
    }
    api.replyError(isPost, 400, 'invalid', MSG.invalid, reasons)
    await ctx.press('投稿する')
    await settle(4)
    for (const text of Object.values(reasons)) expect(ctx.has(text), text).toBe(true)
    expect(ctx.read().title).toBe('肉じゃが')
  })

  it('F26: ingredients・steps 全体への理由は、それぞれの一覧の下に出る', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill(BASIC)
    api.replyError(isPost, 400, 'invalid', MSG.invalid, {
      ingredients: '材料全体についての理由',
      steps: '手順全体についての理由',
    })
    await ctx.press('投稿する')
    await settle(4)
    const ing = ctx.section('材料')
    const lastIng = ing.rows[ing.rows.length - 1].fields[ing.rows[0].fields.length - 1]
    const steps = ctx.section('手順')
    const lastStep = steps.rows[steps.rows.length - 1].fields[0]
    // 材料の理由：最後の材料の欄より下で、「手順」の見出しより上
    expect(ctx.containing('材料全体についての理由').some((e) => follows(lastIng, e) && follows(e, steps.heading))).toBe(true)
    // 手順の理由：最後の手順の欄より下
    expect(ctx.containing('手順全体についての理由').some((e) => follows(lastStep, e))).toBe(true)
  })

  it('F26: 名前が空で量だけある材料の行は、黙って取りのぞかず送らない。その行に「名前を入力してください」が出る', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill({ title: '肉じゃが', ingredients: [['じゃがいも', '3 個'], ['', '200g']], steps: ['切る'] })
    await ctx.press('投稿する')
    await settle(4)
    expect(posts(api)).toHaveLength(0)
    const sec = ctx.section('材料')
    const bad = sec.rows[1].fields[0]
    expect(ctx.containing('名前を入力してください').some((e) => follows(bad, e) && follows(e, ctx.section('手順').heading))).toBe(true)
    // 入力は残る
    expect(rowValues(ctx.section('材料'))).toEqual([['じゃがいも', '3 個'], ['', '200g']])
  })
})

describe('入力の確認（画面の部品。サーバーと同じ規則）', () => {
  it('F7: 前後の空白と見えない字を取って送る。途中の字は変えない', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill({
      title: ZW + ' 肉　じゃが ' + IDEOGRAPHIC_SPACE + ZW,
      description: '\n  説明\n',
      ingredients: [[ZW + ' 牛肉 ', ' 200g' + IDEOGRAPHIC_SPACE]],
      steps: [ZW + ' 切る ' + ZW],
    })
    await ctx.press('投稿する')
    await settle(4)
    const b = posts(api)[0].body
    expect(b.title).toBe('肉　じゃが')
    expect(b.description).toBe('説明')
    expect(b.ingredients).toEqual([{ name: '牛肉', amount: '200g' }])
    expect(b.steps).toEqual(['切る'])
  })

  it('F7: タイトルが見えない字や空白だけなら、送らずに「タイトルを入力してください」を欄の下に出す', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill({ title: ZW + '  ' + IDEOGRAPHIC_SPACE, ingredients: [['牛肉', '']], steps: ['切る'] })
    await ctx.press('投稿する')
    await settle(2)
    expect(posts(api)).toHaveLength(0)
    const t = ctx.field('タイトル')
    expect(ctx.containing('タイトルを入力してください').some((e) => follows(t, e) && !follows(ctx.field('説明'), e))).toBe(true)
    expect(ctx.has('送っています…')).toBe(false)
  })

  it('F7: 材料が全部空、手順が全部空なら送らない（理由の文言が出る）', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill({ title: '肉じゃが' })
    const before = textSet(ctx.container)
    await ctx.press('投稿する')
    await settle(2)
    expect(posts(api)).toHaveLength(0)
    expect(newTexts(before, ctx.container).length).toBeGreaterThan(0)
  })

  it('F7: 字数はコードポイントで数える。絵文字 100 個のタイトルは送れ（黙って切れない）、101 個は送らずに数を出す', async () => {
    const hundred = String.fromCodePoint(0x1f600).repeat(100)
    const { api, ctx } = await openNew()
    await ctx.fill({ title: hundred, ingredients: [['牛肉', '']], steps: ['切る'] })
    expect(ctx.field('タイトル').value).toBe(hundred)
    await ctx.press('投稿する')
    await settle(4)
    expect(posts(api)).toHaveLength(1)
    expect(posts(api)[0].body.title).toBe(hundred)

    const { api: api2, ctx: ctx2 } = await openNew()
    const over = String.fromCodePoint(0x1f600).repeat(101)
    await ctx2.fill({ title: over, ingredients: [['牛肉', '']], steps: ['切る'] })
    expect(ctx2.field('タイトル').value).toBe(over)
    expect(ctx2.has('101')).toBe(true) // 数えた字数を出す
    await ctx2.press('投稿する')
    await settle(2)
    expect(posts(api2)).toHaveLength(0)
  })

  it.each<[string, RecipeInput]>([
    ['説明が 1001 字', { description: 'あ'.repeat(1001) }],
    ['材料の名前が 51 字', { ingredients: [['あ'.repeat(51), '']] }],
    ['材料の量が 31 字', { ingredients: [['牛肉', 'あ'.repeat(31)]] }],
    ['手順が 501 字', { steps: ['あ'.repeat(501)] }],
    ['調理時間が 0', { minutes: 0 }],
    ['調理時間が 1441', { minutes: 1441 }],
    ['人数分が 0', { servings: 0 }],
    ['人数分が 101', { servings: 101 }],
  ])('F7: %s なら送らない', async (_n, over) => {
    const { api, ctx } = await openNew()
    await ctx.fill({ title: '肉じゃが', ingredients: [['牛肉', '']], steps: ['切る'], ...over })
    const before = textSet(ctx.container)
    await ctx.press('投稿する')
    await settle(2)
    expect(posts(api)).toHaveLength(0)
    expect(newTexts(before, ctx.container).length).toBeGreaterThan(0)
    expect(ctx.read().title).toBe('肉じゃが')
  })

  it('F7: 上限ちょうど（材料の名前 50 字・量 30 字・手順 500 字・調理時間 1440・人数分 100）は送れる', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill({
      title: 'あ'.repeat(100),
      description: 'い'.repeat(1000),
      minutes: 1440,
      servings: 100,
      ingredients: [['う'.repeat(50), 'え'.repeat(30)]],
      steps: ['お'.repeat(500)],
    })
    await ctx.press('投稿する')
    await settle(4)
    expect(posts(api)).toHaveLength(1)
    expect(posts(api)[0].body.cookingMinutes).toBe(1440)
    expect(posts(api)[0].body.servings).toBe(100)
  })
})

describe('F8・F15: 行を足す・消す・並べかえる', () => {
  it('F8: 初めは材料・手順とも 1 行で、最後の 1 行の「✕」は押せない。足すと押せ、1 行に戻るとまた押せない', async () => {
    const { ctx } = await openNew()
    for (const name of ['材料', '手順'] as const) {
      expect(ctx.section(name).rows).toHaveLength(1)
      expect(isDisabled(ctx.section(name).rows[0].remove)).toBe(true)
      await ctx.press(ctx.section(name).rows[0].remove) // 押しても消えない
      expect(ctx.section(name).rows).toHaveLength(1)
      await ctx.press(ctx.section(name).add!)
      expect(ctx.section(name).rows).toHaveLength(2)
      expect(isDisabled(ctx.section(name).rows[0].remove)).toBe(false)
      expect(isDisabled(ctx.section(name).rows[1].remove)).toBe(false)
      await ctx.press(ctx.section(name).rows[1].remove)
      expect(ctx.section(name).rows).toHaveLength(1)
      expect(isDisabled(ctx.section(name).rows[0].remove)).toBe(true)
    }
  })

  it('F8・F15: 「↑ ↓」「✕」で足す・消す・並べかえると、画面の並びのとおりに送られる（材料も手順も）', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill({
      title: '並べかえ',
      ingredients: [['A', 'a'], ['B', 'b'], ['C', 'c']],
      steps: ['一', '二', '三'],
    })
    // 材料：A,B,C → C を上へ → A,C,B → A を下へ → C,A,B → 真ん中の A を消す → C,B
    await ctx.press(ctx.section('材料').rows[2].up)
    expect(rowValues(ctx.section('材料'))).toEqual([['A', 'a'], ['C', 'c'], ['B', 'b']])
    await ctx.press(ctx.section('材料').rows[0].down)
    expect(rowValues(ctx.section('材料'))).toEqual([['C', 'c'], ['A', 'a'], ['B', 'b']])
    await ctx.press(ctx.section('材料').rows[1].remove)
    expect(rowValues(ctx.section('材料'))).toEqual([['C', 'c'], ['B', 'b']])
    // 手順：一,二,三 → 三を上へ ×2 → 三,一,二
    await ctx.press(ctx.section('手順').rows[2].up)
    await ctx.press(ctx.section('手順').rows[1].up)
    expect(rowValues(ctx.section('手順'))).toEqual([['三'], ['一'], ['二']])
    await ctx.press('投稿する')
    await settle(4)
    const b = posts(api)[0].body
    expect(b.ingredients).toEqual([{ name: 'C', amount: 'c' }, { name: 'B', amount: 'b' }])
    expect(b.steps).toEqual(['三', '一', '二'])
  })

  it('F15: 一番上の「↑」・一番下の「↓」は押せない（材料も手順も）。行が 1 つなら両方押せない', async () => {
    const { ctx } = await openNew()
    await ctx.fill({ ingredients: [['A', ''], ['B', ''], ['C', '']], steps: ['一', '二'] })
    const ing = ctx.section('材料').rows
    expect(isDisabled(ing[0].up)).toBe(true)
    expect(isDisabled(ing[2].down)).toBe(true)
    expect(isDisabled(ing[0].down)).toBe(false)
    expect(isDisabled(ing[1].up)).toBe(false)
    expect(isDisabled(ing[1].down)).toBe(false)
    expect(isDisabled(ing[2].up)).toBe(false)
    const st = ctx.section('手順').rows
    expect(isDisabled(st[0].up)).toBe(true)
    expect(isDisabled(st[1].down)).toBe(true)
    await ctx.setRows('手順', [['一']])
    const one = ctx.section('手順').rows[0]
    expect(isDisabled(one.up)).toBe(true)
    expect(isDisabled(one.down)).toBe(true)
  })

  it('F15: 動かしたら、読み上げ用に「材料『牛肉』を 3 番目へ動かしました」を出し、押したボタンに入力の印（フォーカス）を残す', async () => {
    const { ctx } = await openNew()
    await ctx.fill({ ingredients: [['じゃがいも', ''], ['牛肉', ''], ['玉ねぎ', '']] })
    await ctx.press(ctx.section('材料').rows[1].down)
    expect(rowValues(ctx.section('材料')).map((r) => r[0])).toEqual(['じゃがいも', '玉ねぎ', '牛肉'])
    expect(ctx.has("材料『牛肉』を 3 番目へ動かしました")).toBe(true)
    // 上へ動かしたとき、動かした行の「↑」にフォーカスが残る
    await ctx.press(ctx.section('材料').rows[2].up)
    expect(rowValues(ctx.section('材料')).map((r) => r[0])).toEqual(['じゃがいも', '牛肉', '玉ねぎ'])
    expect(document.activeElement).toBe(ctx.section('材料').rows[1].up)
  })

  it('F15: パソコン幅（ドラッグ）では、各行に「⋮⋮」と説明の一文が出る。「↑ ↓」でも同じように動かせる', async () => {
    const { ctx } = await openNew({ viewport: 'desktop' })
    await ctx.fill({ ingredients: [['A', ''], ['B', '']], steps: ['一', '二', '三'] })
    expect(ctx.section('材料').grips).toHaveLength(2)
    expect(ctx.section('手順').grips).toHaveLength(3)
    expect(ctx.has('⋮⋮ をつかんで上下に動かすと、並びを変えられます')).toBe(true)
    expect(ctx.has('（↑ ↓ ボタンでも動かせます）')).toBe(true)
  })

  it('F15・F16: スマホ幅では「⋮⋮」は出ず、「↑ ↓」ボタンだけで並べかえる', async () => {
    const { api, ctx } = await openNew({ viewport: 'mobile' })
    await ctx.fill({ title: 'スマホ', ingredients: [['A', ''], ['B', '']], steps: ['一', '二'] })
    expect(ctx.section('材料').grips).toHaveLength(0)
    expect(ctx.section('手順').grips).toHaveLength(0)
    expect(ctx.has('⋮⋮')).toBe(false)
    await ctx.press(ctx.section('材料').rows[1].up)
    await ctx.press('投稿する')
    await settle(4)
    expect(posts(api)[0].body.ingredients.map((i: any) => i.name)).toEqual(['B', 'A'])
  })
})

describe('F16: スマホ幅の条件（jsdom で確かめられる範囲）', () => {
  it('F16: 幅の判定は「(min-width: 481px) and (pointer: fine)」の 1 つの問い合わせだけ。スマホ幅・指で触る端末では「⋮⋮」を全画面で出さない', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, ...recipeFor(BASIC) })
    const ctx = await mountAt('/', { api, user: me, viewport: 'mobile' })
    for (const url of ['/', `/recipes/${r.id}`, '/recipes/new', `/recipes/${r.id}/edit`]) {
      await ctx.router.push(url)
      await settle()
      expect(ctx.pathname()).toBe(url === '/' ? '/' : url)
      expect(ctx.has('⋮⋮'), url).toBe(false)
    }
    expect(ctx.media.queries.length).toBeGreaterThan(0)
    for (const q of ctx.media.queries) expect(q.replace(/\s+/g, ' ').trim().toLowerCase()).toBe(DESKTOP_QUERY)
    // 登録・ログイン画面（ログアウトして開く）
    const out = await mountAt('/register', { viewport: 'mobile' })
    expect(out.has('⋮⋮')).toBe(false)
    await out.router.push('/login')
    await settle()
    expect(out.has('⋮⋮')).toBe(false)
  })

  it('F16: 編集画面もスマホ幅では「↑ ↓」だけ。パソコン幅では「⋮⋮」が出る', async () => {
    const m = await openEdit({ viewport: 'mobile' })
    expect(m.ctx.section('材料').grips).toHaveLength(0)
    expect(m.ctx.section('手順').grips).toHaveLength(0)
    expect(m.ctx.section('材料').rows).toHaveLength(2)
    const d = await openEdit({ viewport: 'desktop' })
    expect(d.ctx.section('材料').grips).toHaveLength(2)
    expect(d.ctx.section('手順').grips).toHaveLength(2)
  })
})

describe('F12: 書きかけで離れるとき', () => {
  it('F12: 何も入力していない投稿画面では、確認を出さずに移れる（「やめる」は一覧へ）。ブラウザの確認も出さない', async () => {
    const { ctx } = await openNew()
    expect(fireBeforeUnload()).toBe(false)
    await ctx.press('やめる')
    expect(ctx.has(CONFIRM)).toBe(false)
    expect(ctx.pathname()).toBe('/')
  })

  it.each<[string, RecipeInput]>([
    ['タイトル', { title: '書きかけ' }],
    ['材料', { ingredients: [['牛肉', '']] }],
    ['手順', { steps: ['切る'] }],
  ])('F12: %s に入力があるまま「やめる」を押すと「入力が消えます。移りますか？」を 1 回出す。「このまま書く」なら残り、「移る」なら一覧へ', async (_n, input) => {
    const { ctx } = await openNew()
    await ctx.fill(input)
    await ctx.press('やめる')
    expect(ctx.containing(CONFIRM)).toHaveLength(1)
    expect(ctx.pathname()).toBe('/recipes/new')
    await ctx.press('このまま書く')
    expect(ctx.has(CONFIRM)).toBe(false)
    expect(ctx.pathname()).toBe('/recipes/new')
    for (const [k, v] of Object.entries(input)) {
      if (k === 'title') expect(ctx.read().title).toBe(v)
      if (k === 'ingredients') expect(rowValues(ctx.section('材料'))).toEqual(v)
      if (k === 'steps') expect(rowValues(ctx.section('手順'))).toEqual((v as string[]).map((s) => [s]))
    }
    await ctx.press('やめる')
    await ctx.press('移る')
    expect(ctx.pathname()).toBe('/')
    expect(ctx.has(CONFIRM)).toBe(false)
  })

  it('F12: 画面の中の移動（router の移動）でも同じ確認が出て、「このまま書く」で移動は取り消される', async () => {
    const { ctx } = await openNew()
    await ctx.fill({ title: '書きかけ' })
    const nav = ctx.router.push('/')
    await settle()
    expect(ctx.has(CONFIRM)).toBe(true)
    expect(ctx.pathname()).toBe('/recipes/new')
    await ctx.press('このまま書く')
    await nav
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.read().title).toBe('書きかけ')
    const nav2 = ctx.router.push('/')
    await settle()
    await ctx.press('移る')
    await nav2
    expect(ctx.pathname()).toBe('/')
  })

  it('F12: タブを閉じる・再読み込みでは、入力があるときだけブラウザの標準の確認（beforeunload）を出す', async () => {
    const { ctx } = await openNew()
    expect(fireBeforeUnload()).toBe(false)
    await ctx.fill({ title: '書きかけ' })
    expect(fireBeforeUnload()).toBe(true)
  })

  it('F12: 保存が済んだあとは、確認を出さず、ブラウザの確認も出さない', async () => {
    const { ctx } = await openNew()
    await ctx.fill(BASIC)
    expect(fireBeforeUnload()).toBe(true)
    await ctx.press('投稿する')
    await settle(4)
    expect(ctx.has(CONFIRM)).toBe(false)
    expect(ctx.pathname()).toMatch(/^\/recipes\/\d+$/)
    expect(fireBeforeUnload()).toBe(false)
  })
})

describe('編集画面', () => {
  it('F22: 開くと詳細を読み、書いたレシピの内容が入っている', async () => {
    const { ctx, r } = await openEdit()
    expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
    const v = ctx.read()
    expect(v.title).toBe('肉じゃが')
    expect(v.description).toBe('しっかり味がしみる定番です。')
    expect(v.minutes).toBe('30')
    expect(v.servings).toBe('2')
    expect(v.ingredients).toEqual([['じゃがいも', '3 個'], ['牛肉', '200g']])
    expect(v.steps).toEqual([['じゃがいもを切る'], ['肉を炒める']])
  })

  it('F22: 保存すると、読んだ version と全項目を PUT で送り、詳細へ戻る', async () => {
    const { api, ctx, r } = await openEdit()
    await ctx.fill({ title: '肉じゃが（改）', steps: ['じゃがいもを切る', '肉を炒める', '煮る'] })
    await ctx.press(ctx.submitButton())
    await settle(4)
    const puts = api.calls.filter(isPut)
    expect(puts).toHaveLength(1)
    expect(puts[0].path).toBe(`/api/recipes/${r.id}`)
    expect(puts[0].headers['authorization']).toBe(`Bearer ${api.issued.access[0]}`)
    expect(puts[0].body).toEqual({
      ...BASIC_BODY,
      title: '肉じゃが（改）',
      steps: ['じゃがいもを切る', '肉を炒める', '煮る'],
      version: 1,
    })
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
    expect(api.recipes[0].version).toBe(2)
  })

  it('F22: 調理時間・人数分を空にして保存すると、空に戻る（null か欄なし）', async () => {
    const { api, ctx } = await openEdit()
    await ctx.fill({ minutes: '', servings: '' })
    await ctx.press(ctx.submitButton())
    await settle(4)
    const b = api.calls.filter(isPut)[0].body
    expect(b.cookingMinutes ?? null).toBeNull()
    expect(b.servings ?? null).toBeNull()
  })

  it('F22: 他人のレシピの編集画面を URL で開くと、保存を待たずに「このレシピは編集できません」と出て詳細へ戻る（PUT は送らない）', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const other = api.seedUser({ displayName: 'たろう' })
    const theirs = api.seedRecipe({ author: other, title: '鶏のさっぱり煮' })
    const ctx = await mountAt(`/recipes/${theirs.id}/edit`, { api, user: me })
    expect(ctx.pathname()).toBe(`/recipes/${theirs.id}`)
    expect(ctx.has('このレシピは編集できません')).toBe(true)
    expect(api.calls.filter(isPut)).toHaveLength(0)
  })

  it('F22: 保存（PUT）で 403 が返っても、同じ文言「このレシピは編集できません」を出して詳細へ戻る', async () => {
    const { api, ctx, r } = await openEdit()
    api.replyError(isPut, 403, 'forbidden', MSG.forbidden)
    await ctx.fill({ title: '直した' })
    await ctx.press(ctx.submitButton())
    await settle(4)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
    expect(ctx.has('このレシピは編集できません')).toBe(true)
  })

  it('F29: 開いた時点でレシピが 404 なら、「このレシピは見つかりませんでした」と一覧へのリンク', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/999/edit', { api, user: me })
    expect(ctx.has('このレシピは見つかりませんでした')).toBe(true)
    expect(ctx.container.querySelector('a[href="/"]')).not.toBeNull()
  })

  it.each([
    ['500', (api: FakeApi) => api.replyError('GET /api/recipes/:id', 500, 'server_error', MSG.server)],
    ['通信切れ', (api: FakeApi) => api.networkDown('GET /api/recipes/:id')],
  ])('F29: 編集画面の読み込みが %s。「読み込めませんでした」と「もう一度読み込む」。押すと読み直せる', async (_n, fail) => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, ...recipeFor(BASIC) })
    fail(api)
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    expect(ctx.has('読み込めませんでした')).toBe(true)
    await ctx.press('もう一度読み込む')
    expect(ctx.field('タイトル').value).toBe('肉じゃが')
    expect(ctx.has('読み込めませんでした')).toBe(false)
  })

  it('F29: 編集画面を、変えないまま離れるときは確認を出さない（ブラウザの確認も出さない）。変えたら出し、元に戻せばまた出さない', async () => {
    const { ctx, r } = await openEdit()
    expect(fireBeforeUnload()).toBe(false)
    await ctx.press('やめる')
    expect(ctx.has(CONFIRM)).toBe(false)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`) // 編集の「やめる」は詳細へ

    await ctx.router.push(`/recipes/${r.id}/edit`)
    await settle()
    await ctx.fill({ title: '変えた' })
    expect(fireBeforeUnload()).toBe(true)
    await ctx.fill({ title: '肉じゃが' }) // 読み込んだ内容に戻す
    expect(fireBeforeUnload()).toBe(false)
    await ctx.fill({ title: '変えた' })
    await ctx.press('やめる')
    expect(ctx.has(CONFIRM)).toBe(true)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
    await ctx.press('移る')
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
  })

  it('F29: 材料の行を足しただけ・手順を消しただけでも「変えた」と数える', async () => {
    const { ctx } = await openEdit()
    await ctx.press(ctx.section('材料').add!)
    await ctx.fill({ ingredients: [['じゃがいも', '3 個'], ['牛肉', '200g'], ['玉ねぎ', '1 個']] })
    expect(fireBeforeUnload()).toBe(true)
  })
})

describe('F7: 編集の保存の失敗でも入力は消えない', () => {
  it('F7: 保存が通信切れで失敗。「保存できませんでした。入力は残してあります。」。入力は消えず、そのまま押し直せる（version は読んだまま）', async () => {
    const { api, ctx } = await openEdit()
    api.networkDown(isPut)
    await ctx.fill({ title: '直した', steps: ['一', '二', '三'] })
    await ctx.press(ctx.submitButton())
    await settle(4)
    expect(ctx.has(FAIL_BANNER)).toBe(true)
    expect(ctx.read().title).toBe('直した')
    expect(ctx.read().steps).toEqual([['一'], ['二'], ['三']])
    await ctx.press(ctx.submitButton())
    await settle(4)
    const puts = api.calls.filter(isPut)
    expect(puts).toHaveLength(2)
    expect(puts[1].body.version).toBe(1)
    expect(puts[1].body.title).toBe('直した')
  })

  it('F26: 編集の保存で、欄のない理由（version）が返っても、捨てずに画面に出す', async () => {
    const { api, ctx } = await openEdit()
    api.replyError(isPut, 400, 'invalid', MSG.invalid, { version: '版についての理由' })
    await ctx.press(ctx.submitButton())
    await settle(4)
    expect(ctx.has('版についての理由')).toBe(true)
    expect(ctx.read().title).toBe('肉じゃが')
  })

  it('F10: 編集の保存でアクセストークンが切れていたら、取り直して同じ内容でやり直す（利用者には何も見えない）', async () => {
    const { api, ctx, r } = await openEdit()
    await ctx.fill({ title: '直した' })
    api.expireAccessTokens()
    await ctx.press(ctx.submitButton())
    await settle(6)
    expect(api.callsTo('POST /api/auth/refresh')).toHaveLength(1)
    const puts = api.calls.filter(isPut)
    expect(puts).toHaveLength(2)
    expect(puts[1].body).toEqual(puts[0].body)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
    expect(ctx.has('保存できませんでした')).toBe(false)
  })
})
