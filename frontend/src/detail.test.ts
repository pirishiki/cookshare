// 詳細画面の場面：F17・F22（詳細）・F28・F29（詳細の読み込み失敗）・F33（古い返事。編集画面の分は form.test.ts）（画面設計書 2.2・4 節）
import { describe, it, expect } from 'vitest'
import { mountAt, settle, isDisabled, localDate, squash, nearEachOther, type Ctx } from './testing/harness'
import { createFakeApi, MSG, type FakeRequest } from './testing/fakeApi'

const isDelete = (r: FakeRequest) => r.method === 'DELETE' && /^\/api\/recipes\/\d+$/.test(r.path)
const FRAME = 'このレシピを削除しますか？'

function setup() {
  const api = createFakeApi()
  const me = api.seedUser()
  const mine = api.seedRecipe({
    author: me,
    title: '肉じゃが',
    description: 'しっかり味がしみる定番です。',
    cookingMinutes: 30,
    servings: 2,
    ingredients: [
      { name: 'じゃがいも', amount: '3 個' },
      { name: '牛肉', amount: '200g' },
    ],
    steps: ['じゃがいもを切る', '肉を炒める', '煮る'],
    createdAt: '2026-11-09T23:30:00Z',
    updatedAt: '2026-11-12T20:10:00Z',
  })
  return { api, me, mine }
}
const frameButton = (ctx: Ctx, name: string) => {
  const frame = ctx.box(FRAME)!
  return Array.from(frame.querySelectorAll('button')).find((b) => squash(b.textContent ?? '') === squash(name)) as HTMLElement
}
/** 確認の枠を出して（出ていなければ）、枠の中の「削除する」を押す */
async function confirmDelete(ctx: Ctx) {
  if (!ctx.has(FRAME)) await ctx.press('削除する')
  await ctx.press(frameButton(ctx, '削除する'))
}

describe('詳細の表示', () => {
  it('F6: 材料・手順（番号つき）・作者・調理時間・人数分・説明・日付（端末のタイムゾーン）が出る', async () => {
    const { api, mine } = setup()
    const ctx = await mountAt(`/recipes/${mine.id}`, { api })
    for (const t of ['肉じゃが', 'みどり', '30 分', '2 人分', 'しっかり味がしみる定番です。', 'じゃがいも', '3 個', '牛肉', '200g']) {
      expect(ctx.has(t), t).toBe(true)
    }
    // 手順は 1 から番号を振る（ol でも、文字の番号でもよい）
    const ol = ctx.container.querySelector('ol')
    if (ol) {
      const items = Array.from(ol.children).map((li) => squash(li.textContent ?? ''))
      expect(items).toHaveLength(3)
      expect(items[0]).toContain('じゃがいもを切る')
      expect(items[1]).toContain('肉を炒める')
      expect(items[2]).toContain('煮る')
    } else {
      expect(squash(ctx.text())).toMatch(/1[.．、)）]?じゃがいもを切る.*2[.．、)）]?肉を炒める.*3[.．、)）]?煮る/)
    }
    // 日付の見出し「投稿日」「更新日」（10 節）。端末のタイムゾーン（テストは日本時間に固定）で、UTC の夜が翌日に見える
    // 2026-11-09 23:30Z は日本時間で 11-10、2026-11-12 20:10Z は 11-13。UTC のまま切り出すと 1 日ずれて落ちる
    expect(localDate('2026-11-09T23:30:00Z')).toBe('2026-11-10') // テストの時刻設定（TZ=Asia/Tokyo）が効いている
    expect(squash(ctx.text())).toMatch(/投稿日[:：]?2026-11-10/)
    expect(squash(ctx.text())).toMatch(/更新日[:：]?2026-11-13/)
    expect(ctx.has('2026-11-09')).toBe(false)
    expect(ctx.has('2026-11-12')).toBe(false)
    expect(ctx.hrefOf(ctx.get(/一覧へ/))).toBe('/')
  })

  it('F6: 編集されていない（更新日が投稿日と同じ）レシピには「投稿日」だけで、「更新日」は出さない', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '卵焼き', createdAt: '2026-11-09T23:30:00Z', updatedAt: '2026-11-09T23:30:00Z' })
    const ctx = await mountAt(`/recipes/${r.id}`, { api })
    expect(squash(ctx.text())).toMatch(/投稿日[:：]?2026-11-10/)
    expect(ctx.has('更新日')).toBe(false)
  })

  it('F6: description・cookingMinutes・servings がないときは、その行を出さない', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '卵かけごはん', description: '', cookingMinutes: null, servings: null })
    const ctx = await mountAt(`/recipes/${r.id}`, { api })
    expect(ctx.has('卵かけごはん')).toBe(true)
    expect(ctx.text()).not.toMatch(/\d\s*分/)
    expect(ctx.text()).not.toMatch(/\d\s*人分/)
  })

  it('F6: 「← 一覧へ」を押すと一覧に戻る', async () => {
    const { api, mine } = setup()
    const ctx = await mountAt(`/recipes/${mine.id}`, { api })
    await ctx.press(/一覧へ/)
    expect(ctx.pathname()).toBe('/')
  })

  it.each([
    ['存在しない番号', '/recipes/999'],
    ['番号でない', '/recipes/abc'],
  ])('F29: %s。「このレシピは見つかりませんでした」と一覧へのリンク', async (_n, url) => {
    const { api } = setup()
    const ctx = await mountAt(url, { api })
    expect(ctx.has('このレシピは見つかりませんでした')).toBe(true)
    // 一覧へのリンク「← 一覧へ」が、メッセージの近くにある（ヘッダーのロゴなど、離れたところのリンクでは通らない）
    const message = ctx.containing('このレシピは見つかりませんでした')[0]
    const links = ctx.buttons(/一覧へ/).filter((l) => ctx.hrefOf(l) === '/')
    expect(links.length).toBeGreaterThan(0)
    expect(links.some((l) => nearEachOther(message, l))).toBe(true)
  })

  it.each([
    ['500', (api: ReturnType<typeof createFakeApi>) => api.replyError('GET /api/recipes/:id', 500, 'server_error', MSG.server)],
    ['通信切れ', (api: ReturnType<typeof createFakeApi>) => api.networkDown('GET /api/recipes/:id')],
  ])('F29: 詳細の読み込みが %s。「読み込めませんでした」と「もう一度読み込む」。押すと読み直せる', async (_n, fail) => {
    const { api, mine } = setup()
    fail(api)
    const ctx = await mountAt(`/recipes/${mine.id}`, { api })
    expect(ctx.has('読み込めませんでした')).toBe(true)
    expect(ctx.has('このレシピは見つかりませんでした')).toBe(false)
    await ctx.press('もう一度読み込む')
    expect(ctx.has('じゃがいもを切る')).toBe(true)
    expect(ctx.has('読み込めませんでした')).toBe(false)
  })
})

describe('F33: 番号を変えて続けて開いたときの古い返事（詳細）', () => {
  const isGetOf = (id: number) => (r: FakeRequest) => r.method === 'GET' && r.path === `/api/recipes/${id}`
  function twoRecipes() {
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
    const b = api.seedRecipe({
      author: me,
      title: '肉じゃが',
      description: 'しっかり味がしみる定番です。',
      cookingMinutes: 30,
      servings: 2,
      ingredients: [{ name: 'じゃがいも', amount: '3 個' }],
      steps: ['じゃがいもを切る'],
    })
    return { api, me, a, b }
  }
  const noTraceOfA = (ctx: Ctx) => {
    for (const t of ['前のレシピ', 'カレー', '前のレシピの説明', '50 分', '4 人分']) expect(ctx.has(t), t).toBe(false)
  }

  it('F33: 前の番号（a）の返事が、いまの番号（b）の返事のあとから届いても、画面は b のまま。a の内容は入らない', async () => {
    const { api, a, b } = twoRecipes()
    const ctx = await mountAt('/', { api })
    const gate = api.hold(isGetOf(a.id))
    void ctx.router.push(`/recipes/${a.id}`)
    await settle()
    expect(gate.pending).toBe(1)
    void ctx.router.push(`/recipes/${b.id}`)
    await settle(6)
    expect(ctx.pathname()).toBe(`/recipes/${b.id}`)
    expect(ctx.has('じゃがいもを切る')).toBe(true)
    gate.release() // a の返事があとから届く
    await settle(8)
    expect(ctx.pathname()).toBe(`/recipes/${b.id}`)
    expect(ctx.has('肉じゃが')).toBe(true)
    expect(ctx.has('しっかり味がしみる定番です。')).toBe(true)
    expect(ctx.has('じゃがいもを切る')).toBe(true)
    expect(ctx.has('30 分')).toBe(true)
    noTraceOfA(ctx)
  })

  it('F33: b を開いたまま a へ移ろうとして、すぐ b へ戻ったあとに a の返事が届いても、b のまま。a の返事は、いま開いていない番号なので捨てる', async () => {
    const { api, a, b } = twoRecipes()
    const ctx = await mountAt(`/recipes/${b.id}`, { api })
    // b を開いている間に、a へ移ろうとして、a の返事を止める。すぐ b へ戻る
    const gate = api.hold(isGetOf(a.id))
    void ctx.router.push(`/recipes/${a.id}`)
    await settle()
    void ctx.router.push(`/recipes/${b.id}`)
    await settle(6)
    gate.release()
    await settle(8)
    expect(ctx.pathname()).toBe(`/recipes/${b.id}`)
    expect(ctx.has('肉じゃが')).toBe(true)
    noTraceOfA(ctx)
  })
})

describe('F22: 編集・削除は本人にだけ出す（詳細）', () => {
  it('F22: 自分のレシピには「編集する」「削除する」が出て、「編集する」は編集画面へ移る', async () => {
    const { api, me, mine } = setup()
    const ctx = await mountAt(`/recipes/${mine.id}`, { api, user: me })
    expect(ctx.find('削除する')).not.toBeNull()
    await ctx.press('編集する')
    expect(ctx.pathname()).toBe(`/recipes/${mine.id}/edit`)
  })

  it('F22: 他人のレシピには、ログイン中でも「編集する」「削除する」は出ない', async () => {
    const { api, me } = setup()
    const other = api.seedUser({ displayName: 'たろう' })
    const theirs = api.seedRecipe({ author: other, title: '鶏のさっぱり煮' })
    const ctx = await mountAt(`/recipes/${theirs.id}`, { api, user: me })
    expect(ctx.has('鶏のさっぱり煮')).toBe(true)
    expect(ctx.has('たろう')).toBe(true)
    expect(ctx.find('編集する')).toBeNull()
    expect(ctx.find('削除する')).toBeNull()
  })

  it('F22: ログインしていない人にも出ない', async () => {
    const { api, mine } = setup()
    const ctx = await mountAt(`/recipes/${mine.id}`, { api })
    expect(ctx.find('編集する')).toBeNull()
    expect(ctx.find('削除する')).toBeNull()
  })
})

describe('F17: 自分のレシピを削除する', () => {
  it('F17: 「削除する」で画面の中に確認の枠（「このレシピを削除しますか？」「削除すると元に戻せません。」）。「やめる」で閉じ、何も送らない', async () => {
    const { api, me, mine } = setup()
    const ctx = await mountAt(`/recipes/${mine.id}`, { api, user: me })
    expect(ctx.has(FRAME)).toBe(false)
    await ctx.press('削除する')
    expect(ctx.has(FRAME)).toBe(true)
    expect(ctx.has('削除すると元に戻せません。')).toBe(true)
    expect(frameButton(ctx, '削除する')).toBeTruthy()
    await ctx.press(frameButton(ctx, 'やめる'))
    expect(ctx.has(FRAME)).toBe(false)
    expect(api.calls.filter(isDelete)).toHaveLength(0)
    expect(ctx.pathname()).toBe(`/recipes/${mine.id}`)
  })

  it('F17: 枠の「削除する」を押すと、返事まで両方のボタンが押せない（2 回押しても DELETE は 1 本）。成功したら一覧に戻り、緑の帯「削除しました」が 1 つ', async () => {
    const { api, me, mine } = setup()
    const ctx = await mountAt(`/recipes/${mine.id}`, { api, user: me })
    await ctx.press('削除する')
    const gate = api.hold(isDelete)
    const del = frameButton(ctx, '削除する')
    const cancel = frameButton(ctx, 'やめる')
    await ctx.press(del)
    expect(gate.pending).toBe(1)
    // 送っている間は、枠の「削除する」が「削除しています…」に変わる（10 節）
    expect(ctx.has('削除しています…')).toBe(true)
    expect(isDisabled(ctx.get('削除しています…'))).toBe(true)
    expect(frameButton(ctx, '削除する')).toBeFalsy()
    const frameButtons = () => Array.from(ctx.box(FRAME)?.querySelectorAll('button') ?? [])
    expect(frameButtons().length).toBeGreaterThanOrEqual(2)
    for (const b of frameButtons()) expect(isDisabled(b)).toBe(true)
    await ctx.press(del)
    await ctx.press(cancel)
    expect(api.calls.filter(isDelete)).toHaveLength(1)
    expect(api.calls.filter(isDelete)[0].headers['authorization']).toBe(`Bearer ${api.issued.access[0]}`)
    expect(ctx.pathname()).toBe(`/recipes/${mine.id}`) // やめるを押せても、詳細にとどまる

    gate.release()
    await settle(6)
    expect(ctx.pathname()).toBe('/')
    expect(ctx.containing('削除しました')).toHaveLength(1)
    expect(api.recipes).toHaveLength(0)
    expect(api.calls.filter(isDelete)).toHaveLength(1)
  })

  it('F17: 403 なら「このレシピは削除できません」を出し、詳細に残る', async () => {
    const { api, me, mine } = setup()
    api.replyError(isDelete, 403, 'forbidden', MSG.forbidden)
    const ctx = await mountAt(`/recipes/${mine.id}`, { api, user: me })
    await confirmDelete(ctx)
    expect(ctx.has('このレシピは削除できません')).toBe(true)
    expect(ctx.pathname()).toBe(`/recipes/${mine.id}`)
    expect(api.recipes).toHaveLength(1)
  })

  it('F17: 401 で取り直しもだめなら、ログイン画面へ移り「もう一度ログインしてください」。レシピは消えない', async () => {
    const { api, me, mine } = setup()
    const ctx = await mountAt(`/recipes/${mine.id}`, { api, user: me })
    api.revokeAllSessions()
    await confirmDelete(ctx)
    await settle(4)
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.has('もう一度ログインしてください')).toBe(true)
    expect(api.recipes).toHaveLength(1)
  })

  it('F17: 札が切れているだけなら（取り直しできる）、利用者には何も見えずに削除できる', async () => {
    const { api, me, mine } = setup()
    const ctx = await mountAt(`/recipes/${mine.id}`, { api, user: me })
    api.expireAccessTokens()
    await confirmDelete(ctx)
    await settle(6)
    expect(api.callsTo('POST /api/auth/refresh')).toHaveLength(1)
    expect(api.recipes).toHaveLength(0)
    expect(ctx.pathname()).toBe('/')
    expect(ctx.has('もう一度ログインしてください')).toBe(false)
  })
})

describe('F28: 先に削除されていた／サーバーの失敗', () => {
  it('F28: 別のタブで先に削除されていた（404）。「すでに削除されています」を出して一覧へ戻る（削除成功と同じ扱い）', async () => {
    const { api, me, mine } = setup()
    const ctx = await mountAt(`/recipes/${mine.id}`, { api, user: me })
    api.removeBehindTheScenes(mine.id)
    await confirmDelete(ctx)
    await settle(4)
    expect(ctx.has('すでに削除されています')).toBe(true)
    expect(ctx.pathname()).toBe('/')
  })

  it.each([
    ['500', (api: ReturnType<typeof createFakeApi>) => api.replyError(isDelete, 500, 'server_error', MSG.server)],
    ['通信切れ', (api: ReturnType<typeof createFakeApi>) => api.networkDown(isDelete)],
  ])('F28: %s。理由が出て、詳細に残り、もう一度「削除する」を押して削除できる', async (_n, fail) => {
    const { api, me, mine } = setup()
    fail(api)
    const ctx = await mountAt(`/recipes/${mine.id}`, { api, user: me })
    await ctx.press('削除する')
    await ctx.press(frameButton(ctx, '削除する'))
    await settle(4)
    expect(ctx.pathname()).toBe(`/recipes/${mine.id}`)
    expect(api.recipes).toHaveLength(1)
    expect(ctx.has('通信が途中で切れました。削除できたか分かりません。もう一度「削除する」を押してください')).toBe(true) // 赤の帯の文言（4 節の表・2026-11-13）
    expect(ctx.has('削除しています…')).toBe(false) // 送り終わって、押せる状態に戻った
    // 押せる状態に戻っている
    await confirmDelete(ctx)
    await settle(6)
    expect(api.calls.filter(isDelete)).toHaveLength(2)
    expect(api.recipes).toHaveLength(0)
    expect(ctx.pathname()).toBe('/')
    expect(ctx.containing('削除しました')).toHaveLength(1)
  })
})
