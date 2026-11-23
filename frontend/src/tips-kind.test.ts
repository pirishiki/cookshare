// 第 3 段階 3-2 の PR ③（画面）：リベンジの印（一覧の kind・詳細の arrange.kind・家系図の枝の kind）。SC92（SC18 の画面側）。
// 実装が守る名前の一覧は src/testing/tipsScenes.ts の先頭。仕様：docs/screen-design-stage3.md の 1 節（色と印）・2.1 節「リベンジの印」と 6 節の SC92。
// サーバーの決まり：docs/api-design-stage3.md の 3 節「arrange.kind（詳細）と枝の kind（家系図）」（null＝アレンジでない・"arrange"・"revenge"）。
// リベンジは印だけ（入口は作らない。2026-11-22 にユーザーが決定）。色の値は e2e（SC93）で測る。ここでは「文字の印」が出る・出ないを確かめる。
// 確かめる部品は ListView.vue・DetailView.vue・FamilyView.vue の印。「今までの出し方」の対は、壊れた値で画面を壊さない守り。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, squash, type Ctx } from './testing/harness'
import { createFakeApi, famNode, familyBody, type FakeApi } from './testing/fakeApi'
import { cardText } from './testing/listScenes'
import { byTestId, TP } from './testing/tipsScenes'
import { KIND_REVENGE_MARK } from './tipText'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

const REVENGE = squash(KIND_REVENGE_MARK)
const ARRANGE_LIST = squash('🌱 アレンジ版')
const ARRANGE_FAM = squash('🌱 アレンジ')

// 全マスの表（種類 5 通りの値 × 出す場所 3 つ）。各行：kind の仕込み（absent＝キーなし）・期待（印の名前）。
// 「知らない値」は 5 つ（文字のちがい・数・オブジェクト・空・真偽）。どれも「今までの出し方」
type Case = { label: string; has: boolean; kind?: unknown; expect: 'revenge' | 'arrange' | 'plain' | 'legacy' }
const CASES: Case[] = [
  { label: '"revenge"', has: true, kind: 'revenge', expect: 'revenge' },
  { label: '"arrange"', has: true, kind: 'arrange', expect: 'arrange' },
  { label: 'null（アレンジでない）', has: true, kind: null, expect: 'plain' },
  { label: 'キーなし', has: false, expect: 'legacy' },
  { label: '知らない値 "Revenge"', has: true, kind: 'Revenge', expect: 'legacy' },
  { label: '知らない値 7', has: true, kind: 7, expect: 'legacy' },
  { label: '知らない値 {}', has: true, kind: {}, expect: 'legacy' },
  { label: '知らない値 ""', has: true, kind: '', expect: 'legacy' },
  { label: '知らない値 true', has: true, kind: true, expect: 'legacy' },
]

describe('SC92：一覧の 1 件の kind', () => {
  it('9 通りの値を 1 つの一覧に並べる：リベンジ版は青紫の「🔁 リベンジ版」（橙の「アレンジ版」は出さない）、アレンジ版は今までどおり、アレンジでないものは印なし。壊れた値でも一覧は壊れず、今までの出し方', async () => {
    const api = createFakeApi()
    const au = api.seedUser()
    const titles = CASES.map((_c, i) => `レシピ${String(i + 1).padStart(2, '0')}`)
    CASES.forEach((c, i) =>
      api.seedRecipe({
        author: au,
        title: titles[i],
        // 本物のサーバーは、リベンジ版もアレンジ版も isArrangement を真で返す。null はアレンジでない
        isArrangement: c.expect !== 'plain',
        ...(c.has ? { kind: c.kind } : {}),
      }),
    )
    const ctx = await mountAt('/', { api })
    CASES.forEach((c, i) => {
      const card = cardText(ctx, titles[i])
      if (c.expect === 'revenge') {
        expect(card, `${c.label}：文字の印`).toContain(REVENGE)
        expect(card, `${c.label}：橙の印は出さない`).not.toContain('アレンジ版')
      } else if (c.expect === 'plain') {
        expect(card, `${c.label}：印なし`).not.toContain('アレンジ版')
        expect(card).not.toContain('リベンジ版')
      } else {
        expect(card, `${c.label}：今までの出し方`).toContain(ARRANGE_LIST)
        expect(card).not.toContain('リベンジ版')
      }
    })
    expect(ctx.has(titles[CASES.length - 1]), '最後の 1 件まで出ている（途中で壊れていない）').toBe(true)
  })

  // 2026-11-23（最初のレビューの任意 2）：同じ一覧の「🌱 アレンジ版」と同じく、絵文字は読み上げから外し、文字の「リベンジ版」だけを読ませる
  it('一覧のリベンジ版の印：🔁 は aria-hidden の中、「リベンジ版」の文字は読み上げに出る', async () => {
    const api = createFakeApi()
    const au = api.seedUser()
    api.seedRecipe({ author: au, title: 'リベンジ肉じゃが', isArrangement: true, kind: 'revenge' })
    const ctx = await mountAt('/', { api })
    const mark = ctx.container.querySelector<HTMLElement>('.card-mark-revenge')
    expect(mark, '印の要素').not.toBeNull()
    const hidden = Array.from(mark!.querySelectorAll('[aria-hidden="true"]')).map((e) => e.textContent)
    expect(hidden, '絵文字は読み上げから外す').toEqual(['🔁'])
    const spoken = Array.from(mark!.childNodes)
      .filter((n) => !(n instanceof HTMLElement && n.getAttribute('aria-hidden') === 'true'))
      .map((n) => n.textContent ?? '')
      .join('')
    expect(squash(spoken)).toBe('リベンジ版')
  })
})

describe('SC92：詳細の arrange.kind', () => {
  async function detailOf(c: Case) {
    const api = createFakeApi()
    const au = api.seedUser()
    const root = api.seedRecipe({ author: au, title: '元の肉じゃが' })
    const kid = api.seedRecipe({
      author: au,
      title: '子の肉じゃが',
      arrange: { parentRecipeId: root.id, parentTitle: '元の肉じゃが', rootRecipeId: root.id, generation: 1, ...(c.has ? { kind: c.kind } : {}) },
    })
    return mountAt(`/recipes/${kid.id}`, { api })
  }
  it.each(CASES)('$label：リベンジ版だけに、青紫の「🔁 リベンジ版」の文字の印（kind-mark）。それ以外には出ない。アレンジ元の行は今までどおり', async (c) => {
    const ctx = await detailOf(c)
    const mark = byTestId(ctx, TP.KIND)
    if (c.expect === 'revenge') {
      expect(mark, '印の要素（data-testid="kind-mark"）が出ている').not.toBeNull()
      expect(squash(mark!.textContent ?? '')).toContain(REVENGE)
      expect(ctx.has('🌱 アレンジ版'), '橙の印は出さない').toBe(false)
    } else {
      expect(mark, '印は出ない').toBeNull()
      expect(ctx.has('リベンジ版')).toBe(false)
    }
    expect(ctx.has('アレンジ元：'), 'アレンジ元の行は、どの値でも今までどおり').toBe(true)
    expect(ctx.has('子の肉じゃが')).toBe(true)
  })
})

describe('SC92：家系図の枝の kind', () => {
  /** 枝のタイトルから、その枝の 1 まとまり（ほかの枝のタイトルを含まない、いちばん外側の要素）の文字 */
  function nodeText(ctx: Ctx, title: string, others: string[]): string {
    let n: HTMLElement | null = ctx.exact(title)[0] ?? null
    if (!n) throw new Error(`枝「${title}」が出ていない。画面の文字：${squash(ctx.text()).slice(0, 200)}`)
    while (n.parentElement && others.every((o) => !(n!.parentElement!.textContent ?? '').includes(o))) n = n.parentElement
    return squash(n.textContent ?? '')
  }
  function build(api: FakeApi) {
    const au = api.seedUser()
    const names = ['ふじ', 'さくら', 'うめ', 'もも', 'かえで', 'すみれ', 'ひなぎく', 'あやめ', 'つつじ']
    const root = api.seedRecipe({ author: au, title: 'ルート' })
    const kids = CASES.map((_c, i) => api.seedRecipe({ author: au, title: names[i] }))
    const nodes = [
      famNode({ id: root.id, title: 'ルート', parentId: null, generation: 0, childCount: kids.length }),
      ...kids.map((k, i) => famNode({ id: k.id, title: names[i], parentId: root.id, generation: 1, ...(CASES[i].has ? { kind: CASES[i].kind } : {}) })),
    ]
    api.seedFamily(root.id, familyBody(nodes, { focusId: root.id }))
    return { root, names }
  }
  it('9 通りの値の枝：リベンジの枝は「🔁 リベンジ版」の文字（橙の「アレンジ」は出さない）。ほかの値は今までの「🌱 アレンジ」。元（ルート）には印がない', async () => {
    const api = createFakeApi()
    const { root, names } = build(api)
    const ctx = await mountAt(`/recipes/${root.id}/family`, { api })
    const all = ['ルート', ...names]
    CASES.forEach((c, i) => {
      const t = nodeText(ctx, names[i], all.filter((x) => x !== names[i]))
      if (c.expect === 'revenge') {
        expect(t, `${c.label}：文字の印`).toContain(REVENGE)
        expect(t, `${c.label}：橙の印は出さない`).not.toContain('アレンジ')
      } else {
        expect(t, `${c.label}：今までの出し方`).toContain(ARRANGE_FAM)
        expect(t).not.toContain('リベンジ')
      }
    })
    const rootText = nodeText(ctx, 'ルート', names)
    expect(rootText, '元には、アレンジの印もリベンジの印もない').not.toMatch(/アレンジ|リベンジ/)
  })
})
