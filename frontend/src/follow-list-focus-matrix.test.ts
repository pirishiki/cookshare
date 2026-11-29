// 3-6 の画面：人の一覧（views/FollowListView.vue）の「押した操作が終わったときの印の行き先」の全マス（SC126・分かれ道 G23・G26・G27）。
// 決まりの本体は docs/screen-design-social.md の 3 節「人の一覧」の箇条（行き先は上から順に当てはまる最初のもの 1〜7）。
// 再レビューで「印の行き先のマスにテストがない」が続いた（3〜6 回目）ので、1 本ずつ足すのをやめ、
// 「出来事 × 結果 × 状況」の全部の組み合わせを機械で作り、ありえないものは理由つきの表に書いて、残りを全部試す（チェックリスト共通 2・決まりの厳守 8）。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, click, squash, type Ctx } from './testing/harness'
import { isPeopleGet, type FakeApi, type FakeUser } from './testing/fakeApi'
import { followWorld, peopleUrl, userUrl } from './testing/followScenes'
import { USER_GONE, PEOPLE_LOAD_FAIL } from './followText'
import { MINE_MORE, MINE_MORE_FAIL, MINE_RETRY, MINE_RELOAD } from './mineText'
import { classify, crossProduct, type Cell, type Row } from './testing/matrixRows'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

const PAGE = 20
const T0 = Date.parse('2026-11-09T09:00:00Z')

// ---------------------------------------------------------------- 軸
/** 出来事：押した操作（E1 最初の読み込みの失敗の「もう一度読む」・E2 先頭から読み直す・E3 もっと見る・E4 続きの失敗の帯の「もう一度読む」） */
const EVENTS = ['E1', 'E2', 'E3', 'E4'] as const
/** 結果：R1 読めて続きあり・R2 読めて続きなし・R3 重なりだけ（足した行 0）で続きあり・R3n 重なりだけで続きなし・R4 失敗（500）・R5 404 */
const RESULTS = ['R1', 'R2', 'R3', 'R3n', 'R4', 'R5'] as const
/** 状況：S0 返事を待つ間に印が行き場を失った（押したボタンが外れたのと同じ）・S1 返事を待つ間に別の場所を押した */
const SITUATIONS = ['S0', 'S1'] as const
type Ev = (typeof EVENTS)[number]
type Res = (typeof RESULTS)[number]
type Sit = (typeof SITUATIONS)[number]
const isHead = (e: Ev) => e === 'E1' || e === 'E2'

/** 表の行（testing/matrixRows.ts の classify で、全部のマスがちょうど 1 行に入るかを見る）。ありえない行は、種類つきの理由で書く（黙って除かない） */
const ROWS: Row[] = [
  { name: '先頭からの読み込み', m: { 出来事: ['E1', 'E2'], 結果: ['R1', 'R2', 'R4', 'R5'] } },
  { name: '続きの読み込み', m: { 出来事: ['E3', 'E4'] } },
  {
    name: '先頭からの読み込みの重なり',
    m: { 出来事: ['E1', 'E2'], 結果: ['R3', 'R3n'] },
    impossible: '定義上ない：先頭からの読み込みは前の行を捨てて置き換えるので、「重なりだけ（足した行 0）」という返事の意味が成り立たない（重なりは続きの返事にだけある）',
  },
]
const table = classify(crossProduct({ 出来事: EVENTS, 結果: RESULTS, 状況: SITUATIONS }), ROWS, { timed: [], untimed: ['出来事', '結果', '状況'] })

/** 印の行き先（設計書の箇条 1〜7 を、そのまま写したもの。コードからは写さない） */
type Target = 'stay' | 'gone' | 'loadRetry' | 'bandRetry' | 'heading' | 'firstAdded' | 'more'
function expected(e: Ev, r: Res, s: Sit): Target {
  if (s === 'S1') return 'stay' // 別の場所を押したなら印を奪わない（focus.ts の控え）
  if (r === 'R5') return 'gone' // 1
  if (r === 'R4') return isHead(e) ? 'loadRetry' : 'bandRetry' // 2・3（先頭の失敗は読み込みの失敗の画面、続きの失敗は帯）
  if (isHead(e)) return 'heading' // 4（先頭からの読み込みが読めた＝G27）
  if (r === 'R1' || r === 'R2') return 'firstAdded' // 5
  if (r === 'R3') return 'more' // 6
  return 'heading' // 7
}

const toCase = (c: Cell) => ({ e: c.出来事 as Ev, r: c.結果 as Res, s: c.状況 as Sit, key: `${c.出来事}×${c.結果}×${c.状況}` })
const CELLS = ROWS.filter((r) => r.impossible === undefined).flatMap((r) => table.byRow.get(r.name)!.map(toCase))

// ---------------------------------------------------------------- 場面の部品
function seedPeople(api: FakeApi, t: FakeUser, n: number): FakeUser[] {
  const people: FakeUser[] = []
  for (let i = 1; i <= n; i++) {
    const p = api.seedUser({ displayName: `人${String(i).padStart(2, '0')}` })
    api.seedFollow(p, t, { atMs: T0 + i * 1000 })
    people.push(p)
  }
  return people.reverse() // 新しい順
}
const item = (p: FakeUser) => ({ id: p.id, displayName: p.displayName, followedAt: '2026-11-09T09:00:00Z' })

/** 押す前の画面を作り、押すボタンと、止めた返事の口を返す */
async function arrange(e: Ev): Promise<{ ctx: Ctx; people: FakeUser[]; t: FakeUser; gate: ReturnType<FakeApi['hold']>; button: HTMLElement }> {
  const w = followWorld()
  const people = seedPeople(w.api, w.t, PAGE * 3)
  if (e === 'E1') w.api.replyWith(isPeopleGet('followers', w.t.id), 500, { code: 'x', detail: 'x' }, { times: 1 })
  const ctx = await mountAt(peopleUrl(w.t, 'followers'), { api: w.api, user: w.me })
  if (e === 'E1') expect(ctx.has(PEOPLE_LOAD_FAIL), '前提：最初の読み込みが失敗').toBe(true)
  if (e === 'E4') {
    w.api.replyWith(isPeopleGet('followers', w.t.id, true), 500, { code: 'x', detail: 'x' }, { times: 1 })
    await ctx.press(ctx.get(MINE_MORE))
    await settle(6)
    expect(ctx.has(MINE_MORE_FAIL), '前提：続きの失敗の帯').toBe(true)
  }
  const gate = w.api.hold(isPeopleGet('followers', w.t.id, !isHead(e)))
  const button = ctx.get(e === 'E2' ? MINE_RELOAD : e === 'E3' ? MINE_MORE : MINE_RETRY)
  return { ctx, people, t: w.t, gate, button }
}

/** 止めた返事を、結果どおりに返す */
function reply(gate: ReturnType<FakeApi['hold']>, e: Ev, r: Res, people: FakeUser[]) {
  if (r === 'R4') return gate.respond(500, { code: 'x', detail: 'x' })
  if (r === 'R5') return gate.respond(404, { code: 'not_found', detail: 'x' })
  const page = isHead(e)
    ? people.slice(0, PAGE) // 先頭：新しい 20 人
    : r === 'R3' || r === 'R3n'
      ? people.slice(0, 2) // 重なりだけ（もう出ている人）
      : people.slice(PAGE, PAGE * 2) // 続き：次の 20 人
  gate.respond(200, { items: page.map(item), nextBefore: r === 'R1' || r === 'R3' ? '1762678800-1' : null })
}

function describeFocus(ctx: Ctx, people: FakeUser[]): Target | string {
  const a = document.activeElement as HTMLElement | null
  if (!a || a === document.body) return 'stay'
  const text = squash(a.textContent ?? '')
  if (a.tagName === 'H1') return 'heading'
  if (text === squash(USER_GONE)) return 'gone'
  if (a.getAttribute('href') === userUrl(people[PAGE])) return 'firstAdded'
  if (text === squash(MINE_MORE)) return 'more'
  if (text === squash(MINE_RETRY)) return ctx.has(MINE_MORE_FAIL) ? 'bandRetry' : 'loadRetry'
  return `${a.tagName}:${text}`
}

// ---------------------------------------------------------------- 表そのものの確かめ
describe('SC126：印の行き先の全マスの表', () => {
  it('全部のマスが、ちょうど 1 つの行に入る（入らない・2 つに入る・使わない行がない）。試すマスの数はちょうど', () => {
    expect(table.unmatched, '行に入らないマス').toEqual([])
    expect(table.multi, '2 つの行に入るマス').toEqual([])
    expect(table.unusedRows, '使わない行').toEqual([])
    // 4 × 6 × 2 = 48 から、先頭の読み込み 2 つ × 重なり 2 つ × 状況 2 つ = 8 を除く
    expect(table.byRow.get('先頭からの読み込みの重なり')).toHaveLength(8)
    expect(CELLS).toHaveLength(40)
  })
  it('期待の関数は、行き先の 7 種類（とそのまま）を全部使う（使わない枝が残っていない）', () => {
    const used = new Set(CELLS.map((c) => expected(c.e, c.r, c.s)))
    expect([...used].sort()).toEqual(['bandRetry', 'firstAdded', 'gone', 'heading', 'loadRetry', 'more', 'stay'])
  })
})

describe('SC126：押した操作が終わったときの印の行き先（全マス）', () => {
  it.each(CELLS.map((c) => [c.key, c] as const))('%s', async (_k, c) => {
    const { ctx, people, gate, button } = await arrange(c.e)
    button.focus()
    click(button)
    await settle(4)
    expect(gate.pending, '前提：返事が止まっている').toBe(1)
    if (c.s === 'S1') {
      // 別の場所（文字だけの所）を押した：印は body に移る。その印を、終わったときに奪わない
      const elsewhere = ctx.container.querySelector('h1')!.parentElement!
      elsewhere.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      button.blur()
    } else {
      button.blur() // 印が行き場を失った（押したボタンが書きかえで外れたのと同じ）
    }
    reply(gate, c.e, c.r, people)
    await settle(12)
    expect(describeFocus(ctx, people)).toBe(expected(c.e, c.r, c.s))
  })
})

// ---------------------------------------------------------------- 表の外の出来事（E5 :id・種類が変わる・E6 押せない間の押下）
describe('SC126：返事を待つ間の、ほかの出来事', () => {
  it('E5：「先頭から読み直す」の返事を待つ間に別の一覧へ移った：前の操作の返事が届いても、新しい画面の印を動かさない', async () => {
    const { ctx, t, gate, button } = await arrange('E2')
    button.focus()
    click(button)
    await settle(4)
    expect(gate.pending, '前提').toBe(1)
    await ctx.router.push(peopleUrl(t, 'following'))
    await settle(12)
    gate.release()
    await settle(12)
    expect(document.activeElement?.tagName, '前の控えで見出しへ飛ばない').not.toBe('H1')
  })
  it('E6：「先頭から読み直す」の最中に「もっと見る」を押した（キーボード。押せない間）：何もせず、読み直しが終わると印は見出しへ（G26）', async () => {
    const { ctx, people, gate, button } = await arrange('E2')
    button.focus()
    click(button)
    await settle(4)
    expect(gate.pending, '前提').toBe(1)
    const more = ctx.get(MINE_MORE)
    more.focus()
    more.click()
    await settle(4)
    expect(gate.pending, '押せない間の「もっと見る」は読まない').toBe(1)
    more.blur()
    reply(gate, 'E2', 'R1', people)
    await settle(12)
    expect(document.activeElement?.tagName).toBe('H1')
  })
})
