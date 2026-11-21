// PR 前レビューの指摘への直し（読む画面）：アレンジ画面の「準備中」のつなぎ・削除の確認の件数の入れ物・読み直しの古い返事・arrange の形の確認・読み直しのあとの印
import { describe, it, expect } from 'vitest'
import { mountAt, settle, squash } from './testing/harness'
import { createFakeApi, diffBody, dRow, famNode, familyBody, MSG, type FakeRequest, type FakeApi } from './testing/fakeApi'

const FRAME = 'このレシピを削除しますか？'
const READY = 'アレンジして作る画面は準備中です。もうしばらくお待ちください'
const isGetOf = (id: number) => (r: FakeRequest) => r.method === 'GET' && r.path === `/api/recipes/${id}`
const isDiffOf = (id: number) => (r: FakeRequest) => r.method === 'GET' && r.path === `/api/recipes/${id}/diff`
const isFamilyOf = (id: number) => (r: FakeRequest) => r.method === 'GET' && r.path === `/api/recipes/${id}/family`
const active = () => document.activeElement as HTMLElement | null
const status = (ctx: { container: HTMLElement }, text: string) =>
  Array.from(ctx.container.querySelectorAll<HTMLElement>('[role="status"]')).find((e) => squash(e.textContent ?? '').includes(squash(text)))

function world() {
  const api = createFakeApi()
  const me = api.seedUser()
  const root = api.seedRecipe({ author: me, title: '肉じゃが', arrange: { familySize: 4, familyAuthorCount: 2, childCount: 3 } })
  return { api, me, root }
}

// ---------------------------------------------------------------- 1. アレンジして作る画面のつなぎ
// PR⑬：つなぎ（準備中の帯）を本物のアレンジ画面（screen-design-arrange.md 3 節・8.2 節）に置きかえた。
// 同じ場面（親なしの投稿に化けさせない・?parent= が読めない・ログイン後）を、本物の動きで確かめる。
describe('指摘 1（PR⑬で本物に）: /recipes/new?parent= は、親を読んだアレンジ画面（準備中の帯は出さない。親なしの投稿にしない）', () => {
  it('parent あり：準備中の帯は出ない。親の中身が入った入力欄と橙の帯（role="status"）・「投稿する」・「← 戻る」（親の詳細へ）が出る', async () => {
    const { api, me, root } = world()
    const ctx = await mountAt(`/recipes/new?parent=${root.id}`, { api, user: me })
    expect(ctx.has(READY)).toBe(false)
    expect(status(ctx, '🌱「肉じゃが」をアレンジして作ります')).toBeTruthy()
    expect(ctx.container.querySelector('form')).not.toBeNull()
    expect(ctx.read().title).toBe('肉じゃが')
    expect(ctx.find('投稿する')).not.toBeNull()
    expect(ctx.hrefOf(ctx.get('← 戻る'))).toBe(`/recipes/${root.id}`)
  })

  it('parent が正の整数でない：準備中の帯ではなく「元のレシピが見つかりませんでした」＋「新しいレシピを書く」。「← 戻る」は一覧へ。投稿の入力欄は出さない', async () => {
    const { api, me } = world()
    for (const p of ['abc', '0', '1.5', '']) {
      const ctx = await mountAt(`/recipes/new?parent=${p}`, { api, user: me })
      expect(ctx.has(READY), p).toBe(false)
      expect(ctx.has('元のレシピが見つかりませんでした'), p).toBe(true)
      expect(ctx.hrefOf(ctx.get('新しいレシピを書く')), p).toBe('/recipes/new')
      expect(ctx.container.querySelector('form'), p).toBeNull()
      expect(ctx.hrefOf(ctx.get('← 戻る')), p).toBe('/')
      ctx.dispose()
    }
  })

  it('ログインなしで「🌱 アレンジして作る」を押す：ログイン後は、親の中身が入ったアレンジ画面になる（準備中の帯ではない・親なしの投稿画面でもない）', async () => {
    const { api, me, root } = world()
    const ctx = await mountAt(`/recipes/${root.id}`, { api })
    await ctx.press('🌱 アレンジして作る')
    expect(ctx.pathname()).toBe('/login')
    await ctx.logIn(me)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.has(READY)).toBe(false)
    expect(ctx.read().title).toBe('肉じゃが')
    expect(status(ctx, '🌱「肉じゃが」をアレンジして作ります')).toBeTruthy()
  })

  it('parent なし：今までの投稿画面（入力欄がある・帯は出ない）', async () => {
    const { api, me } = world()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    expect(ctx.has(READY)).toBe(false)
    expect(ctx.container.querySelector('form')).not.toBeNull()
    expect(ctx.field('タイトル')).toBeTruthy()
  })
})

// ---------------------------------------------------------------- 4・5. 削除の確認の件数
describe('指摘 4: 件数の行の入れ物は、読み直しの前から 1 つあり、作り直されない', () => {
  it('枠を開いた直後と読み直し後で、role="status" の入れ物は同じ要素。文言だけ変わり、ボタンの並びは変わらない', async () => {
    const { api, me, root } = world()
    const ctx = await mountAt(`/recipes/${root.id}`, { api, user: me })
    api.setArrange(root.id, { childCount: 5 })
    const gate = api.hold(isGetOf(root.id))
    await ctx.press('削除する')
    const box = ctx.box(FRAME)!
    const holder = box.querySelector<HTMLElement>('[role="status"]')
    expect(holder).toBeTruthy()
    const order = () => Array.from(box.querySelectorAll('button, [role="status"]')).map((e) => (e.getAttribute('role') === 'status' ? '#status' : squash(e.textContent ?? '')))
    const before = order()
    expect(squash(holder!.textContent ?? '')).toContain('3件のアレンジが残ります')
    gate.release()
    await settle(6)
    const after = ctx.box(FRAME)!.querySelector<HTMLElement>('[role="status"]')
    expect(after).toBe(holder)
    expect(squash(after!.textContent ?? '')).toContain('5件のアレンジが残ります')
    expect(order()).toEqual(before)
  })

  it('0 件に確定しても行は残る（同じ要素の文言が「アレンジは残りません…」になる）', async () => {
    const { api, me, root } = world()
    const ctx = await mountAt(`/recipes/${root.id}`, { api, user: me })
    api.setArrange(root.id, { childCount: 0 })
    const gate = api.hold(isGetOf(root.id))
    await ctx.press('削除する')
    const holder = ctx.box(FRAME)!.querySelector<HTMLElement>('[role="status"]')
    gate.release()
    await settle(6)
    expect(ctx.box(FRAME)!.querySelector('[role="status"]')).toBe(holder)
    expect(squash(holder!.textContent ?? '')).toContain(squash('アレンジは残りません（家系図には「削除されたレシピ」と出ます）'))
  })
})

describe('指摘 5: 開く→閉じる→また開くで、1 回目の読み直しの返事が遅れて届いても、古い数を入れない', () => {
  it('2 回目の返事を先に返し、1 回目をあとから返す→2 回目の数のまま', async () => {
    const { api, me, root } = world()
    const ctx = await mountAt(`/recipes/${root.id}`, { api, user: me })
    const g1 = api.hold(isGetOf(root.id))
    await ctx.press('削除する') // 1 回目（止める）
    await ctx.press('やめる')
    const g2 = api.hold(isGetOf(root.id))
    await ctx.press('削除する') // 2 回目（止める）
    expect(g1.pending).toBe(1)
    expect(g2.pending).toBe(1)
    api.setArrange(root.id, { childCount: 7 })
    g2.release() // 2 回目が先に届く（7 件）
    await settle(6)
    expect(ctx.has('7 件のアレンジが残ります')).toBe(true)
    api.setArrange(root.id, { childCount: 2 })
    g1.release() // 1 回目があとから届く（このとき 2 件を返す）
    await settle(6)
    expect(ctx.has('7 件のアレンジが残ります')).toBe(true)
    expect(ctx.has('2 件のアレンジが残ります')).toBe(false)
  })
})

// ---------------------------------------------------------------- 6. arrange の形
describe('指摘 6: arrange の形が外れた返事は、arrange なし（今までの形）として扱う', () => {
  const bad: [string, Record<string, unknown>][] = [
    ['parentRecipeId が abc', { parentRecipeId: 'abc', parentTitle: '親', childCount: 1 }],
    ['parentRecipeId が 0', { parentRecipeId: 0, parentTitle: '親', childCount: 1 }],
    ['childCount が文字', { parentRecipeId: 1, parentTitle: '親', childCount: 'x' }],
    ['childCount が負', { parentRecipeId: null, childCount: -1, familySize: 3, familyAuthorCount: 1 }],
    ['familySize が文字', { parentRecipeId: null, childCount: 1, familySize: 'x', familyAuthorCount: 1 }],
    ['familyAuthorCount が小数', { parentRecipeId: null, childCount: 1, familySize: 3, familyAuthorCount: 1.5 }],
  ]
  it.each(bad)('%s：入口・アレンジ元の行は出ず、詳細の本文は出る', async (_n, arr) => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '卵焼き', steps: ['焼く'], arrange: arr as never })
    const ctx = await mountAt(`/recipes/${r.id}`, { api, user: me })
    expect(ctx.has('卵焼き')).toBe(true)
    expect(ctx.has('焼く')).toBe(true)
    expect(ctx.has('アレンジ元')).toBe(false)
    expect(ctx.find('🔍 差分を見る')).toBeNull()
    expect(ctx.buttons(/家系図/)).toHaveLength(0)
    expect(ctx.has('人がアレンジ')).toBe(false)
    expect(ctx.container.innerHTML).not.toContain('abc')
  })
})

// ---------------------------------------------------------------- 7. 読み直しのあとの印（別の画面へ移っていたら、移さない）
describe('指摘 7: 「もう一度読み込む」の途中で別のレシピへ移り、返事が遅れて届いても、新しい画面の見出しに印を移さない', () => {
  async function assertLeaveDuringRetry(api: FakeApi, ctx: Awaited<ReturnType<typeof mountAt>>, gate: { release(): void }, nextUrl: string) {
    const retry = ctx.get('もう一度読み込む')
    retry.focus()
    retry.click()
    await settle()
    void ctx.router.push(nextUrl)
    await settle(6)
    gate.release()
    await settle(8)
    expect(ctx.pathname()).toBe(nextUrl)
    expect(active()?.tagName).not.toBe('H1')
  }

  it('差分', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const mk = (t: string) => {
      const r = api.seedRecipe({ author: me, title: t, arrange: { parentRecipeId: 1, parentTitle: '親', rootRecipeId: 1, generation: 1 } })
      api.seedDiff(r.id, diffBody({ parent: { id: 1, title: '親', deleted: false }, rows: [dRow('added', null, { name: 'ねぎ', amount: '1本' })], counts: { added: 1, removed: 0, changed: 0 } }))
      return r
    }
    const a = mk('子その 1')
    const b = mk('子その 2')
    api.networkDown(isDiffOf(a.id), { times: 1 })
    const ctx = await mountAt(`/recipes/${a.id}/diff`, { api })
    const gate = api.hold(isDiffOf(a.id))
    await assertLeaveDuringRetry(api, ctx, gate, `/recipes/${b.id}/diff`)
  })

  it('家系図', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const a = api.seedRecipe({ author: me, title: '家その 1' })
    const b = api.seedRecipe({ author: me, title: '家その 2' })
    for (const r of [a, b]) api.seedFamily(r.id, familyBody([famNode({ id: r.id, title: r.title })], { focusId: r.id }))
    api.networkDown(isFamilyOf(a.id), { times: 1 })
    const ctx = await mountAt(`/recipes/${a.id}/family`, { api })
    const gate = api.hold(isFamilyOf(a.id))
    await assertLeaveDuringRetry(api, ctx, gate, `/recipes/${b.id}/family`)
  })

  it('詳細', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const a = api.seedRecipe({ author: me, title: '詳細その 1' })
    const b = api.seedRecipe({ author: me, title: '詳細その 2' })
    api.networkDown(isGetOf(a.id), { times: 1 })
    const ctx = await mountAt(`/recipes/${a.id}`, { api })
    const gate = api.hold(isGetOf(a.id))
    await assertLeaveDuringRetry(api, ctx, gate, `/recipes/${b.id}`)
  })

  it('編集', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const a = api.seedRecipe({ author: me, title: '編集その 1' })
    const b = api.seedRecipe({ author: me, title: '編集その 2' })
    api.networkDown(isGetOf(a.id), { times: 1 })
    const ctx = await mountAt(`/recipes/${a.id}/edit`, { api, user: me })
    const gate = api.hold(isGetOf(a.id))
    await assertLeaveDuringRetry(api, ctx, gate, `/recipes/${b.id}/edit`)
  })
})

// ---------------------------------------------------------------- 再レビュー：件数の行の置き場所・読み直し中の目印
describe('再レビュー 1（決め直し）: 件数の行は、開いた時点で 1 件以上ならボタンの上。ボタンの下には、いつも空の入れ物', () => {
  const kept = (n: number) => squash(`${n} 件のアレンジが残ります（家系図には「削除されたレシピ」と出ます）`)
  const none = squash('アレンジは残りません（家系図には「削除されたレシピ」と出ます）')
  const parts = (box: HTMLElement) => {
    const statuses = Array.from(box.querySelectorAll<HTMLElement>('[role="status"]'))
    const buttons = Array.from(box.querySelectorAll('button'))
    const after = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    const above = statuses.filter((s) => buttons.every((b) => after(s, b)))
    const below = statuses.filter((s) => buttons.every((b) => after(b, s)))
    return { statuses, buttons, above, below }
  }
  const text = (e: HTMLElement | undefined) => squash(e?.textContent ?? '')
  async function open(count: number) {
    const { api, me, root } = world()
    api.setArrange(root.id, { childCount: count })
    const ctx = await mountAt(`/recipes/${root.id}`, { api, user: me })
    return { api, ctx, root }
  }

  it('(a) 開いた時点で 3 件：「3 件…」の行がボタンの上（DOM の順）。ボタンの下には空の入れ物', async () => {
    const { api, ctx, root } = await open(3)
    const gate = api.hold(isGetOf(root.id))
    await ctx.press('削除する')
    const p = parts(ctx.box(FRAME)!)
    expect(p.above).toHaveLength(1)
    expect(text(p.above[0])).toContain(kept(3))
    expect(p.below).toHaveLength(1)
    expect(text(p.below[0])).toBe('')
    gate.release()
  })

  it('(b) 3→5：同じ要素のまま「5 件…」。ボタンの DOM の順は変わらず、行は 1 つのまま', async () => {
    const { api, ctx, root } = await open(3)
    api.setArrange(root.id, { childCount: 5 })
    const gate = api.hold(isGetOf(root.id))
    await ctx.press('削除する')
    const box = ctx.box(FRAME)!
    const before = parts(box)
    const row = before.above[0]
    const names = before.buttons.map((b) => squash(b.textContent ?? ''))
    gate.release()
    await settle(6)
    const after = parts(ctx.box(FRAME)!)
    expect(after.above).toHaveLength(1)
    expect(after.above[0]).toBe(row)
    expect(text(row)).toContain(kept(5))
    expect(text(row)).not.toContain(kept(3))
    expect(after.buttons.map((b) => squash(b.textContent ?? ''))).toEqual(names)
    expect(text(after.below[0])).toBe('')
  })

  it('(c) 3→0：同じ要素の文言が「アレンジは残りません…」になる（行は消えない）', async () => {
    const { api, ctx, root } = await open(3)
    api.setArrange(root.id, { childCount: 0 })
    const gate = api.hold(isGetOf(root.id))
    await ctx.press('削除する')
    const row = parts(ctx.box(FRAME)!).above[0]
    gate.release()
    await settle(6)
    const after = parts(ctx.box(FRAME)!)
    expect(after.above).toHaveLength(1)
    expect(after.above[0]).toBe(row)
    expect(text(row)).toContain(none)
    expect(text(after.below[0])).toBe('')
  })

  it('(d) 0→2：ボタンの下の入れ物に「2 件…」が出る。ボタンの上に行は増えない', async () => {
    const { api, ctx, root } = await open(0)
    api.setArrange(root.id, { childCount: 2 })
    const gate = api.hold(isGetOf(root.id))
    await ctx.press('削除する')
    const first = parts(ctx.box(FRAME)!)
    expect(first.above).toHaveLength(0)
    const holder = first.below[0]
    expect(text(holder)).toBe('')
    gate.release()
    await settle(6)
    const after = parts(ctx.box(FRAME)!)
    expect(after.above).toHaveLength(0)
    expect(after.below[0]).toBe(holder)
    expect(text(holder)).toContain(kept(2))
  })

  it('(e) 0→0：どこにも出ない', async () => {
    const { api, ctx, root } = await open(0)
    const gate = api.hold(isGetOf(root.id))
    await ctx.press('削除する')
    gate.release()
    await settle(6)
    const p = parts(ctx.box(FRAME)!)
    expect(p.above).toHaveLength(0)
    expect(text(p.below[0])).toBe('')
    expect(text(ctx.box(FRAME)!)).not.toContain('アレンジ')
  })

  it('(f) 読み直しが 500・通信切れ：数も位置も変わらない', async () => {
    for (const fail of ['500', 'net']) {
      const { api, ctx, root } = await open(3)
      api.setArrange(root.id, { childCount: 9 })
      if (fail === '500') api.replyError(isGetOf(root.id), 500, 'server_error', MSG.server)
      else api.networkDown(isGetOf(root.id))
      await ctx.press('削除する')
      await settle(6)
      const p = parts(ctx.box(FRAME)!)
      expect(p.above).toHaveLength(1)
      expect(text(p.above[0])).toContain(kept(3))
      expect(text(p.below[0])).toBe('')
      expect(ctx.container.querySelectorAll('[role="alert"]')).toHaveLength(0)
      ctx.dispose()
    }
  })
})

describe('再レビュー 3: 別のレシピへ移ったあと、前の読み直しが終わっていなくても、移動先の「もう一度読み込む」は効く', () => {
  type Case = [string, string, (id: number) => (r: FakeRequest) => boolean, (api: FakeApi, ids: number[]) => void, string]
  const noop = () => undefined
  const cases: Case[] = [
    ['詳細', '', isGetOf, noop, '詳細B'],
    ['編集', '/edit', isGetOf, noop, '編集B'],
    [
      '差分',
      '/diff',
      isDiffOf,
      (api, ids) => {
        for (const id of ids) api.seedDiff(id, diffBody({ parent: { id: 1, title: '親', deleted: false }, rows: [dRow('added', null, { name: 'ねぎ', amount: '1本' })], counts: { added: 1, removed: 0, changed: 0 } }))
      },
      'ねぎ',
    ],
    [
      '家系図',
      '/family',
      isFamilyOf,
      (api, ids) => {
        for (const id of ids) api.seedFamily(id, familyBody([famNode({ id, title: `家${id}` })], { focusId: id }))
      },
      '家系図',
    ],
  ]
  it.each(cases)('%s', async (name, suffix, matcher, seed, shown) => {
    const api = createFakeApi()
    const me = api.seedUser()
    const a = api.seedRecipe({ author: me, title: `${name}A` })
    const b = api.seedRecipe({ author: me, title: name === '詳細' || name === '編集' ? `${name}B` : `${name}B` })
    seed(api, [a.id, b.id])
    api.networkDown(matcher(a.id), { times: 1 })
    api.networkDown(matcher(b.id), { times: 1 }) // 移った先も、最初の読み込みは失敗する
    const ctx = await mountAt(`/recipes/${a.id}${suffix}`, { api, user: suffix === '/edit' ? me : undefined })
    const gate = api.hold(matcher(a.id)) // A の読み直しは、返事が来ないまま
    const retryA = ctx.get('もう一度読み込む')
    retryA.click()
    await settle()
    await ctx.router.push(`/recipes/${b.id}${suffix}`)
    await settle(6)
    expect(ctx.has('読み込めませんでした')).toBe(true)
    await ctx.press('もう一度読み込む') // B の読み直し：送られて、読み込める
    await settle(6)
    expect(ctx.has('読み込めませんでした')).toBe(false)
    // 編集は題名が入力欄の中なので、欄の値で確かめる
    if (suffix === '/edit') expect(ctx.field('タイトル').value).toBe(`${name}B`)
    else expect(ctx.has(shown)).toBe(true)
    gate.releaseAll()
  })
})

// ---------------------------------------------------------------- 再々レビュー
describe('再々レビュー 1: 枠を閉じてまた開いたとき、「開いた時点の数」は、最後に分かった数', () => {
  const kept = (n: number) => squash(`${n} 件のアレンジが残ります（家系図には「削除されたレシピ」と出ます）`)
  const none = squash('アレンジは残りません（家系図には「削除されたレシピ」と出ます）')
  /** 枠の中の role="status" のうち、ボタンの上のもの */
  const topRow = (box: HTMLElement) => {
    const buttons = Array.from(box.querySelectorAll('button'))
    return Array.from(box.querySelectorAll<HTMLElement>('[role="status"]')).filter((s) => buttons.every((b) => !!(s.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)))
  }

  it.each(['読み直しが成功', '読み直しが 500'])('(a) 読み込み 0 件→1 回目の読み直しで 2 件→閉じて開き直す→上の行に「2 件…」が最初から（2 回目の %s）', async (mode) => {
    const { api, me, root } = world()
    api.setArrange(root.id, { childCount: 0 })
    const ctx = await mountAt(`/recipes/${root.id}`, { api, user: me })
    api.setArrange(root.id, { childCount: 2 })
    await ctx.press('削除する')
    await settle(6)
    await ctx.press('やめる')
    if (mode === '読み直しが 500') api.replyError(isGetOf(root.id), 500, 'server_error', MSG.server)
    else api.hold(isGetOf(root.id)) // 2 回目の返事が来る前の「最初の見え方」を確かめる
    await ctx.press('削除する')
    const rows = topRow(ctx.box(FRAME)!)
    expect(rows).toHaveLength(1)
    expect(squash(rows[0].textContent ?? '')).toContain(kept(2))
    await settle(6)
    expect(squash(topRow(ctx.box(FRAME)!)[0].textContent ?? '')).toContain(kept(2))
  })

  it('(b) 読み込み 3 件→読み直しで 0 件→閉じて開き直す→「アレンジは残りません…」が最初から。古い「3 件」は出ない', async () => {
    const { api, me, root } = world()
    const ctx = await mountAt(`/recipes/${root.id}`, { api, user: me })
    api.setArrange(root.id, { childCount: 0 })
    await ctx.press('削除する')
    await settle(6)
    await ctx.press('やめる')
    api.hold(isGetOf(root.id))
    await ctx.press('削除する')
    const rows = topRow(ctx.box(FRAME)!)
    expect(rows).toHaveLength(1)
    expect(squash(rows[0].textContent ?? '')).toContain(none)
    expect(ctx.has('3 件のアレンジ')).toBe(false)
  })
})

describe('再々レビュー 2: A→B→A と戻ったとき、前の読み直しが終わっていなくても、A の「もう一度読み込む」は効く', () => {
  type Case = [string, string, (id: number) => (r: FakeRequest) => boolean, (api: FakeApi, ids: number[]) => void]
  const cases: Case[] = [
    ['詳細', '', isGetOf, () => undefined],
    ['編集', '/edit', isGetOf, () => undefined],
    ['差分', '/diff', isDiffOf, (api, ids) => {
      for (const id of ids) api.seedDiff(id, diffBody({ parent: { id: 1, title: '親', deleted: false }, rows: [dRow('added', null, { name: 'ねぎ', amount: '1本' })], counts: { added: 1, removed: 0, changed: 0 } }))
    }],
    ['家系図', '/family', isFamilyOf, (api, ids) => {
      for (const id of ids) api.seedFamily(id, familyBody([famNode({ id, title: `家${id}` })], { focusId: id }))
    }],
  ]
  it.each(cases)('%s', async (name, suffix, matcher, seed) => {
    const api = createFakeApi()
    const me = api.seedUser()
    const a = api.seedRecipe({ author: me, title: `${name}A` })
    const b = api.seedRecipe({ author: me, title: `${name}B` })
    seed(api, [a.id, b.id])
    api.networkDown(matcher(a.id), { times: 1 })
    const ctx = await mountAt(`/recipes/${a.id}${suffix}`, { api, user: suffix === '/edit' ? me : undefined })
    const gate = api.hold(matcher(a.id), { times: 1 }) // A の 1 回目の読み直しは、返事が来ないまま
    ctx.get('もう一度読み込む').click()
    await settle()
    api.networkDown(matcher(a.id), { times: 1 }) // 戻ったあとの A の読み込みは失敗する
    await ctx.router.push(`/recipes/${b.id}${suffix}`)
    await settle(6)
    await ctx.router.push(`/recipes/${a.id}${suffix}`)
    await settle(6)
    expect(ctx.has('読み込めませんでした')).toBe(true)
    await ctx.press('もう一度読み込む') // 古い読み直しが残っていても、新しい読み込みが送られる
    await settle(6)
    expect(ctx.has('読み込めませんでした')).toBe(false)
    gate.releaseAll()
  })
})
