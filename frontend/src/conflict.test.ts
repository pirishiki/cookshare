// 編集が重なったとき（409）・先に削除されていたとき（404）：F18・F19・F27（画面設計書 5.1 節、編集・削除の場面 3.3 節）
import { describe, it, expect } from 'vitest'
import { mountAt, settle, isDisabled, squash, type Ctx } from './testing/harness'
import { createFakeApi, MSG, type FakeApi, type FakeRequest } from './testing/fakeApi'

const isPut = (r: FakeRequest) => r.method === 'PUT' && /^\/api\/recipes\/\d+$/.test(r.path)
const isPost = (r: FakeRequest) => r.method === 'POST' && r.path === '/api/recipes'
const CONFIRM = '入力が消えます。移りますか？'
const SAVE_MINE = '自分の入力で保存する'
const USE_THEIRS = '先に保存された内容を使う'

/** 開いたあとに別の場所で調理時間が 35 に変えられ、自分は 40 にして保存 → 409 まで進める */
async function conflict(viewport: 'desktop' | 'mobile' = 'desktop') {
  const api = createFakeApi()
  const me = api.seedUser()
  const r = api.seedRecipe({
    author: me,
    title: '肉じゃが',
    description: 'しっかり味がしみる定番です。',
    cookingMinutes: 30,
    servings: 2,
    ingredients: [{ name: 'じゃがいも', amount: '3 個' }, { name: '牛肉', amount: '200g' }],
    steps: ['じゃがいもを切る', '肉を炒める'],
  })
  const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me, viewport })
  api.editBehindTheScenes(r.id, { cookingMinutes: 35 }) // version 2
  await ctx.fill({ title: '肉じゃが（改）', minutes: 40 })
  await ctx.press(ctx.submitButton())
  await settle(4)
  return { api, me, r, ctx }
}
const puts = (api: FakeApi) => api.calls.filter(isPut)
const saveButtons = (ctx: Ctx) => ctx.buttons(new RegExp(`${SAVE_MINE}|送っています…`))

describe('F18: 保存で 409', () => {
  it('F18: パソコン。入力は消えず、自分の入力と先に保存された内容を左右に出し、食いちがう欄が見える。選べるボタンと、それぞれの説明がある', async () => {
    const { api, ctx, r } = await conflict('desktop')
    expect(puts(api)).toHaveLength(1)
    expect(puts(api)[0].body.version).toBe(1)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
    expect(ctx.has('保存する前に、別の場所で変更')).toBe(true)
    expect(ctx.has('自分の入力')).toBe(true)
    expect(ctx.has('先に保存された内容')).toBe(true)
    expect(ctx.has('調理時間：40')).toBe(true)
    expect(ctx.has('調理時間：35')).toBe(true)
    expect(ctx.has('肉じゃが（改）')).toBe(true) // 自分の入力（タイトル）も消えていない
    expect(ctx.find(SAVE_MINE)).not.toBeNull()
    expect(ctx.find(USE_THEIRS)).not.toBeNull()
    expect(ctx.has('先に保存された内容は上書き')).toBe(true)
    expect(ctx.has('自分の入力は破棄されます')).toBe(true)
  })

  it('F18: スマホ。食いちがう欄だけを縦に出し（自分：40 分／先に保存：35 分）、先に保存された内容の全体は折りたたむ', async () => {
    const { ctx } = await conflict('mobile')
    expect(ctx.has('別の場所で変更されました')).toBe(true)
    expect(ctx.has('調理時間')).toBe(true)
    expect(ctx.has('自分：40 分')).toBe(true)
    expect(ctx.has('先に保存：35 分')).toBe(true)
    const fold = ctx.get(/先に保存された内容を全部見る/)
    expect(fold).toBeTruthy()
    if (fold.hasAttribute('aria-expanded')) expect(fold.getAttribute('aria-expanded')).toBe('false')
    await ctx.press(fold)
    if (fold.isConnected && fold.hasAttribute('aria-expanded')) expect(fold.getAttribute('aria-expanded')).toBe('true')
    expect(ctx.find(SAVE_MINE)).not.toBeNull()
    expect(ctx.find(USE_THEIRS)).not.toBeNull()
  })

  it('F18: 「自分の入力で保存する」は、返事の version（2）でもう一度保存する。先に保存された内容は上書きされ、成功したら詳細へ移る', async () => {
    const { api, ctx, r } = await conflict()
    await ctx.press(SAVE_MINE)
    await settle(4)
    const p = puts(api)
    expect(p).toHaveLength(2)
    expect(p[1].body.version).toBe(2)
    expect(p[1].body.title).toBe('肉じゃが（改）')
    expect(p[1].body.cookingMinutes).toBe(40)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
    expect(ctx.has('40 分')).toBe(true)
    expect(api.recipes[0].version).toBe(3)
  })

  it('F18: そこでまた 409（さらに別の場所で変更された）なら、もう一度この画面を出す。次はその新しい version で保存できる', async () => {
    const { api, ctx, r } = await conflict()
    api.editBehindTheScenes(r.id, { cookingMinutes: 36 }) // version 3
    await ctx.press(SAVE_MINE)
    await settle(4)
    expect(puts(api)).toHaveLength(2)
    expect(puts(api)[1].body.version).toBe(2)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
    expect(ctx.has('調理時間：36')).toBe(true)
    expect(ctx.has('調理時間：40')).toBe(true)
    await ctx.press(SAVE_MINE)
    await settle(4)
    expect(puts(api)).toHaveLength(3)
    expect(puts(api)[2].body.version).toBe(3)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
  })

  it('F18: 「先に保存された内容を使う」は API を呼ばず（画面を切りかえるだけ）、先に保存された内容（調理時間 35）になる', async () => {
    const { api, ctx } = await conflict()
    const callsBefore = api.calls.length
    await ctx.press(USE_THEIRS)
    expect(api.calls.length).toBe(callsBefore)
    expect(ctx.field('調理時間').value).toBe('35')
    expect(ctx.field('タイトル').value).toBe('肉じゃが')
  })

  it('F18: 押してもすぐには消えず、「自分の入力を見る」から、破棄したあとも自分の入力（調理時間 40・タイトル）を見られる', async () => {
    const { api, ctx } = await conflict()
    await ctx.press(USE_THEIRS)
    const callsBefore = api.calls.length
    await ctx.press('自分の入力を見る')
    expect(ctx.has('40')).toBe(true)
    expect(ctx.has('肉じゃが（改）')).toBe(true)
    expect(api.calls.length).toBe(callsBefore)
  })

  it('F18: 切りかえたあとに保存すると、返事の version（2）と先に保存された内容で送る（また 409 にならない）', async () => {
    const { api, ctx, r } = await conflict()
    await ctx.press(USE_THEIRS)
    await ctx.press(ctx.submitButton())
    await settle(4)
    const p = puts(api)
    expect(p).toHaveLength(2)
    expect(p[1].body.version).toBe(2)
    expect(p[1].body.cookingMinutes).toBe(35)
    expect(p[1].body.title).toBe('肉じゃが')
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
  })

  it('F12: 「先に保存された内容を使う」のあとも、残してある自分の入力があるので、離れようとすると「入力が消えます。移りますか？」が出る', async () => {
    const { ctx, r } = await conflict()
    await ctx.press(USE_THEIRS)
    await ctx.press('やめる')
    expect(ctx.has(CONFIRM)).toBe(true)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
    await ctx.press('このまま書く')
    expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
    await ctx.press('やめる')
    await ctx.press('移る')
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
  })
})

describe('F27: 409 のあと「自分の入力で保存する」を 2 回押す', () => {
  it('F27: 送っている間は両方のボタンが押せず、送るのは 1 本。返事が来たら成功する', async () => {
    const { api, ctx, r } = await conflict()
    const gate = api.hold(isPut)
    await ctx.press(SAVE_MINE)
    expect(gate.pending).toBe(1)
    const mine = saveButtons(ctx)
    const theirs = ctx.buttons(USE_THEIRS)
    expect(mine.length).toBeGreaterThan(0)
    expect(theirs.length).toBeGreaterThan(0)
    for (const b of [...mine, ...theirs]) expect(isDisabled(b)).toBe(true)
    await ctx.press(mine[0])
    await ctx.press(mine[0])
    await ctx.press(theirs[0])
    expect(puts(api)).toHaveLength(2) // 最初の 409 になった 1 本と、いま送っている 1 本
    gate.release()
    await settle(6)
    expect(puts(api)).toHaveLength(2)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
    expect(api.recipes[0].version).toBe(3)
  })

  it('F27: 送っている途中で「先に保存された内容を使う」を押しても、何も起きない（切りかわらない）', async () => {
    const { api, ctx } = await conflict()
    const gate = api.hold(isPut)
    await ctx.press(SAVE_MINE)
    await ctx.press(USE_THEIRS)
    expect(ctx.field('調理時間').value).not.toBe('35')
    gate.release()
    await settle(6)
    expect(puts(api)).toHaveLength(2)
  })

  it('F27: 送っている途中で通信が切れたら、また押せる状態に戻り、入力は消えない', async () => {
    const { api, ctx } = await conflict()
    const gate = api.hold(isPut)
    await ctx.press(SAVE_MINE)
    gate.fail()
    await settle(4)
    expect(ctx.has('保存できませんでした')).toBe(true)
    expect(isDisabled(saveButtons(ctx)[0])).toBe(false)
    expect(ctx.has('調理時間：40') || ctx.field('調理時間').value === '40').toBe(true)
  })
})

describe('F19: 保存しようとしたら、レシピがすでに削除されていた（404）', () => {
  async function deletedElsewhere() {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({
      author: me,
      title: '肉じゃが',
      cookingMinutes: 30,
      servings: 2,
      ingredients: [{ name: 'じゃがいも', amount: '3 個' }, { name: '牛肉', amount: '200g' }],
      steps: ['じゃがいもを切る', '肉を炒める'],
    })
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    await ctx.fill({ title: '肉じゃが（改）', minutes: 40 })
    api.removeBehindTheScenes(r.id)
    await ctx.press(ctx.submitButton())
    await settle(4)
    return { api, ctx, r }
  }
  const repost = (ctx: Ctx) =>
    ctx
      .mainButtons(/投稿/)
      .filter((b) => !squash(b.textContent ?? '').startsWith('＋'))[0] ?? null

  it('F19: 「このレシピは削除されました」と出る。入力は画面に残り、消えない', async () => {
    const { ctx, r } = await deletedElsewhere()
    expect(ctx.has('このレシピは削除されました')).toBe(true)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
    const v = ctx.read()
    expect(v.title).toBe('肉じゃが（改）')
    expect(v.minutes).toBe('40')
    expect(v.ingredients).toEqual([['じゃがいも', '3 個'], ['牛肉', '200g']])
    expect(v.steps).toEqual([['じゃがいもを切る'], ['肉を炒める']])
  })

  it('F19: 新しいレシピとして投稿し直せる（version は送らず、番号札つきで POST）。成功したら、できたレシピの詳細へ移る', async () => {
    const { api, ctx } = await deletedElsewhere()
    const btn = repost(ctx)
    expect(btn, '投稿し直すボタン（文言は設計書にない）').not.toBeNull()
    await ctx.press(btn!)
    await settle(4)
    const p = api.calls.filter(isPost)
    expect(p).toHaveLength(1)
    expect(p[0].body.version).toBeUndefined()
    expect(p[0].body.title).toBe('肉じゃが（改）')
    expect(p[0].body.cookingMinutes).toBe(40)
    expect(p[0].headers['idempotency-key']).toBeTruthy()
    expect(api.recipes).toHaveLength(1)
    expect(ctx.pathname()).toBe(`/recipes/${api.recipes[0].id}`)
  })

  it('F19: 409 のあと「自分の入力で保存する」を押したら、その間に削除されていた（404）場合も「このレシピは削除されました」。入力は残る', async () => {
    const { api, ctx, r } = await conflict()
    api.removeBehindTheScenes(r.id)
    await ctx.press(SAVE_MINE)
    await settle(4)
    expect(ctx.has('このレシピは削除されました')).toBe(true)
    expect(ctx.has('40') || ctx.read().minutes === '40').toBe(true)
    expect(ctx.has('肉じゃが（改）') || ctx.read().title === '肉じゃが（改）').toBe(true)
  })

  it('F19: 編集画面のまま「削除されました」と出す（「見つかりませんでした」のページに切りかえて入力を失わない）', async () => {
    const { ctx } = await deletedElsewhere()
    expect(ctx.has('このレシピは削除されました')).toBe(true)
    expect(ctx.has(MSG.notFound)).toBe(false)
  })
})
