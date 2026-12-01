// 3-6 の画面：人の一覧（views/FollowListView.vue）の「押した操作が終わったときの印の行き先」の全マス（SC126・分かれ道 G23・G26・G27）。
// 決まりの本体は docs/screen-design-social.md の 3 節「人の一覧」の箇条（行き先は上から順に当てはまる最初のもの 1〜7）。
// 再レビューで「印の行き先のマスにテストがない」が続いた（3〜6 回目）ので、1 本ずつ足すのをやめ、
// 「出来事 × 結果 × 状況」の全部の組み合わせを機械で作り、ありえないものは理由つきの表に書いて、残りを全部試す（チェックリスト共通 2・決まりの厳守 8）。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, click, squash, type Ctx } from './testing/harness'
import { isPeopleGet, type FakeApi, type FakeUser } from './testing/fakeApi'
import { followWorld, peopleUrl, userUrl } from './testing/followScenes'
import { USER_GONE, PEOPLE_LOAD_FAIL, BACK_TO_USER } from './followText'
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
/**
 * 状況（返事を待つ間に起きたこと）。設計書の「移すのは、押したときの控えがあり、そのあと別の場所を押しておらず、印が行き場を失っているときだけ。
 * :id・種類が変わったら前の操作の控えは捨てる」の条件を、1 つずつ外した値で全部覆う（再レビュー 7 回目：軸の外に :id・Tab・控えなしが残ったため）
 *   S0 印が行き場を失った（押したボタンが外れたのと同じ。条件が全部そろう）
 *   S1 別の場所を押した（pointerdown のあと印が外れた）
 *   S2 Tab で別の場所（戻るリンク）へ印を動かした（印は行き場を失っていない）
 *   S3 押したとき印がボタンになかった（控えがない。そのあと印は外れたまま）
 *   S4 :id だけ変わった（/users/A/followers → /users/B/followers）
 *   S5 種類だけ変わった（/users/A/followers → /users/A/following）
 */
const SITUATIONS = ['S0', 'S1', 'S2', 'S3', 'S4', 'S5'] as const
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
type Target = 'stay' | 'other' | 'gone' | 'loadRetry' | 'bandRetry' | 'heading' | 'firstAdded' | 'more'
function expected(e: Ev, r: Res, s: Sit): Target {
  if (s === 'S2') return 'other' // 印は行き場を失っていない：動かした先のまま
  if (s !== 'S0') return 'stay' // 別の場所を押した・控えがない・:id や種類が変わった：印を動かさない（外れたまま）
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
async function arrange(e: Ev): Promise<{ ctx: Ctx; people: FakeUser[]; t: FakeUser; t2: FakeUser; gate: ReturnType<FakeApi['hold']>; button: HTMLElement }> {
  const w = followWorld()
  const people = seedPeople(w.api, w.t, PAGE * 3)
  w.api.seedFollow(w.api.seedUser(), w.t2) // :id が変わった先（S4）にも行がある
  w.api.seedFollow(w.t, w.api.seedUser()) // 種類が変わった先（S5）にも行がある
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
  return { ctx, people, t: w.t, t2: w.t2, gate, button }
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

function describeFocus(ctx: Ctx, people: FakeUser[], other: HTMLElement | null): Target | string {
  const a = document.activeElement as HTMLElement | null
  if (!a || a === document.body) return 'stay'
  if (other !== null && a === other) return 'other'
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
    // 4 × 6 × 6 = 144 から、先頭の読み込み 2 つ × 重なり 2 つ × 状況 6 つ = 24 を除く
    expect(table.byRow.get('先頭からの読み込みの重なり')).toHaveLength(24)
    expect(CELLS).toHaveLength(120)
  })
  it('期待の関数は、行き先の 8 種類（とそのまま・動かした先のまま）を全部使う（使わない枝が残っていない）', () => {
    const used = new Set(CELLS.map((c) => expected(c.e, c.r, c.s)))
    expect([...used].sort()).toEqual(['bandRetry', 'firstAdded', 'gone', 'heading', 'loadRetry', 'more', 'other', 'stay'])
  })
})

describe('SC126：押した操作が終わったときの印の行き先（全マス）', () => {
  it.each(CELLS.map((c) => [c.key, c] as const))('%s', async (_k, c) => {
    const { ctx, people, t, t2, gate, button } = await arrange(c.e)
    if (c.s !== 'S3') button.focus() // S3：印は body のまま押す（キーボードでなく、印の付かない押し方）
    click(button)
    await settle(4)
    expect(gate.pending, '前提：返事が止まっている').toBe(1)
    let other: HTMLElement | null = null
    if (c.s === 'S1') {
      // 別の場所（文字だけの所）を押した：印は body に移る。その印を、終わったときに奪わない
      const elsewhere = ctx.container.querySelector('h1')!.parentElement!
      elsewhere.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      button.blur()
    } else if (c.s === 'S2') {
      other = ctx.get(BACK_TO_USER) // Tab で戻るリンクへ（押していないので pointerdown はない）
      other.focus()
    } else if (c.s === 'S4' || c.s === 'S5') {
      button.blur() // 印も行き場を失っている（:id・種類の変更だけが、印を動かさない理由になる）
      await ctx.router.push(c.s === 'S4' ? peopleUrl(t2, 'followers') : peopleUrl(t, 'following'))
      await settle(12)
      expect(ctx.pathname(), '前提：移った').toBe(c.s === 'S4' ? peopleUrl(t2, 'followers') : peopleUrl(t, 'following'))
      ;(document.activeElement as HTMLElement | null)?.blur?.()
    } else {
      button.blur() // S0：印が行き場を失った（押したボタンが書きかえで外れたのと同じ）。S3 は もとから body
    }
    reply(gate, c.e, c.r, people)
    await settle(12)
    expect(describeFocus(ctx, people, other)).toBe(expected(c.e, c.r, c.s))
  })
})

// ---------------------------------------------------------------- 表の外の出来事（E6 押せない間の押下。ほかの 2 つの形は follow-list.test.ts の SC126）
describe('SC126：返事を待つ間の、ほかの出来事', () => {
  it('S1 の別の形：別の場所を押したのが mousedown だけ（pointerdown のない古い押し方）でも、印を奪わない（focus.ts は両方を数える。再レビュー 8 回目の小さい 2）', async () => {
    const { ctx, people, gate, button } = await arrange('E3')
    button.focus()
    click(button)
    await settle(4)
    expect(gate.pending, '前提').toBe(1)
    ctx.container.querySelector('h1')!.parentElement!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    button.blur()
    reply(gate, 'E3', 'R1', people)
    await settle(12)
    expect(describeFocus(ctx, people, null)).toBe('stay')
  })
  it('E6：「先頭から読み直す」の最中に「もっと見る」を押した（キーボード。押せない間）：何もせず、読み直しが終わると印は見出しへ（G26）', async () => {
    const { ctx, people, gate, button } = await arrange('E2')
    button.focus()
    click(button)
    await settle(4)
    expect(gate.pending, '前提').toBe(1)
    // 読んでいる間は文言が「読み込んでいます…」に変わるので、印（data-testid）で探す（4-1 の画面の小さい C-F7）
    const more = ctx.container.querySelector<HTMLElement>('[data-testid="people-more"]')!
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
