// 一覧の場面：F6（日付は「投稿 <日付>」「更新 <日付>」）・F20・F21・F24・F25（と、一覧の読み込み失敗＝F29、画面設計書 3 節）
import { describe, it, expect, vi } from 'vitest'
import { mountAt, settle, isDisabled, leafTexts, localDate, type Ctx } from './testing/harness'
import { createFakeApi, json, MSG, type FakeApi, type FakeRequest } from './testing/fakeApi'

const titles = (ctx: Ctx) => leafTexts(ctx, /^レシピ\d\d/)
const isListGet = (r: FakeRequest) => r.method === 'GET' && r.path === '/api/recipes'
const isHeadGet = (r: FakeRequest) => isListGet(r) && r.query.before === undefined
const isContinuation = (r: FakeRequest) => isListGet(r) && r.query.before !== undefined

function setup(n: number) {
  const api = createFakeApi()
  const me = api.seedUser()
  const rs = api.seedMany(n, me)
  return { api, me, rs }
}
const numbered = (from: number, to: number) => {
  const out: string[] = []
  for (let i = from; i >= to; i--) out.push(`レシピ${String(i).padStart(2, '0')}`)
  return out
}

describe('一覧の表示', () => {
  it('F6: 1 件の表示は「作者の表示名／材料の数」。新しい順のときは投稿日、更新順のときは更新日（端末のタイムゾーンの日付）を出す', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    api.seedRecipe({
      author: me,
      title: '肉じゃが',
      ingredients: [
        { name: 'じゃがいも', amount: '3 個' },
        { name: '牛肉', amount: '200g' },
        { name: '玉ねぎ', amount: '1 個' },
      ],
      createdAt: '2026-11-09T23:30:00Z',
      updatedAt: '2026-11-12T20:10:00Z',
    })
    const created = localDate('2026-11-09T23:30:00Z')
    const updated = localDate('2026-11-12T20:10:00Z')
    // テストは日本時間（TZ=Asia/Tokyo）で動く：UTC の夜 23:30 は翌日 11-10。UTC のまま切り出すと 11-09 になって落ちる
    expect(created).toBe('2026-11-10')
    expect(updated).toBe('2026-11-13')
    const ctx = await mountAt('/', { api })
    expect(ctx.has('みどり／材料 3 点')).toBe(true)
    // 3 節・10 節：日付の前に「投稿」または「更新」を付ける。新しい順は「投稿 <日付>」、更新順は「更新 <日付>」
    expect(ctx.has(`投稿 ${created}`)).toBe(true)
    expect(ctx.has(`更新 ${created}`)).toBe(false)
    expect(ctx.has(updated)).toBe(false)

    await ctx.press('更新順')
    expect(ctx.has(`更新 ${updated}`)).toBe(true)
    expect(ctx.has(`投稿 ${updated}`)).toBe(false)
    expect(ctx.has(created)).toBe(false)

    // 新しい順に戻すと、また「投稿」と投稿日
    await ctx.press('新しい順')
    expect(ctx.has(`投稿 ${created}`)).toBe(true)
    expect(ctx.has(updated)).toBe(false)

    // 更新順の URL を直接開いたときも「更新」と更新日
    const direct = await mountAt('/?sort=updated', { api })
    expect(direct.has(`更新 ${updated}`)).toBe(true)
    expect(direct.has(created)).toBe(false)
  })

  it('F6: 一覧のカードを押すと詳細へ移る', async () => {
    const { api, rs } = setup(3)
    const ctx = await mountAt('/', { api })
    const card = ctx.exact('レシピ02')[0]
    ;(card.closest('a') ?? card).click()
    await settle()
    expect(ctx.pathname()).toBe(`/recipes/${rs[1].id}`)
  })

  it('F6: 0 件のときは「まだレシピがありません。最初の 1 件を投稿してみましょう」と、ボタン「最初のレシピを投稿する」。ログイン中なら投稿画面へ移る', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/', { api, user: me })
    expect(ctx.has('まだレシピがありません。最初の 1 件を投稿してみましょう')).toBe(true)
    await ctx.press('最初のレシピを投稿する')
    expect(ctx.pathname()).toBe('/recipes/new')
  })

  it('F6: 0 件でログインしていないときは、「最初のレシピを投稿する」を押すとログイン画面へ移り（戻り先は投稿画面）、ログインしたら投稿画面に着く', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/', { api })
    await ctx.press('最初のレシピを投稿する')
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.query().redirect).toBe('/recipes/new')
    await ctx.logIn(me)
    expect(ctx.pathname()).toBe('/recipes/new')
  })

  it('F6: 1 回に 20 件。続きがあれば「さらに読み込む」が出て、押すと `before` つきで続きを読み、続きがなくなったらボタンが消える', async () => {
    const { api, rs } = setup(25)
    const ctx = await mountAt('/', { api })
    expect(titles(ctx)).toEqual(numbered(25, 6))
    await ctx.press('さらに読み込む')
    const cont = api.calls.filter(isContinuation)
    expect(cont).toHaveLength(1)
    expect(cont[0].query.before).toBe(api.cursorFor('created', rs[5])) // 1 ページ目の最後（id 6）
    expect(titles(ctx)).toEqual(numbered(25, 1))
    expect(ctx.find('さらに読み込む')).toBeNull()
  })

  it('F6: ちょうど 20 件なら（nextBefore が null）「さらに読み込む」は出ない', async () => {
    const { api } = setup(20)
    const ctx = await mountAt('/', { api })
    expect(titles(ctx)).toHaveLength(20)
    expect(ctx.find('さらに読み込む')).toBeNull()
  })

  it('F20: 更新順で読み進めている間でも、定期的には見に行かない（読み込みは「さらに読み込む」を押したときだけ）', async () => {
    const { api } = setup(25)
    // 時計を偽物にしてから画面を開く（画面が setInterval などで定期的に見に行く作りなら、ここで捕まえられる）
    vi.useFakeTimers()
    try {
      const ctx = await mountAt('/?sort=updated', { api })
      expect(api.calls.filter(isListGet)).toHaveLength(1)
      api.editBehindTheScenes(2) // 見に行けば「更新があります」になる変化も起こしておく
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000) // 10 分進める
      await settle(4)
      expect(api.calls.filter(isListGet)).toHaveLength(1) // 先頭の取り直しの GET は増えていない
      expect(ctx.has('更新があります')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('F29: 一覧の読み込みに失敗', () => {
  it.each([
    ['500', (api: FakeApi) => api.replyError(isListGet, 500, 'server_error', MSG.server)],
    ['通信切れ', (api: FakeApi) => api.networkDown(isListGet)],
  ])('F29: 最初の読み込みが %s。「読み込めませんでした」と「もう一度読み込む」。押すと読み直せる', async (_n, setupFail) => {
    const { api } = setup(3)
    setupFail(api)
    const ctx = await mountAt('/', { api })
    expect(ctx.has('読み込めませんでした')).toBe(true)
    await ctx.press('もう一度読み込む')
    expect(titles(ctx)).toEqual(numbered(3, 1))
    expect(ctx.has('読み込めませんでした')).toBe(false)
  })

  it('F29: 「さらに読み込む」が失敗しても、出ている分は消えず、赤の帯と「もう一度読み込む」が出る。やり直せる', async () => {
    const { api } = setup(25)
    const ctx = await mountAt('/', { api })
    api.replyError(isContinuation, 500, 'server_error', MSG.server)
    await ctx.press('さらに読み込む')
    expect(ctx.has('読み込めませんでした')).toBe(true)
    expect(titles(ctx)).toEqual(numbered(25, 6))
    await ctx.press('もう一度読み込む')
    expect(titles(ctx)).toEqual(numbered(25, 1))
  })
})

describe('F25: ?sort= の読み方', () => {
  it.each([
    ['空', '?sort='],
    ['大文字', '?sort=UPDATED'],
    ['知らない値', '?sort=foo'],
    ['created の大文字', '?sort=Created'],
  ])('F25: %s のときは新しい順として読む。API に不正な sort を送らず、400 を出さず、URL は ?sort= を外した形になる', async (_n, q) => {
    const { api } = setup(3)
    const ctx = await mountAt('/' + q, { api })
    const gets = api.calls.filter(isListGet)
    expect(gets.length).toBeGreaterThan(0)
    for (const g of gets) expect(['created', undefined]).toContain(g.query.sort)
    expect(titles(ctx)).toEqual(numbered(3, 1))
    expect(ctx.has('読み込めませんでした')).toBe(false)
    expect(ctx.path()).not.toContain('sort=')
  })

  it('F25: ?sort=updated はそのまま更新順で読む', async () => {
    const { api } = setup(3)
    const ctx = await mountAt('/?sort=updated', { api })
    expect(api.calls.filter(isListGet)[0].query.sort).toBe('updated')
    expect(ctx.path()).toContain('sort=updated')
  })

  it('F25: 並びのチップを選ぶと URL の ?sort= が変わり、読み直す', async () => {
    const { api } = setup(3)
    const ctx = await mountAt('/', { api })
    await ctx.press('更新順')
    expect(ctx.query().sort).toBe('updated')
    expect(api.calls.filter(isListGet).pop()!.query.sort).toBe('updated')
    await ctx.press('新しい順')
    expect(ctx.query().sort === undefined || ctx.query().sort === 'created').toBe(true)
    expect(['created', undefined]).toContain(api.calls.filter(isListGet).pop()!.query.sort)
  })

  it('F25: 選んでいる並びのチップは aria-pressed="true"（もう一方は true ではない）。選びなおすと切りかわる', async () => {
    const { api } = setup(3)
    const ctx = await mountAt('/', { api })
    expect(ctx.get('新しい順').getAttribute('aria-pressed')).toBe('true')
    expect(ctx.get('更新順').getAttribute('aria-pressed')).not.toBe('true')
    await ctx.press('更新順')
    expect(ctx.get('更新順').getAttribute('aria-pressed')).toBe('true')
    expect(ctx.get('新しい順').getAttribute('aria-pressed')).not.toBe('true')
    // URL を直接 ?sort=updated で開いたときも、更新順が選ばれている
    const direct = await mountAt('/?sort=updated', { api })
    expect(direct.get('更新順').getAttribute('aria-pressed')).toBe('true')
    expect(direct.get('新しい順').getAttribute('aria-pressed')).not.toBe('true')
  })

  it('F25: 選んでいるチップは、画面の中に動かす（scrollIntoView が、そのチップに対して呼ばれる）。スマホ幅でも', async () => {
    const proto = Element.prototype as any
    const saved = Object.getOwnPropertyDescriptor(proto, 'scrollIntoView')
    const spy = vi.fn()
    proto.scrollIntoView = spy // jsdom には scrollIntoView がないので、呼ばれたかを記録するものに差しかえる
    try {
      const { api } = setup(3)
      const ctx = await mountAt('/?sort=updated', { api, viewport: 'mobile' })
      const chip = ctx.get('更新順')
      const touched = (el: Element) => spy.mock.contexts.some((c) => c === el || (c as Element)?.contains?.(el) || el.contains(c as Element))
      expect(touched(chip), '開いたとき、選ばれている「更新順」が画面の中へ動く').toBe(true)
      spy.mockClear()
      await ctx.press('新しい順')
      await settle(2)
      expect(touched(ctx.get('新しい順')), '選びなおした「新しい順」が画面の中へ動く').toBe(true)
    } finally {
      if (saved) Object.defineProperty(proto, 'scrollIntoView', saved)
      else delete proto.scrollIntoView
    }
  })
})

describe('F24: 古い返事が新しい返事を上書きしない', () => {
  it.each([
    ['更新順の返事が先に届く', true],
    ['新しい順の返事が先に届く（更新順の返事が一番あとに届く）', false],
  ])('F24: チップを「更新順 → 新しい順」と続けて切りかえたとき、%s。最後に選んだ並び（新しい順）の返事だけが出る', async (_n, updatedFirst) => {
    const { api } = setup(25)
    api.editBehindTheScenes(3) // 更新順では レシピ03 が先頭になる
    const ctx = await mountAt('/', { api })
    expect(titles(ctx)[0]).toBe('レシピ25')

    const gU = api.hold((r) => isHeadGet(r) && r.query.sort === 'updated')
    const gC = api.hold((r) => isHeadGet(r) && r.query.sort !== 'updated')
    await ctx.press('更新順')
    await ctx.press('新しい順')
    expect(gU.pending).toBe(1)
    expect(gC.pending).toBe(1)
    if (updatedFirst) {
      gU.release()
      await settle()
      gC.release()
    } else {
      gC.release()
      await settle()
      gU.release()
    }
    await settle(6)
    expect(titles(ctx)).toEqual(numbered(25, 6))
    expect(ctx.path()).not.toContain('sort=updated')
  })

  it('F24: 「さらに読み込む」の返事が、並びを切りかえたあとに届いても捨てる。別の並びの nextBefore は使わず、送っている間はボタンが押せない', async () => {
    const { api, rs } = setup(25)
    api.editBehindTheScenes(3)
    const ctx = await mountAt('/', { api })
    const gate = api.hold((r) => isContinuation(r) && r.query.sort !== 'updated')
    const more = ctx.get('さらに読み込む')
    await ctx.press(more)
    expect(gate.pending).toBe(1)
    // 送っている間は押せない（2 回押しても、続きの要求は 1 本）
    const sending = more.isConnected ? more : ctx.get(/送っています/)
    expect(isDisabled(sending)).toBe(true)
    await ctx.press(sending)
    expect(api.calls.filter(isContinuation)).toHaveLength(1)

    await ctx.press('更新順')
    expect(titles(ctx)[0]).toBe('レシピ03')
    gate.release() // 新しい順の続きが、更新順に切りかえたあとで届く
    await settle(6)
    expect(titles(ctx)).not.toContain('レシピ05') // 新しい順の続き（id 5〜1）は混ざらない
    expect(titles(ctx)).toHaveLength(20)

    // 更新順の続きは、更新順の形の nextBefore（<秒>-<id>）で読む
    await ctx.press('さらに読み込む')
    const last = api.calls.filter(isContinuation).pop()!
    expect(last.query.sort).toBe('updated')
    expect(last.query.before).toBe(api.cursorFor('updated', rs[6])) // 更新順 1 ページ目の最後は id 7
    expect(last.query.before).toMatch(/^\d+-\d+$/)
  })
})

describe('F21: 続きで同じレシピがもう一度返る', () => {
  it('F21: すでに出ているレシピがまた返ったら 1 つにまとめる。残すのは updatedAt が新しいほう', async () => {
    const { api, rs } = setup(25)
    const ctx = await mountAt('/', { api })
    const dup = (r: (typeof rs)[number], title: string, updatedAt: string) => ({
      id: r.id,
      title,
      authorDisplayName: 'みどり',
      ingredientCount: 1,
      createdAt: r.createdAt,
      updatedAt,
    })
    api.intercept(
      isContinuation,
      async (_req, next) => {
        const data: any = await (await next()).json()
        data.items.unshift(
          dup(rs[24], 'レシピ25（新しい版）', '2030-01-01T00:00:00Z'), // 出ているものより新しい
          dup(rs[23], 'レシピ24（古い版）', '2000-01-01T00:00:00Z'), // 出ているものより古い
        )
        return json(200, data)
      },
      { times: 1 },
    )
    await ctx.press('さらに読み込む')
    const t = titles(ctx)
    expect(t.filter((x) => x.startsWith('レシピ25'))).toEqual(['レシピ25（新しい版）'])
    expect(t.filter((x) => x.startsWith('レシピ24'))).toEqual(['レシピ24'])
    expect(t).toHaveLength(25) // 25 件が 1 回ずつ
  })
})

describe('F20: 更新順で読み進めている間に、先頭のレシピが編集された', () => {
  it('F20: 「さらに読み込む」を押したとき先頭を取り直し、変わっていれば「更新があります。先頭から読み直す」が出る。押すと先頭から読み直す', async () => {
    const { api, rs } = setup(25)
    const ctx = await mountAt('/?sort=updated', { api })
    const expectedBefore = api.cursorFor('updated', rs[5]) // 1 ページ目の最後は id 6
    expect(titles(ctx)[0]).toBe('レシピ25')
    expect(ctx.has('更新があります')).toBe(false)

    api.editBehindTheScenes(2) // まだ読んでいない続きの 1 件が編集され、先頭に動く
    await ctx.press('さらに読み込む')
    const cont = api.calls.filter(isContinuation).pop()!
    expect(cont.query.before).toBe(expectedBefore)
    expect(ctx.has('更新があります。先頭から読み直す')).toBe(true)

    await ctx.press(/先頭から読み直す/)
    expect(titles(ctx)[0]).toBe('レシピ02')
    expect(titles(ctx)).toHaveLength(20)
    expect(api.calls.filter(isHeadGet).pop()!.query.sort).toBe('updated')
    expect(ctx.has('更新があります')).toBe(false)
  })

  it('F20: 変わっていなければ、帯は出ない', async () => {
    const { api } = setup(25)
    const ctx = await mountAt('/?sort=updated', { api })
    await ctx.press('さらに読み込む')
    expect(ctx.has('更新があります')).toBe(false)
    expect(titles(ctx)).toHaveLength(25)
  })

  it('F20: 新しい順のとき（並びが変わらない）は、編集されても帯は出ない', async () => {
    const { api } = setup(25)
    const ctx = await mountAt('/', { api })
    api.editBehindTheScenes(25)
    await ctx.press('さらに読み込む')
    expect(ctx.has('更新があります')).toBe(false)
  })

  it('F20: 先頭の取り直しに失敗したら、赤の帯「更新を確かめられませんでした」を出し、続きの読み込みは止めない', async () => {
    const { api } = setup(25)
    const ctx = await mountAt('/?sort=updated', { api })
    api.replyError(isHeadGet, 500, 'server_error', MSG.server)
    await ctx.press('さらに読み込む')
    expect(ctx.has('更新を確かめられませんでした')).toBe(true)
    expect(titles(ctx)).toHaveLength(25)
    expect(ctx.find('さらに読み込む')).toBeNull()
  })
})
