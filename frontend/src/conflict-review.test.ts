// PR④ のレビューで見つかった、まれでも困る場面のテスト（review-findings/cookshare.md の PR④ の節）。
// H1 投稿し直すを押したあと開くまでに打った字が消える／H2 比べ方の穴（材料の分け方・説明の「なし」）で食いちがいが出ない／
// M1 409 の画面のまま削除の合図が来る／M2 409・切りかえ・削除のあと印が行き場をなくす／M3 409 の画面からの保存で入力にまちがいがあると何も出ない／
// L1 投稿し直す待ちの間に「やめる」で預かりが残る／L2 説明の改行／L3 送っている間に来た削除の合図／参考 同じ人の預かりが読めないとき黙って捨てる
import { describe, it, expect } from 'vitest'
import { mountAt, settle, squash } from './testing/harness'
import { createFakeApi, type FakeApi, type FakeRequest } from './testing/fakeApi'
import { DRAFT_KEY } from './draft'
import { readFileSync } from 'node:fs'

const isPut = (r: FakeRequest) => r.method === 'PUT' && /^\/api\/recipes\/\d+$/.test(r.path)
const isDelete = (r: FakeRequest) => r.method === 'DELETE'
const isMe = (r: FakeRequest) => r.path === '/api/auth/me'
const SAVE_MINE = '自分の入力で保存する'
const USE_THEIRS = '先に保存された内容を使う'
const REPOST = '新しいレシピとして投稿し直す'
const active = () => document.activeElement as HTMLElement | null
const focusAndClick = (el: HTMLElement) => {
  el.focus()
  el.click()
}

function seed(api: FakeApi, over: Record<string, unknown> = {}) {
  const me = api.seedUser()
  const r = api.seedRecipe({
    author: me,
    title: '肉じゃが',
    description: '定番です。',
    cookingMinutes: 30,
    servings: 2,
    ingredients: [{ name: 'じゃがいも', amount: '3 個' }, { name: '塩', amount: '少々' }],
    steps: ['切る', '炒める'],
    ...over,
  })
  return { me, r }
}
/** 開いたあとに別の場所で調理時間が 35 に変えられ、自分は 40 にして保存 → 409 まで進める（印を置いてから押す） */
async function conflictAt(viewport: 'desktop' | 'mobile' = 'desktop') {
  const api = createFakeApi()
  const { me, r } = seed(api)
  const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me, viewport })
  api.editBehindTheScenes(r.id, { cookingMinutes: 35 })
  await ctx.fill({ title: '肉じゃが（改）', minutes: 40 })
  focusAndClick(ctx.get('保存する'))
  await settle(4)
  return { api, me, r, ctx }
}
const panelOf = (ctx: { container: Element }) => ctx.container.querySelector('[aria-label="編集が重なりました"]')

describe('H2: 食いちがいの比べ方の穴で、相手の保存を見せないまま上書きさせない', () => {
  it('材料の「名前と量の分け方」だけがちがう（塩｜少々 と 塩 少々｜空）でも、食いちがう欄として出る', async () => {
    const api = createFakeApi()
    const { me, r } = seed(api)
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me, viewport: 'mobile' })
    api.editBehindTheScenes(r.id, { ingredients: [{ name: 'じゃがいも', amount: '3 個' }, { name: '塩 少々', amount: '' }] })
    await ctx.press('保存する') // 自分は何も変えていない（材料は 塩｜少々）
    await settle(4)
    expect(ctx.has('別の場所で変更されました')).toBe(true)
    expect(squash(ctx.text())).toMatch(/材料自分：/)
  })

  it('説明が、ほんとうに「なし」という字のときと、空のときも、食いちがう欄として出る', async () => {
    const api = createFakeApi()
    const { me, r } = seed(api)
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me, viewport: 'mobile' })
    api.editBehindTheScenes(r.id, { description: 'なし' })
    await ctx.fill({ description: '' }) // 自分の説明は空
    await ctx.press('保存する')
    await settle(4)
    expect(squash(ctx.text())).toMatch(/説明自分：/)
  })
})

describe('H1・L1: 「新しいレシピとして投稿し直す」を押して、投稿画面が開くまでの間', () => {
  async function repostPending() {
    const api = createFakeApi()
    const { me, r } = seed(api)
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    await ctx.fill({ title: '直している途中' })
    api.removeBehindTheScenes(r.id)
    await ctx.press('保存する')
    await settle(4)
    expect(ctx.has('このレシピは削除されました')).toBe(true)
    const gate = api.hold(isMe) // 投稿画面へ移る前の「ログイン中か」の確かめを待たせる
    await ctx.press(REPOST)
    return { api, ctx, r, gate }
  }

  it('H1: 開くまでの間は入力欄が押せず、打った字が預かりから漏れて黙って消えることがない。開いた投稿画面の入力は、画面で見ていた入力のまま', async () => {
    const { ctx, gate } = await repostPending()
    expect(gate.pending).toBeGreaterThan(0)
    expect(ctx.pathname()).toMatch(/\/edit$/)
    expect(ctx.field('タイトル').matches(':disabled')).toBe(true) // 入力欄は fieldset ごと押せない
    gate.releaseAll()
    await settle(6)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.field('タイトル').value).toBe('直している途中')
  })

  it('L1: 待っている間に「やめる」を押しても移らず（入力を捨てる確認なしの離脱をしない）、預かりが残らない。開いたあとは投稿画面になる', async () => {
    const { ctx, gate } = await repostPending()
    await ctx.press('やめる')
    expect(ctx.pathname()).toMatch(/\/edit$/)
    gate.releaseAll()
    await settle(6)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.field('タイトル').value).toBe('直している途中')
  })
})

describe('M1: 409 の画面を出している間に、削除の合図が来る', () => {
  it('409 の画面は消えて「削除されました」になる。「先に保存された内容を使う」で削除済みの内容に切りかわったり、その内容を投稿し直しに引き継いだりしない', async () => {
    const api = createFakeApi()
    const { me, r } = seed(api)
    const ctx0 = await mountAt(`/recipes/${r.id}`, { api, user: me })
    const gate = api.hold(isDelete)
    await ctx0.press('削除する')
    await ctx0.press('削除する')
    await ctx0.router.push(`/recipes/${r.id}/edit`)
    await settle(4)
    api.editBehindTheScenes(r.id, { cookingMinutes: 35 })
    await ctx0.fill({ title: '肉じゃが（改）', minutes: 40 })
    await ctx0.press('保存する')
    await settle(4)
    expect(ctx0.find(USE_THEIRS)).not.toBeNull() // 409 の画面
    gate.release() // 別のタブの削除が成功して、合図が届く
    await settle(6)
    expect(ctx0.has('このレシピは削除されました')).toBe(true)
    expect(ctx0.find(USE_THEIRS)).toBeNull()
    expect(ctx0.find(SAVE_MINE)).toBeNull()
    expect(ctx0.find(REPOST)).not.toBeNull()
    expect(ctx0.field('タイトル').value).toBe('肉じゃが（改）') // 自分の入力のまま
  })
})

describe('L3: 保存を送っている間に、削除の合図が来る', () => {
  it('返事が通信切れでも、「削除されました」の状態になる（「保存できませんでした」だけで、もう 1 回むだに押させない）', async () => {
    const api = createFakeApi()
    const { me, r } = seed(api)
    const ctx = await mountAt(`/recipes/${r.id}`, { api, user: me })
    const del = api.hold(isDelete)
    await ctx.press('削除する')
    await ctx.press('削除する')
    await ctx.router.push(`/recipes/${r.id}/edit`)
    await settle(4)
    await ctx.fill({ title: '肉じゃが（改）' })
    const put = api.hold(isPut)
    await ctx.press('保存する')
    expect(put.pending).toBe(1)
    del.release()
    await settle(6) // 送っている間に削除の合図が届く
    put.fail()
    await settle(6)
    expect(ctx.has('このレシピは削除されました')).toBe(true)
    expect(ctx.find(REPOST)).not.toBeNull()
    expect(ctx.field('タイトル').value).toBe('肉じゃが（改）')
  })
})

describe('M2: 押したボタンが消えたあと、印（フォーカス）が行き場をなくさない', () => {
  it('「保存する」で 409 になったら、印は食いちがいの画面の中へ移る', async () => {
    const { ctx } = await conflictAt()
    expect(panelOf(ctx)).not.toBeNull()
    expect(panelOf(ctx)!.contains(active()) || (active()?.contains(panelOf(ctx)) ?? false)).toBe(true)
    expect(active()).not.toBe(document.body)
  })

  it('「先に保存された内容を使う」を押したら、印は「自分の入力を見る」へ移る', async () => {
    const { ctx } = await conflictAt()
    focusAndClick(ctx.get(USE_THEIRS))
    await settle(4)
    expect(active()).toBe(ctx.get('自分の入力を見る'))
  })

  it('409 の画面から保存して、すでに削除されていた（404）なら、印は「新しいレシピとして投稿し直す」へ移る', async () => {
    const { api, r, ctx } = await conflictAt()
    api.removeBehindTheScenes(r.id)
    focusAndClick(ctx.get(SAVE_MINE))
    await settle(4)
    expect(ctx.has('このレシピは削除されました')).toBe(true)
    expect(active()).toBe(ctx.get(REPOST))
  })
})

describe('M3: 409 の画面の「自分の入力で保存する」で、入力にまちがいがあるとき', () => {
  it('何も起きないように見えず、ボタンのそばにも一言出る。サーバーには送らない', async () => {
    const { api, ctx } = await conflictAt()
    const before = api.calls.filter(isPut).length
    await ctx.fill({ title: '' })
    await ctx.press(SAVE_MINE)
    await settle(4)
    expect(api.calls.filter(isPut).length).toBe(before)
    expect(ctx.has('入力にまちがいがあります')).toBe(true)
    // 一言は食いちがいの画面の上（ボタンの近く）に出る。フォームの下の欄だけではない
    const note = Array.from(ctx.container.querySelectorAll('.banner')).find((b) => b.textContent?.includes('入力にまちがいがあります'))
    expect(note).toBeTruthy()
    expect(!!(note!.compareDocumentPosition(panelOf(ctx)!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true) // 食いちがいの画面より上
  })
})

describe('L2: 食いちがいの画面でも、説明の改行は改行のまま見せる（9 節 ⑧）', () => {
  it('食いちがいの画面と「自分の入力を見る」の表示に、改行を保つ指定（white-space: pre-wrap）がある', () => {
    const css = readFileSync(`${__dirname}/style.css`, 'utf8') // CSS を文字として読む
    expect(css).toMatch(/\.conflict dd[^{]*\{[^}]*white-space:\s*pre-wrap/s)
    expect(css).toMatch(/\.conflict-lines li[^{]*\{[^}]*white-space:\s*pre-wrap/s)
  })
})

describe('参考: 預かった直しかけが読めないとき（同じ人のもの）', () => {
  it('黙って捨てずに、「前に書いていた内容を読み取れなかったので、戻せませんでした」を出す', async () => {
    const api = createFakeApi()
    const { me, r } = seed(api)
    const ctx = await mountAt('/', { api, user: me })
    ctx.sessionStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({ userId: me.id, kind: 'edit', recipeId: r.id, form: { title: 'こわれている' } }), // version なし・形もちがう
    )
    await ctx.router.push(`/recipes/${r.id}/edit`)
    await settle(4)
    expect(ctx.has('前に書いていた内容を読み取れなかったので、戻せませんでした')).toBe(true)
    expect(ctx.field('タイトル').value).toBe('肉じゃが')
  })
})

// ---- 差分の再レビュー（Sonnet）で見つかったもの
describe('再レビュー 1: 投稿し直すの待ち中に札が切れた', () => {
  it('確認の枠は出ず、ログイン画面へ移る。預かりは捨てず、ログインし直すと投稿画面に入力が戻る', async () => {
    const api = createFakeApi()
    const { me, r } = seed(api)
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    await ctx.fill({ title: '直している途中' })
    api.removeBehindTheScenes(r.id)
    await ctx.press('保存する')
    await settle(4)
    const gate = api.hold(isMe)
    await ctx.press(REPOST)
    api.revokeAllSessions() // 待っている間に、札が使えなくなった
    gate.releaseAll()
    await settle(8)
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.has('入力が消えます。移りますか？')).toBe(false)
    expect(ctx.sessionStorage.holds('直している途中')).toBe(true)
    await ctx.logIn(me)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.field('タイトル').value).toBe('直している途中')
  })
})

describe('再レビュー 2・3: 投稿し直すが例外で終わる／待っている間の見え方', () => {
  async function deletedScreen() {
    const api = createFakeApi()
    const { me, r } = seed(api)
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    await ctx.fill({ title: '直している途中' })
    api.removeBehindTheScenes(r.id)
    await ctx.press('保存する')
    await settle(4)
    return { api, ctx, r }
  }
  it('移動が例外で終わっても、入力欄が押せないまま戻らないことはない（預かりも捨てる）', async () => {
    const { ctx } = await deletedScreen()
    ctx.router.beforeEach((to: { path: string }) => {
      if (to.path === '/recipes/new') throw new Error('こわれた')
      return true
    })
    await ctx.press(REPOST)
    await settle(6)
    expect(ctx.field('タイトル').matches(':disabled')).toBe(false)
    expect(ctx.field('タイトル').value).toBe('直している途中')
    expect(ctx.sessionStorage.length).toBe(0)
    expect(ctx.find(REPOST)).not.toBeNull() // また押せる
  })
  it('待っている間は、ボタンに「投稿画面を開いています…」が出る（押しても何も起きないように見えない）', async () => {
    const { api, ctx } = await deletedScreen()
    const gate = api.hold(isMe)
    await ctx.press(REPOST)
    expect(ctx.has('投稿画面を開いています…')).toBe(true)
    gate.releaseAll()
    await settle(6)
    expect(ctx.pathname()).toBe('/recipes/new')
  })
})

describe('再レビュー 4: 投稿画面でも、同じ人の預かりが読めないときは黙って捨てない', () => {
  it('「前に書いていた内容を読み取れなかったので、戻せませんでした」を出す', async () => {
    const api = createFakeApi()
    const { me } = seed(api)
    const ctx = await mountAt('/', { api, user: me })
    ctx.sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ userId: me.id, kind: 'new', form: { title: 'こわれている' } }))
    await ctx.router.push('/recipes/new')
    await settle(4)
    expect(ctx.has('前に書いていた内容を読み取れなかったので、戻せませんでした')).toBe(true)
    expect(ctx.sessionStorage.length).toBe(0)
  })
})

describe('再レビュー 5: 材料の「名前と量の分け方」だけのちがいは、左右で見た目もちがう', () => {
  it('塩 少々（量なし）と 塩（少々）が、同じ字に見えない', async () => {
    const api = createFakeApi()
    const { me, r } = seed(api)
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me, viewport: 'mobile' })
    api.editBehindTheScenes(r.id, { ingredients: [{ name: 'じゃがいも', amount: '3 個' }, { name: '塩 少々', amount: '' }] })
    await ctx.press('保存する')
    await settle(4)
    const t = squash(ctx.text())
    expect(t).toContain(squash('塩（少々）'))
    expect(t).toContain(squash('塩 少々'))
  })
})
