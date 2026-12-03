// 投稿・編集のフォームの赤い理由（欄の下の一言）が、直したあとも残らないこと（2026-12-04。本物の画面でユーザーが見つけた：
// 材料を入れずに「投稿する」→「材料を1行以上入れてください」→ 材料を入れても赤い字が残り、直ったのかが分からない）。
// 決まりの本体は docs/screen-design.md の 5 節の項目「理由は、直したら消す」。決める所は src/errorsOnEdit.ts の relaxErrors（純粋な関数）。
// 上半分は関数に欄 × 直し方の表を流し、下半分は本物の画面（投稿・編集）で確かめる。
import { describe, it, expect } from 'vitest'
import { mountAt, settle, click, setValue, squash } from './testing/harness'
import { createFakeApi, isCookPost } from './testing/fakeApi'
import { commentsWorld, needInput, needSubmit, typeComment, errorText, urlOf as urlOfRecipe } from './testing/commentsScenes'
import { CK, world } from './testing/cooksScenes'
import { RECIPE_MSG as M, MSG, COMMENT_MSG, COOK_MSG, checkRecipe, checkRegister, type RecipeErrors, type RecipeForm } from './validate'
import { relaxErrors, recheckOnInput } from './errorsOnEdit'

const GOOD: RecipeForm = { title: '卵焼き', description: '', minutes: '', servings: '', ingredients: [{ name: '卵', amount: '2 個' }], steps: ['焼く'] }
const form = (patch: Partial<RecipeForm>): RecipeForm => ({ ...GOOD, ...patch })
/** 「投稿する」を押したときに出る理由（画面と同じ確かめ） */
const shown = (f: RecipeForm): RecipeErrors => checkRecipe(f).errors

describe('relaxErrors：出ている理由を、入力を直したときにどうするか', () => {
  // 欄ごとに：まちがった値 → 出る理由 → 直した値。直したら、その欄の理由だけが消える
  const FIELDS: [string, Partial<RecipeForm>, keyof RecipeErrors, string, Partial<RecipeForm>][] = [
    ['タイトルが空', { title: '' }, 'title', M.titleEmpty, { title: '卵焼き' }],
    ['説明が長い', { description: 'あ'.repeat(1001) }, 'description', M.descriptionLong, { description: '短い' }],
    ['調理時間が数でない', { minutes: 'abc' }, 'cookingMinutes', M.minutesBad, { minutes: '10' }],
    ['人数分が数でない', { servings: 'abc' }, 'servings', M.servingsBad, { servings: '2' }],
    ['材料が 0 行', { ingredients: [{ name: '', amount: '' }] }, 'ingredients', M.ingredientsEmpty, { ingredients: [{ name: '卵', amount: '' }] }],
    ['手順が 0 個', { steps: [''] }, 'steps', M.stepsEmpty, { steps: ['焼く'] }],
  ]
  for (const [name, bad, key, msg, fix] of FIELDS) {
    it(`${name}：その欄を直すと、その理由が消える。直っていない別の欄の理由は残る`, () => {
      // 別の欄（タイトルか手順）もまちがえておく：巻き込んで消さないことの確かめ
      const other: Partial<RecipeForm> = key === 'title' ? { steps: [''] } : { title: '' }
      const otherKey: keyof RecipeErrors = key === 'title' ? 'steps' : 'title'
      const before = form({ ...bad, ...other })
      const prev = shown(before)
      expect(prev[key], '前提：理由が出ている').toBe(msg)
      expect(prev[otherKey], '前提：別の欄の理由も出ている').toBeTruthy()
      const next = relaxErrors(prev, before, form({ ...other, ...fix }))
      expect(next[key]).toBeUndefined()
      expect(next[otherKey], '触っていない欄の理由は残る').toBe(prev[otherKey])
    })
    it(`${name}：その欄を触っても、まだまちがっていれば理由は残る（対）`, () => {
      const before = form(bad)
      const prev = shown(before)
      // 別の欄だけを直す → まちがった欄の理由はそのまま
      const next = relaxErrors(prev, before, form({ ...bad, description: bad.description ?? '説明を足した' }))
      expect(next[key]).toBe(msg)
    })
  }

  it('行の理由：名前のない材料の行に名前を入れると、その行の理由が消える。直していない行の理由は残る', () => {
    const before = form({ ingredients: [{ name: '', amount: '1' }, { name: '', amount: '2' }] })
    const prev = shown(before)
    expect(prev.ingredientRows).toEqual({ 0: M.ingredientNameEmpty, 1: M.ingredientNameEmpty })
    const next = relaxErrors(prev, before, form({ ingredients: [{ name: '卵', amount: '1' }, { name: '', amount: '2' }] }))
    expect(next.ingredientRows).toEqual({ 1: M.ingredientNameEmpty })
  })
  it('行の理由：まちがった行を消すと、ずれた位置に古い理由が残らない（残る理由は、いまの行に本当に当てはまるものだけ）', () => {
    const before = form({ ingredients: [{ name: '', amount: '1' }, { name: '卵', amount: '2' }, { name: '', amount: '3' }] })
    const prev = shown(before)
    expect(Object.keys(prev.ingredientRows)).toEqual(['0', '2'])
    // 先頭の行を消す → 残りは [卵, 名前なし]。理由は 1 行目（もとの 3 行目）にだけ付く。0 行目（卵）に付いたままにしない
    const next = relaxErrors(prev, before, form({ ingredients: [{ name: '卵', amount: '2' }, { name: '', amount: '3' }] }))
    expect(next.ingredientRows).toEqual({ 1: M.ingredientNameEmpty })
  })
  it('手順の行の理由：長すぎる手順を短くすると消える', () => {
    const before = form({ steps: ['あ'.repeat(501), '焼く'] })
    const prev = shown(before)
    expect(prev.stepRows).toEqual({ 0: M.stepLong })
    expect(relaxErrors(prev, before, form({ steps: ['短い', '焼く'] })).stepRows).toEqual({})
  })
  it('理由を新しく足さない：出ていない欄をまちがった値にしても、押すまでは理由を出さない（打っている途中で赤くしない）', () => {
    const before = form({ title: '' })
    const prev = shown(before)
    const next = relaxErrors(prev, before, form({ title: '', minutes: 'abc', ingredients: [{ name: '', amount: '1' }] }))
    expect(next.cookingMinutes).toBeUndefined()
    expect(next.ingredients).toBeUndefined()
    expect(next.ingredientRows).toEqual({})
    expect(next.title).toBe(M.titleEmpty)
  })
  it('サーバーが返した理由（画面の確かめでは通る値）：その欄を直したら消え、別の欄を直しても消えない', () => {
    const before = form({})
    const prev: RecipeErrors = { title: 'サーバーだけが知っている理由', ingredientRows: {}, stepRows: {} }
    expect(relaxErrors(prev, before, form({ description: '別の欄' })).title).toBe('サーバーだけが知っている理由')
    expect(relaxErrors(prev, before, form({ title: '直した' })).title).toBeUndefined()
  })
  it('理由が変わる：空 → 長すぎ、のように別のまちがいになったら、いまの理由に替える（古い文を残さない）', () => {
    const before = form({ title: '' })
    const next = relaxErrors(shown(before), before, form({ title: 'あ'.repeat(101) }))
    expect(next.title).toBe(M.titleLong)
  })
})

describe('recheckOnInput：欄が 1 つの入力（コメント・メモ・コツ）', () => {
  const check = (v: string) => (v === '' ? { error: '空です' } : v.length > 3 ? { error: '長いです' } : {})
  it('理由が出ていなければ、まちがった値でも出さない', () => expect(recheckOnInput('', '', check)).toBe(''))
  it('理由が出ていて、直ったら消す', () => expect(recheckOnInput('空です', 'あ', check)).toBe(''))
  it('理由が出ていて、まだまちがっていれば残す（別のまちがいなら、いまの理由に替える）', () => {
    expect(recheckOnInput('空です', '', check)).toBe('空です')
    expect(recheckOnInput('空です', 'あいうえ', check)).toBe('長いです')
  })
  it('サーバーだけが返した理由（画面の確かめは通る値）は、打ったら消す', () => expect(recheckOnInput('サーバーの理由', 'あ', check)).toBe(''))
})

describe('画面：直したら、赤い理由が消える（コメント・作ってみた・ログイン・登録）', () => {
  it('コメント：空で押す → 理由 → 打つと消える（押し直さなくても）。501 字にすると、押すまでは出ない', async () => {
    const w = commentsWorld()
    const ctx = await mountAt(urlOfRecipe(w.r1), { api: w.api, user: w.me })
    click(needSubmit(ctx))
    await settle(8)
    expect(errorText(ctx), '前提：理由が出ている').toBe(squash(COMMENT_MSG.empty))
    await typeComment(ctx, 'おいしかった')
    expect(errorText(ctx)).toBe('')
    expect(needInput(ctx).getAttribute('aria-invalid')).toBeNull()
    await typeComment(ctx, 'あ'.repeat(501))
    expect(errorText(ctx), '打っている途中では赤くしない').toBe('')
  })
  it('コメント：空で押す → 理由 → 空白だけ打っても、まだ空なので理由は残る（対）', async () => {
    const w = commentsWorld()
    const ctx = await mountAt(urlOfRecipe(w.r1), { api: w.api, user: w.me })
    click(needSubmit(ctx))
    await settle(8)
    await typeComment(ctx, '   ')
    expect(errorText(ctx)).toBe(squash(COMMENT_MSG.empty))
  })
  it('コツ：空で「コツを送る」→ 理由 → 打つと消える', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOfRecipe(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    await ctx.press(CK.TIP_SEND)
    expect(ctx.has(CK.TIP_EMPTY), '前提').toBe(true)
    await ctx.type(CK.TIP_LABEL, '弱火でじっくり')
    expect(ctx.has(CK.TIP_EMPTY)).toBe(false)
  })
  it('メモ：使えない字を入れて「記録する」→ 理由 → 字を直すと消える', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOfRecipe(r1), { api, user: me })
    await ctx.press(CK.FAIL)
    await ctx.type(CK.MEMO_LABEL, `水が多い${String.fromCodePoint(0)}`)
    await ctx.press(CK.RECORD)
    expect(ctx.has(COOK_MSG.forbidden), '前提').toBe(true)
    await ctx.type(CK.MEMO_LABEL, '水が多い')
    expect(ctx.has(COOK_MSG.forbidden)).toBe(false)
  })
  it('失敗の理由：サーバーが理由の欄を断った（400 の fields.reasons）→ 理由の押しボタンを押し直すと、その下の赤い理由が消える', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOfRecipe(r1), { api, user: me })
    await ctx.press(CK.FAIL)
    await ctx.press('水分')
    const REASON = '理由の選び方が正しくありません（テスト用の文）'
    api.replyWith(isCookPost, 400, { code: 'validation_error', detail: '入力を確かめてください', fields: { reasons: REASON } }, { times: 1 })
    await ctx.press(CK.RECORD)
    await settle(8)
    expect(ctx.has(REASON), '前提：理由の下に赤い字が出ている').toBe(true)
    await ctx.press('火加減')
    expect(ctx.has(REASON)).toBe(false)
  })
  it('ログイン：空で押す → 2 つの理由 → メールを打つとメールの理由だけ消え、パスワードの理由は残る', async () => {
    const ctx = await mountAt('/login', { api: createFakeApi() })
    await ctx.submit()
    await settle(4)
    expect(ctx.has(MSG.emailEmpty) && ctx.has(MSG.passwordEmpty), '前提').toBe(true)
    setValue(ctx.field('メールアドレス'), 'a@example.com')
    await settle(2)
    expect(ctx.has(MSG.emailEmpty)).toBe(false)
    expect(ctx.has(MSG.passwordEmpty), '触っていない欄は残る').toBe(true)
    setValue(ctx.field('パスワード'), 'password1')
    await settle(2)
    expect(ctx.has(MSG.passwordEmpty)).toBe(false)
  })
  it('登録：空で押す → 理由 → 表示名を打つと表示名の理由だけ消え、メールの理由は残る', async () => {
    const ctx = await mountAt('/register', { api: createFakeApi() })
    await ctx.submit()
    await settle(4)
    const before = checkRegister({ email: '', username: '', displayName: '', password: '' }).errors
    expect(ctx.has(before.displayName!) && ctx.has(before.email!), '前提').toBe(true)
    setValue(ctx.field('表示名'), 'たろう')
    await settle(2)
    expect(ctx.has(before.displayName!)).toBe(false)
    expect(ctx.has(before.email!), '触っていない欄は残る').toBe(true)
  })
  it('登録：使われているメール（409）→ 理由と「ログインはこちら」→ メールを打ち直すと、両方消える', async () => {
    const api = createFakeApi()
    const u = api.seedUser()
    const ctx = await mountAt('/register', { api })
    setValue(ctx.field('メールアドレス'), u.email)
    setValue(ctx.field('ユーザー名'), 'newname_1')
    setValue(ctx.field('表示名'), 'たろう')
    setValue(ctx.field('パスワード'), 'password1234')
    await ctx.submit()
    await settle(8)
    expect(ctx.has('ログインはこちら'), '前提：使われているメールの案内が出ている').toBe(true)
    setValue(ctx.field('メールアドレス'), 'other@example.com')
    await settle(2)
    expect(ctx.has('ログインはこちら')).toBe(false)
  })
})

describe('画面：直したら、赤い理由が消える（投稿・編集）', () => {
  async function openNew() {
    const api = createFakeApi()
    const me = api.seedUser()
    return mountAt('/recipes/new', { api, user: me })
  }
  it('投稿：材料なしで押す →「材料を1行以上入れてください」→ 材料を入れると消える（押し直さなくても）。手順の理由は残る', async () => {
    const ctx = await openNew()
    await ctx.fill({ title: '卵焼き' })
    await ctx.press('投稿する')
    await settle(4)
    expect(ctx.has(M.ingredientsEmpty), '前提：材料の理由が出ている').toBe(true)
    expect(ctx.has(M.stepsEmpty), '前提：手順の理由が出ている').toBe(true)
    await ctx.fill({ ingredients: [['卵', '2 個']] })
    await settle(4)
    expect(ctx.has(M.ingredientsEmpty), '直した材料の理由は消える').toBe(false)
    expect(ctx.has(M.stepsEmpty), '直していない手順の理由は残る').toBe(true)
    await ctx.fill({ steps: ['焼く'] })
    await settle(4)
    expect(ctx.has(M.stepsEmpty)).toBe(false)
  })
  it('投稿：タイトルなしで押す → 理由 → タイトルを入れると消え、また空にしても、押すまでは出ない', async () => {
    const ctx = await openNew()
    await ctx.fill({ ingredients: [['卵', '2 個']], steps: ['焼く'] })
    await ctx.press('投稿する')
    await settle(4)
    expect(ctx.has(M.titleEmpty), '前提').toBe(true)
    await ctx.fill({ title: '卵焼き' })
    await settle(4)
    expect(ctx.has(M.titleEmpty)).toBe(false)
    await ctx.fill({ title: '' })
    await settle(4)
    expect(ctx.has(M.titleEmpty), '打っている途中では赤くしない').toBe(false)
  })
  it('編集：タイトルを空にして押す → 理由 → 入れ直すと消える', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが', ingredients: [{ name: '牛肉', amount: '200g' }], steps: ['煮る'] })
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    await ctx.fill({ title: '' })
    await ctx.submit()
    await settle(4)
    expect(ctx.has(M.titleEmpty), '前提').toBe(true)
    await ctx.fill({ title: '肉じゃが 2' })
    await settle(4)
    expect(ctx.has(M.titleEmpty)).toBe(false)
  })
})
