// 投稿・編集画面の場面：F7・F8・F9・F10（投稿・編集の保存でのやり直し。札の取り直し全般は session.test.ts）・F12・F15・F16・F22（編集）・F26・F29（編集）・F30・F33（編集）・F34・F37（画面設計書 1・2.2・2.4・5 節、10 節）。
// F1〜F38 のうち、F35（投稿し直す）・F38（409 のあと）は conflict.test.ts、F36（別の人のログイン）は session.test.ts、F33（詳細）は detail.test.ts
import { describe, it, expect } from 'vitest'
import {
  mountAt,
  settle,
  isDisabled,
  fireBeforeUnload,
  newTextBelow,
  setValue,
  appearance,
  nearEachOther,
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
const DELETED_NOTICE = '前の投稿は削除されたので、新しい投稿として送ります。内容を確かめて、もう一度「投稿する」を押してください'
const FAIL_BANNER = '保存できませんでした。入力は残してあります。'
// 結果が分からない失敗（通信切れ・5xx など）の帯の 1 行目（画面設計書 2.2 節・2026-11-13 に変更）
const UNSURE_BANNER = '保存できたか分かりません。入力は残してあります。'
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
    expect(ctx.has(UNSURE_BANNER)).toBe(true)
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
    // 編集画面には、直した入力が引き継がれる（捨てない。保存されている内容は 409 と同じ 2 択で比べて見せる。U3・2026-11-13 に変更）
    expect(ctx.field('タイトル').value).toBe('肉じゃが（直した版）')
  })

  // サーバーは前後の空白・見えない字を取り、空の行を取りのぞいて保存する。200 で返る内容はその整えた形。
  // 画面は「整えた形」と「同じ整え方をした入力」を比べるので、入力が同じ中身なら「内容がちがう」と出さない
  it.each<[string, RecipeInput]>([
    [
      '前後に空白・見えない字がある',
      {
        title: ZW + ' 肉じゃが ' + IDEOGRAPHIC_SPACE,
        description: '\n  しっかり味がしみる定番です。\n',
        ingredients: [[ZW + ' じゃがいも ', ' 3 個' + IDEOGRAPHIC_SPACE], ['牛肉', '200g' + ZW]],
        steps: [' じゃがいもを切る ', '肉を炒める' + ZW],
        minutes: 30,
        servings: 2,
      },
    ],
    [
      '空の行がまじる（空の材料の行・空の手順）',
      {
        title: '肉じゃが',
        description: 'しっかり味がしみる定番です。',
        ingredients: [['じゃがいも', '3 個'], ['', ''], ['牛肉', '200g']],
        steps: ['じゃがいもを切る', '   ', '肉を炒める'],
        minutes: 30,
        servings: 2,
      },
    ],
  ])('F30: 入力に %s。実際は最初の送信が保存されていて、送り直して 200 が返っても、内容が同じなら「内容がちがう」とは出さず、成功として詳細へ移る', async (_n, input) => {
    const { api, ctx } = await openNew()
    await ctx.fill(input)
    api.lostReply(isPost)
    await ctx.press('投稿する')
    await settle(4)
    expect(api.recipes).toHaveLength(1)
    // 送るのは整えた形（空の行は送らない）。サーバーに保存された形と同じ
    expect(posts(api)[0].body.ingredients).toEqual(BASIC_BODY.ingredients)
    expect(posts(api)[0].body.steps).toEqual(BASIC_BODY.steps)
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(api)).toHaveLength(2)
    expect(posts(api)[1].headers['idempotency-key']).toBe(posts(api)[0].headers['idempotency-key'])
    expect(api.recipes).toHaveLength(1)
    expect(ctx.has('前の送信がすでに保存されていました')).toBe(false)
    expect(ctx.has('内容がちがう')).toBe(false)
    expect(ctx.pathname()).toBe(`/recipes/${api.recipes[0].id}`)
  })

})

describe('F34: 送り直し（同じ番号札）が 404 になる', () => {
  /** 最初の送信は保存されたが返事が届かず、そのレシピが別の場所で消され、同じ番号札で送り直して 404 になったところまで */
  async function resendGets404() {
    const { api, ctx } = await openNew()
    await ctx.fill(BASIC)
    api.lostReply(isPost)
    await ctx.press('投稿する')
    await settle(4)
    expect(api.recipes).toHaveLength(1)
    api.removeBehindTheScenes(api.recipes[0].id)
    await ctx.press('投稿する')
    await settle(6)
    return { api, ctx }
  }

  it('F34: 「前の投稿は削除されたので、新しい投稿として送ります。…」が出る。自動では送らず（POST が増えない）、入力は残り、また「投稿する」を押せる', async () => {
    const { api, ctx } = await resendGets404()
    expect(posts(api)).toHaveLength(2)
    expect(posts(api)[1].headers['idempotency-key']).toBe(posts(api)[0].headers['idempotency-key'])
    expect(ctx.has(DELETED_NOTICE)).toBe(true)
    // 待っても、画面が勝手に送り直さない
    await settle(10)
    expect(posts(api)).toHaveLength(2)
    expect(api.recipes).toHaveLength(0)
    expect(ctx.pathname()).toBe('/recipes/new')
    // 入力は残る
    const v = ctx.read()
    expect(v.title).toBe('肉じゃが')
    expect(v.description).toBe('しっかり味がしみる定番です。')
    expect(v.minutes).toBe('30')
    expect(v.servings).toBe('2')
    expect(v.ingredients).toEqual([['じゃがいも', '3 個'], ['牛肉', '200g']])
    expect(v.steps).toEqual([['じゃがいもを切る'], ['肉を炒める']])
    expect(isDisabled(ctx.get('投稿する'))).toBe(false)
    expect(ctx.has('送っています…')).toBe(false)
  })

  it('F34: 次に「投稿する」を押したときの Idempotency-Key は前と別（新しい番号札）。投稿し直すと 1 件でき、詳細へ移る', async () => {
    const { api, ctx } = await resendGets404()
    const oldKey = posts(api)[0].headers['idempotency-key']
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(api)).toHaveLength(3)
    const newKey = posts(api)[2].headers['idempotency-key']
    expect(newKey).toBeTruthy()
    expect(newKey).not.toBe(oldKey)
    expect(ctx.randomIds).toHaveLength(2) // 画面を開いたときの 1 つ目と、404 のあとに作り直した 2 つ目
    expect(newKey).toBe(ctx.randomIds[1])
    expect(posts(api)[2].body).toEqual(posts(api)[0].body) // 入力は残っていたので、同じ内容
    expect(api.recipes).toHaveLength(1)
    expect(ctx.pathname()).toBe(`/recipes/${api.recipes[0].id}`)
    expect(ctx.has(DELETED_NOTICE)).toBe(false)
  })
})

describe('F7: 保存に失敗したとき、入力は消えない', () => {
  it.each([
    ['通信切れ', (api: FakeApi) => api.networkDown(isPost)],
    ['500（サーバーが止まっている）', (api: FakeApi) => api.replyError(isPost, 500, 'server_error', MSG.server)],
  ])('F7: %s。赤の帯「保存できたか分かりません。入力は残してあります。」。入れたものは全部残り、また押せる', async (_n, fail) => {
    const { api, ctx } = await openNew()
    await ctx.fill({
      ...BASIC,
      ingredients: [['じゃがいも', '3 個'], ['牛肉', '200g'], ['玉ねぎ', '1 個']],
      steps: ['切る', '炒める', '煮る'],
    })
    fail(api)
    await ctx.press('投稿する')
    await settle(4)
    expect(ctx.has(UNSURE_BANNER)).toBe(true)
    expect(ctx.pathname()).toBe('/recipes/new')
    const r = ctx.read()
    expect(r.title).toBe('肉じゃが')
    expect(r.description).toBe('しっかり味がしみる定番です。')
    expect(r.minutes).toBe('30')
    expect(r.servings).toBe('2')
    expect(r.ingredients).toEqual([['じゃがいも', '3 個'], ['牛肉', '200g'], ['玉ねぎ', '1 個']])
    expect(r.steps).toEqual([['切る'], ['炒める'], ['煮る']])
    expect(isDisabled(ctx.get('投稿する'))).toBe(false)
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

  it('F26: 名前が空で量だけある材料の行は、黙って取りのぞかず送らない。その行に「材料の名前を入れてください」が出る（サーバーと同じ文言）', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill({ title: '肉じゃが', ingredients: [['じゃがいも', '3 個'], ['', '200g']], steps: ['切る'] })
    await ctx.press('投稿する')
    await settle(4)
    expect(posts(api)).toHaveLength(0)
    const sec = ctx.section('材料')
    const bad = sec.rows[1].fields[0]
    expect(ctx.containing('材料の名前を入れてください').some((e) => follows(bad, e) && follows(e, ctx.section('手順').heading))).toBe(true)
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

  it('F7: タイトルが見えない字や空白だけなら、送らずに「タイトルを入れてください」を欄の下に出す（サーバーと同じ文言）', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill({ title: ZW + '  ' + IDEOGRAPHIC_SPACE, ingredients: [['牛肉', '']], steps: ['切る'] })
    await ctx.press('投稿する')
    await settle(2)
    expect(posts(api)).toHaveLength(0)
    const t = ctx.field('タイトル')
    expect(ctx.containing('タイトルを入れてください').some((e) => follows(t, e) && !follows(ctx.field('説明'), e))).toBe(true)
    expect(ctx.has('送っています…')).toBe(false)
  })

  it('F7: 材料が全部空、手順が全部空なら送らない（それぞれの一覧の下に理由の文言が出る）', async () => {
    const { api, ctx } = await openNew()
    await ctx.fill({ title: '肉じゃが' })
    const before = textSet(ctx.container)
    await ctx.press('投稿する')
    await settle(2)
    expect(posts(api)).toHaveLength(0)
    const ing = ctx.section('材料')
    const steps = ctx.section('手順')
    const lastIng = ing.rows[ing.rows.length - 1].fields[ing.rows[0].fields.length - 1]
    const lastStep = steps.rows[steps.rows.length - 1].fields[0]
    // 材料の理由：最後の材料の欄より下で、「手順」の見出しより上。手順の理由：最後の手順の欄より下
    expect(newTextBelow(ctx.container, before, lastIng, steps.heading), '材料の理由').toBe(true)
    expect(newTextBelow(ctx.container, before, lastStep, null), '手順の理由').toBe(true)
  })

  it('F7: 字数の表示は「12 / 100」の形（数えた字数 / 上限）で、超えたら見た目が変わる（赤字）', async () => {
    const { ctx } = await openNew()
    await ctx.fill({ title: 'あ'.repeat(12) })
    expect(ctx.has('12 / 100')).toBe(true)
    const within = ctx.exact('12 / 100')[0]
    expect(within).toBeTruthy()
    const withinLook = appearance(within)
    await ctx.fill({ title: 'あ'.repeat(100) })
    expect(ctx.has('100 / 100')).toBe(true) // ちょうど上限はまだ赤くない
    expect(appearance(ctx.exact('100 / 100')[0])).toBe(withinLook)
    await ctx.fill({ title: 'あ'.repeat(101) })
    expect(ctx.has('101 / 100')).toBe(true)
    const overEl = ctx.exact('101 / 100')[0]
    expect(overEl).toBeTruthy()
    // 見た目の手がかり（クラス・style・role）が、範囲内のときと変わっている。
    // 実際の色（赤）は jsdom では計算されないので、ブラウザでの確認（4-2）に回す
    expect(appearance(overEl)).not.toBe(withinLook)
    // 数が増減すれば、表示も追いかける（説明にも同じ形が出る）
    await ctx.fill({ description: 'い'.repeat(5) })
    expect(ctx.has('5 / 1000')).toBe(true)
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
    expect(ctx2.has('101 / 100')).toBe(true) // 数えた字数を出す（絵文字 1 個を 1 字と数える）
    await ctx2.press('投稿する')
    await settle(2)
    expect(posts(api2)).toHaveLength(0)
  })

  // [場面, 入力, 理由が出るはずの欄を探す関数, 字数の表示（あれば）]
  type Where = (ctx: Ctx) => { input: HTMLElement; limit?: Element | null }
  const heading手順 = (ctx: Ctx) => ctx.section('手順').heading
  const OVER: [string, RecipeInput, Where, string?][] = [
    ['説明が 1001 字', { description: 'あ'.repeat(1001) }, (c) => ({ input: c.field('説明') }), '1001 / 1000'],
    ['材料の名前が 51 字', { ingredients: [['あ'.repeat(51), '']] }, (c) => ({ input: c.field('材料 1 の名前'), limit: heading手順(c) }), '51 / 50'],
    ['材料の量が 31 字', { ingredients: [['牛肉', 'あ'.repeat(31)]] }, (c) => ({ input: c.field('材料 1 の量'), limit: heading手順(c) }), '31 / 30'],
    ['手順が 501 字', { steps: ['あ'.repeat(501)] }, (c) => ({ input: c.field('手順 1'), limit: null }), '501 / 500'],
    ['調理時間が 0', { minutes: 0 }, (c) => ({ input: c.field('調理時間') })],
    ['調理時間が 1441', { minutes: 1441 }, (c) => ({ input: c.field('調理時間') })],
    ['調理時間が整数でない（1.5）', { minutes: 1.5 }, (c) => ({ input: c.field('調理時間') })],
    ['調理時間がマイナス', { minutes: -3 }, (c) => ({ input: c.field('調理時間') })],
    ['人数分が 0', { servings: 0 }, (c) => ({ input: c.field('人数分') })],
    ['人数分が 101', { servings: 101 }, (c) => ({ input: c.field('人数分') })],
    ['人数分が整数でない（2.5）', { servings: 2.5 }, (c) => ({ input: c.field('人数分') })],
  ]
  it.each(OVER)('F7: %s なら送らず、その欄の近くに理由が出る', async (_n, over, where, count) => {
    const { api, ctx } = await openNew()
    await ctx.fill({ title: '肉じゃが', ingredients: [['牛肉', '']], steps: ['切る'], ...over })
    const before = textSet(ctx.container)
    await ctx.press('投稿する')
    await settle(2)
    expect(posts(api)).toHaveLength(0)
    const w = where(ctx)
    expect(newTextBelow(ctx.container, before, w.input, w.limit), 'その欄の近くに、新しい理由の字が出る').toBe(true)
    if (count) expect(ctx.has(count), `字数の表示 ${count}`).toBe(true)
    expect(ctx.has('送っています…')).toBe(false)
    expect(ctx.read().title).toBe('肉じゃが')
  })

  it('F7: 材料が 30 行・手順が 20 個に達したら「足す」が押せなくなり、理由が横に出る（31 行・21 個は作れない）。ちょうど 30 行・20 個なら送れる', async () => {
    const grow = async (ctx: Ctx, name: '材料' | '手順', n: number) => {
      // 行を n になるまで足す。上限で「足す」が押せなくなったら、そこで止める
      for (let guard = 0; ctx.section(name).rows.length < n && guard < n + 2; guard++) {
        const had = ctx.section(name).rows.length
        await ctx.press(ctx.section(name).add!)
        if (ctx.section(name).rows.length === had) break
      }
      return ctx.section(name).rows.length
    }
    const fillAll = async (ctx: Ctx, name: '材料' | '手順') => {
      const sec = ctx.section(name)
      sec.rows.forEach((r, i) => {
        setValue(r.fields[0], `${name}${i + 1}`)
        if (name === '材料') setValue(r.fields[1], '少々')
      })
      await settle(1)
    }
    // 30 行・20 個はそのまま送れる
    const ok = await openNew()
    await ok.ctx.fill({ title: '多い', ingredients: [['A', '']], steps: ['一'] })
    expect(await grow(ok.ctx, '材料', 30)).toBe(30)
    expect(await grow(ok.ctx, '手順', 20)).toBe(20)
    await fillAll(ok.ctx, '材料')
    await fillAll(ok.ctx, '手順')
    await ok.ctx.press('投稿する')
    await settle(4)
    expect(posts(ok.api)).toHaveLength(1)
    expect(posts(ok.api)[0].body.ingredients).toHaveLength(30)
    expect(posts(ok.api)[0].body.steps).toHaveLength(20)

    // 画面設計書 5 節：30 行・20 個に達したら「足す」を押せなくし、理由を横に出す。31 行目・21 個目は作れない
    for (const name of ['材料', '手順'] as const) {
      const { api, ctx } = await openNew()
      await ctx.fill({ title: '多すぎる', ingredients: [['A', '']], steps: ['一'] })
      const limit = name === '材料' ? 30 : 20
      expect(isDisabled(ctx.section(name).add), `${name}：上限の手前では押せる`).toBe(false)
      expect(await grow(ctx, name, limit + 1)).toBe(limit) // 足そうとしても上限で止まる
      const add = ctx.section(name).add!
      expect(isDisabled(add), `${name}：${limit} に達したら「足す」が押せない`).toBe(true)
      const reason = ctx.containing('上限')[0]
      expect(reason, `${name}：「上限です」のような理由の字が出る`).toBeTruthy()
      expect(nearEachOther(add, reason), `${name}：理由が「足す」ボタンの横に出る`).toBe(true)
      // 押せないボタンを押しても行は増えず、何も送られない
      await ctx.press(add)
      expect(ctx.section(name).rows.length).toBe(limit)
      expect(posts(api)).toHaveLength(0)
    }
    // 「足す」を 100 回ほど押す。1 回ごとの settle() が setTimeout(0) を 4 回待つので、
    // Windows（タイマーの細かさが約 15ms）では画面の作りによらず 5 秒の既定を超える。時間切れだけを延ばす
  }, 30_000)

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

  it('F15: 動かしたら、読み上げ用に「材料『牛肉』を 3 番目へ動かしました」を出す。ボタンで動かしたあと、動かした行の、押したのと同じ向きのボタンに入力の印（フォーカス）を戻す（端なら反対側）', async () => {
    const { ctx } = await openNew()
    await ctx.fill({ ingredients: [['じゃがいも', ''], ['牛肉', ''], ['玉ねぎ', '']] })
    // 下へ動かして一番下に着いた：「↓」はもう押せないので、反対側の「↑」にフォーカス
    await ctx.press(ctx.section('材料').rows[1].down)
    expect(rowValues(ctx.section('材料')).map((r) => r[0])).toEqual(['じゃがいも', '玉ねぎ', '牛肉'])
    expect(ctx.has("材料『牛肉』を 3 番目へ動かしました")).toBe(true)
    expect(document.activeElement).toBe(ctx.section('材料').rows[2].up)
    // 上へ動かして真ん中に着いた：動かした行の「↑」にフォーカスが残る（同じ向き）
    await ctx.press(ctx.section('材料').rows[2].up)
    expect(rowValues(ctx.section('材料')).map((r) => r[0])).toEqual(['じゃがいも', '牛肉', '玉ねぎ'])
    expect(ctx.has("材料『牛肉』を 2 番目へ動かしました")).toBe(true)
    expect(document.activeElement).toBe(ctx.section('材料').rows[1].up)
    // 上へ動かして一番上に着いた：「↑」はもう押せないので、反対側の「↓」にフォーカス
    await ctx.press(ctx.section('材料').rows[1].up)
    expect(rowValues(ctx.section('材料')).map((r) => r[0])).toEqual(['牛肉', 'じゃがいも', '玉ねぎ'])
    expect(ctx.has("材料『牛肉』を 1 番目へ動かしました")).toBe(true)
    expect(document.activeElement).toBe(ctx.section('材料').rows[0].down)
    // 下へ動かして真ん中に着いた：動かした行の「↓」にフォーカスが残る
    await ctx.press(ctx.section('材料').rows[0].down)
    expect(rowValues(ctx.section('材料')).map((r) => r[0])).toEqual(['じゃがいも', '牛肉', '玉ねぎ'])
    expect(document.activeElement).toBe(ctx.section('材料').rows[1].down)
  })

  // 4-1 の画面の小さい C-F10（2026-12-02）：空かどうかは、送るときと同じ cleanText で見る（見えない字・前後の空白だけの行は「空の行」）
  it('F15: 見えない字（U+200B）や全角の空白だけの行を動かすと「（空の行）」と読み上げる。前後の見えない字は名前に入れない', async () => {
    const { ctx } = await openNew()
    await ctx.fill({ ingredients: [['​', ''], ['​牛肉　', ''], ['　', '']] })
    await ctx.press(ctx.section('材料').rows[0].down)
    expect(ctx.has('材料（空の行）を 2 番目へ動かしました')).toBe(true)
    await ctx.press(ctx.section('材料').rows[0].down)
    expect(ctx.has('材料『牛肉』を 2 番目へ動かしました'), '前後の見えない字・全角の空白は名前に入れない').toBe(true)
    await ctx.press(ctx.section('材料').rows[2].up)
    expect(ctx.has('材料（空の行）を 2 番目へ動かしました')).toBe(true)
  })

  it('F15: 手順も同じ。「手順『二』を 1 番目へ動かしました」と読み上げ用の文を出し、動かした行のボタンにフォーカスを戻す（端なら反対側）', async () => {
    const { ctx } = await openNew()
    await ctx.fill({ steps: ['一', '二', '三'] })
    await ctx.press(ctx.section('手順').rows[1].up)
    expect(rowValues(ctx.section('手順')).map((r) => r[0])).toEqual(['二', '一', '三'])
    expect(ctx.has('手順『二』を 1 番目へ動かしました')).toBe(true)
    expect(document.activeElement).toBe(ctx.section('手順').rows[0].down) // 一番上に着いたので反対側
    await ctx.press(ctx.section('手順').rows[0].down)
    expect(ctx.has('手順『二』を 2 番目へ動かしました')).toBe(true)
    expect(document.activeElement).toBe(ctx.section('手順').rows[1].down) // 真ん中なので同じ向き
    await ctx.press(ctx.section('手順').rows[1].down)
    expect(rowValues(ctx.section('手順')).map((r) => r[0])).toEqual(['一', '三', '二'])
    expect(ctx.has('手順『二』を 3 番目へ動かしました')).toBe(true)
    expect(document.activeElement).toBe(ctx.section('手順').rows[2].up) // 一番下に着いたので反対側
  })

  it('10 節: 入力欄のラベルは「材料 1 の名前」「材料 1 の量」「手順 1」。番号は行の位置で、動かしたり消したりすると付けなおされる', async () => {
    const { ctx } = await openNew()
    await ctx.fill({ ingredients: [['A', 'a'], ['B', 'b'], ['C', 'c']], steps: ['一', '二'] })
    expect(ctx.field('材料 1 の名前').value).toBe('A')
    expect(ctx.field('材料 1 の量').value).toBe('a')
    expect(ctx.field('材料 3 の名前').value).toBe('C')
    expect(ctx.field('手順 2').value).toBe('二')
    await ctx.press(ctx.section('材料').rows[0].remove) // A を消す
    expect(ctx.field('材料 1 の名前').value).toBe('B')
    expect(ctx.field('材料 2 の量').value).toBe('c')
    await ctx.press(ctx.section('手順').rows[1].up)
    expect(ctx.field('手順 1').value).toBe('二')
    expect(ctx.field('手順 2').value).toBe('一')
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

describe('送信ボタンの名前と「← 戻る」（10 節・1 節）', () => {
  it('投稿画面の送信ボタンは「投稿する」で、「保存する」はない', async () => {
    const { ctx } = await openNew()
    expect(ctx.find('投稿する')).not.toBeNull()
    expect(ctx.find('保存する')).toBeNull()
  })

  it('編集画面の送信ボタンは「保存する」で、「投稿する」はない', async () => {
    const { ctx } = await openEdit()
    expect(ctx.find('保存する')).not.toBeNull()
    expect(ctx.find('投稿する')).toBeNull()
  })

  // 10 節：投稿・編集の画面は、パソコンもスマホも「← 戻る」（投稿は一覧へ、編集は詳細へ）。「← 一覧へ」は詳細などの画面
  it.each(['desktop', 'mobile'] as const)('%s 幅の投稿画面には「← 戻る」があり（「← 一覧へ」ではない）、押すと一覧へ戻る（何も入力していなければ確認なし）', async (viewport) => {
    const { ctx } = await openNew({ viewport })
    expect(ctx.find('← 戻る')).not.toBeNull()
    expect(ctx.find('← 一覧へ')).toBeNull()
    await ctx.press('← 戻る')
    expect(ctx.has(CONFIRM)).toBe(false)
    expect(ctx.pathname()).toBe('/')
  })

  it.each(['desktop', 'mobile'] as const)('%s 幅の編集画面には「← 戻る」があり（「← 一覧へ」ではない）、押すと詳細へ戻る（変えていなければ確認なし）', async (viewport) => {
    const { ctx, r } = await openEdit({ viewport })
    expect(ctx.find('← 戻る')).not.toBeNull()
    expect(ctx.find('← 一覧へ')).toBeNull()
    await ctx.press('← 戻る')
    expect(ctx.has(CONFIRM)).toBe(false)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
  })

  it.each(['desktop', 'mobile'] as const)('%s 幅で、入力があるまま「← 戻る」を押しても、「やめる」と同じ確認が出る（投稿は一覧へ、編集は詳細へ）', async (viewport) => {
    const n = await openNew({ viewport })
    await n.ctx.fill({ title: '書きかけ' })
    await n.ctx.press('← 戻る')
    expect(n.ctx.has(CONFIRM)).toBe(true)
    expect(n.ctx.pathname()).toBe('/recipes/new')
    await n.ctx.press('このまま書く')
    expect(n.ctx.read().title).toBe('書きかけ')
    await n.ctx.press('← 戻る')
    await n.ctx.press('移る')
    expect(n.ctx.pathname()).toBe('/')

    const e = await openEdit({ viewport })
    await e.ctx.fill({ title: '変えた' })
    await e.ctx.press('← 戻る')
    expect(e.ctx.has(CONFIRM)).toBe(true)
    expect(e.ctx.pathname()).toBe(`/recipes/${e.r.id}/edit`)
    await e.ctx.press('移る')
    expect(e.ctx.pathname()).toBe(`/recipes/${e.r.id}`)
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

  it('F12: ブラウザの「戻る」（router.back）で離れようとしても同じ確認が出る。「このまま書く」なら残り、「移る」なら前の画面へ', async () => {
    const { ctx } = await openNew() // ログイン画面→一覧→投稿画面と来ているので、戻る先がある
    await ctx.fill({ title: '書きかけ' })
    ctx.router.back()
    await settle()
    expect(ctx.has(CONFIRM)).toBe(true)
    expect(ctx.pathname()).toBe('/recipes/new')
    await ctx.press('このまま書く')
    await settle()
    expect(ctx.has(CONFIRM)).toBe(false)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.read().title).toBe('書きかけ')
    ctx.router.back()
    await settle()
    expect(ctx.has(CONFIRM)).toBe(true)
    await ctx.press('移る')
    await settle()
    expect(ctx.pathname()).not.toBe('/recipes/new')
    expect(ctx.has(CONFIRM)).toBe(false)
  })

  it('F12: ヘッダーのリンク（ロゴ「CookShare」）から離れようとしても同じ確認が出る。「このまま書く」なら残り、「移る」なら一覧へ', async () => {
    const { ctx } = await openNew()
    await ctx.fill({ title: '書きかけ' })
    const logo = () => ctx.buttons('CookShare').find((el) => !!el.closest('header'))!
    expect(logo()).toBeTruthy()
    await ctx.press(logo())
    expect(ctx.has(CONFIRM)).toBe(true)
    expect(ctx.pathname()).toBe('/recipes/new')
    await ctx.press('このまま書く')
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.read().title).toBe('書きかけ')
    await ctx.press(logo())
    await ctx.press('移る')
    expect(ctx.pathname()).toBe('/')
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
    await ctx.press('保存する')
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
    await ctx.press('保存する')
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
    await ctx.press('保存する')
    await settle(4)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
    expect(ctx.has('このレシピは編集できません')).toBe(true)
  })

  it('F29: 開いた時点でレシピが 404 なら、「このレシピは見つかりませんでした」と一覧へのリンク', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/999/edit', { api, user: me })
    expect(ctx.has('このレシピは見つかりませんでした')).toBe(true)
    // 一覧へのリンク「← 一覧へ」が、メッセージの近くにある（ヘッダーのロゴなど、離れたところのリンクでは通らない）
    const message = ctx.containing('このレシピは見つかりませんでした')[0]
    const links = ctx.buttons(/一覧へ/).filter((l) => ctx.hrefOf(l) === '/')
    expect(links.length).toBeGreaterThan(0)
    expect(links.some((l) => nearEachOther(message, l))).toBe(true)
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

  it('F29: 材料の行を足して、文字を入れたら「変えた」と数える', async () => {
    const { ctx } = await openEdit()
    await ctx.press(ctx.section('材料').add!)
    await ctx.fill({ ingredients: [['じゃがいも', '3 個'], ['牛肉', '200g'], ['玉ねぎ', '1 個']] })
    expect(fireBeforeUnload()).toBe(true)
  })

  it('F37: 編集画面で、空の行を足しただけ（材料も手順も）では「変えた」と数えず、離れるときに確認は出ない（ブラウザの確認も出ない）', async () => {
    const { ctx, r } = await openEdit()
    await ctx.press(ctx.section('材料').add!)
    await ctx.press(ctx.section('手順').add!)
    expect(ctx.section('材料').rows).toHaveLength(3)
    expect(ctx.section('手順').rows).toHaveLength(3)
    expect(fireBeforeUnload()).toBe(false)
    await ctx.press('やめる')
    expect(ctx.has(CONFIRM)).toBe(false)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
  })

  it('F37: 投稿画面で、空の行を足しただけ（材料も手順も）でも同じ。確認は出ずに離れられる', async () => {
    const { ctx } = await openNew()
    await ctx.press(ctx.section('材料').add!)
    await ctx.press(ctx.section('手順').add!)
    await ctx.press(ctx.section('手順').add!)
    expect(ctx.section('材料').rows).toHaveLength(2)
    expect(ctx.section('手順').rows).toHaveLength(3)
    expect(fireBeforeUnload()).toBe(false)
    await ctx.press('やめる')
    expect(ctx.has(CONFIRM)).toBe(false)
    expect(ctx.pathname()).toBe('/')
  })

  it.each(['手順', '材料'] as const)('F37: %sを 1 つ消しただけで離れようとすると「変えた」と数え、確認が出る（ブラウザの確認も出る）。「このまま書く」なら残る', async (name) => {
    const { ctx, r } = await openEdit()
    expect(fireBeforeUnload()).toBe(false)
    await ctx.press(ctx.section(name).rows[1].remove) // 2 行あるうちの 2 行目を消す
    expect(ctx.section(name).rows).toHaveLength(1)
    expect(fireBeforeUnload()).toBe(true)
    await ctx.press('やめる')
    expect(ctx.has(CONFIRM)).toBe(true)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
    await ctx.press('このまま書く')
    expect(ctx.has(CONFIRM)).toBe(false)
    expect(ctx.section(name).rows).toHaveLength(1)
    await ctx.press('やめる')
    await ctx.press('移る')
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
  })

  it('F33: 番号を変えて続けて開き、前の番号の返事があとから届いても、前のレシピの内容は画面に入らない。保存は、いまの番号の道にいまのレシピの内容だけを送る', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const a = api.seedRecipe({
      author: me,
      title: '前のレシピ（カレー）',
      description: '前のレシピの説明',
      cookingMinutes: 50,
      servings: 4,
      ingredients: [{ name: 'カレールウ', amount: '1 箱' }],
      steps: ['カレーを煮込む'],
    })
    const b = api.seedRecipe({ author: me, ...recipeFor(BASIC) })
    const ctx = await mountAt('/', { api, user: me })
    // 前の番号（a）の詳細の返事だけを止める
    const gate = api.hold((req) => req.method === 'GET' && req.path === `/api/recipes/${a.id}`)
    void ctx.router.push(`/recipes/${a.id}/edit`)
    await settle()
    expect(gate.pending).toBe(1)
    void ctx.router.push(`/recipes/${b.id}/edit`)
    await settle(6)
    expect(ctx.pathname()).toBe(`/recipes/${b.id}/edit`)
    expect(ctx.read().title).toBe('肉じゃが')
    // 止めていた前の番号の返事が、いまの番号の返事のあとから届く
    gate.release()
    await settle(8)
    expect(ctx.pathname()).toBe(`/recipes/${b.id}/edit`)
    const v = ctx.read()
    expect(v.title).toBe('肉じゃが')
    expect(v.description).toBe('しっかり味がしみる定番です。')
    expect(v.minutes).toBe('30')
    expect(v.servings).toBe('2')
    expect(v.ingredients).toEqual([['じゃがいも', '3 個'], ['牛肉', '200g']])
    expect(v.steps).toEqual([['じゃがいもを切る'], ['肉を炒める']])
    expect(ctx.has('前のレシピ')).toBe(false)
    // 保存：いま開いている b の道に、b の内容（と b の version）だけが送られる
    await ctx.fill({ title: '肉じゃが（改）' })
    await ctx.press('保存する')
    await settle(6)
    const sent = api.calls.filter(isPut)
    expect(sent).toHaveLength(1)
    expect(sent[0].path).toBe(`/api/recipes/${b.id}`)
    expect(sent[0].body).toEqual({ ...BASIC_BODY, title: '肉じゃが（改）', version: 1 })
    // a は何も変わっていない
    const aNow = api.recipes.find((x) => x.id === a.id)!
    expect(aNow.title).toBe('前のレシピ（カレー）')
    expect(aNow.version).toBe(1)
    expect(ctx.pathname()).toBe(`/recipes/${b.id}`)
  })
})

describe('F7: 編集の保存の失敗でも入力は消えない', () => {
  it('F7: 保存が通信切れで失敗。「保存できたか分かりません。入力は残してあります。」。入力は消えず、そのまま押し直せる（version は読んだまま）', async () => {
    const { api, ctx } = await openEdit()
    api.networkDown(isPut)
    await ctx.fill({ title: '直した', steps: ['一', '二', '三'] })
    await ctx.press('保存する')
    await settle(4)
    expect(ctx.has(UNSURE_BANNER)).toBe(true)
    expect(ctx.read().title).toBe('直した')
    expect(ctx.read().steps).toEqual([['一'], ['二'], ['三']])
    await ctx.press('保存する')
    await settle(4)
    const puts = api.calls.filter(isPut)
    expect(puts).toHaveLength(2)
    expect(puts[1].body.version).toBe(1)
    expect(puts[1].body.title).toBe('直した')
  })

  it('F26: 編集の保存で、欄のない理由（version）が返っても、捨てずに画面に出す', async () => {
    const { api, ctx } = await openEdit()
    api.replyError(isPut, 400, 'invalid', MSG.invalid, { version: '版についての理由' })
    await ctx.press('保存する')
    await settle(4)
    expect(ctx.has('版についての理由')).toBe(true)
    expect(ctx.read().title).toBe('肉じゃが')
  })

  it('F10: 編集の保存でアクセストークンが切れていたら、取り直して同じ内容でやり直す（利用者には何も見えない）', async () => {
    const { api, ctx, r } = await openEdit()
    await ctx.fill({ title: '直した' })
    api.expireAccessTokens()
    await ctx.press('保存する')
    await settle(6)
    expect(api.callsTo('POST /api/auth/refresh')).toHaveLength(1)
    const puts = api.calls.filter(isPut)
    expect(puts).toHaveLength(2)
    expect(puts[1].body).toEqual(puts[0].body)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
    expect(ctx.has('保存できませんでした')).toBe(false)
  })
})
