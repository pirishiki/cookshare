// 投稿・編集のフォームの赤い理由（欄の下の一言）が、直したあとも残らないこと（2026-12-04。本物の画面でユーザーが見つけた：
// 材料を入れずに「投稿する」→「材料を1行以上入れてください」→ 材料を入れても赤い字が残り、直ったのかが分からない）。
// 決まりの本体は docs/screen-design.md の 5 節の項目「理由は、直したら消す」。決める所は src/errorsOnEdit.ts の relaxErrors（純粋な関数）。
// 上半分は関数に欄 × 直し方の表を流し、下半分は本物の画面（投稿・編集）で確かめる。
import { describe, it, expect } from 'vitest'
import { mountAt, settle, click, setValue, squash } from './testing/harness'
import { createFakeApi, isCookPost, isCommentPost, isTipPut } from './testing/fakeApi'
import { commentsWorld, needInput, needSubmit, typeComment, errorText, bandText, inputValue, urlOf as urlOfRecipe } from './testing/commentsScenes'
import { CK, world } from './testing/cooksScenes'
import { RECIPE_MSG as M, MSG, COMMENT_MSG, COOK_MSG, checkRecipe, checkRegister, type RecipeErrors, type RecipeForm } from './validate'
import { relaxErrors, recheckOnInput, lateError, LATE_DROPPED, type KeyedForm } from './errorsOnEdit'

const GOOD: RecipeForm = { title: '卵焼き', description: '', minutes: '', servings: '', ingredients: [{ name: '卵', amount: '2 個' }], steps: ['焼く'] }
/** 行の印（key）つきのフォーム。印を書かなければ、行の位置（0, 1, 2…）を印にする＝行を足し引き・並べ替えしていない形 */
const form = (patch: Partial<RecipeForm>, keys: { ingredientKeys?: number[]; stepKeys?: number[] } = {}): KeyedForm => {
  const f = { ...GOOD, ...patch }
  return { ...f, ingredientKeys: keys.ingredientKeys ?? f.ingredients.map((_, i) => i), stepKeys: keys.stepKeys ?? f.steps.map((_, i) => i) }
}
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
    it(`${name}：別の欄だけを直しても、まちがった欄の理由はそのまま（対）`, () => {
      const before = form(bad)
      const prev = shown(before)
      const next = relaxErrors(prev, before, form({ ...bad, ...(key === 'description' ? { title: '別の題' } : { description: '説明を足した' }) }))
      expect(next[key]).toBe(msg)
    })
  }
  // その欄を本当に触り、まだまちがっている値にする（別の欄を直すだけの上の対では、「触ったら何でも消す」作りを見逃す）
  const STILL_BAD: [string, Partial<RecipeForm>, keyof RecipeErrors, string, Partial<RecipeForm>][] = [
    ['タイトル：空 → 空白だけ', { title: '' }, 'title', M.titleEmpty, { title: '   ' }],
    ['説明：長い → 1 字減らしても長い', { description: 'あ'.repeat(1002) }, 'description', M.descriptionLong, { description: 'あ'.repeat(1001) }],
    ['調理時間：abc → xyz', { minutes: 'abc' }, 'cookingMinutes', M.minutesBad, { minutes: 'xyz' }],
    ['人数分：abc → xyz', { servings: 'abc' }, 'servings', M.servingsBad, { servings: 'xyz' }],
    ['材料：0 行 → 空の行を足しても 0 行', { ingredients: [{ name: '', amount: '' }] }, 'ingredients', M.ingredientsEmpty, { ingredients: [{ name: '', amount: '' }, { name: ' ', amount: '' }] }],
    ['手順：0 個 → 空白だけ', { steps: [''] }, 'steps', M.stepsEmpty, { steps: ['  '] }],
  ]
  for (const [name, bad, key, msg, still] of STILL_BAD) {
    it(`${name}：その欄を触っても、まだまちがっていれば理由は残る`, () => {
      const before = form(bad)
      expect(relaxErrors(shown(before), before, form(still))[key]).toBe(msg)
    })
  }
  it('調理時間：abc → 空（任意の欄なので、空は正しい）にすると、理由が消える', () => {
    const before = form({ minutes: 'abc' })
    expect(relaxErrors(shown(before), before, form({ minutes: '' })).cookingMinutes).toBeUndefined()
  })
  it('材料が多すぎる：1 行消しても、まだ多ければ理由は残る。上限まで減らすと消える', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `材料${i}`, amount: '1' }))
    const before = form({ ingredients: many(32) })
    const prev = shown(before)
    expect(prev.ingredients, '前提').toBe(M.ingredientsTooMany)
    // 行の印は 0〜31。最後の 1 行・2 行を消す
    expect(relaxErrors(prev, before, form({ ingredients: many(31) })).ingredients).toBe(M.ingredientsTooMany)
    expect(relaxErrors(prev, before, form({ ingredients: many(30) })).ingredients).toBeUndefined()
  })

  it('行の理由：名前のない材料の行に名前を入れると、その行の理由が消える。直していない行の理由は残る', () => {
    const before = form({ ingredients: [{ name: '', amount: '1' }, { name: '', amount: '2' }] })
    const prev = shown(before)
    expect(prev.ingredientRows).toEqual({ 0: M.ingredientNameEmpty, 1: M.ingredientNameEmpty })
    const next = relaxErrors(prev, before, form({ ingredients: [{ name: '卵', amount: '1' }, { name: '', amount: '2' }] }))
    expect(next.ingredientRows).toEqual({ 1: M.ingredientNameEmpty })
  })
  it('行の理由：まちがった行を消すと、ずれた位置に古い理由が残らない（理由は、行の印について行く）', () => {
    const before = form({ ingredients: [{ name: '', amount: '1' }, { name: '卵', amount: '2' }, { name: '', amount: '3' }] })
    const prev = shown(before)
    expect(Object.keys(prev.ingredientRows)).toEqual(['0', '2'])
    // 先頭の行（印 0）を消す → 残りは [卵（印 1）, 名前なし（印 2）]。理由は 1 行目（もとの 3 行目）にだけ付く。0 行目（卵）に付いたままにしない
    const next = relaxErrors(prev, before, form({ ingredients: [{ name: '卵', amount: '2' }, { name: '', amount: '3' }] }, { ingredientKeys: [1, 2] }))
    expect(next.ingredientRows).toEqual({ 1: M.ingredientNameEmpty })
  })
  it('行の理由：行を並べ替えても（行の数は同じ）、まちがったままの行の理由は消えず、その行について行く（レビューの必須 2）', () => {
    const before = form({ ingredients: [{ name: '', amount: '1' }, { name: '卵', amount: '2' }] })
    const prev = shown(before)
    expect(prev.ingredientRows).toEqual({ 0: M.ingredientNameEmpty })
    // 0 行目を下へ：[卵（印 1）, 名前なし（印 0）]。理由は、名前なしの行が移った 1 行目に出る（消えない・卵の行に付かない）
    const next = relaxErrors(prev, before, form({ ingredients: [{ name: '卵', amount: '2' }, { name: '', amount: '1' }] }, { ingredientKeys: [1, 0] }))
    expect(next.ingredientRows).toEqual({ 1: M.ingredientNameEmpty })
  })
  it('手順の行の理由：並べ替えても、長すぎる手順の理由はその行について行く', () => {
    const long = 'あ'.repeat(501)
    const before = form({ steps: [long, '焼く', '盛る'] })
    const prev = shown(before)
    const next = relaxErrors(prev, before, form({ steps: ['焼く', long, '盛る'] }, { stepKeys: [1, 0, 2] }))
    expect(next.stepRows).toEqual({ 1: M.stepLong })
  })
  it('行の理由：行を足しても、まちがったままの行の理由は残り、足した行には理由を出さない（足した行がまちがっていても、押すまで出さない）', () => {
    const before = form({ ingredients: [{ name: '', amount: '1' }] })
    const prev = shown(before)
    const next = relaxErrors(prev, before, form({ ingredients: [{ name: '', amount: '1' }, { name: '', amount: '9' }] }, { ingredientKeys: [0, 7] }))
    expect(next.ingredientRows).toEqual({ 0: M.ingredientNameEmpty })
  })
  it('行の理由：サーバーだけが返した行の理由は、その行を直すまで残る（別の行を直しても・並べ替えても消えない）。直したら消える', () => {
    const rows = [{ name: '卵', amount: '1' }, { name: '塩', amount: '2' }]
    const before = form({ ingredients: rows })
    const prev: RecipeErrors = { ingredientRows: { 1: 'サーバーだけの行の理由' }, stepRows: {} }
    expect(relaxErrors(prev, before, form({ ingredients: [{ name: '卵 2', amount: '1' }, rows[1]] })).ingredientRows).toEqual({ 1: 'サーバーだけの行の理由' })
    expect(relaxErrors(prev, before, form({ ingredients: [rows[1], rows[0]] }, { ingredientKeys: [1, 0] })).ingredientRows).toEqual({ 0: 'サーバーだけの行の理由' })
    expect(relaxErrors(prev, before, form({ ingredients: [rows[0], { name: '砂糖', amount: '2' }] })).ingredientRows).toEqual({})
  })
  it('行の理由：同じ中身の 2 行を入れかえても（値の並びは同じ・印だけ動く）、理由は印の行について行く', () => {
    const row = { name: '卵', amount: '1' }
    const before = form({ ingredients: [row, { ...row }] })
    const prev: RecipeErrors = { ingredientRows: { 0: 'サーバーだけの行の理由' }, stepRows: {} }
    expect(relaxErrors(prev, before, form({ ingredients: [{ ...row }, row] }, { ingredientKeys: [1, 0] })).ingredientRows).toEqual({ 1: 'サーバーだけの行の理由' })
  })
  it('行の理由：理由の出ている行を消して、同時に別の行を足しても（行の数は同じ）、足した行に古い理由を付けない', () => {
    const before = form({ ingredients: [{ name: '', amount: '1' }, { name: '卵', amount: '2' }] })
    const prev = shown(before)
    // 印 0 の行が消え、印 9 の新しい行（これも名前なし）が同じ位置に入った：新しい行には、押すまで理由を出さない
    const next = relaxErrors(prev, before, form({ ingredients: [{ name: '', amount: '5' }, { name: '卵', amount: '2' }] }, { ingredientKeys: [9, 1] }))
    expect(next.ingredientRows).toEqual({})
  })
  it('行の理由：サーバーが、行の数より大きい位置に理由を返していても、行を動かしたときに落ちない・ほかの行に付けない', () => {
    const before = form({ ingredients: [{ name: '卵', amount: '1' }, { name: '塩', amount: '2' }] })
    const prev: RecipeErrors = { ingredientRows: { 5: '位置が外の理由' }, stepRows: {} }
    expect(relaxErrors(prev, before, form({ ingredients: [{ name: '塩', amount: '2' }, { name: '卵', amount: '1' }] }, { ingredientKeys: [1, 0] })).ingredientRows).toEqual({})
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

describe('lateError：送っている間に欄を直したあとで、サーバーの理由（400）が届いたとき', () => {
  const check = (v: string) => (v === '' ? { error: '空です' } : {})
  it('送った値のままなら、サーバーの理由をそのまま出す', () => expect(lateError('サーバーの理由', 'あ', 'あ', check)).toBe('サーバーの理由'))
  it('送ったあとに直していて、いまの値が画面の確かめを通るなら、出さない（直す前の値への理由を、直したあとに出さない）', () =>
    expect(lateError('サーバーの理由', 'あ', 'あい', check)).toBe(''))
  it('送ったあとに直していて、いまの値がまだまちがっていれば、いまの理由を出す', () => expect(lateError('サーバーの理由', 'あ', '', check)).toBe('空です'))
  it('確かめを渡さない欄（ログイン・登録）：直していたら出さない・そのままなら出す', () => {
    expect(lateError('サーバーの理由', 'a', 'b')).toBe('')
    expect(lateError('サーバーの理由', 'a', 'a')).toBe('サーバーの理由')
  })
  it('理由がない（undefined・空）なら、空を返す', () => {
    expect(lateError(undefined, 'a', 'a')).toBe('')
    expect(lateError('', 'a', 'a', check)).toBe('')
  })
})

describe('画面：送っている間に直したあとで届いた 400 の理由を、直したあとの欄に出さない', () => {
  const FIELD = (name: string, msg: string) => ({ code: 'validation_error', detail: '入力を確かめてください', fields: { [name]: msg } })
  const SERVER = 'サーバーだけの理由（テスト用の文）'
  const isLoginPost = 'POST /api/auth/login'
  const isRegisterPost = 'POST /api/auth/register'
  for (const edit of [true, false]) {
    it(`コメント：送っている間に打ち直す → 400（body）が届いても、欄の下に出さない。打ち直さなければ出る（対）：${edit ? '直した場合' : '直していない場合'}`, async () => {
      const w = commentsWorld()
      const ctx = await mountAt(urlOfRecipe(w.r1), { api: w.api, user: w.me })
      const gate = w.api.hold(isCommentPost)
      await typeComment(ctx, 'おいしかった')
      click(needSubmit(ctx))
      await settle(8)
      expect(gate.pending, '前提：送っている途中').toBe(1)
      if (edit) await typeComment(ctx, 'おいしかった。また作る')
      gate.respond(400, FIELD('body', SERVER))
      await settle(8)
      expect(errorText(ctx), edit ? '直したあとの欄に、直す前の理由を出さない' : '直していなければ出す').toBe(edit ? '' : squash(SERVER))
      // 理由を出さないだけだと、送れなかったのに何も出ない（黙る）。代わりの一言を帯に出す。直していなければ、その一言は出さない
      expect(bandText(ctx)).toBe(edit ? squash(LATE_DROPPED) : '')
      expect(inputValue(ctx), '打ち直した文は残る').toBe(edit ? 'おいしかった。また作る' : 'おいしかった')
    })
  }
  for (const edit of [true, false]) {
    it(`メモ：送っている間に打ち直す → 400（note）が届いても、欄の下に出さない。打ち直さなければ出る（対）：${edit ? '直した場合' : '直していない場合'}`, async () => {
      const { api, me, r1 } = world()
      const ctx = await mountAt(urlOfRecipe(r1), { api, user: me })
      await ctx.press(CK.FAIL)
      await ctx.type(CK.MEMO_LABEL, '水が多い')
      const gate = api.hold(isCookPost)
      await ctx.press(CK.RECORD)
      await settle(4)
      expect(gate.pending, '前提：送っている途中').toBe(1)
      if (edit) await ctx.type(CK.MEMO_LABEL, '水が多かった')
      gate.respond(400, FIELD('note', SERVER))
      await settle(8)
      expect(ctx.has(SERVER)).toBe(!edit)
    })
  }
  for (const edit of [true, false]) {
    it(`失敗の理由：送っている間に理由のボタンを押し直す → 400（reasons）が届いても、その下に出さない。押し直さなければ出る（対）：${edit ? '直した場合' : '直していない場合'}`, async () => {
      const { api, me, r1 } = world()
      const ctx = await mountAt(urlOfRecipe(r1), { api, user: me })
      await ctx.press(CK.FAIL)
      await ctx.press('水分')
      const gate = api.hold(isCookPost)
      await ctx.press(CK.RECORD)
      await settle(4)
      expect(gate.pending, '前提：送っている途中').toBe(1)
      if (edit) await ctx.press('火加減')
      gate.respond(400, FIELD('reasons', SERVER))
      await settle(8)
      expect(ctx.has(SERVER)).toBe(!edit)
    })
  }
  for (const edit of [true, false]) {
    it(`コツ：送っている間に打ち直す → 400（body）が届いても、欄の下に出さない。打ち直さなければ出る（対）：${edit ? '直した場合' : '直していない場合'}`, async () => {
      const { api, me, r1 } = world()
      const ctx = await mountAt(urlOfRecipe(r1), { api, user: me })
      await ctx.press(CK.GOOD)
      await ctx.type(CK.TIP_LABEL, '弱火で')
      const gate = api.hold(isTipPut)
      await ctx.press(CK.TIP_SEND)
      await settle(4)
      expect(gate.pending, '前提：送っている途中').toBe(1)
      if (edit) await ctx.type(CK.TIP_LABEL, '弱火でじっくり')
      gate.respond(400, FIELD('body', SERVER))
      await settle(8)
      expect(ctx.has(SERVER)).toBe(!edit)
    })
  }
  for (const edit of [true, false]) {
    it(`ログイン：送っている間にメールを打ち直す → 400（email）が届いても、メールの欄の下に出さない。打ち直さなければ出る（対）：${edit ? '直した場合' : '直していない場合'}`, async () => {
      const api = createFakeApi()
      const ctx = await mountAt('/login', { api })
      setValue(ctx.field('メールアドレス'), 'a@example.com')
      setValue(ctx.field('パスワード'), 'password1234')
      const gate = api.hold(isLoginPost)
      await ctx.submit()
      await settle(4)
      expect(gate.pending, '前提：送っている途中').toBe(1)
      if (edit) setValue(ctx.field('メールアドレス'), 'b@example.com')
      gate.respond(400, FIELD('email', SERVER))
      await settle(8)
      expect(ctx.has(SERVER)).toBe(!edit)
      expect(ctx.has(LATE_DROPPED), '理由を出さないときは、代わりの一言を帯に出す（黙らない）').toBe(edit)
      expect(ctx.field('パスワード').value, '送ったままのパスワードは、失敗で空にする').toBe('')
    })
  }
  for (const edit of [true, false]) {
    it(`ログイン：送っている間にパスワードを打ち直す → 失敗が届いても、打ち直したパスワードは消さない。打ち直さなければ空にする（対）：${edit ? '直した場合' : '直していない場合'}`, async () => {
      const api = createFakeApi()
      const ctx = await mountAt('/login', { api })
      setValue(ctx.field('メールアドレス'), 'a@example.com')
      setValue(ctx.field('パスワード'), 'password1234')
      const gate = api.hold(isLoginPost)
      await ctx.submit()
      await settle(4)
      expect(gate.pending, '前提：送っている途中').toBe(1)
      if (edit) setValue(ctx.field('パスワード'), 'password5678')
      gate.respond(401, { code: 'bad_credentials', detail: 'メールアドレスかパスワードがちがいます' })
      await settle(8)
      expect(ctx.field('パスワード').value).toBe(edit ? 'password5678' : '')
      // 理由は送ったパスワードへのもの。打ち直していたら欄の下には出さず、代わりの一言を帯に出す
      expect(ctx.has('メールアドレスかパスワードがちがいます')).toBe(!edit)
      expect(ctx.has(LATE_DROPPED)).toBe(edit)
    })
  }
  for (const edit of [true, false]) {
    it(`登録：送っている間にパスワードを打ち直す → 400 が届いても、打ち直したパスワードは消さない。打ち直さなければ空にする（対）：${edit ? '直した場合' : '直していない場合'}`, async () => {
      const api = createFakeApi()
      const ctx = await mountAt('/register', { api })
      setValue(ctx.field('メールアドレス'), 'a@example.com')
      setValue(ctx.field('ユーザー名'), 'newname_1')
      setValue(ctx.field('表示名'), 'たろう')
      setValue(ctx.field('パスワード'), 'password1234')
      const gate = api.hold(isRegisterPost)
      await ctx.submit()
      await settle(4)
      expect(gate.pending, '前提：送っている途中').toBe(1)
      if (edit) setValue(ctx.field('パスワード'), 'password5678')
      gate.respond(400, FIELD('password', SERVER))
      await settle(8)
      expect(ctx.field('パスワード').value).toBe(edit ? 'password5678' : '')
      expect(ctx.has(SERVER)).toBe(!edit)
      expect(ctx.has(LATE_DROPPED)).toBe(edit)
    })
  }
  for (const edit of [true, false]) {
    it(`登録：送っている間にメールを打ち直す → 409（使われているメール）が届いても、理由も「ログインはこちら」も出さない。打ち直さなければ出る（対）：${edit ? '直した場合' : '直していない場合'}`, async () => {
      const api = createFakeApi()
      const ctx = await mountAt('/register', { api })
      setValue(ctx.field('メールアドレス'), 'a@example.com')
      setValue(ctx.field('ユーザー名'), 'newname_1')
      setValue(ctx.field('表示名'), 'たろう')
      setValue(ctx.field('パスワード'), 'password1234')
      const gate = api.hold(isRegisterPost)
      await ctx.submit()
      await settle(4)
      expect(gate.pending, '前提：送っている途中').toBe(1)
      if (edit) setValue(ctx.field('メールアドレス'), 'b@example.com')
      gate.respond(409, { code: 'conflict', detail: '使われています', fields: { email: SERVER } })
      await settle(8)
      expect(ctx.has(SERVER)).toBe(!edit)
      expect(ctx.has('ログインはこちら')).toBe(!edit)
      expect(ctx.has(LATE_DROPPED), '理由を出さないときは、代わりの一言を帯に出す（黙らない）').toBe(edit)
    })
  }
  it('投稿：送っている間は、入力欄もボタンも押せない（だから、投稿・編集では「送っている間に直す」が起きない）', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: '卵焼き', ingredients: [['卵', '2 個']], steps: ['焼く'] })
    const gate = api.hold((r) => r.method === 'POST' && r.path === '/api/recipes')
    await ctx.press('投稿する')
    await settle(4)
    expect(gate.pending, '前提：送っている途中').toBe(1)
    expect(ctx.field('タイトル').matches(':disabled')).toBe(true)
    expect(ctx.section('材料').rows[0].fields[0].matches(':disabled')).toBe(true)
    gate.releaseAll()
    await settle(8)
  })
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
  it('投稿：名前のない材料の行で押す → その行に理由 → 行を下へ動かしても、理由は消えず、動いた先の行に付く（レビューの必須 2）', async () => {
    const ctx = await openNew()
    await ctx.fill({ title: '卵焼き', ingredients: [['', '1'], ['卵', '2 個']], steps: ['焼く'] })
    await ctx.press('投稿する')
    await settle(4)
    const invalid = () => ctx.section('材料').rows.map((r) => r.fields[0].getAttribute('aria-invalid') === 'true')
    expect(invalid(), '前提：0 行目が赤い').toEqual([true, false])
    click(ctx.section('材料').rows[0].down)
    await settle(4)
    expect(ctx.section('材料').rows.map((r) => r.fields[0].value), '前提：並びが入れかわった').toEqual(['卵', ''])
    expect(invalid(), '理由は、名前のない行について行く').toEqual([false, true])
    expect(ctx.has(M.ingredientNameEmpty)).toBe(true)
    // 行を足しても残る。名前を入れたら消える
    click(ctx.section('材料').add!)
    await settle(4)
    expect(invalid()).toEqual([false, true, false])
    setValue(ctx.section('材料').rows[1].fields[0], '塩')
    await settle(4)
    expect(ctx.has(M.ingredientNameEmpty)).toBe(false)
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
