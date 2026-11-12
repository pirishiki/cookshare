// 1-2.5 のブラウザ確認（2026-11-12）で見つかった指摘 ①〜⑥ の、落ちるテスト（直す前は落ち、直すと通る）。
// ①アイコンの指定 ②表示名の autocomplete ③欄の name ④409 の画面で「調理時間」が 2 回 ⑤「自分の入力」の一覧の空の欄・手順の点
// ⑥時間切れ・通信切れの文言（結果が分からないのに「届きませんでした」と言い切らない）
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { mountAt, settle, setValue, squash, type Ctx } from './testing/harness'
import { createFakeApi, type FakeApi, type FakeRequest } from './testing/fakeApi'
import { EMPTY_LABEL, fieldLines, lookAlikeFields } from './conflictDiff'
import type { RecipeForm } from './validate'

const isPost = (r: FakeRequest) => r.method === 'POST' && r.path === '/api/recipes'
const isPut = (r: FakeRequest) => r.method === 'PUT' && /^\/api\/recipes\/\d+$/.test(r.path)
const root = (name: string) => readFileSync(`${__dirname}/../${name}`, 'utf8')

// ---------------------------------------------------------------- ① ②
describe('① タブ用のアイコンの指定（なくて、開くたびに /favicon.ico の 404 が出ていた）', () => {
  it('index.html に <link rel="icon"> があり、public にある画像を指している', () => {
    const html = root('index.html')
    const m = html.match(/<link[^>]*rel="icon"[^>]*>/)
    expect(m).not.toBeNull()
    const href = m![0].match(/href="([^"]+)"/)?.[1] ?? ''
    expect(href).toMatch(/^\/icon-\d+\.png$/) // public/icon-192.png など、実在する画像
    expect(() => readFileSync(`${__dirname}/../public${href}`, 'utf8')).not.toThrow()
  })
})

describe('② 表示名の autocomplete（Chrome が非標準の値として注意していた）', () => {
  it('登録画面の表示名は autocomplete="off"（ほかの欄の標準の値は変えない）', async () => {
    const ctx = await mountAt('/register')
    expect(ctx.field('表示名').getAttribute('autocomplete')).toBe('off')
    expect(ctx.field('メールアドレス').getAttribute('autocomplete')).toBe('email')
    expect(ctx.field('ユーザー名').getAttribute('autocomplete')).toBe('username')
    expect(ctx.field('パスワード').getAttribute('autocomplete')).toBe('new-password')
  })
})

// ---------------------------------------------------------------- ③
/** id も name もない入力欄（Chrome の Issues「A form field element should have an id or name attribute」） */
function unnamedControls(ctx: Ctx): string[] {
  return Array.from(ctx.container.querySelectorAll('input, textarea, select'))
    .filter((el) => !el.getAttribute('id') && !el.getAttribute('name'))
    .map((el) => el.outerHTML.slice(0, 80))
}

describe('③ 入力欄に id か name がある', () => {
  it('投稿画面：材料・手順の行を足しても、id も name もない欄がない', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ ingredients: [['じゃがいも', '3 個'], ['牛肉', '200g']], steps: ['切る', '炒める'] })
    expect(unnamedControls(ctx)).toEqual([])
  })

  it('編集画面：同じ', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, ingredients: [{ name: 'じゃがいも', amount: '3 個' }, { name: '牛肉', amount: '200g' }], steps: ['切る', '炒める'] })
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    expect(unnamedControls(ctx)).toEqual([])
  })

  it('材料の名前・量、手順の欄の name は、何の欄か分かる名前（ingredientName・ingredientAmount・step）', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ ingredients: [['a', '1'], ['b', '2']], steps: ['x'] })
    const names = Array.from(ctx.container.querySelectorAll('input[name], textarea[name]')).map((el) => el.getAttribute('name'))
    expect(names).toEqual(expect.arrayContaining(['ingredientName', 'ingredientAmount', 'step']))
  })
})

// ---------------------------------------------------------------- ④ ⑤
/** 説明・人数分が空のレシピで、調理時間 35（別の場所）と 40（自分）が食いちがう 409 まで進める */
async function conflict(viewport: 'desktop' | 'mobile' = 'desktop') {
  const api = createFakeApi()
  const me = api.seedUser()
  const r = api.seedRecipe({
    author: me,
    title: '肉じゃが',
    cookingMinutes: 30,
    ingredients: [{ name: 'じゃがいも', amount: '3 個' }],
    steps: ['じゃがいもを切る', '肉を炒める'],
  })
  const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me, viewport })
  api.editBehindTheScenes(r.id, { cookingMinutes: 35 })
  await ctx.fill({ minutes: 40 })
  await ctx.press('保存する')
  await settle(4)
  return { api, ctx, r }
}

describe('④ 409 の画面（パソコン）：「調理時間」を 2 回続けて出さない', () => {
  it('見出しの下は「40 分」「35 分」だけ。「調理時間：」を付けて繰り返さない', async () => {
    const { ctx } = await conflict('desktop')
    const panel = ctx.container.querySelector('.conflict')!
    const text = squash(panel.textContent ?? '')
    expect(text).toContain('調理時間40分') // 見出し「調理時間」＋ 値「40 分」
    expect(text).toContain('調理時間35分')
    expect(text).not.toContain('調理時間：') // 「調理時間：40 分」と続けて言い直さない
  })
})

describe('⑤ 「自分の入力を見る」「先に保存された内容を全部見る」の一覧', () => {
  async function usedTheirs() {
    const c = await conflict('desktop')
    await c.ctx.press('先に保存された内容を使う')
    await settle(2)
    await c.ctx.press('自分の入力を見る')
    await settle(2)
    return c
  }

  it('a：入力していない欄（説明・人数分）は、見出しごと出さない', async () => {
    const { ctx } = await usedTheirs()
    const kept = ctx.container.querySelector('.kept')!
    const headings = Array.from(kept.querySelectorAll('dt')).map((d) => d.textContent)
    expect(headings).toEqual(['タイトル', '調理時間', '材料', '手順']) // 説明・人数分がない
    // 空の点（中身のない箇条書き）が 1 つもない
    const empties = Array.from(kept.querySelectorAll('li')).filter((li) => (li.textContent ?? '').trim() === '')
    expect(empties).toHaveLength(0)
  })

  it('a：「先に保存された内容を全部見る」も同じ（空の欄は出さない）', async () => {
    const { ctx } = await conflict('desktop')
    await ctx.press(/先に保存された内容を全部見る/) // ボタンの字は「▶ 先に保存された内容を全部見る」
    await settle(2)
    const all = ctx.container.querySelector('.conflict .conflict-all')!
    const headings = Array.from(all.querySelectorAll('dt')).map((d) => d.textContent)
    expect(headings).toEqual(['タイトル', '調理時間', '材料', '手順'])
  })

  it('a：食いちがい欄では、空の側は「（未入力）」と出す（何が空だったか分かる）', () => {
    const empty: RecipeForm = { title: 't', description: '', minutes: '', servings: '', ingredients: [{ name: 'a', amount: '' }], steps: ['x'] }
    expect(fieldLines(empty, 'description')).toEqual([EMPTY_LABEL])
    expect(fieldLines(empty, 'minutes')).toEqual([EMPTY_LABEL])
    expect(fieldLines(empty, 'servings')).toEqual([EMPTY_LABEL])
  })

  it('b：手順は点を付けず、番号だけ（「• 1. …」にしない）', async () => {
    const { ctx } = await usedTheirs()
    const steps = ctx.container.querySelector('.kept .conflict-steps')
    expect(steps).not.toBeNull()
    expect(steps!.textContent).toContain('1. じゃがいもを切る')
    // 材料の一覧には、この指定を付けない（材料は点のまま）
    const ing = Array.from(ctx.container.querySelectorAll('.kept dd')).find((dd) => dd.textContent?.includes('じゃがいも（3 個）'))
    expect(ing!.querySelector('.conflict-steps')).toBeNull()
  })

  it('b：CSS に、.conflict-steps は点を付けない（list-style: none）指定がある', () => {
    const css = root('src/style.css')
    expect(css).toMatch(/\.conflict-steps[^{]*\{[^}]*list-style:\s*none/s)
  })
})

// ---------------------------------------------------------------- ⑥
const POST_UNSURE = '通信が途中で切れました。この画面のまま、もう一度「投稿する」を押してください（重複はしません）'
const EDIT_UNSURE = '通信が途中で切れました。この画面のまま、もう一度「保存する」を押してください'
const REGISTER_NOT_DONE = '登録できていませんでした。もう一度「登録する」を押してください'

describe('⑥ 通信切れ・時間切れの文言（サーバーが保存を済ませたあとのことがあるので、届かなかったと言い切らない）', () => {
  it('投稿：通信が途中で切れたら、確かめられないことと、もう一度押してよいことを伝える', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: 'テスト', ingredients: [['a', '1']], steps: ['x'] })
    const gate = api.hold(isPost)
    await ctx.press('投稿する')
    gate.fail()
    await settle(6)
    expect(ctx.has('保存できたか分かりません。入力は残してあります。')).toBe(true) // 1 行目（2.2 節・2026-11-13 に変更）
    expect(ctx.has(POST_UNSURE)).toBe(true)
    expect(ctx.has('サーバーに届きませんでした')).toBe(false)
  })

  it('編集：同じ（ボタンの名前は「保存する」）', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me })
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    await ctx.fill({ title: '肉じゃが（改）' })
    const gate = api.hold(isPut)
    await ctx.press('保存する')
    gate.fail()
    await settle(6)
    expect(ctx.has(EDIT_UNSURE)).toBe(true)
    expect(ctx.has('サーバーに届きませんでした')).toBe(false)
  })

  // 2026-11-13（U5〜U7）：登録の通信が切れたら、画面が同じ値で 1 回ログインを試す。ここでは登録は届いていないので、
  // 試しのログインが 401 になり「登録できていませんでした…」になる（「ログインを試してください」はログインも切れたときの文言）
  it('登録：通信が途中で切れたら、同じ値でログインを試し、登録できていなかったと伝える', async () => {
    const ctx = await mountAt('/register')
    setValue(ctx.field('メールアドレス'), 'taro@example.com')
    setValue(ctx.field('ユーザー名'), 'taro_1')
    setValue(ctx.field('表示名'), 'たろう')
    setValue(ctx.field('パスワード'), 'password1')
    await settle(1)
    const gate = (ctx.api as FakeApi).hold('POST /api/auth/register')
    await ctx.press('登録する')
    gate.fail()
    await settle(6)
    expect(ctx.has(REGISTER_NOT_DONE)).toBe(true)
    expect(ctx.has('サーバーに届きませんでした')).toBe(false)
  })

  it('ログイン：今のまま（何も作らないので、届かなかったと言ってよい）', async () => {
    const ctx = await mountAt('/login')
    const u = ctx.api.seedUser()
    setValue(ctx.field('メールアドレス'), u.email)
    setValue(ctx.field('パスワード'), u.password)
    await settle(1)
    const gate = ctx.api.hold('POST /api/auth/login')
    await ctx.submit()
    gate.fail()
    await settle(6)
    expect(ctx.has('サーバーに届きませんでした')).toBe(true)
  })
})

// ---------------------------------------------------------------- レビュー（Opus）の指摘 M1・M3・M6・L4
describe('M1 食いちがう欄で、空の側と、相手が書いた「なし」が同じ見た目にならない', () => {
  /** 自分は説明が空のまま、相手（別の場所）が説明に text を書いて保存 → 自分がタイトルを変えて保存 → 409 */
  async function descConflict(text: string) {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    api.editBehindTheScenes(r.id, { description: text })
    await ctx.fill({ title: '肉じゃが（改）' })
    await ctx.press('保存する')
    await settle(4)
    return ctx
  }
  /** パソコンの左右の列の、説明の欄の中身（[自分の, 先に保存された]） */
  const descCells = (ctx: Ctx) =>
    Array.from(ctx.container.querySelectorAll('.conflict .conflict-col')).map((col) => {
      const dts = Array.from(col.querySelectorAll('dt'))
      return dts.find((d) => d.textContent === '説明')!.nextElementSibling as HTMLElement
    })

  it('説明が空（自分）と「なし」（相手）：左は「（未入力）」の薄い字、右は「なし」の ふつうの字', async () => {
    const ctx = await descConflict('なし')
    const [mine, theirs] = descCells(ctx)
    expect(mine.textContent?.trim()).toBe(EMPTY_LABEL)
    expect(mine.querySelector('.conflict-empty')).not.toBeNull()
    expect(theirs.textContent?.trim()).toBe('なし')
    expect(theirs.querySelector('.conflict-empty')).toBeNull()
    expect(ctx.has('見た目は同じですが')).toBe(false) // 見た目がちがうので、この一言は出ない
  })

  it('相手が「（未入力）」という字を書いたとき（見た目が同じ）：「見た目は同じですが、ちがいがあります」を出す', async () => {
    const ctx = await descConflict(EMPTY_LABEL)
    expect(ctx.has('説明は、見た目は同じですが、ちがいがあります')).toBe(true)
  })

  it('lookAlikeFields：見せる字が同じで値がちがう欄だけを返す', () => {
    const base: RecipeForm = { title: 't', description: '', minutes: '', servings: '', ingredients: [{ name: 'a', amount: '' }], steps: ['x'] }
    const other: RecipeForm = { ...base, description: EMPTY_LABEL }
    expect(lookAlikeFields(base, other, ['description'])).toEqual(['description']) // 渡すのは「食いちがう欄」だけ
    expect(lookAlikeFields(base, { ...base, description: 'なし' }, ['description'])).toEqual([])
  })
})

describe('M6 「自分の入力を見る」：入力を全部消していても、押して何も出ないようにしない', () => {
  it('409 のあとに入力を全部消して「先に保存された内容を使う」→「自分の入力を見る」で「入力はありませんでした」', async () => {
    const { ctx } = await conflict('desktop')
    await ctx.fill({ title: '', description: '', minutes: '', servings: '', ingredients: [['', '']], steps: ['', ''] })
    await ctx.press('先に保存された内容を使う')
    await settle(2)
    await ctx.press('自分の入力を見る')
    await settle(2)
    expect(ctx.has('入力はありませんでした')).toBe(true)
  })
})

describe('M3 結果が分からない失敗には、押し直してよいことを伝える（5xx も）', () => {
  async function postWith(respond: (g: ReturnType<FakeApi['hold']>) => void) {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: 'テスト', ingredients: [['a', '1']], steps: ['x'] })
    const gate = api.hold(isPost)
    await ctx.press('投稿する')
    respond(gate)
    await settle(6)
    return ctx
  }

  it('サーバーのエラー（500）：サーバーの理由に加えて、押し直してよいことも出す', async () => {
    const ctx = await postWith((g) => g.respond(500, { code: 'internal', detail: 'サーバーでエラーが起きました' }))
    expect(ctx.has('サーバーでエラーが起きました')).toBe(true)
    expect(ctx.has(POST_UNSURE)).toBe(true)
  })

  it('入力のまちがい（400）：サーバーが断ったと確かなので、押し直してよいとは言わない', async () => {
    const ctx = await postWith((g) => g.respond(400, { code: 'validation', detail: '入力にまちがいがあります', fields: { title: 'タイトルを入れてください' } }))
    expect(ctx.has('保存できませんでした。入力は残してあります。')).toBe(true)
    expect(ctx.has('通信が途中で切れました')).toBe(false)
  })
})

describe('L4 手順の一覧は、点を消しても、読み上げでリストと分かる（role="list"）', () => {
  it('「自分の入力を見る」の手順の一覧に role="list"。材料の一覧には付けない（もとから list）', async () => {
    const { ctx } = await conflict('desktop')
    await ctx.press('先に保存された内容を使う')
    await settle(2)
    await ctx.press('自分の入力を見る')
    await settle(2)
    expect(ctx.container.querySelector('.kept .conflict-steps')!.getAttribute('role')).toBe('list')
    expect(ctx.container.querySelector('.kept ul:not(.conflict-steps)')!.getAttribute('role')).toBeNull()
  })
})
