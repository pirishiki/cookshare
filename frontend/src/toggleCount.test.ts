// ♡ の数の台帳（src/toggleCount.ts）の全マスの表。決まりの本体は docs/screen-design-social.md の 1 節の「数の読み直しの全マスの表」。
// 軸：R1 の結果 × R1 の届く順 × 次の押下の結果 × R2 の結果 × 状況 ＝ 3 × 4 × 5 × 3 × 3 ＝ 540 マス。
// ありえないマスは、classify の行（Row の impossible。理由の種類と言い回しは matrixRows.ts の検査を通る）にちょうど 1 つ当てる。
// 流すマスでは、台帳の答えを、実装とは別に書いた「答えの決まり」（下の expected）と比べる。数は「ちょうど」で縛る（ありえない 489・流す 51）。
// 2026-11-28（3-4 の画面の最初のレビュー M3）：前は `IMPOSSIBLE` の配列（hit の関数）で除いていて、「impossible」の欄を字で拾う検査の網から漏れていた
import { describe, it, expect } from 'vitest'
import { createCountLedger, isCount } from './toggleCount'
import { crossProduct, classify, type Row } from './testing/matrixRows'

const AXES = {
  r1: ['ok', 'fail', 'gone'],
  arrive: ['beforePress', 'afterPressBefore204', 'afterR2SentBeforeR2', 'afterR2'],
  press: ['none', '204', 'unsure', '429', '404'],
  r2: ['none', 'ok', 'fail'],
  where: ['here', 'left', 'changed'],
} as const
type Cell = { [K in keyof typeof AXES]: (typeof AXES)[K][number] }

const NOT_204 = ['unsure', '429', '404'] as const
const AFTER_R2 = ['afterR2SentBeforeR2', 'afterR2'] as const
const AWAY = ['left', 'changed'] as const
/** 行の表（設計書の「ありえない組み合わせ」の箇条と同じ。どのマスもちょうど 1 行に当たる） */
const ROWS: Row[] = [
  {
    name: '離れた・その場でログアウト × 次の押下がある',
    m: { where: AWAY, press: ['204', ...NOT_204] },
    impossible: '押せない：離れたあとは部品が外れて押せず、その場でログアウトしたあとはログインなしで、押してもログイン画面へ移るだけ（付け外しを送らない）（確かめ：「押すとログイン画面へ（要求も読み直しも送らない）」・「読み直しの間に離れた（別のレシピへ移った」）',
  },
  {
    name: '次の押下が失敗 × R2 を送る（この画面）',
    m: { where: ['here'], press: NOT_204, r2: ['ok', 'fail'] },
    impossible: '定義上ない：数の読み直しは 204 のあとにしか送らないので、次の押下が失敗なら R2 はない',
  },
  {
    name: '次に押さない × R2 を送る',
    m: { press: ['none'], r2: ['ok', 'fail'] },
    impossible: '定義上ない：数の読み直しは 204 のあとにしか送らないので、次に押さなければ R2 はない',
  },
  {
    name: '次の押下が 204 × R2 を送らない（この画面）',
    m: { where: ['here'], press: ['204'], r2: ['none'] },
    impossible: '定義上ない：次の押下が 204 なら、必ず数を読み直す（R2 を送る）',
  },
  {
    name: '次に押さない × R1 が押したあとに届く',
    m: { press: ['none'], r2: ['none'], arrive: ['afterPressBefore204', ...AFTER_R2] },
    impossible: '定義上ない：次に押さないなら、「次の押下のあと」「R2 の前・あと」という届く順がない',
  },
  {
    name: '次の押下が失敗 × R1 が R2 の前・あとに届く（この画面）',
    m: { where: ['here'], press: NOT_204, r2: ['none'], arrive: AFTER_R2 },
    impossible: '定義上ない：次の押下が失敗なら R2 を送らないので、「R2 の前・あと」という届く順がない',
  },
  { name: '流す：次に押さない（どの状況でも）', m: { press: ['none'], r2: ['none'], arrive: ['beforePress'] } },
  { name: '流す：次の押下が 204 で R2 を送る（この画面）', m: { where: ['here'], press: ['204'], r2: ['ok', 'fail'] } },
  { name: '流す：次の押下が失敗（この画面）', m: { where: ['here'], press: NOT_204, r2: ['none'], arrive: ['beforePress', 'afterPressBefore204'] } },
]

const INITIAL = 5
const R1_N = 7
const R2_N = 9

/** 台帳に、そのマスの出来事を順に入れる（離れたときは、呼ぶ側が返事を捨てるので入れない。人が変わっても入れる＝数は人によらない） */
function play(c: Cell) {
  const l = createCountLedger(INITIAL)
  const apply = c.where !== 'left'
  const s1 = l.stamp() // 1 回目の 204 のあとの読み直し
  const deliver = (seq: number, r: 'ok' | 'fail' | 'gone', n: number) => {
    if (!apply) return
    if (r === 'ok') l.learn(seq, n)
    else if (r === 'fail') l.fail(seq)
    else l.gone(seq)
  }
  const r1 = () => deliver(s1, c.r1, R1_N)
  if (c.arrive === 'beforePress') r1()
  if (c.press !== 'none') l.pressed()
  if (c.arrive === 'afterPressBefore204') r1()
  let s2 = 0
  if (c.press === '204') s2 = l.stamp()
  if (c.arrive === 'afterR2SentBeforeR2') r1()
  if (c.r2 !== 'none') deliver(s2, c.r2, R2_N)
  if (c.arrive === 'afterR2') r1()
  return { count: l.count(), note: l.note() }
}

/**
 * 答えの決まり（設計書の文をそのまま式にしたもの。台帳の作りは見ない）：
 *   数＝送った順がいちばんあとの成功（R2 の成功があれば R2、なければ R1 の成功、どちらもなければ最初の数）
 *   一言＝最後に送った読み直し（R2 を送ったなら R2、でなければ R1）が失敗し、その失敗が届いたあとに押していない
 */
function expected(c: Cell) {
  // 離れた：数も一言も変えない。人が変わった（その場でログアウト）：この画面と同じ（2026-11-28 にユーザーが決定。設計書の「状況」の行）
  if (c.where === 'left') return { count: INITIAL, note: false }
  const count = c.r2 === 'ok' ? R2_N : c.r1 === 'ok' ? R1_N : INITIAL
  const lastIsR2 = c.press === '204'
  let note: boolean
  if (lastIsR2) note = c.r2 === 'fail'
  else note = c.r1 === 'fail' && !(c.press !== 'none' && c.arrive === 'beforePress') // R1 の失敗が押す前に届いたら、押したので消える
  return { count, note }
}

describe('♡ の数の台帳：全マスの表', () => {
  const cells = crossProduct(AXES) as Cell[]
  const { unmatched, multi, unusedRows, byRow } = classify(cells, ROWS)
  const runRows = ROWS.filter((r) => !r.impossible)
  const playable = runRows.flatMap((r) => byRow.get(r.name)!) as Cell[]
  it('マスは 540・ありえないは 489・流すのは 51（ちょうど）。どのマスもちょうど 1 行に当たり、使われない行はない', () => {
    expect(cells).toHaveLength(540)
    expect(unmatched).toEqual([])
    expect(multi).toEqual([])
    expect(unusedRows).toEqual([])
    expect(cells.length - playable.length).toBe(489)
    expect(playable).toHaveLength(51)
  })
  it.each(playable.map((c) => [JSON.stringify(c), c] as const))('%s', (_name, c) => {
    expect(play(c)).toEqual(expected(c))
  })
})

describe('♡ の数の台帳：表の外の決まり', () => {
  it('最初の数の形が外れていれば出さない（null）。成功が来れば、その数を出す', () => {
    for (const bad of [-1, 1.5, '3', null, undefined, NaN, Infinity]) {
      const l = createCountLedger(bad)
      expect(l.count(), String(bad)).toBeNull()
      l.learn(l.stamp(), 4)
      expect(l.count(), String(bad)).toBe(4)
    }
    expect(createCountLedger(0).count(), '0 は出す').toBe(0)
  })

  it('読み直しの数の形が外れていたら、読めない返事として失敗と同じ（数は変えず一言）', () => {
    const l = createCountLedger(5)
    l.learn(l.stamp(), '9')
    expect(l.count()).toBe(5)
    expect(l.note()).toBe(true)
  })

  it('古い読み直しの成功は、新しい読み直しの失敗の一言を消さない。新しい成功は消す', () => {
    const l = createCountLedger(5)
    const a = l.stamp()
    const b = l.stamp()
    l.fail(b)
    l.learn(a, 6)
    expect([l.count(), l.note()]).toEqual([6, true])
    const c = l.stamp()
    l.learn(c, 8)
    expect([l.count(), l.note()]).toEqual([8, false])
  })

  it('isCount は 0 以上の整数だけ真', () => {
    expect([0, 1, 1000].every(isCount)).toBe(true)
    expect([-1, 0.5, '1', null, NaN].some(isCount)).toBe(false)
  })
})
