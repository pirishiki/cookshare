// 家系図画面 /recipes/:id/family の場面：FA13・FA14・FA15（画面設計書 screen-design-arrange.md 5 節・8.1 節。API は api-design-arrange.md 6 節）
// 落ちるテストを先に書く（画面はまだない）。木は、仕込んだ nodes の parentId から画面が組む。数・変更の 1 行は仕込みのまま出す。
// 節の中の並び（タイトル・作者・変更の 1 行）は、設計書が「どの要素か」を決めていないので、節ごとの文字は
// 「その節のタイトルのリンクから、次の節のタイトルのリンクの手前まで」の見える文字で確かめる（要素の作りに頼らない）。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, squash, visibleText, type Ctx } from './testing/harness'
import {
  createFakeApi,
  MSG,
  SYM,
  famNode,
  familyBody,
  type FakeApi,
  type FakeRequest,
  type FamilyBody,
  type FamilyChange,
  type FamilyNode,
} from './testing/fakeApi'

const { plus, minus, tilde, arrow } = SYM
const item = (name: string, amount: string) => ({ name, amount })
const ch = (kind: FamilyChange['kind'], from: [string, string] | null, to: [string, string] | null): FamilyChange => ({
  kind,
  from: from ? item(...from) : null,
  to: to ? item(...to) : null,
})
const isFamilyOf = (id: number) => (r: FakeRequest) => r.method === 'GET' && r.path === `/api/recipes/${id}/family`
const anyFamily = (r: FakeRequest) => r.method === 'GET' && /^\/api\/recipes\/\d+\/family$/.test(r.path)
const active = () => document.activeElement as HTMLElement | null
const count = (text: string, part: string) => text.split(part).length - 1

// ---------------------------------------------------------------- 家系図の仕込み
type Def = {
  key: string
  title: string
  author?: string
  parent?: string // 親の key
  generation: number
  childCount?: number
  changes?: FamilyChange[]
  moreChanges?: number
  stepChanges?: number
  deleted?: boolean // 場所取り（レシピの行は作らない）
}
/**
 * defs の順にレシピを作り（場所取りは作らない。番号は 900 番台）、家系図の返事を仕込む。
 * どのレシピから呼んでも同じ家族が返る（focusId だけ呼んだレシピになる）。返事は nodes の並び（親が先）のまま。
 */
function build(api: FakeApi, defs: Def[], focusKey: string, opts: Partial<Omit<FamilyBody, 'nodes' | 'focusId'>> = {}) {
  const me = api.users[0] ?? api.seedUser()
  const ids: Record<string, number> = {}
  defs.forEach((d, i) => {
    ids[d.key] = d.deleted ? 900 + i : api.seedRecipe({ author: me, title: d.title }).id
  })
  const nodes: FamilyNode[] = defs.map((d) =>
    famNode({
      id: ids[d.key],
      parentId: d.parent ? ids[d.parent] : null,
      deleted: d.deleted ?? false,
      title: d.deleted ? null : d.title,
      author: d.deleted ? null : { id: 1, displayName: d.author ?? 'みどり' },
      generation: d.generation,
      childCount: d.childCount ?? defs.filter((x) => x.parent === d.key).length,
      changes: d.deleted ? [] : (d.changes ?? []),
      moreChanges: d.moreChanges ?? 0,
      stepChanges: d.stepChanges ?? 0,
    }),
  )
  const seedFor = (focusId: number) => api.seedFamily(focusId, familyBody(nodes, { focusId, ...opts }))
  for (const d of defs) if (!d.deleted) seedFor(ids[d.key])
  return { ids, nodes, focusId: ids[focusKey], url: `/recipes/${ids[focusKey]}/family`, reseed: seedFor }
}

/** 設計書 5 節の図のような家族（元・鶏肉・カレー風味 を見ている） */
const EXAMPLE: Def[] = [
  { key: 'root', title: '肉じゃが', author: 'はる', generation: 0 },
  {
    key: 'tori',
    title: '鶏肉の肉じゃが',
    author: 'みお',
    parent: 'root',
    generation: 1,
    changes: [ch('replaced', ['牛肉', '200g'], ['鶏肉', '200g'])],
  },
  {
    key: 'curry',
    title: '鶏肉・カレー風味',
    author: 'ゆう',
    parent: 'tori',
    generation: 2,
    changes: [ch('added', null, ['カレー粉', '小さじ2']), ch('removed', ['醤油', '大さじ3'], null)],
  },
  {
    key: 'mizu',
    title: '水分ひかえめ版',
    author: 'たく',
    parent: 'root',
    generation: 1,
    changes: [ch('changed', ['水', '400ml'], ['水', '300ml'])],
  },
  {
    key: 'shiro',
    title: '白だしの肉じゃが',
    author: 'なつ',
    parent: 'root',
    generation: 1,
    changes: [ch('replaced', ['醤油', '大さじ2'], ['白だし', '大さじ2'])],
  },
]

// ---------------------------------------------------------------- 画面の読み取り
/** 節のタイトルのリンク（「← 戻る」など、同じ行き先の別のリンクは除く） */
function nodeLinks(ctx: Ctx, id: number): HTMLElement[] {
  return ctx.buttons(/./).filter((l) => l.tagName === 'A' && ctx.hrefOf(l) === `/recipes/${id}` && !squash(l.textContent ?? '').startsWith('←'))
}
function nodeLink(ctx: Ctx, id: number): HTMLElement {
  const l = nodeLinks(ctx, id)[0]
  if (!l) throw new Error(`番号 ${id} の節のリンクが見つからない。画面の文字：${squash(ctx.text()).slice(0, 300)}`)
  return l
}
/** a が b より前（文書の順）にあるか */
const before = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
/** 各リンクの「そのリンクから、次のリンクの手前まで」の見える文字（空白なし）。最後は画面の終わりまで */
function segments(ctx: Ctx, links: HTMLElement[]): string[] {
  return links.map((a, i) => {
    const range = document.createRange()
    range.setStartBefore(a)
    const next = links[i + 1]
    if (next) range.setEndBefore(next)
    else range.setEnd(ctx.container, ctx.container.childNodes.length)
    const holder = document.createElement('div')
    holder.appendChild(range.cloneContents())
    return squash(visibleText(holder))
  })
}
const visibleTitles = (ctx: Ctx, defs: Def[], ids: Record<string, number>) =>
  defs.filter((d) => !d.deleted && nodeLinks(ctx, ids[d.key]).length > 0).map((d) => d.key)

// ---------------------------------------------------------------- FA13：木の表示
describe('FA13: 家系図の表示（木・見出し・今見ているレシピの印）', () => {
  it('見出しは「「○○」の家系図（N 件）」（○○＝いま見ているレシピ、N＝total）。ログインしなくても開ける', async () => {
    const api = createFakeApi()
    const { url } = build(api, EXAMPLE, 'curry')
    const ctx = await mountAt(url, { api })
    expect(ctx.pathname()).toBe(url) // ログイン画面へ移らない
    expect(ctx.has('「鶏肉・カレー風味」の家系図（5 件）')).toBe(true)
  })

  it('N は total のとおり（出している節の数ではない。事実とずれた数を仕込んでも、そのまま出る）', async () => {
    const api = createFakeApi()
    const { url } = build(api, EXAMPLE, 'curry', { total: 250 })
    const ctx = await mountAt(url, { api })
    expect(ctx.has('「鶏肉・カレー風味」の家系図（250 件）')).toBe(true)
    expect(ctx.has('（5 件）')).toBe(false)
  })

  it('節は親の下に子が付く順（親が先）に並び、どの節のタイトルも、そのレシピの詳細へのリンク', async () => {
    const api = createFakeApi()
    const { ids, url } = build(api, EXAMPLE, 'curry')
    const ctx = await mountAt(url, { api })
    const order = ['root', 'tori', 'curry', 'mizu', 'shiro'].map((k) => nodeLink(ctx, ids[k]))
    for (let i = 0; i + 1 < order.length; i++) expect(before(order[i], order[i + 1]), `節 ${i} の次`).toBe(true)
    for (const k of ['root', 'tori', 'curry', 'mizu', 'shiro']) {
      expect(squash(nodeLink(ctx, ids[k]).textContent ?? '')).toContain(squash(EXAMPLE.find((d) => d.key === k)!.title))
    }
  })

  it('節ごとに、作者の表示名と「何を変えたか」の 1 行（＋足した・−減らした・～置きかえ（牛肉 → 鶏肉））が出る', async () => {
    const api = createFakeApi()
    const { ids, url } = build(api, EXAMPLE, 'curry')
    const ctx = await mountAt(url, { api })
    const links = ['root', 'tori', 'curry', 'mizu', 'shiro'].map((k) => nodeLink(ctx, ids[k]))
    const [root, tori, curry, mizu, shiro] = segments(ctx, links)
    expect(root).toContain('はる')
    expect(tori).toContain('みお')
    expect(tori).toContain(`${tilde}置きかえ（牛肉${arrow}鶏肉）`)
    expect(curry).toContain('ゆう')
    expect(curry).toContain(`${plus}カレー粉`)
    expect(curry).toContain(`${minus}醤油`)
    expect(mizu).toContain('たく')
    expect(mizu).toContain(`${tilde}水`)
    expect(shiro).toContain('なつ')
    expect(shiro).toContain(`${tilde}置きかえ（醤油${arrow}白だし）`)
    // ほかの節の変更が、まぎれこまない
    expect(tori).not.toContain('カレー粉')
    expect(mizu).not.toContain('置きかえ')
  })

  it('元のレシピには「（元）」の印だけ（変更の 1 行は出さない）。ほかの節には付けない', async () => {
    const api = createFakeApi()
    const { ids, url } = build(api, EXAMPLE, 'curry')
    const ctx = await mountAt(url, { api })
    expect(count(squash(ctx.text()), '（元）')).toBe(1)
    const links = ['root', 'tori'].map((k) => nodeLink(ctx, ids[k]))
    const [root] = segments(ctx, links)
    expect(root).not.toContain('材料・手順は同じ')
    expect(root).not.toContain('手順を変えた')
  })

  it('今見ているレシピの節には「▶」の印を 1 つだけ付ける（色だけにしない）。見ているレシピを変えると印も動く', async () => {
    const api = createFakeApi()
    const { ids, url } = build(api, EXAMPLE, 'curry')
    const ctx = await mountAt(url, { api })
    expect(count(squash(ctx.text()), '▶')).toBe(1)
    expect(squash(ctx.text())).toContain('▶鶏肉・カレー風味')
    ctx.dispose()
    const other = await mountAt(`/recipes/${ids.mizu}/family`, { api })
    expect(count(squash(other.text()), '▶')).toBe(1)
    expect(squash(other.text())).toContain('▶水分ひかえめ版')
    expect(other.has('「水分ひかえめ版」の家系図')).toBe(true)
  })

  it('節のタイトルを押すと、そのレシピの詳細へ', async () => {
    const api = createFakeApi()
    const { ids, url } = build(api, EXAMPLE, 'curry')
    const ctx = await mountAt(url, { api })
    expect(ctx.has('の家系図')).toBe(true)
    await ctx.press(nodeLink(ctx, ids.mizu))
    expect(ctx.pathname()).toBe(`/recipes/${ids.mizu}`)
  })

  it('「← 戻る」は、そのレシピ（見ているレシピ）の詳細へ', async () => {
    const api = createFakeApi()
    const { ids, url } = build(api, EXAMPLE, 'curry')
    const ctx = await mountAt(url, { api })
    const back = ctx.get('← 戻る')
    expect(ctx.hrefOf(back)).toBe(`/recipes/${ids.curry}`)
    await ctx.press(back)
    expect(ctx.pathname()).toBe(`/recipes/${ids.curry}`)
  })

  it('スマホ幅でも、同じ内容が出る（幅の見た目は実機で確かめる）', async () => {
    const api = createFakeApi()
    const { ids, url } = build(api, EXAMPLE, 'curry')
    const ctx = await mountAt(url, { api, viewport: 'mobile' })
    expect(ctx.has('「鶏肉・カレー風味」の家系図（5 件）')).toBe(true)
    for (const k of ['root', 'tori', 'curry', 'mizu', 'shiro']) expect(nodeLinks(ctx, ids[k]).length).toBe(1)
  })

  it('ログインしている人にも、ログインなしと同じ木が出る。開いたままログアウトしても木は変わらず、失敗の文言も出ない', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const { ids, url } = build(api, EXAMPLE, 'curry')
    const ctx = await mountAt(url, { api, user: me })
    expect(ctx.pathname()).toBe(url)
    expect(visibleTitles(ctx, EXAMPLE, ids)).toHaveLength(5)
    await ctx.openMenu()
    await ctx.press('ログアウト')
    if (ctx.pathname() !== url) await ctx.router.push(url)
    await settle(6)
    expect(visibleTitles(ctx, EXAMPLE, ids)).toHaveLength(5)
    expect(ctx.has('読み込めませんでした')).toBe(false)
    expect(ctx.has('もう一度ログインしてください')).toBe(false)
  })
})

describe('FA13: 節の「何を変えたか」の 1 行', () => {
  it('種類ごとの言い方、3 つまで＋「ほか N 件」、手順だけ変えた・何も変えていない', async () => {
    const api = createFakeApi()
    const defs: Def[] = [
      { key: 'root', title: '元のカレー', generation: 0 },
      { key: 'add', title: '足しただけ', parent: 'root', generation: 1, changes: [ch('added', null, ['カレー粉', '小さじ2'])] },
      { key: 'rem', title: '減らしただけ', parent: 'root', generation: 1, changes: [ch('removed', ['醤油', '大さじ3'], null)] },
      { key: 'chg', title: '量を変えた', parent: 'root', generation: 1, changes: [ch('changed', ['砂糖', '大さじ2'], ['砂糖', '大さじ1'])] },
      {
        key: 'many',
        title: '変更が多い',
        parent: 'root',
        generation: 1,
        changes: [ch('added', null, ['ねぎ', '1 本']), ch('removed', ['しょうが', '1 片'], null), ch('changed', ['塩', '少々'], ['塩', 'ひとつまみ'])],
        moreChanges: 2,
      },
      { key: 'step', title: '手順だけ', parent: 'root', generation: 1, stepChanges: 2 },
      { key: 'same', title: '何も変えていない', parent: 'root', generation: 1 },
    ]
    const { ids, url } = build(api, defs, 'root')
    const ctx = await mountAt(url, { api })
    const keys = ['root', 'add', 'rem', 'chg', 'many', 'step', 'same']
    const segs = Object.fromEntries(keys.map((k, i) => [k, segments(ctx, keys.map((x) => nodeLink(ctx, ids[x])))[i]]))
    expect(segs.add).toContain(`${plus}カレー粉`)
    expect(segs.rem).toContain(`${minus}醤油`)
    expect(segs.chg).toContain(`${tilde}砂糖`)
    // 3 つまで出し、残りは「ほか N 件」
    expect(segs.many).toContain(`${plus}ねぎ`)
    expect(segs.many).toContain(`${minus}しょうが`)
    expect(segs.many).toContain(`${tilde}塩`)
    expect(segs.many).toContain('ほか2件')
    // 「ほか」は、残りがあるときだけ
    for (const k of ['add', 'rem', 'chg', 'step', 'same']) expect(segs[k], k).not.toContain('ほか')
    // 手順だけ変えた：「手順を変えた」。何も変えていない：「材料・手順は同じ」
    expect(segs.step).toContain('手順を変えた')
    expect(segs.step).not.toContain('材料・手順は同じ')
    expect(segs.same).toContain('材料・手順は同じ')
    expect(segs.same).not.toContain('手順を変えた')
    // 材料を変えた節は、そのどちらも言わない
    for (const k of ['add', 'rem', 'chg']) expect(segs[k], k).not.toContain('材料・手順は同じ')
  })

  it('変更の 1 行は仕込みのまま出す（画面は節どうしを比べない）：同じ中身の兄弟でも、それぞれの仕込みの言葉', async () => {
    const api = createFakeApi()
    const defs: Def[] = [
      { key: 'root', title: '元', generation: 0 },
      { key: 'a', title: '兄', parent: 'root', generation: 1, changes: [ch('added', null, ['みりん', '大さじ1'])] },
      { key: 'b', title: '弟', parent: 'root', generation: 1, changes: [] }, // 兄と同じ字を持たない
    ]
    const { ids, url } = build(api, defs, 'root')
    const ctx = await mountAt(url, { api })
    const [, a, b] = segments(ctx, ['root', 'a', 'b'].map((k) => nodeLink(ctx, ids[k])))
    expect(a).toContain(`${plus}みりん`)
    expect(b).not.toContain('みりん')
    expect(b).toContain('材料・手順は同じ')
  })
})

describe('FA13: 場所取り（削除されたレシピ）・切れた枝・多すぎるとき', () => {
  it('元が削除済み：先頭が「削除されたレシピ（元のレシピ）」（リンクなし）。その下の枝はそのまま出る', async () => {
    const api = createFakeApi()
    const defs: Def[] = [
      { key: 'root', title: '消えた元', generation: 0, deleted: true },
      { key: 'a', title: '残った子', author: 'みお', parent: 'root', generation: 1 },
      { key: 'b', title: '残った孫', author: 'ゆう', parent: 'a', generation: 2 },
    ]
    const { ids, url } = build(api, defs, 'b', { rootDeleted: true, total: 2 })
    const ctx = await mountAt(url, { api })
    expect(ctx.has('削除されたレシピ（元のレシピ）')).toBe(true)
    expect(nodeLinks(ctx, ids.root)).toHaveLength(0)
    expect(ctx.buttons(/./).some((l) => ctx.hrefOf(l) === `/recipes/${ids.root}`)).toBe(false)
    expect(before(ctx.exact('削除されたレシピ（元のレシピ）')[0] ?? ctx.containing('削除されたレシピ（元のレシピ）')[0], nodeLink(ctx, ids.a))).toBe(true)
    expect(nodeLinks(ctx, ids.a)).toHaveLength(1)
    expect(nodeLinks(ctx, ids.b)).toHaveLength(1)
    expect(ctx.has('null')).toBe(false)
    expect(ctx.has('undefined')).toBe(false)
  })

  it('途中が削除済み：その場所に「削除されたレシピ」（リンクなし）。その下の枝は、そのまま出る', async () => {
    const api = createFakeApi()
    const defs: Def[] = [
      { key: 'root', title: '元', generation: 0 },
      { key: 'gone', title: '消えた子', generation: 1, parent: 'root', deleted: true },
      { key: 'grand', title: '残った孫', author: 'ゆう', parent: 'gone', generation: 2 },
      { key: 'other', title: '別の子', author: 'たく', parent: 'root', generation: 1 },
    ]
    const { ids, url } = build(api, defs, 'grand', { total: 3 })
    const ctx = await mountAt(url, { api })
    expect(count(squash(ctx.text()), '削除されたレシピ')).toBe(1)
    expect(ctx.has('削除されたレシピ（元のレシピ）')).toBe(false) // 元は生きている
    expect(nodeLinks(ctx, ids.gone)).toHaveLength(0)
    for (const k of ['root', 'grand', 'other']) expect(nodeLinks(ctx, ids[k]), k).toHaveLength(1)
    // 孫は、場所取りの下（場所取りの文字のあと）
    const placeholder = ctx.containing('削除されたレシピ')[0]
    expect(before(placeholder, nodeLink(ctx, ids.grand))).toBe(true)
  })

  it('場所取りが 2 つあれば、2 つ出る', async () => {
    const api = createFakeApi()
    const defs: Def[] = [
      { key: 'root', title: '元', generation: 0 },
      { key: 'g1', title: 'x', generation: 1, parent: 'root', deleted: true },
      { key: 'g2', title: 'y', generation: 1, parent: 'root', deleted: true },
      { key: 'k1', title: '孫その 1', parent: 'g1', generation: 2 },
      { key: 'k2', title: '孫その 2', parent: 'g2', generation: 2 },
    ]
    const { url } = build(api, defs, 'k1')
    const ctx = await mountAt(url, { api })
    expect(count(squash(ctx.text()), '削除されたレシピ')).toBe(2)
  })

  it('truncated が真：一番下に「ほかにもアレンジがあります（全部で N 件）。表示しているのは一部です」', async () => {
    const api = createFakeApi()
    const { ids, url } = build(api, EXAMPLE, 'curry', { truncated: true, total: 250 })
    const ctx = await mountAt(url, { api })
    expect(ctx.has('ほかにもアレンジがあります（全部で 250 件）。表示しているのは一部です')).toBe(true)
    const note = ctx.containing('ほかにもアレンジがあります')[0]
    expect(before(nodeLink(ctx, ids.shiro), note)).toBe(true) // 最後の節より下
  })

  it('truncated が偽なら、件数がずれていても（total が節より多くても）出さない。真なら total が小さくても仕込みのまま出す', async () => {
    const api = createFakeApi()
    const off = build(api, EXAMPLE, 'curry', { truncated: false, total: 250 })
    const ctx = await mountAt(off.url, { api })
    expect(ctx.has('ほかにもアレンジがあります')).toBe(false)
    ctx.dispose()
    const api2 = createFakeApi()
    const on = build(api2, EXAMPLE, 'curry', { truncated: true, total: 5 })
    const ctx2 = await mountAt(on.url, { api: api2 })
    expect(ctx2.has('ほかにもアレンジがあります（全部で 5 件）。表示しているのは一部です')).toBe(true)
  })

  it('切れた枝：childCount が、いま見えている子より多い分を、親の節に「子 N 件」で出す。足りているときは出さない', async () => {
    const api = createFakeApi()
    const defs: Def[] = [
      { key: 'root', title: '元', generation: 0, childCount: 4 }, // 4 件のうち、見えているのは 1 件
      { key: 'a', title: '見えている子', parent: 'root', generation: 1, childCount: 1 }, // 子 1 件のうち、見えているのは 1 件
      { key: 'b', title: '見えている孫', parent: 'a', generation: 2, childCount: 0 },
    ]
    const { url } = build(api, defs, 'root', { truncated: true, total: 6 })
    const ctx = await mountAt(url, { api })
    const text = squash(ctx.text())
    expect(count(text, '子3件')).toBe(1) // 4 − 1
    expect(text.match(/子\d+件/g) ?? []).toEqual(['子3件']) // ほかの節には出ない（見えている孫は子 0）
  })

  it('childCount が見えている子と同じなら「子 N 件」は 1 つも出ない', async () => {
    const api = createFakeApi()
    const { url } = build(api, EXAMPLE, 'curry')
    const ctx = await mountAt(url, { api })
    expect(ctx.has('の家系図')).toBe(true)
    expect(squash(ctx.text()).match(/子\d+件/g) ?? []).toEqual([])
  })
})

describe('FA13: 世代・折りたたみ（世代 3 以降は閉じる。focus から元への道は最初から開く）', () => {
  /** 一本道：世代 0〜n */
  const chain = (n: number): Def[] =>
    Array.from({ length: n + 1 }, (_, i) => ({
      key: `c${i}`,
      title: `世代${i}のレシピ`,
      parent: i === 0 ? undefined : `c${i - 1}`,
      generation: i,
    }))

  it('元を見ているとき：世代 0〜2 は出て、世代 3 以降は隠れ、「さらに N 件を開く」（N＝隠れている節の数）が出る', async () => {
    const api = createFakeApi()
    const { ids, url } = build(api, chain(4), 'c0')
    const ctx = await mountAt(url, { api })
    for (const i of [0, 1, 2]) expect(nodeLinks(ctx, ids[`c${i}`]), `世代${i}`).toHaveLength(1)
    for (const i of [3, 4]) {
      expect(nodeLinks(ctx, ids[`c${i}`]), `世代${i}`).toHaveLength(0)
      expect(ctx.has(`世代${i}のレシピ`)).toBe(false)
    }
    expect(ctx.find('さらに 2 件を開く')).not.toBeNull()
  })

  it('深い世代を見ているとき：focus から元への道（先祖）は最初から開き、「さらに」のボタンも出ない', async () => {
    const api = createFakeApi()
    const { ids, url } = build(api, chain(4), 'c4')
    const ctx = await mountAt(url, { api })
    for (let i = 0; i <= 4; i++) expect(nodeLinks(ctx, ids[`c${i}`]), `世代${i}`).toHaveLength(1)
    expect(ctx.buttons(/さらに/)).toHaveLength(0)
    expect(count(squash(ctx.text()), '▶')).toBe(1)
  })

  it('道の外の深い節だけが隠れる：見ている世代 3 の子と、道に乗らない世代 3 のきょうだい', async () => {
    const api = createFakeApi()
    const defs: Def[] = [
      ...chain(3),
      { key: 'child', title: '見ているレシピの子', parent: 'c3', generation: 4 },
      { key: 'sib', title: '道に乗らない世代3', parent: 'c2', generation: 3 },
    ]
    const { ids, url } = build(api, defs, 'c3')
    const ctx = await mountAt(url, { api })
    for (let i = 0; i <= 3; i++) expect(nodeLinks(ctx, ids[`c${i}`]), `世代${i}`).toHaveLength(1)
    expect(nodeLinks(ctx, ids.child)).toHaveLength(0)
    expect(nodeLinks(ctx, ids.sib)).toHaveLength(0)
    expect(ctx.find('さらに 2 件を開く')).not.toBeNull()
  })

  it('「さらに N 件を開く」を押すと隠れていた節が出て、ボタンは消える', async () => {
    const api = createFakeApi()
    const { ids, url } = build(api, chain(4), 'c0')
    const ctx = await mountAt(url, { api })
    await ctx.press('さらに 2 件を開く')
    for (const i of [3, 4]) expect(nodeLinks(ctx, ids[`c${i}`]), `世代${i}`).toHaveLength(1)
    expect(ctx.buttons(/さらに/)).toHaveLength(0)
  })

  it('世代 5 以上の節には「第 N 世代」を書く。4 以下には書かない（N の数え方は設計書にない）', async () => {
    const api = createFakeApi()
    const { url } = build(api, chain(7), 'c7') // 道は全部開く
    const ctx = await mountAt(url, { api })
    expect(squash(ctx.text()).match(/第\d+世代/g) ?? []).toHaveLength(3) // 世代 5・6・7
  })

  it('一番深い 10 世代の一本道でも、全部の節が出て、画面は固まらない', async () => {
    const api = createFakeApi()
    const { ids, url } = build(api, chain(10), 'c10')
    const ctx = await mountAt(url, { api })
    expect(ctx.has('の家系図')).toBe(true)
    for (let i = 0; i <= 10; i++) expect(nodeLinks(ctx, ids[`c${i}`]), `世代${i}`).toHaveLength(1)
  })
})

// ---------------------------------------------------------------- FA15：キーボード・入力の印
describe('FA15: 「さらに N 件を開く」をキーボードで押したあとの入力の印', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })
  const chain = (n: number): Def[] =>
    Array.from({ length: n + 1 }, (_, i) => ({
      key: `c${i}`,
      title: `世代${i}のレシピ`,
      parent: i === 0 ? undefined : `c${i - 1}`,
      generation: i,
    }))

  it('押したボタンが消えても、印は body・ページ先頭へ飛ばず、開いた枝の最初のリンクへ置く', async () => {
    const api = createFakeApi()
    const { ids, url } = build(api, chain(5), 'c0')
    const ctx = await mountAt(url, { api })
    const btn = ctx.get('さらに 3 件を開く')
    btn.focus()
    expect(active()).toBe(btn)
    btn.click()
    await settle()
    expect(ctx.buttons(/さらに/)).toHaveLength(0) // ボタンは消えた
    expect(active()).not.toBe(document.body)
    expect(active()).toBe(nodeLink(ctx, ids.c3)) // 開いた枝の最初のリンク（世代 3）
    expect(active()?.tagName).toBe('A')
  })

  it('開いた枝が複数の節のとき、印は、新しく出た節のうち文書の順で最初のリンク', async () => {
    const api = createFakeApi()
    const defs: Def[] = [
      ...chain(3),
      { key: 'sib', title: '世代3のきょうだい', parent: 'c2', generation: 3 },
      { key: 'child', title: '世代4の子', parent: 'c3', generation: 4 },
    ]
    const { ids, url } = build(api, defs, 'c0')
    const ctx = await mountAt(url, { api })
    const btn = ctx.get('さらに 3 件を開く')
    btn.focus()
    btn.click()
    await settle()
    const revealed = ['c3', 'sib', 'child'].map((k) => nodeLink(ctx, ids[k]))
    const first = revealed.reduce((a, b) => (before(a, b) ? a : b))
    expect(active()).toBe(first)
  })

  it('印を移すときは preventScroll を付ける（画面が飛ばない）', async () => {
    const api = createFakeApi()
    const { url } = build(api, chain(5), 'c0')
    const ctx = await mountAt(url, { api })
    const btn = ctx.get('さらに 3 件を開く')
    btn.focus()
    const spy = vi.spyOn(HTMLElement.prototype, 'focus')
    spy.mockClear()
    btn.click()
    await settle(6)
    expect(spy.mock.calls.length).toBeGreaterThan(0)
    for (const call of spy.mock.calls) expect(call[0]).toEqual({ preventScroll: true })
  })

  it('押した時点で印がボタンになかった（そのあと別の場所をクリックしていた）ときは、印を奪わない', async () => {
    const api = createFakeApi()
    const { url } = build(api, chain(5), 'c0')
    const ctx = await mountAt(url, { api })
    const btn = ctx.get('さらに 3 件を開く')
    btn.focus()
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    ;(document.activeElement as HTMLElement | null)?.blur()
    btn.click()
    await settle()
    expect(ctx.buttons(/さらに/)).toHaveLength(0)
    expect(active()).toBe(document.body)
  })

  it('開いた枝のリンクは、どれも印を受けられる（キーボードで順に進める）', async () => {
    const api = createFakeApi()
    const { ids, url } = build(api, chain(5), 'c0')
    const ctx = await mountAt(url, { api })
    const btn = ctx.get('さらに 3 件を開く')
    btn.focus()
    btn.click()
    await settle()
    for (const i of [3, 4, 5]) {
      const a = nodeLink(ctx, ids[`c${i}`])
      a.focus()
      expect(active(), `世代${i}`).toBe(a)
    }
  })
})

// ---------------------------------------------------------------- 壊れた並び
describe('FA13: 壊れた並び（輪・親が見つからない節）でも固まらない。節は黙って消えず、1 回だけ出る', () => {
  /** 自由に nodes を仕込む。レシピは節の番号ぶん作る（詳細の読み込みが 404 にならないように） */
  function raw(api: FakeApi, nodeSpecs: { id: number; parentId: number | null; generation: number; title: string }[], focusId: number, extra: Partial<FamilyBody> = {}) {
    const me = api.users[0] ?? api.seedUser()
    const maxId = Math.max(...nodeSpecs.map((n) => n.id), focusId)
    while (api.recipes.length < maxId) api.seedRecipe({ author: me, title: `ダミー${api.recipes.length + 1}` })
    const nodes = nodeSpecs.map((n) => famNode({ id: n.id, parentId: n.parentId, generation: n.generation, title: n.title }))
    api.seedFamily(focusId, familyBody(nodes, { rootId: 1, focusId, ...extra }))
  }

  it('輪になった 2 節（親が互いを指す）：元は出て、輪の節も 1 回ずつ出る。固まらない', async () => {
    const api = createFakeApi()
    raw(
      api,
      [
        { id: 1, parentId: null, generation: 0, title: '元の肉じゃが' },
        { id: 2, parentId: 3, generation: 1, title: '輪の片方' },
        { id: 3, parentId: 2, generation: 1, title: '輪のもう片方' },
      ],
      1,
    )
    const ctx = await mountAt('/recipes/1/family', { api })
    expect(ctx.has('の家系図')).toBe(true)
    expect(ctx.has('読み込めませんでした')).toBe(false)
    for (const id of [1, 2, 3]) expect(nodeLinks(ctx, id), `節 ${id}`).toHaveLength(1)
  })

  it('自分が自分の親（輪の一番短い形）：固まらず、1 回だけ出る', async () => {
    const api = createFakeApi()
    raw(
      api,
      [
        { id: 1, parentId: null, generation: 0, title: '元の肉じゃが' },
        { id: 2, parentId: 2, generation: 1, title: '自分が親' },
      ],
      1,
    )
    const ctx = await mountAt('/recipes/1/family', { api })
    expect(ctx.has('の家系図')).toBe(true)
    for (const id of [1, 2]) expect(nodeLinks(ctx, id), `節 ${id}`).toHaveLength(1)
  })

  it('親が nodes にない節（切れた枝）：固まらず、元と並べて 1 回だけ出る', async () => {
    const api = createFakeApi()
    raw(
      api,
      [
        { id: 1, parentId: null, generation: 0, title: '元の肉じゃが' },
        { id: 2, parentId: 999, generation: 1, title: '親が見つからない節' },
        { id: 3, parentId: 2, generation: 2, title: 'その子' },
      ],
      1,
    )
    const ctx = await mountAt('/recipes/1/family', { api })
    expect(ctx.has('の家系図')).toBe(true)
    expect(ctx.has('読み込めませんでした')).toBe(false)
    for (const id of [1, 2, 3]) expect(nodeLinks(ctx, id), `節 ${id}`).toHaveLength(1)
  })

  it('元の節がない（rootId が nodes にない）：固まらず、ある節は出る', async () => {
    const api = createFakeApi()
    raw(
      api,
      [
        { id: 2, parentId: 1, generation: 1, title: '元がない子' },
        { id: 3, parentId: 2, generation: 2, title: '孫' },
      ],
      2,
    )
    const ctx = await mountAt('/recipes/2/family', { api })
    expect(ctx.has('の家系図')).toBe(true)
    expect(ctx.has('読み込めませんでした')).toBe(false)
    for (const id of [2, 3]) expect(nodeLinks(ctx, id), `節 ${id}`).toHaveLength(1)
  })

  it('nodes が空：固まらず、画面は開く（失敗の文言は出さない）', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    api.seedFamily(r.id, { rootId: r.id, rootDeleted: false, focusId: r.id, total: 0, truncated: false, nodes: [] })
    const ctx = await mountAt(`/recipes/${r.id}/family`, { api })
    expect(ctx.has('家系図')).toBe(true)
    expect(ctx.has('読み込めませんでした')).toBe(false)
  })
})

// ---------------------------------------------------------------- 失敗
describe('FA13: 失敗（見つからない・読み込めない）', () => {
  it('404（そのレシピがない）：「このレシピは見つかりませんでした」。「読み込めませんでした」とは言わない', async () => {
    const api = createFakeApi()
    const ctx = await mountAt('/recipes/999/family', { api })
    expect(ctx.has('このレシピは見つかりませんでした')).toBe(true)
    expect(ctx.has('読み込めませんでした')).toBe(false)
    expect(ctx.find('もう一度読み込む')).toBeNull()
  })

  it('番号でない URL（/recipes/abc/family）も「このレシピは見つかりませんでした」', async () => {
    const api = createFakeApi()
    const ctx = await mountAt('/recipes/abc/family', { api })
    expect(ctx.has('このレシピは見つかりませんでした')).toBe(true)
    expect(api.callsTo(anyFamily)).toHaveLength(0) // 読めない番号はサーバーに聞かない
  })

  it('code つきの 404（not_found）の返事も同じ', async () => {
    const api = createFakeApi()
    const { ids, url } = build(api, EXAMPLE, 'curry')
    api.replyError(isFamilyOf(ids.curry), 404, 'not_found', MSG.notFound)
    const ctx = await mountAt(url, { api })
    expect(ctx.has('このレシピは見つかりませんでした')).toBe(true)
  })

  type Fail = [string, (api: FakeApi, id: number) => unknown]
  const fails: Fail[] = [
    ['500', (api, id) => api.replyError(isFamilyOf(id), 500, 'server_error', MSG.server)],
    ['通信切れ', (api, id) => api.networkDown(isFamilyOf(id))],
    ['2xx なのに読めない返事（HTML）', (api, id) => api.replyHtml(isFamilyOf(id), 200)],
    ['4xx で code のない返事（HTML）', (api, id) => api.replyHtml(isFamilyOf(id), 404)],
    ['4xx で code のない JSON', (api, id) => api.replyWith(isFamilyOf(id), 404, { detail: '見つかりません' })],
    ['別の JSON の返事（{}）', (api, id) => api.replyWith(isFamilyOf(id), 200, {})],
    ['JSON の null', (api, id) => api.replyRaw(isFamilyOf(id), 200, 'null')],
    ['JSON の配列', (api, id) => api.replyRaw(isFamilyOf(id), 200, '[]')],
  ]
  it.each(fails)('%s：「読み込めませんでした」と「もう一度読み込む」（「見つかりませんでした」とは言わない）。押すと読み直せる', async (_n, fail) => {
    const api = createFakeApi()
    const { ids, url } = build(api, EXAMPLE, 'curry')
    fail(api, ids.curry)
    const ctx = await mountAt(url, { api })
    expect(ctx.has('読み込めませんでした')).toBe(true)
    expect(ctx.has('このレシピは見つかりませんでした')).toBe(false)
    await ctx.press('もう一度読み込む')
    expect(ctx.has('読み込めませんでした')).toBe(false)
    expect(nodeLinks(ctx, ids.mizu)).toHaveLength(1)
  })

  it('「もう一度読み込む」を続けて 2 回押しても、読み込みは 1 回だけ送る', async () => {
    const api = createFakeApi()
    const { ids, url } = build(api, EXAMPLE, 'curry')
    api.networkDown(isFamilyOf(ids.curry))
    const ctx = await mountAt(url, { api })
    const gate = api.hold(isFamilyOf(ids.curry))
    const retry = ctx.get('もう一度読み込む')
    retry.click()
    retry.click()
    await settle(6)
    expect(api.callsTo(anyFamily)).toHaveLength(2)
    gate.releaseAll()
    await settle(6)
    expect(nodeLinks(ctx, ids.mizu)).toHaveLength(1)
  })

  it('入力の印：「もう一度読み込む」が消えたら、見出しへ印を移す（body に飛ばない）', async () => {
    const api = createFakeApi()
    const { ids, url } = build(api, EXAMPLE, 'curry')
    api.networkDown(isFamilyOf(ids.curry))
    const ctx = await mountAt(url, { api })
    const retry = ctx.get('もう一度読み込む')
    retry.focus()
    retry.click()
    await settle(6)
    expect(ctx.find('もう一度読み込む')).toBeNull()
    expect(active()).not.toBe(document.body)
    expect(active()?.tagName).toMatch(/^H[1-3]$/)
    expect(active()?.textContent).toContain('の家系図')
  })

  it('待っている間に別の場所をクリックしたら、読み込めても印を奪わない', async () => {
    const api = createFakeApi()
    const { ids, url } = build(api, EXAMPLE, 'curry')
    api.networkDown(isFamilyOf(ids.curry))
    const ctx = await mountAt(url, { api })
    const gate = api.hold(isFamilyOf(ids.curry))
    const retry = ctx.get('もう一度読み込む')
    retry.focus()
    retry.click()
    await settle()
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    ;(document.activeElement as HTMLElement | null)?.blur()
    gate.release()
    await settle(6)
    expect(active()).toBe(document.body)
  })
})

// ---------------------------------------------------------------- 古い返事・離れる・2 回開く
describe('FA13: 古い返事・離れる・同じ画面を 2 回開く', () => {
  function twoFamilies(api: FakeApi) {
    const first = build(api, EXAMPLE, 'curry')
    const secondDefs: Def[] = [
      { key: 'root', title: 'ひじきの煮物', author: 'いと', generation: 0 },
      { key: 'kid', title: 'ひじきの炒め', author: 'まい', parent: 'root', generation: 1, changes: [ch('added', null, ['ごま', '少々'])] },
    ]
    const second = build(api, secondDefs, 'kid')
    return { first, second }
  }
  const noTraceOfFirst = (ctx: Ctx) => {
    for (const t of ['鶏肉・カレー風味', '水分ひかえめ版', '白だしの肉じゃが', 'はる', 'ゆう']) expect(ctx.has(t), t).toBe(false)
  }

  it('別のレシピへ移ったあとに、前の家系図の返事が遅れて届いても、画面は新しいほうのまま', async () => {
    const api = createFakeApi()
    const { first, second } = twoFamilies(api)
    const ctx = await mountAt('/', { api })
    const gate = api.hold(isFamilyOf(first.focusId))
    void ctx.router.push(first.url)
    await settle()
    expect(gate.pending).toBe(1)
    void ctx.router.push(second.url)
    await settle(6)
    expect(ctx.has('「ひじきの炒め」の家系図（2 件）')).toBe(true)
    gate.release() // 前の返事があとから届く
    await settle(8)
    expect(ctx.pathname()).toBe(second.url)
    expect(ctx.has('「ひじきの炒め」の家系図（2 件）')).toBe(true)
    expect(nodeLinks(ctx, second.ids.kid)).toHaveLength(1)
    noTraceOfFirst(ctx)
  })

  it('前の読み込みが遅れて失敗しても、新しい画面に赤い失敗の文言を出さない', async () => {
    const api = createFakeApi()
    const { first, second } = twoFamilies(api)
    const ctx = await mountAt('/', { api })
    const gate = api.hold(isFamilyOf(first.focusId))
    void ctx.router.push(first.url)
    await settle()
    void ctx.router.push(second.url)
    await settle(6)
    gate.fail()
    await settle(8)
    expect(ctx.has('読み込めませんでした')).toBe(false)
    expect(ctx.has('「ひじきの炒め」の家系図（2 件）')).toBe(true)
    expect(nodeLinks(ctx, second.ids.kid)).toHaveLength(1)
  })

  it('前のレシピの「見つからない（404）」が遅れて届いても、新しい画面に出さない', async () => {
    const api = createFakeApi()
    const { first, second } = twoFamilies(api)
    const ctx = await mountAt('/', { api })
    const gate = api.hold(isFamilyOf(first.focusId))
    void ctx.router.push(first.url)
    await settle()
    void ctx.router.push(second.url)
    await settle(6)
    gate.respond(404, { code: 'not_found', detail: MSG.notFound })
    await settle(8)
    expect(ctx.has('このレシピは見つかりませんでした')).toBe(false)
    expect(ctx.has('「ひじきの炒め」の家系図（2 件）')).toBe(true)
    expect(nodeLinks(ctx, second.ids.kid)).toHaveLength(1)
  })

  it('読み込み中に一覧へ離れたら、返事が届いても引き戻さず、何も出さない。失敗で届いても、赤い文言を出さない', async () => {
    const api = createFakeApi()
    const { first } = twoFamilies(api)
    const ctx = await mountAt('/', { api })
    const gate = api.hold(isFamilyOf(first.focusId), { times: 2 })
    void ctx.router.push(first.url)
    await settle()
    expect(gate.pending).toBe(1) // 家系図の読み込みが本当に始まっている
    await ctx.router.push('/')
    await settle(4)
    gate.release()
    await settle(8)
    expect(ctx.pathname()).toBe('/')
    expect(ctx.has('の家系図')).toBe(false)
    // 2 回目：離れたあとに通信切れ
    void ctx.router.push(first.url)
    await settle()
    expect(gate.pending).toBe(1)
    await ctx.router.push('/')
    await settle(4)
    gate.fail()
    await settle(8)
    expect(ctx.pathname()).toBe('/')
    expect(ctx.has('読み込めませんでした')).toBe(false)
  })

  it('同じ家系図を開き直したとき、最初に開いた画面の遅れた返事が来ても、木は 1 回だけ出る。遅れて失敗しても赤い文言を出さない', async () => {
    const api = createFakeApi()
    const { first } = twoFamilies(api)
    const ctx = await mountAt('/', { api })
    const gate = api.hold(isFamilyOf(first.focusId))
    void ctx.router.push(first.url)
    await settle()
    await ctx.router.push('/')
    await ctx.router.push(first.url)
    await settle(6)
    expect(nodeLinks(ctx, first.ids.mizu)).toHaveLength(1)
    gate.release()
    await settle(8)
    expect(nodeLinks(ctx, first.ids.mizu)).toHaveLength(1)
    expect(count(squash(ctx.text()), '▶')).toBe(1)

    // もう 1 回：遅れた返事が通信切れ（画面は 1 つずつ使う）
    ctx.dispose()
    const api2 = createFakeApi()
    const f2 = build(api2, EXAMPLE, 'curry')
    const ctx2 = await mountAt('/', { api: api2 })
    const gate2 = api2.hold(isFamilyOf(f2.focusId))
    void ctx2.router.push(f2.url)
    await settle()
    await ctx2.router.push('/')
    await ctx2.router.push(f2.url)
    await settle(6)
    gate2.fail()
    await settle(8)
    expect(ctx2.has('読み込めませんでした')).toBe(false)
    expect(nodeLinks(ctx2, f2.ids.mizu)).toHaveLength(1)
  })
})

// ---------------------------------------------------------------- FA14：別のタブで消された
describe('FA14: 家系図を開いたまま別のタブでレシピが削除された → 枝を押す', () => {
  it('詳細が 404 →「このレシピは見つかりませんでした」と一覧へのリンク（黙って何も起きない場面を作らない）', async () => {
    const api = createFakeApi()
    const { ids, url } = build(api, EXAMPLE, 'curry')
    const ctx = await mountAt(url, { api })
    expect(ctx.has('の家系図')).toBe(true)
    api.removeBehindTheScenes(ids.mizu) // 別のタブで消された
    await ctx.press(nodeLink(ctx, ids.mizu))
    expect(ctx.pathname()).toBe(`/recipes/${ids.mizu}`)
    expect(ctx.has('このレシピは見つかりませんでした')).toBe(true)
    expect(ctx.buttons(/一覧へ/).some((l) => ctx.hrefOf(l) === '/')).toBe(true)
  })

  it('次の読み込みでは、消えた節が場所取り「削除されたレシピ」（リンクなし）になる。下の枝はそのまま', async () => {
    const api = createFakeApi()
    const { ids, nodes, url } = build(api, EXAMPLE, 'curry')
    const ctx = await mountAt(url, { api })
    expect(nodeLinks(ctx, ids.tori)).toHaveLength(1)
    // 別のタブで「鶏肉の肉じゃが」が消され、サーバーの返事は場所取りに変わった（下の「鶏肉・カレー風味」は残る）
    api.removeBehindTheScenes(ids.tori)
    const after = nodes.map((n) =>
      n.id === ids.tori ? famNode({ id: n.id, parentId: n.parentId, deleted: true, generation: n.generation, childCount: n.childCount }) : n,
    )
    api.seedFamily(ids.curry, familyBody(after, { focusId: ids.curry, total: 4 }))
    await ctx.reload()
    expect(count(squash(ctx.text()), '削除されたレシピ')).toBe(1)
    expect(nodeLinks(ctx, ids.tori)).toHaveLength(0)
    expect(nodeLinks(ctx, ids.curry)).toHaveLength(1)
    expect(ctx.has('「鶏肉・カレー風味」の家系図（4 件）')).toBe(true)
  })

  it('見ているレシピ自身が別のタブで消されたら、次の読み込みで「このレシピは見つかりませんでした」', async () => {
    const api = createFakeApi()
    const { ids, url } = build(api, EXAMPLE, 'curry')
    const ctx = await mountAt(url, { api })
    api.removeBehindTheScenes(ids.curry)
    await ctx.reload()
    expect(ctx.has('このレシピは見つかりませんでした')).toBe(true)
    expect(ctx.has('読み込めませんでした')).toBe(false)
  })
})
