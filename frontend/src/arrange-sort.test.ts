// 一覧の「アレンジが多い順」と印（2-7）の場面：LS1〜LS12（screen-design-arrange.md 9 節。API の形は api-design-arrange.md 9 節）
// 偽のサーバーの約束は frontend-test-contract.md 9 節。画面の実装は見ずに、設計書だけから書いた。
//
// 【ブラウザ側（e2e）で確かめる。ここ（jsdom）では書かない】
//  - LS10：暗い色の設定での印の文字のコントラスト 4.5 以上、文字 200% で折り返して読める、横スクロールが出ない
//  - LS2 の「360px で入りきらなければ折り返す（横スクロールを出さない）」
//  - 色（橙）・44px・チップの行の中だけの横スクロール
//  → `cd e2e && npm run e2e` で測り、PR の説明文の「実機の確認」に書く。
// ここで確かめるのは、印の文字（「アレンジ 3 件」「アレンジ版」）・並び順（版が左・件数が右）・aria-hidden・aria-pressed・role="status"・URL の ?sort=・送った sort と before。
import { describe, it, expect } from 'vitest'
import { mountAt, settle, isDisabled, leafTexts, localDate, squash, type Ctx } from './testing/harness'
import { createFakeApi, json, type FakeApi, type FakeRequest } from './testing/fakeApi'

const isListGet = (r: FakeRequest) => r.method === 'GET' && r.path === '/api/recipes'
const isHeadGet = (r: FakeRequest) => isListGet(r) && r.query.before === undefined
const isContinuation = (r: FakeRequest) => isListGet(r) && r.query.before !== undefined
const isArrangedHead = (r: FakeRequest) => isHeadGet(r) && r.query.sort === 'arranged'
const isArrangedCont = (r: FakeRequest) => isContinuation(r) && r.query.sort === 'arranged'

const CHIP = 'アレンジが多い順'
const NEW_ORDER = '新しい順'
const REORDER_BAND = '並びが変わりました。先頭から読み直す'
const CHECK_FAILED = '並びを確かめられませんでした'

const titles = (ctx: Ctx) => leafTexts(ctx, /^レシピ\d\d/)
const name = (id: number) => `レシピ${String(id).padStart(2, '0')}`
const numbered = (from: number, to: number) => {
  const out: string[] = []
  for (let i = from; i >= to; i--) out.push(name(i))
  return out
}

/**
 * 25 件のレシピ（id 1〜25）。仕込んだ childCount・isArrangement だけで並ぶ（偽のサーバーは数え直さない。親子の関係は作っていない）。
 *  id24：子 5 件・アレンジ版（印が 2 つ）／id22：子 2 件／id20：子 2 件（22 と同数→id の大きい 22 が先）／id23：アレンジ版だけ（子 0）
 *  それ以外は子 0・元のレシピ。
 * アレンジが多い順は：24, 22, 20, 25, 23, 21, 19, 18, … （子 0 は新しい順に続く）
 */
function setup() {
  const api = createFakeApi()
  const me = api.seedUser()
  const rs = api.seedMany(25, me)
  const byId = (id: number) => rs[id - 1]
  api.setChildCount(24, 5)
  api.setChildCount(22, 2)
  api.setChildCount(20, 2)
  byId(24).isArrangement = true
  byId(23).isArrangement = true
  return { api, me, rs, byId }
}
/** 偽のサーバーの仕込みから、アレンジが多い順に並べた題名（子の多い順・同数は id の大きい順） */
const arrangedTitles = (api: FakeApi) =>
  [...api.recipes].sort((a, b) => (b.childCount ?? 0) - (a.childCount ?? 0) || b.id - a.id).map((r) => r.title)

/** タイトルのカード（材料の数の行をふくむ、一番内側の枠） */
function cardOf(ctx: Ctx, title: string): HTMLElement {
  let n: HTMLElement | null = ctx.exact(title)[0] ?? null
  if (!n) throw new Error(`「${title}」のカードが見つからない。画面の文字：${ctx.text().slice(0, 300)}`)
  while (n && !(n.textContent ?? '').includes('材料')) n = n.parentElement
  if (!n) throw new Error(`「${title}」のカードの枠が見つからない`)
  return n
}
const cardText = (ctx: Ctx, title: string) => squash(cardOf(ctx, title).textContent ?? '')

/** 画面の上に出ている role="status" の帯の文字 */
const bands = (ctx: Ctx) => Array.from(ctx.container.querySelectorAll('[role="status"]')).map((e) => squash(e.textContent ?? ''))
const hasBand = (ctx: Ctx, text: string) => bands(ctx).some((b) => b.includes(squash(text)))

/** 「アレンジが多い順」で読んだ（ある）ことを先に確かめる。確かめずに「ない」を調べると、画面がなくても通ってしまう */
function expectArrangedRead(api: FakeApi) {
  expect(api.listParams().some((p) => p.sort === 'arranged'), 'sort=arranged で一覧を読んでいる').toBe(true)
}

// 一覧の 1 件の形（続きの返事に、同じレシピをもう一度混ぜるのに使う）
const listItemOf = (r: { id: number; createdAt: string; updatedAt: string }, p: { title: string; childCount: number; isArrangement: boolean }) => ({
  id: r.id,
  title: p.title,
  authorDisplayName: 'みどり',
  ingredientCount: 1,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
  childCount: p.childCount,
  isArrangement: p.isArrangement,
})

describe('LS1: 印（どの並びでも）', () => {
  it.each([
    ['新しい順', '/'],
    ['更新順', '/?sort=updated'],
    ['アレンジが多い順', '/?sort=arranged'],
  ])('LS1: %s で開く。childCount が 1 以上の件に「アレンジ N 件」、isArrangement が真の件に「アレンジ版」。0 件・元のレシピには出ない。日付は「投稿」', async (_n, url) => {
    const { api, byId } = setup()
    const ctx = await mountAt(url, { api })
    // 子 5 件・アレンジ版（印が 2 つ）
    expect(cardText(ctx, name(24))).toContain('アレンジ5件')
    expect(cardText(ctx, name(24))).toContain('アレンジ版')
    // 子 2 件だけ
    expect(cardText(ctx, name(22))).toContain('アレンジ2件')
    expect(cardText(ctx, name(22))).not.toContain('アレンジ版')
    // アレンジ版だけ（子 0 件の印は出ない）
    expect(cardText(ctx, name(23))).toContain('アレンジ版')
    expect(cardText(ctx, name(23))).not.toMatch(/アレンジ\d+件/)
    // 元のレシピ・子 0 件：どちらの印も出ない（「アレンジ 0 件」も出さない）
    expect(cardText(ctx, name(21))).not.toContain('アレンジ')
    // 画面が数え直さない：子のいないレシピに仕込んだ 5 は、そのまま出る（上の 24 がその例。親子の関係は 1 つも作っていない）
    expect(ctx.has('アレンジ 0 件')).toBe(false)
    // 日付の見出し：更新順のときだけ「更新 年-月-日」、それ以外（新しい順・アレンジが多い順）は「投稿 年-月-日」
    if (url.includes('updated')) expect(ctx.has(`更新 ${localDate(byId(24).updatedAt)}`)).toBe(true)
    else expect(ctx.has(`投稿 ${localDate(byId(24).createdAt)}`)).toBe(true)
    if (url.includes('arranged')) expectArrangedRead(api)
  })

  it('LS1: 日付の見出しは、どの並びでも「投稿」（更新順のときだけ「更新」）。アレンジが多い順は投稿日を出す', async () => {
    const { api, byId } = setup()
    const created = localDate(byId(24).createdAt)
    const ctx = await mountAt('/?sort=arranged', { api })
    expectArrangedRead(api)
    expect(ctx.has(`投稿 ${created}`)).toBe(true)
    expect(ctx.has('更新 20')).toBe(false) // 「更新 2026-…」の形が 1 つも出ない
  })

  it('LS1: 印の絵文字（🌱）は aria-hidden。文字「アレンジ 5 件」「アレンジ版」は読み上げに残る（色や絵文字だけに頼らない）', async () => {
    const { api } = setup()
    const ctx = await mountAt('/?sort=arranged', { api })
    expectArrangedRead(api)
    const card = cardOf(ctx, name(24))
    const emoji = Array.from(card.querySelectorAll('*')).filter((e) => e.children.length === 0 && (e.textContent ?? '').includes('🌱'))
    expect(emoji.length, '印が 2 つなので、絵文字は 2 つ').toBe(2)
    for (const e of emoji) expect(e.closest('[aria-hidden="true"]'), '絵文字は aria-hidden').not.toBeNull()
    // 絵文字の要素には、文字を入れない（文字ごと隠すと、読み上げから「アレンジ N 件」が消える）
    for (const e of emoji) expect(squash(e.textContent ?? ''), '隠してよいのは絵文字だけ').toBe('🌱')
    // aria-hidden の中を取りのぞいた写しで見る（外側の要素の textContent は、隠れた文字も含むため）
    const copy = card.cloneNode(true) as HTMLElement
    copy.querySelectorAll('[aria-hidden="true"]').forEach((e) => e.remove())
    const spoken = squash(copy.textContent ?? '')
    expect(spoken).toContain(squash('アレンジ 5 件'))
    expect(spoken).toContain(squash('アレンジ版'))
    expect(spoken).not.toContain('🌱')
  })
})

describe('LS2: 両方に当たる件', () => {
  it('LS2: 2 つの印が「版（アレンジ版）・件数（アレンジ N 件）」の順に出る（版が左）', async () => {
    const { api } = setup()
    const ctx = await mountAt('/?sort=arranged', { api })
    expectArrangedRead(api)
    const t = cardText(ctx, name(24))
    const iVersion = t.indexOf('アレンジ版')
    const iCount = t.indexOf('アレンジ5件')
    expect(iVersion).toBeGreaterThanOrEqual(0)
    expect(iCount).toBeGreaterThanOrEqual(0)
    expect(iVersion).toBeLessThan(iCount)
    // 折り返しても横スクロールが出ないかは、ブラウザ側（e2e）で確かめる（ファイルの先頭のコメント）
  })
})

describe('LS3: 「アレンジが多い順」を押す', () => {
  it('LS3: ?sort=arranged で読み直し、チップが押された状態になる。並びは子の多い順・同数は id の大きい順', async () => {
    const { api } = setup()
    const ctx = await mountAt('/', { api })
    expect(ctx.get(CHIP).getAttribute('aria-pressed')).not.toBe('true')
    await ctx.press(CHIP)
    expect(ctx.query().sort).toBe('arranged')
    expect(ctx.get(CHIP).getAttribute('aria-pressed')).toBe('true')
    expect(ctx.get(NEW_ORDER).getAttribute('aria-pressed')).not.toBe('true')
    const last = api.listParams().pop()!
    expect(last.sort).toBe('arranged')
    expect(last.before).toBeUndefined()
    expect(titles(ctx)).toEqual(arrangedTitles(api).slice(0, 20))
    expect(titles(ctx).slice(0, 3)).toEqual([name(24), name(22), name(20)])
  })

  it('LS3: 続きを読んでから切りかえても、目印は新しく始める（先頭から読み、続きの目印は <子の数>-<id> の形）', async () => {
    const { api } = setup()
    const ctx = await mountAt('/', { api })
    await ctx.press('さらに読み込む') // 新しい順の続き（目印は id だけ）
    expect(api.listParams().filter((p) => p.before !== undefined).pop()!.before).toMatch(/^\d+$/)
    await ctx.press(CHIP)
    const head = api.listParams().pop()!
    expect(head.sort).toBe('arranged')
    expect(head.before, '並びを変えたら、前の並びの目印は捨てる').toBeUndefined()
    expect(titles(ctx)).toHaveLength(20)
    await ctx.press('さらに読み込む')
    const cont = api.listParams().filter((p) => p.sort === 'arranged' && p.before !== undefined).pop()!
    const lastShown = api.recipes.find((r) => r.title === arrangedTitles(api)[19])!
    expect(cont.before).toBe(api.cursorFor('arranged', lastShown))
  })

  it('LS3: アレンジが多い順から、新しい順・更新順に戻せる（URL と読み直し）', async () => {
    const { api } = setup()
    const ctx = await mountAt('/?sort=arranged', { api })
    expectArrangedRead(api)
    await ctx.press(NEW_ORDER)
    expect(ctx.path()).not.toContain('sort=')
    expect(['created', undefined]).toContain(api.listParams().pop()!.sort)
    expect(titles(ctx)).toEqual(numbered(25, 6))
    await ctx.press(CHIP)
    await ctx.press('更新順')
    expect(ctx.query().sort).toBe('updated')
    expect(api.listParams().pop()!.sort).toBe('updated')
  })
})

describe('LS4: ?sort= の読み方（3 つめを足したあと）', () => {
  it.each([
    ['大文字の Arranged', '?sort=Arranged'],
    ['空', '?sort='],
  ])('LS4: %s は新しい順として開き、URL から ?sort= が消える（API に不正な sort を送らず、400 を出さない）', async (_n, q) => {
    const { api } = setup()
    const ctx = await mountAt('/' + q, { api })
    const gets = api.listParams()
    expect(gets.length).toBeGreaterThan(0)
    for (const g of gets) expect(['created', undefined]).toContain(g.sort)
    expect(titles(ctx)).toEqual(numbered(25, 6))
    expect(ctx.has('読み込めませんでした')).toBe(false)
    expect(ctx.path()).not.toContain('sort=')
    expect(ctx.get(NEW_ORDER).getAttribute('aria-pressed')).toBe('true')
  })

  it('LS4（対）: ?sort=arranged は、そのままアレンジが多い順で開く（URL に残り、チップが押された状態）', async () => {
    const { api } = setup()
    const ctx = await mountAt('/?sort=arranged', { api })
    expect(api.listParams()[0].sort).toBe('arranged')
    expect(ctx.path()).toContain('sort=arranged')
    expect(ctx.get(CHIP).getAttribute('aria-pressed')).toBe('true')
    expect(titles(ctx)).toEqual(arrangedTitles(api).slice(0, 20))
  })
})

describe('LS5: チップを続けて切りかえる（返事が前後して届く）', () => {
  it.each([
    ['アレンジが多い順の返事が先に届く', true],
    ['新しい順の返事が先に届く（アレンジが多い順の返事が一番あとに届く）', false],
  ])('LS5: 「アレンジが多い順 → 新しい順」と続けて押す。%s。最後に選んだ新しい順の返事だけが出る', async (_n, arrangedFirst) => {
    const { api } = setup()
    const ctx = await mountAt('/', { api })
    const gA = api.hold(isArrangedHead)
    const gC = api.hold((r) => isHeadGet(r) && r.query.sort !== 'arranged')
    await ctx.press(CHIP)
    await ctx.press(NEW_ORDER)
    expect(gA.pending, 'アレンジが多い順の読み込みを送っている').toBe(1)
    expect(gC.pending).toBe(1)
    if (arrangedFirst) {
      gA.release()
      await settle()
      gC.release()
    } else {
      gC.release()
      await settle()
      gA.release()
    }
    await settle(6)
    expect(titles(ctx)).toEqual(numbered(25, 6))
    expect(ctx.path()).not.toContain('sort=arranged')
    expect(ctx.get(NEW_ORDER).getAttribute('aria-pressed')).toBe('true')
    expect(ctx.get(CHIP).getAttribute('aria-pressed')).not.toBe('true')
  })

  it('LS5: 「さらに読み込む」の返事が、並びを切りかえたあとに届いても捨てる（アレンジが多い順の続きが、新しい順の一覧に混ざらない）', async () => {
    const { api } = setup()
    const ctx = await mountAt('/?sort=arranged', { api })
    expectArrangedRead(api)
    const gate = api.hold(isArrangedCont)
    await ctx.press('さらに読み込む')
    expect(gate.pending).toBe(1)
    await ctx.press(NEW_ORDER)
    expect(titles(ctx)).toEqual(numbered(25, 6))
    gate.release() // アレンジが多い順の続きが、新しい順に切りかえたあとで届く
    await settle(6)
    expect(titles(ctx)).toEqual(numbered(25, 6)) // 続き（子 0 件の id 6〜1 など）は混ざらない
    expect(hasBand(ctx, REORDER_BAND), '捨てた返事で帯を出さない').toBe(false)
    // 新しい順の続きは、新しい順の形の目印（id だけ）で読む
    await ctx.press('さらに読み込む')
    const last = api.listParams().pop()!
    expect(['created', undefined]).toContain(last.sort)
    expect(last.before).toMatch(/^\d+$/)
  })

  it('LS5: 先頭の取り直しの返事が、並びを切りかえたあとに遅れて届いても、帯を出さず一覧を書きかえない', async () => {
    const { api } = setup()
    const ctx = await mountAt('/?sort=arranged', { api })
    expectArrangedRead(api)
    const gate = api.hold(isArrangedHead) // 「さらに読み込む」を押したときの、先頭の取り直し
    await ctx.press('さらに読み込む')
    expect(gate.pending, '先頭の取り直しを送っている').toBe(1)
    await ctx.press(NEW_ORDER)
    api.setChildCount(1, 9) // 取り直しの返事なら、先頭が変わって見える状態にしておく
    gate.release()
    await settle(6)
    expect(hasBand(ctx, REORDER_BAND)).toBe(false)
    expect(hasBand(ctx, CHECK_FAILED)).toBe(false)
    expect(titles(ctx)).toEqual(numbered(25, 6))
    expect(ctx.path()).not.toContain('sort=arranged')
  })
})

describe('LS6: 「さらに読み込む」', () => {
  it('LS6: 目印は <子の数>-<id> で送り、続きが付く。2 回押しても続きの要求は 1 本（押している間は押せない）', async () => {
    const { api } = setup()
    const ctx = await mountAt('/?sort=arranged', { api })
    expectArrangedRead(api)
    const shown = arrangedTitles(api).slice(0, 20)
    expect(titles(ctx)).toEqual(shown)
    const gate = api.hold(isArrangedCont)
    const more = ctx.get('さらに読み込む')
    await ctx.press(more)
    expect(gate.pending).toBe(1)
    const sending = more.isConnected ? more : ctx.get(/送っています/)
    expect(isDisabled(sending)).toBe(true)
    await ctx.press(sending) // 2 回目
    expect(api.calls.filter(isArrangedCont)).toHaveLength(1)
    gate.release()
    await settle(6)
    const lastShown = api.recipes.find((r) => r.title === shown[19])!
    const cont = api.calls.filter(isArrangedCont)
    expect(cont).toHaveLength(1)
    expect(cont[0].query.before).toBe(`${lastShown.childCount ?? 0}-${lastShown.id}`)
    expect(cont[0].query.before).toMatch(/^\d+-\d+$/)
    expect(titles(ctx)).toEqual(arrangedTitles(api)) // 25 件が 1 回ずつ
    expect(ctx.find('さらに読み込む')).toBeNull()
  })

  it('LS6: 続きに同じ id がもう一度出たら 1 つにまとめる。新しい読みの値を残し、位置は最初のまま', async () => {
    const { api, byId } = setup()
    const ctx = await mountAt('/?sort=arranged', { api })
    expectArrangedRead(api)
    const before = titles(ctx)
    expect(before[0]).toBe(name(24))
    api.intercept(
      isArrangedCont,
      async (_req, next) => {
        const data: any = await (await next()).json()
        // すでに出ている id24 が、新しい読みの値（題名がちがう）で続きにも出る
        data.items.unshift(listItemOf(byId(24), { title: 'レシピ24（新しい読み）', childCount: 5, isArrangement: true }))
        return json(200, data)
      },
      { times: 1 },
    )
    await ctx.press('さらに読み込む')
    const t = titles(ctx)
    expect(t.filter((x) => x.startsWith('レシピ24'))).toEqual(['レシピ24（新しい読み）'])
    expect(t.indexOf('レシピ24（新しい読み）'), '位置は最初に出ていた場所（先頭）のまま').toBe(0)
    expect(t).toHaveLength(25)
  })
})

describe('LS7・LS8: 続きを読む間の、先頭の変化', () => {
  it('LS7: 続きを読む間に先頭の並び（id の順）が変わった。「並びが変わりました。先頭から読み直す」（role="status"）が出て、押すと先頭から読み直し、帯が消える', async () => {
    const { api } = setup()
    const ctx = await mountAt('/?sort=arranged', { api })
    expectArrangedRead(api)
    expect(hasBand(ctx, REORDER_BAND)).toBe(false)
    api.setChildCount(1, 4) // まだ読んでいない id1 が、先頭の 2 番目に上がる
    await ctx.press('さらに読み込む')
    expect(hasBand(ctx, REORDER_BAND)).toBe(true)
    await ctx.press(/先頭から読み直す/)
    expect(titles(ctx).slice(0, 3)).toEqual([name(24), name(1), name(22)])
    expect(titles(ctx)).toHaveLength(20)
    expect(api.listParams().pop()!.sort).toBe('arranged')
    expect(api.listParams().pop()!.before).toBeUndefined()
    expect(hasBand(ctx, REORDER_BAND)).toBe(false)
  })

  it('LS7: 先頭の並びは同じで、childCount だけが変わったときも帯が出る（押すと新しい childCount の印で読み直す）', async () => {
    const { api } = setup()
    const ctx = await mountAt('/?sort=arranged', { api })
    expectArrangedRead(api)
    expect(cardText(ctx, name(24))).toContain('アレンジ5件')
    api.setChildCount(24, 6) // id24 は先頭のまま（並びは同じ）。数だけ変わる
    await ctx.press('さらに読み込む')
    expect(hasBand(ctx, REORDER_BAND)).toBe(true)
    await ctx.press(/先頭から読み直す/)
    expect(cardText(ctx, name(24))).toContain('アレンジ6件')
    expect(hasBand(ctx, REORDER_BAND)).toBe(false)
  })

  it('LS7: 続きを押すと先頭の取り直し（これから数えて 1 番目の before なし）が実際に 1 回走り、そこで childCount の変わりが見つかって帯が出る', async () => {
    const { api } = setup()
    const ctx = await mountAt('/?sort=arranged', { api })
    expectArrangedRead(api)
    api.setChildCount(2, 3)
    // 続きを押すと 先頭の取り直し（これから数えて 1 番目の before なし）が走る
    let seenHead = 0
    api.interceptNthList(
      1,
      async (_req, next) => {
        seenHead++
        return next()
      },
      isHeadGet,
    )
    await ctx.press('さらに読み込む')
    expect(seenHead, '先頭の取り直しが 1 回送られた').toBe(1)
    expect(hasBand(ctx, REORDER_BAND)).toBe(true)
  })

  it('LS8: 先頭が変わっていなければ帯は出ない（先頭を取り直したうえで）', async () => {
    const { api } = setup()
    const ctx = await mountAt('/?sort=arranged', { api })
    expectArrangedRead(api)
    const headBefore = api.calls.filter(isArrangedHead).length
    await ctx.press('さらに読み込む')
    expect(api.calls.filter(isArrangedHead).length, '先頭を取り直している（「ない」の対：取り直したうえで帯が出ない）').toBe(headBefore + 1)
    expect(hasBand(ctx, REORDER_BAND)).toBe(false)
    expect(hasBand(ctx, CHECK_FAILED)).toBe(false)
    expect(titles(ctx)).toEqual(arrangedTitles(api))
  })
})

describe('LS9: 先頭の取り直しに失敗した', () => {
  it.each([
    ['通信切れ', 'network'],
    ['500', '500'],
    ['読めない返事（HTML）', 'html'],
  ] as const)('LS9: %s。赤の帯「並びを確かめられませんでした」を出し、続きの読み込みは止めない。出ている分は消さない', async (_n, kind) => {
    const { api } = setup()
    const ctx = await mountAt('/?sort=arranged', { api })
    expectArrangedRead(api)
    api.failHeadRefetch(kind, { sort: 'arranged' })
    await ctx.press('さらに読み込む')
    expect(hasBand(ctx, CHECK_FAILED) || ctx.has(CHECK_FAILED)).toBe(true)
    expect(ctx.has('更新を確かめられませんでした'), '更新順の文言とは別').toBe(false)
    expect(titles(ctx)).toEqual(arrangedTitles(api)) // 続きは読めて、25 件が出ている
    expect(ctx.find('さらに読み込む')).toBeNull()
    expect(hasBand(ctx, REORDER_BAND)).toBe(false)
  })
})

// LS10（暗い色・文字 200%）は、ファイルの先頭のコメントのとおり、ブラウザ側（e2e）で確かめる

describe('LS11: 親が削除されたアレンジ版', () => {
  it.each([
    ['新しい順', '/'],
    ['アレンジが多い順', '/?sort=arranged'],
  ])('LS11: %s で、isArrangement が真なら「アレンジ版」が出る（親の有無は一覧では分からなくてよい）', async (_n, url) => {
    const api = createFakeApi()
    const me = api.seedUser()
    // 親（番号 999）はもういない。一覧の返事には isArrangement だけがある
    const orphan = api.seedRecipe({ author: me, title: 'レシピ01', isArrangement: true, arrange: { parentRecipeId: 999, parentDeleted: true } })
    api.seedRecipe({ author: me, title: 'レシピ02' })
    const ctx = await mountAt(url, { api })
    expect(cardText(ctx, orphan.title)).toContain('アレンジ版')
    expect(cardText(ctx, 'レシピ02')).not.toContain('アレンジ版')
    if (url.includes('arranged')) expectArrangedRead(api)
  })
})

describe('LS12: 同じレシピが続きにもう一度出た（childCount が変わっている）', () => {
  it('LS12: 1 つにまとまり、新しい childCount の印が出る。位置は最初に出ていた場所', async () => {
    const { api, byId } = setup()
    const ctx = await mountAt('/?sort=arranged', { api })
    expectArrangedRead(api)
    expect(titles(ctx)[1]).toBe(name(22))
    expect(cardText(ctx, name(22))).toContain('アレンジ2件')
    api.intercept(
      isArrangedCont,
      async (_req, next) => {
        const data: any = await (await next()).json()
        // id22 が、childCount 9 に変わった新しい読みで、続きにも出る
        data.items.unshift(listItemOf(byId(22), { title: name(22), childCount: 9, isArrangement: false }))
        return json(200, data)
      },
      { times: 1 },
    )
    await ctx.press('さらに読み込む')
    const t = titles(ctx)
    expect(t.filter((x) => x === name(22))).toHaveLength(1)
    expect(t.indexOf(name(22)), '位置は最初に出ていた場所（2 番目）のまま').toBe(1)
    expect(t).toHaveLength(25)
    expect(cardText(ctx, name(22))).toContain('アレンジ9件')
    expect(cardText(ctx, name(22))).not.toContain('アレンジ2件')
  })
})
