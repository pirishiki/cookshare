// 結果が分からない失敗のあとの扱い（追加）：U13〜U16（docs/scenarios-uncertain-failure.md 2.1 節、画面設計書 2.4 節の「追加（U13〜U16）」）
// 実装より先に書いた落ちるテスト。設計書の約束（見える文言・ラベル・役割）だけで要素を探す。
// 時刻は uncertain.test.ts と同じく、createCookShare を包んで Deps.now を差しかえる。
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mountAt, settle, setValue, MemoryStorage, type Ctx, type RecipeInput } from './testing/harness'
import { createFakeApi, MSG, type FakeApi, type FakeRecipe, type FakeRequest, type FakeUser } from './testing/fakeApi'

const clock = vi.hoisted(() => ({ t: 0 }))
vi.mock('./createCookShare', async (importOriginal) => {
  const mod = await importOriginal<typeof import('./createCookShare')>()
  return {
    ...mod,
    createCookShare: (deps: any) => mod.createCookShare({ ...deps, now: () => clock.t }),
  }
})

const T0 = Date.parse('2026-11-09T09:00:00Z')
const DAY = 24 * 60 * 60 * 1000
const SIX_DAYS = 6 * DAY

beforeEach(() => {
  clock.t = T0
})

const isPost = (r: FakeRequest) => r.method === 'POST' && r.path === '/api/recipes'
const isPut = (r: FakeRequest) => r.method === 'PUT' && /^\/api\/recipes\/\d+$/.test(r.path)
const posts = (api: FakeApi) => api.calls.filter(isPost)
const puts = (api: FakeApi) => api.calls.filter(isPut)

// 設計書の文言
const RESTORED = '前に書いていた内容を戻しました'
const MISMATCH = '前に書いていた内容は別のアカウントのものなので、戻しませんでした'
const DROPPED = '古い書きかけを 1 件、保存できませんでした'
const KEPT_CONFIRM = '入力は預かってあります。移りますか？'
const LOSE_CONFIRM = '入力が消えます。移りますか？'
const UNREADABLE = '前に書いていた内容を読み取れなかったので、戻せませんでした'
const REPOST = '新しいレシピとして投稿し直す'
const SAVE_MINE = '自分の入力で保存する'
const EXPIRED_NOTICE = '前の投稿が保存されたか分かりません。一覧で確かめてから、もう一度「投稿する」を押してください'

const EDITED = '肉じゃが（直した）'

/** 値にその文字をふくむ置き場のキー（キーの名前は設計書にないので、値で探す） */
function keyHolding(s: MemoryStorage, text: string): string | null {
  for (let i = 0; i < s.length; i++) {
    const k = s.key(i)
    if (k !== null && (s.getItem(k) ?? '').includes(text)) return k
  }
  return null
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

// ------------------------------------------------------------------ 編集の道具
async function openEdit(api: FakeApi = createFakeApi()) {
  const me = api.users[0] ?? api.seedUser()
  const r = api.seedRecipe({
    author: me,
    title: '肉じゃが',
    ingredients: [{ name: 'じゃがいも', amount: '3 個' }],
    steps: ['じゃがいもを切る'],
  })
  const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
  return { api, me, r, ctx }
}
/** タイトルを直して保存し、結果が分からない失敗にする（既定は通信切れ＝サーバーには届いていない） */
async function editAndFail(api: FakeApi, ctx: Ctx, arm: (api: FakeApi) => unknown = (a) => a.networkDown(isPut), title = EDITED) {
  setValue(ctx.field('タイトル'), title)
  await settle(1)
  arm(api)
  await ctx.press('保存する')
  await settle(4)
}

// ------------------------------------------------------------------ U13
describe('U13: 編集の保存が結果の分からない失敗になり、再読み込みした', () => {
  it.each<[string, (api: FakeApi) => unknown]>([
    ['通信切れ', (api) => api.networkDown(isPut)],
    ['500', (api) => api.replyError(isPut, 500, 'internal', MSG.server)],
  ])('U13: %s。編集画面を開き直すと入力が戻り、「前に書いていた内容を戻しました」が出る。保存すると読んだときの version で送り、保存できる', async (_n, arm) => {
    const { api, r, ctx } = await openEdit()
    await editAndFail(api, ctx, arm)
    expect(api.recipes[0].title).toBe('肉じゃが') // サーバーには入っていない
    await ctx.reload(`/recipes/${r.id}/edit`)
    expect(ctx.field('タイトル').value).toBe(EDITED)
    expect(ctx.has(RESTORED)).toBe(true)
    api.clearCalls()
    await ctx.press('保存する')
    await settle(6)
    expect(puts(api)).toHaveLength(1)
    expect(puts(api)[0].body.version).toBe(1)
    expect(api.recipes[0].title).toBe(EDITED)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
  })

  it('U13: 失敗の「その場で」、入力と savedAt が sessionStorage に預けられる', async () => {
    const { api, ctx } = await openEdit()
    await editAndFail(api, ctx)
    expect(ctx.sessionStorage.holds(EDITED)).toBe(true)
    expect(ctx.sessionStorage.holds('savedAt')).toBe(true)
  })

  it('U13: 開き直したあとに別の場所で変更されていたら、読んだときの version で送るので 409 の画面になる（黙って上書きしない）', async () => {
    const { api, r, ctx } = await openEdit()
    await editAndFail(api, ctx)
    api.editBehindTheScenes(r.id, { title: '別の人の肉じゃが' }) // version 2
    await ctx.reload(`/recipes/${r.id}/edit`)
    expect(ctx.field('タイトル').value).toBe(EDITED)
    api.clearCalls()
    await ctx.press('保存する')
    await settle(6)
    expect(puts(api)).toHaveLength(1)
    expect(puts(api)[0].body.version).toBe(1) // 開き直したときの 2 ではなく、最初に読んだ 1
    expect(api.recipes[0].title).toBe('別の人の肉じゃが') // 上書きされていない
    expect(ctx.find(SAVE_MINE)).not.toBeNull()
    expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
  })

  it('U13: 返事だけ消えて保存は済んでいた。開き直して保存すると 409 だが、中身が同じなので成功として扱い、預かりは空になる', async () => {
    const { api, r, ctx } = await openEdit()
    await editAndFail(api, ctx, (a) => a.lostReply(isPut))
    expect(api.recipes[0].title).toBe(EDITED)
    await ctx.reload(`/recipes/${r.id}/edit`)
    expect(ctx.field('タイトル').value).toBe(EDITED)
    await ctx.press('保存する')
    await settle(6)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
    expect(ctx.find(SAVE_MINE)).toBeNull()
    expect(ctx.sessionStorage.holds(EDITED)).toBe(false)
  })

  it('U13: 戻したあとにもう一度結果が分からない失敗になっても、預かりの version は最初に読んだときのまま（新しく読んだ version に進めない）', async () => {
    const { api, r, ctx } = await openEdit()
    await editAndFail(api, ctx)
    api.editBehindTheScenes(r.id, { title: '別の人の肉じゃが' }) // version 2
    await ctx.reload(`/recipes/${r.id}/edit`)
    api.networkDown(isPut)
    await ctx.press('保存する')
    await settle(4)
    await ctx.reload(`/recipes/${r.id}/edit`)
    expect(ctx.field('タイトル').value).toBe(EDITED)
    api.clearCalls()
    await ctx.press('保存する')
    await settle(6)
    expect(puts(api)[0].body.version).toBe(1)
    expect(api.recipes[0].title).toBe('別の人の肉じゃが')
    expect(ctx.find(SAVE_MINE)).not.toBeNull()
  })

  it('U13: 預けたあとに入力を直したら、預かりも直す（開き直すと直したあとの入力が戻る）', async () => {
    const { api, r, ctx } = await openEdit()
    await editAndFail(api, ctx)
    setValue(ctx.field('タイトル'), '肉じゃが（もう一度直した）')
    await settle(2)
    await ctx.reload(`/recipes/${r.id}/edit`)
    expect(ctx.field('タイトル').value).toBe('肉じゃが（もう一度直した）')
  })

  it('U13: 預かりはレシピごとに 1 つ。2 つのレシピで失敗しても、それぞれの編集画面にそれぞれの入力が戻る', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const a = api.seedRecipe({ author: me, title: 'カレー' })
    const b = api.seedRecipe({ author: me, title: 'シチュー' })
    const ctx = await mountAt(`/recipes/${a.id}/edit`, { api, user: me })
    await editAndFail(api, ctx, undefined, 'カレー（直した）')
    await goTo(ctx, `/recipes/${b.id}/edit`)
    expect(ctx.field('タイトル').value).toBe('シチュー') // 別のレシピの預かりは入らない
    await editAndFail(api, ctx, undefined, 'シチュー（直した）')
    await ctx.reload(`/recipes/${a.id}/edit`)
    expect(ctx.field('タイトル').value).toBe('カレー（直した）')
    await ctx.reload(`/recipes/${b.id}/edit`)
    expect(ctx.field('タイトル').value).toBe('シチュー（直した）')
  })

  // 編集の預かりには期限がない（2026-11-13 にユーザーと決定）：保存は読んだときの version で送るので、古ければ 409 の画面になり、
  // 黙って上書きしない。期限切れで黙って戻さないと、入力が黙って消える
  it.each<[string, number]>([
    ['すぐあと', 0],
    ['6 日ちょうど', SIX_DAYS],
    ['6 日と 1 ミリ秒', SIX_DAYS + 1],
    ['30 日', 30 * DAY],
    ['時計が 1 ミリ秒戻った', -1],
    ['時計が 1 日戻った', -DAY],
  ])('U13: %s。いつでも入力を戻し、「前に書いていた内容を戻しました」を出す。保存は読んだときの version で送る', async (_n, delta) => {
    const { api, r, ctx } = await openEdit()
    await editAndFail(api, ctx)
    clock.t = T0 + delta
    await ctx.reload(`/recipes/${r.id}/edit`)
    expect(ctx.field('タイトル').value).toBe(EDITED)
    expect(ctx.has(RESTORED)).toBe(true)
    api.clearCalls()
    await ctx.press('保存する')
    await settle(6)
    expect(puts(api)).toHaveLength(1)
    expect(puts(api)[0].body.version).toBe(1)
    expect(api.recipes[0].title).toBe(EDITED)
  })

  it('U13: 30 日たってから開き直し、その間に別の場所で変更されていたら、読んだときの version で送るので 409 の画面になる（黙って上書きしない）', async () => {
    const { api, r, ctx } = await openEdit()
    await editAndFail(api, ctx)
    api.editBehindTheScenes(r.id, { title: '別の人の肉じゃが' })
    clock.t = T0 + 30 * DAY
    await ctx.reload(`/recipes/${r.id}/edit`)
    expect(ctx.field('タイトル').value).toBe(EDITED)
    await ctx.press('保存する')
    await settle(6)
    expect(api.recipes[0].title).toBe('別の人の肉じゃが')
    expect(ctx.find(SAVE_MINE)).not.toBeNull()
  })

  it('U13: 別の人がログインしたら戻さず捨て、「戻しませんでした」の一言を出す', async () => {
    const { api, r, ctx } = await openEdit()
    await editAndFail(api, ctx)
    const other = api.seedUser({ displayName: 'たろう' })
    ctx.localStorage.clear()
    await ctx.reload(`/recipes/${r.id}/edit`)
    expect(ctx.pathname()).toBe('/login')
    await ctx.logIn(other)
    await settle(4)
    expect(ctx.has(MISMATCH)).toBe(true)
    expect(ctx.sessionStorage.holds(EDITED)).toBe(false)
  })

  it('U13: 400（サーバーが断ったと確か）では預けない。開き直してもサーバーの内容', async () => {
    const { api, r, ctx } = await openEdit()
    await editAndFail(api, ctx, (a) => a.replyError(isPut, 400, 'invalid', MSG.invalid, { title: MSG.titleLong }))
    expect(ctx.sessionStorage.holds(EDITED)).toBe(false)
    await ctx.reload(`/recipes/${r.id}/edit`)
    expect(ctx.field('タイトル').value).toBe('肉じゃが')
    expect(ctx.has(RESTORED)).toBe(false)
  })

  it('U13: 戻したあと保存が成功したら、預かりは空になる。もう一度開いても「戻しました」は出ない', async () => {
    const { api, r, ctx } = await openEdit()
    await editAndFail(api, ctx)
    await ctx.reload(`/recipes/${r.id}/edit`)
    await ctx.press('保存する')
    await settle(6)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
    expect(ctx.sessionStorage.holds(EDITED)).toBe(false)
    await ctx.reload(`/recipes/${r.id}/edit`)
    expect(ctx.has(RESTORED)).toBe(false)
  })

  it('U13: 戻したあとの保存が 404（削除されていた）なら、預かりは空になる（入力は画面に残る）', async () => {
    const { api, r, ctx } = await openEdit()
    await editAndFail(api, ctx)
    await ctx.reload(`/recipes/${r.id}/edit`)
    api.removeBehindTheScenes(r.id)
    await ctx.press('保存する')
    await settle(6)
    expect(ctx.has('このレシピは削除されました')).toBe(true)
    expect(ctx.field('タイトル').value).toBe(EDITED)
    expect(ctx.sessionStorage.holds(EDITED)).toBe(false)
  })

  it('U13: 戻したあとの保存が 403 なら、預かりは空になる', async () => {
    const { api, r, ctx } = await openEdit()
    await editAndFail(api, ctx)
    await ctx.reload(`/recipes/${r.id}/edit`)
    api.replyError(isPut, 403, 'forbidden', MSG.forbidden)
    await ctx.press('保存する')
    await settle(6)
    expect(ctx.has('このレシピは編集できません')).toBe(true)
    expect(ctx.sessionStorage.holds(EDITED)).toBe(false)
  })
})

// ------------------------------------------------------------------ U14
/** 編集で削除されていた（404）→「新しいレシピとして投稿し直す」で、title の入力を引き継いだ投稿画面を開く */
async function openRepost(api: FakeApi, ctx: Ctx, me: FakeUser, title: string): Promise<FakeRecipe> {
  const r = api.seedRecipe({ author: me, title: '消える予定' })
  await goTo(ctx, `/recipes/${r.id}/edit`)
  setValue(ctx.field('タイトル'), title)
  await settle(1)
  api.removeBehindTheScenes(r.id)
  await ctx.press('保存する')
  await settle(4)
  await ctx.press(REPOST)
  await settle(4)
  expect(ctx.pathname()).toBe('/recipes/new')
  expect(ctx.field('タイトル').value).toBe(title)
  return r
}
/** いまの投稿画面で「投稿する」を押し、通信切れにする */
async function postAndCut(api: FakeApi, ctx: Ctx) {
  api.networkDown(isPost)
  await ctx.press('投稿する')
  await settle(4)
}
const titleOf = (i: number) => `料理その${i}`

describe('U14: 投稿の預かりは番号札ごとの一覧（先の預かりを上書きしない）', () => {
  it('U14: 預かりが残ったまま、引き継ぎの投稿画面でも結果が分からない失敗になった。両方が残り、新しいものから戻し、成功した分だけ外れる', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: titleOf(1), ingredients: [['卵', '1 個']], steps: ['焼く'] })
    await postAndCut(api, ctx)
    const key1 = posts(api)[0].headers['idempotency-key']
    clock.t += 1000
    await openRepost(api, ctx, me, titleOf(2))
    await ctx.fill({ ingredients: [['卵', '2 個']], steps: ['煮る'] })
    await postAndCut(api, ctx)
    const key2 = posts(api)[1].headers['idempotency-key']
    expect(key2).not.toBe(key1)
    // 先の預かりを上書きしていない
    expect(ctx.sessionStorage.holds(titleOf(1))).toBe(true)
    expect(ctx.sessionStorage.holds(titleOf(2))).toBe(true)

    // 開くと、いちばん新しい預かり（その 2）を戻す
    await ctx.reload('/recipes/new')
    expect(ctx.field('タイトル').value).toBe(titleOf(2))
    api.clearCalls()
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(api)[0].headers['idempotency-key']).toBe(key2)
    expect(ctx.pathname()).toBe(`/recipes/${api.recipes[api.recipes.length - 1].id}`)
    // 成功した分だけ外れる
    expect(ctx.sessionStorage.holds(titleOf(2))).toBe(false)
    expect(ctx.sessionStorage.holds(titleOf(1))).toBe(true)

    // 次に開くと、残り（その 1）を同じ番号札で戻す
    await goTo(ctx, '/recipes/new')
    expect(ctx.field('タイトル').value).toBe(titleOf(1))
    api.clearCalls()
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(api)[0].headers['idempotency-key']).toBe(key1)
    expect(ctx.sessionStorage.holds(titleOf(1))).toBe(false)
    expect(api.recipes.filter((x) => x.title.startsWith('料理その'))).toHaveLength(2)
  })

  it('U14: 同じ置き場を使う 2 つの投稿画面が、両方とも結果の分からない失敗になっても、先の預かりを上書きしない', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const shared = new MemoryStorage()
    const c1 = await mountAt('/recipes/new', { api, user: me, sessionStorage: shared })
    const c2 = await mountAt('/recipes/new', { api, user: me, sessionStorage: shared })
    // c2 を開き直す（番号札は同じ偽のサーバーの中で通し番号になった：c1=key-1、最初の c2=key-2、開き直した c2=key-3。送られるのは key-1 と key-3）
    await goTo(c2, '/')
    await goTo(c2, '/recipes/new')
    // 2 つの画面を同時に出すと、入力欄の id が同じになる（テストの道具は id で欄を探すので、先に置いた c1 の欄に当たる）。
    // c1 で打って失敗させ、c1 を一覧へ移してから、開いたままの c2 で打つ（c2 は c1 が預ける前に開いた画面）
    await c1.fill({ title: titleOf(1), ingredients: [['卵', '1 個']], steps: ['焼く'] })
    await postAndCut(api, c1)
    expect(await goTo(c1, '/')).toBe(KEPT_CONFIRM)
    clock.t += 1000
    await c2.fill({ title: titleOf(2), ingredients: [['卵', '2 個']], steps: ['煮る'] })
    await postAndCut(api, c2)
    expect(posts(api).map((p) => p.headers['idempotency-key'])).toEqual(['key-1', 'key-3'])
    expect(shared.holds(titleOf(1))).toBe(true)
    expect(shared.holds(titleOf(2))).toBe(true)
    // c1 で開き直すと新しいほう（その 2）が戻る。それを直しても、その 1 の預かりを消さない
    await goTo(c2, '/')
    await goTo(c1, '/recipes/new')
    expect(c1.field('タイトル').value).toBe(titleOf(2))
    setValue(c1.field('説明'), 'c1 で直した')
    await settle(2)
    expect(shared.holds(titleOf(1))).toBe(true)
    expect(shared.holds('c1 で直した')).toBe(true)
  })

  it('U14: 上限は 5 件。6 件目で最も古いものを捨て、「古い書きかけを 1 件、保存できませんでした」を出す（黙って捨てない）', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/', { api, user: me })
    for (let i = 1; i <= 6; i++) {
      clock.t = T0 + i * 1000
      await openRepost(api, ctx, me, titleOf(i))
      await postAndCut(api, ctx)
      if (i < 6) expect(ctx.has(DROPPED), `${i} 件目では出さない`).toBe(false)
    }
    expect(ctx.has(DROPPED)).toBe(true)
    expect(ctx.sessionStorage.holds(titleOf(1))).toBe(false)
    for (let i = 2; i <= 6; i++) expect(ctx.sessionStorage.holds(titleOf(i)), titleOf(i)).toBe(true)
    // 新しいものから戻す
    await goTo(ctx, '/recipes/new')
    expect(ctx.field('タイトル').value).toBe(titleOf(6))
  })

  it('U14: 別の人がログインしたら、一覧の預かりを全部戻さずに捨て、「別のアカウントのもの」を出す', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: titleOf(1), ingredients: [['卵', '1 個']], steps: ['焼く'] })
    await postAndCut(api, ctx)
    await openRepost(api, ctx, me, titleOf(2))
    await postAndCut(api, ctx)
    const other = api.seedUser({ displayName: 'たろう' })
    ctx.localStorage.clear()
    await ctx.reload('/recipes/new')
    await ctx.logIn(other)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.has(MISMATCH)).toBe(true)
    expect(ctx.field('タイトル').value).toBe('')
    expect(ctx.sessionStorage.holds(titleOf(1))).toBe(false)
    expect(ctx.sessionStorage.holds(titleOf(2))).toBe(false)
  })

  it('U14: 期限切れの預かりを戻したとき、古い番号札は置き場に残らない。ほかの預かりは残る', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: titleOf(1), ingredients: [['卵', '1 個']], steps: ['焼く'] })
    await postAndCut(api, ctx)
    clock.t = T0 + DAY
    await openRepost(api, ctx, me, titleOf(2))
    await postAndCut(api, ctx)
    const key2 = posts(api)[1].headers['idempotency-key']
    clock.t = T0 + DAY + SIX_DAYS + 1 // その 2 も期限切れ
    await ctx.reload('/recipes/new')
    expect(ctx.field('タイトル').value).toBe(titleOf(2))
    expect(ctx.has(EXPIRED_NOTICE)).toBe(true)
    expect(ctx.sessionStorage.holds(key2)).toBe(false)
    expect(ctx.sessionStorage.holds(titleOf(1))).toBe(true) // 戻していない古いほうは残る
  })
})

// ------------------------------------------------------------------ U15
describe('U15: 離れる確認の文言の出し分け', () => {
  it('U15: 投稿が結果の分からない失敗のあと「やめる」→「入力は預かってあります。移りますか？」。移ったあと開き直すと入力が戻る（言ったとおり預かっている）', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: '肉じゃが', ingredients: [['じゃがいも', '3 個']], steps: ['切る'] })
    await postAndCut(api, ctx)
    await ctx.press('やめる')
    expect(ctx.has(KEPT_CONFIRM)).toBe(true)
    expect(ctx.has(LOSE_CONFIRM)).toBe(false)
    await ctx.press('移る')
    await settle(4)
    expect(ctx.pathname()).toBe('/')
    await goTo(ctx, '/recipes/new')
    expect(ctx.field('タイトル').value).toBe('肉じゃが')
  })

  it('U15: 投稿で、まだ送っていない入力は今のまま「入力が消えます。移りますか？」', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: '肉じゃが' })
    await ctx.press('やめる')
    expect(ctx.has(LOSE_CONFIRM)).toBe(true)
    expect(ctx.has(KEPT_CONFIRM)).toBe(false)
  })

  it('U15: 投稿で 400（確かな失敗）のあとは「入力が消えます。移りますか？」', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: '肉じゃが', ingredients: [['じゃがいも', '3 個']], steps: ['切る'] })
    api.replyError(isPost, 400, 'invalid', MSG.invalid, { title: MSG.titleLong })
    await ctx.press('投稿する')
    await settle(4)
    await ctx.press('やめる')
    expect(ctx.has(LOSE_CONFIRM)).toBe(true)
    expect(ctx.has(KEPT_CONFIRM)).toBe(false)
  })

  it('U15: 再読み込みで預かりから戻した投稿画面を離れるときも「入力は預かってあります」', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: '肉じゃが', ingredients: [['じゃがいも', '3 個']], steps: ['切る'] })
    await postAndCut(api, ctx)
    await ctx.reload('/recipes/new')
    expect(await goTo(ctx, '/')).toBe(KEPT_CONFIRM)
  })

  it('U15: 編集が結果の分からない失敗のあと「やめる」→「入力は預かってあります。移りますか？」。開き直すと入力が戻る', async () => {
    const { api, r, ctx } = await openEdit()
    await editAndFail(api, ctx)
    await ctx.press('やめる')
    expect(ctx.has(KEPT_CONFIRM)).toBe(true)
    expect(ctx.has(LOSE_CONFIRM)).toBe(false)
    await ctx.press('移る')
    await settle(4)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
    await goTo(ctx, `/recipes/${r.id}/edit`)
    expect(ctx.field('タイトル').value).toBe(EDITED)
  })

  it('U15: 編集で、まだ送っていない直し・400 のあとは「入力が消えます。移りますか？」', async () => {
    const { api, ctx } = await openEdit()
    setValue(ctx.field('タイトル'), EDITED)
    await settle(1)
    await ctx.press('やめる')
    expect(ctx.has(LOSE_CONFIRM)).toBe(true)
    await ctx.press('このまま書く')
    api.replyError(isPut, 400, 'invalid', MSG.invalid, { title: MSG.titleLong })
    await ctx.press('保存する')
    await settle(4)
    await ctx.press('やめる')
    expect(ctx.has(LOSE_CONFIRM)).toBe(true)
    expect(ctx.has(KEPT_CONFIRM)).toBe(false)
  })
})

// ------------------------------------------------------------------ U16
describe('U16: 引き継ぎの入力を優先し、預かりは残す。あとで戻すときに一言', () => {
  async function stashThenRepost() {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: titleOf(1), ingredients: [['卵', '1 個']], steps: ['焼く'] })
    await postAndCut(api, ctx)
    const key1 = posts(api)[0].headers['idempotency-key']
    await openRepost(api, ctx, me, '引き継いだ料理')
    return { api, me, ctx, key1 }
  }

  it('U16: 「投稿し直す」で開いた投稿画面は、引き継ぎの入力を見せる。預かりは消さずに残す', async () => {
    const { ctx } = await stashThenRepost()
    expect(ctx.field('タイトル').value).toBe('引き継いだ料理')
    expect(ctx.has(RESTORED)).toBe(false)
    expect(ctx.sessionStorage.holds(titleOf(1))).toBe(true)
  })

  it('U16: 引き継ぎのまま離れると、引き継いだ入力はまだ預かっていないので「入力が消えます」。そのあと開くと、預かりを戻し「前に書いていた内容を戻しました」を出す。同じ番号札で送る', async () => {
    const { api, ctx, key1 } = await stashThenRepost()
    expect(await goTo(ctx, '/')).toBe(LOSE_CONFIRM)
    await goTo(ctx, '/recipes/new')
    expect(ctx.field('タイトル').value).toBe(titleOf(1))
    expect(ctx.has(RESTORED)).toBe(true)
    api.clearCalls()
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(api)[0].headers['idempotency-key']).toBe(key1)
  })

  it('U16: 引き継ぎで投稿して成功しても、残っていた預かりは消えない（次に開くと戻り、一言が出る）', async () => {
    const { ctx } = await stashThenRepost()
    await ctx.press('投稿する')
    await settle(6)
    expect(ctx.pathname()).toMatch(/^\/recipes\/\d+$/)
    expect(ctx.sessionStorage.holds(titleOf(1))).toBe(true)
    await goTo(ctx, '/recipes/new')
    expect(ctx.field('タイトル').value).toBe(titleOf(1))
    expect(ctx.has(RESTORED)).toBe(true)
  })

  it('U16: 預かりが残っている投稿画面を、そのまま開いた（再読み込み）ときも、戻して「前に書いていた内容を戻しました」を出す', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: titleOf(1), ingredients: [['卵', '1 個']], steps: ['焼く'] })
    await postAndCut(api, ctx)
    await ctx.reload('/recipes/new')
    expect(ctx.field('タイトル').value).toBe(titleOf(1))
    expect(ctx.has(RESTORED)).toBe(true)
  })
})

// ------------------------------------------------------------------ 同じ形の漏れ
describe('U13〜U16 と同じ形：送信中の移動・壊れた中身', () => {
  it('編集を送っている間に別の画面へ移り、結果が分からなかったときも預ける（開き直すと戻る）', async () => {
    const { api, r, ctx } = await openEdit()
    setValue(ctx.field('タイトル'), EDITED)
    await settle(1)
    const gate = api.hold(isPut)
    await ctx.press('保存する')
    await goTo(ctx, '/')
    gate.fail()
    await settle(6)
    await goTo(ctx, `/recipes/${r.id}/edit`)
    expect(ctx.field('タイトル').value).toBe(EDITED)
    expect(ctx.has(RESTORED)).toBe(true)
  })

  it('投稿を送っている間に別の画面へ移り、結果が分からなかったときも一覧に預ける。先の預かりも残る', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: titleOf(1), ingredients: [['卵', '1 個']], steps: ['焼く'] })
    await postAndCut(api, ctx)
    await openRepost(api, ctx, me, titleOf(2))
    const gate = api.hold(isPost)
    await ctx.press('投稿する')
    await goTo(ctx, '/')
    gate.fail()
    await settle(6)
    expect(ctx.sessionStorage.holds(titleOf(1))).toBe(true)
    expect(ctx.sessionStorage.holds(titleOf(2))).toBe(true)
  })

  it('編集の預かりの中身が壊れていたら、黙って捨てず「読み取れなかったので、戻せませんでした」を出す。画面はサーバーの内容で開く', async () => {
    const { api, r, ctx } = await openEdit()
    await editAndFail(api, ctx)
    const k = keyHolding(ctx.sessionStorage, EDITED)
    expect(k).not.toBeNull()
    ctx.sessionStorage.setItem(k!, '{壊れた')
    await ctx.reload(`/recipes/${r.id}/edit`)
    expect(ctx.has(UNREADABLE)).toBe(true)
    expect(ctx.field('タイトル').value).toBe('肉じゃが')
  })

  it('投稿の預かりの一覧が壊れていたら、黙って捨てず「読み取れなかったので、戻せませんでした」を出す。画面は空で開く', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: titleOf(1), ingredients: [['卵', '1 個']], steps: ['焼く'] })
    await postAndCut(api, ctx)
    const k = keyHolding(ctx.sessionStorage, titleOf(1))
    expect(k).not.toBeNull()
    ctx.sessionStorage.setItem(k!, '{壊れた')
    await ctx.reload('/recipes/new')
    expect(ctx.has(UNREADABLE)).toBe(true)
    expect(ctx.field('タイトル').value).toBe('')
  })

  it('編集を開いたらレシピが削除されていた（404）。結果が分からなかった直しかけがあれば、入力を残して「このレシピは削除されました」を出す（黙って消さない）', async () => {
    const { api, r, ctx } = await openEdit()
    await editAndFail(api, ctx)
    api.removeBehindTheScenes(r.id)
    await ctx.reload(`/recipes/${r.id}/edit`)
    expect(ctx.has('このレシピは削除されました')).toBe(true)
    expect(ctx.field('タイトル').value).toBe(EDITED)
    expect(ctx.find(REPOST)).not.toBeNull()
  })

  it('編集の預かりは時間では掃除しない。7 日たってほかのレシピの編集画面を開いても残り、もとのレシピを開くと戻る', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const a = api.seedRecipe({ author: me, title: 'カレー' })
    const b = api.seedRecipe({ author: me, title: 'シチュー' })
    const ctx = await mountAt(`/recipes/${a.id}/edit`, { api, user: me })
    await editAndFail(api, ctx, undefined, 'カレー（直した）')
    clock.t = T0 + 7 * DAY
    await ctx.reload(`/recipes/${b.id}/edit`)
    expect(ctx.sessionStorage.holds('カレー（直した）')).toBe(true)
    await ctx.reload(`/recipes/${a.id}/edit`)
    expect(ctx.field('タイトル').value).toBe('カレー（直した）')
    expect(ctx.has(RESTORED)).toBe(true)
  })

  it('戻した編集で 409 になり「先に保存された内容を使う」を選んだら、自分の入力は破棄なので預かりも空にする。離れる確認は「入力が消えます」', async () => {
    const { api, r, ctx } = await openEdit()
    await editAndFail(api, ctx)
    api.editBehindTheScenes(r.id, { title: '別の人の肉じゃが' })
    await ctx.reload(`/recipes/${r.id}/edit`)
    await ctx.press('保存する')
    await settle(6)
    await ctx.press('先に保存された内容を使う')
    expect(ctx.sessionStorage.holds(EDITED)).toBe(false)
    await ctx.press('やめる')
    expect(ctx.has(LOSE_CONFIRM)).toBe(true)
    expect(ctx.has(KEPT_CONFIRM)).toBe(false)
  })

  it('ログイン画面へ移るときの預かりの中身が壊れていたら、黙って捨てず「読み取れなかったので、戻せませんでした」を出す', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: titleOf(1), ingredients: [['卵', '1 個']], steps: ['焼く'] })
    api.revokeAllSessions()
    await ctx.press('投稿する')
    await settle(6)
    expect(ctx.pathname()).toBe('/login')
    const k = keyHolding(ctx.sessionStorage, titleOf(1))
    expect(k).not.toBeNull()
    ctx.sessionStorage.setItem(k!, '{壊れた')
    await ctx.logIn(me)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.has(UNREADABLE)).toBe(true)
  })

  it('sessionStorage に書けなくなったあとに直した入力は、この画面のメモリの預かりから戻す（置き場に残った古い中身を戻さない）', async () => {
    class FullStorage extends MemoryStorage {
      full = false
      setItem(k: string, v: string) {
        if (this.full) throw new DOMException('quota', 'QuotaExceededError')
        super.setItem(k, v)
      }
    }
    const ss = new FullStorage()
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me, sessionStorage: ss })
    await ctx.fill({ title: titleOf(1), ingredients: [['卵', '1 個']], steps: ['焼く'] })
    await postAndCut(api, ctx)
    ss.full = true
    setValue(ctx.field('タイトル'), '書けなくなってから直した')
    await settle(2)
    await goTo(ctx, '/')
    await goTo(ctx, '/recipes/new')
    expect(ctx.field('タイトル').value).toBe('書けなくなってから直した')
  })

  it('投稿の預かりの一覧に、読めない 1 件がまじっていても、読める預かりは戻す。読めない分は一言を出す', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: titleOf(1), ingredients: [['卵', '1 個']], steps: ['焼く'] })
    await postAndCut(api, ctx)
    clock.t += 1000
    await openRepost(api, ctx, me, titleOf(2))
    await postAndCut(api, ctx)
    const k = keyHolding(ctx.sessionStorage, titleOf(2))!
    const raw = ctx.sessionStorage.getItem(k)!
    // その 1 の中身だけ形を崩す（その 1 のタイトルの欄を数に変える）
    ctx.sessionStorage.setItem(k, raw.replace(JSON.stringify(titleOf(1)), '12345'))
    expect(ctx.sessionStorage.holds(titleOf(1))).toBe(false)
    await ctx.reload('/recipes/new')
    expect(ctx.field('タイトル').value).toBe(titleOf(2))
    expect(ctx.has(UNREADABLE)).toBe(true)
  })
})
