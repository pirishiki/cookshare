// ♡ の数の台帳（src/toggleCount.ts）と、離れたときの決まり（src/mineToggle.ts の countStep）の全マスの表。決まりの本体は docs/screen-design-social.md の 1 節の「数の読み直しの全マスの表」。
// 軸：R1 の結果 × R1 の届く順 × 次の押下の結果 × R2 の結果 × 状況 ＝ 3 × 4 × 5 × 3 × 5 ＝ 900 マス。
// ありえないマスは、classify の行（Row の impossible。理由の種類と言い回しは matrixRows.ts の検査を通る）にちょうど 1 つ当てる。
// 流すマスでは、台帳と countStep の答えを、実装とは別に書いた「答えの決まり」（下の expected）と比べる。数は「ちょうど」で縛る（ありえない 699・流す 201）。
// 2026-11-28（3-4 の画面の最初のレビュー M3）：前は `IMPOSSIBLE` の配列（hit の関数）で除いていて、「impossible」の欄を字で拾う検査の網から漏れていた
// 2026-11-28（再レビュー 2 回目の R2・R3）：押している最中に離れる・ログアウトする状況を足した（前は「204 なら必ず R2」で、押している最中に離れて
// 204 のあと読み直さないマスを除いていた）。離れたマスの期待も、play の中で自分と比べるのをやめ、expected が「離れる前に届いた返事だけ」で書く
import { describe, it, expect } from 'vitest'
import { createCountLedger, isCount } from './toggleCount'
import { countStep } from './mineToggle'
import { crossProduct, classify, type Row } from './testing/matrixRows'

const AXES = {
  r1: ['ok', 'fail', 'gone'],
  arrive: ['beforePress', 'afterPressBefore204', 'afterR2SentBeforeR2', 'afterR2'],
  press: ['none', '204', 'unsure', '429', '404'],
  r2: ['none', 'ok', 'fail'],
  // left・changed：次の押下の返事のあと（R2 を送ったあと）に離れた・ログアウトした（次に押さないなら、最初の 204 のすぐあと）。
  // leftWhilePressing・changedWhilePressing：次の押下を送った直後（その返事の前。R1 がまだ届いていなければ、その前）に離れた・ログアウトした
  where: ['here', 'left', 'leftWhilePressing', 'changed', 'changedWhilePressing'],
} as const
type Cell = { [K in keyof typeof AXES]: (typeof AXES)[K][number] }

const NOT_204 = ['unsure', '429', '404'] as const
const AFTER_R2 = ['afterR2SentBeforeR2', 'afterR2'] as const
const WHILE = ['leftWhilePressing', 'changedWhilePressing'] as const
const NOT_WHILE = ['here', 'left', 'changed'] as const
const LEFT = ['left', 'leftWhilePressing'] as const
/** 時点の言い回し（理由に入れる）。状況・届く順がいつのものか */
const AT_WHERE = '状況は、離れる・ログアウトした時点（返事のあと、または押した直後）'
const AT_ARRIVE = '届く順は、R1 の返事が届いた時点と、次の押下・R2 の時点の前後'
/**
 * 行の表（設計書の「ありえない組み合わせ」の箇条と同じ。どのマスもちょうど 1 行に当たる）。
 * 状況（where）の 5 つの値の時点は、上の AXES のコメントのとおり
 */
const ROWS: Row[] = [
  {
    name: '次の押下が失敗 × R2 を送る',
    m: { press: NOT_204, r2: ['ok', 'fail'] },
    impossible: `定義上ない：数の読み直しは 204 のあとにしか送らないので、次の押下が失敗なら R2 はない（時点：どの状況・届く順でも、R2 を送るのは 204 が届いた時点だけ。${AT_WHERE}）`,
  },
  {
    name: '次に押さない × R2 を送る',
    m: { press: ['none'], r2: ['ok', 'fail'] },
    impossible: `定義上ない：数の読み直しは 204 のあとにしか送らないので、次に押さなければ R2 はない（時点：どの状況・届く順でも、R2 を送るのは次の押下の 204 が届いた時点だけ。${AT_WHERE}）`,
  },
  {
    name: '次に押さない × 押している最中に離れる・ログアウトする',
    m: { press: ['none'], r2: ['none'], where: WHILE },
    impossible: '定義上ない：次に押さないなら、「次の押下を送った直後」という離れる時点がない（時点：状況の WhilePressing は、次の押下を送った直後に離れた・ログアウトした）',
  },
  {
    name: '次の押下が 204 × R2 を送らない（離れていない）',
    m: { press: ['204'], r2: ['none'], where: ['here', 'left', 'changed', 'changedWhilePressing'] },
    impossible:
      '定義上ない：204 がいまの画面に届けば、必ず数を読み直す（countStep の 204 は送る。人が変わっても読み直す）（時点：left は返事と R2 を送ったあとに離れ、changedWhilePressing は 204 の前にログアウトしても画面は外れない）',
  },
  {
    name: '押している最中に離れた × 204 × R2 を送る',
    m: { press: ['204'], r2: ['ok', 'fail'], where: ['leftWhilePressing'] },
    impossible: '定義上ない：離れたあとに届いた 204 では、数を読み直さない（countStep の 204 は捨てる）（時点：押した直後、204 が届く前に離れた）',
  },
  {
    name: '押している最中に離れた × 204 × R1 が R2 の前・あとに届く',
    m: { press: ['204'], r2: ['none'], where: ['leftWhilePressing'], arrive: AFTER_R2 },
    impossible: `定義上ない：離れたあとに届いた 204 では R2 を送らないので、「R2 の前・あと」という届く順がない（時点：押した直後、204 が届く前に離れた。${AT_ARRIVE}）`,
  },
  {
    name: '次に押さない × R1 が押したあとに届く',
    m: { press: ['none'], r2: ['none'], arrive: ['afterPressBefore204', ...AFTER_R2], where: NOT_WHILE },
    impossible: `定義上ない：次に押さないなら、「次の押下のあと」「R2 の前・あと」という届く順がない（時点：${AT_ARRIVE}）`,
  },
  {
    name: '次の押下が失敗 × R1 が R2 の前・あとに届く',
    m: { press: NOT_204, r2: ['none'], arrive: AFTER_R2 },
    impossible: `定義上ない：次の押下が失敗なら R2 を送らないので、「R2 の前・あと」という届く順がない（時点：${AT_ARRIVE}。どの状況でも R2 はない）`,
  },
  { name: '流す：次に押さない（押している最中のほかの状況）', m: { press: ['none'], r2: ['none'], arrive: ['beforePress'], where: NOT_WHILE } },
  { name: '流す：次の押下が 204 で R2 を送る（押している最中に離れたほかの状況）', m: { press: ['204'], r2: ['ok', 'fail'], where: ['here', 'left', 'changed', 'changedWhilePressing'] } },
  { name: '流す：押している最中に離れ、204 のあと読み直さない', m: { press: ['204'], r2: ['none'], where: ['leftWhilePressing'], arrive: ['beforePress', 'afterPressBefore204'] } },
  { name: '流す：次の押下が失敗（どの状況でも）', m: { press: NOT_204, r2: ['none'], arrive: ['beforePress', 'afterPressBefore204'] } },
]

const INITIAL = 5
const R1_N = 7
const R2_N = 9

/**
 * 台帳に、そのマスの出来事を順に入れる。返事を入れるか・読み直しを送るかは、実装の countStep（mineToggle.ts）に聞く
 * （ここで「離れたら入れない」と書かない。書くと、実装を見ずに自分の決まりと比べるだけになる。再レビュー 2 回目の R3）。
 * 離れる・ログアウトする時点は、上の AXES のコメントのとおり
 */
function play(c: Cell) {
  const l = createCountLedger(INITIAL)
  let alive = true // 画面が外れていないか（離れたら false。ログアウトでは外れない）
  const leave = () => {
    if ((LEFT as readonly string[]).includes(c.where)) alive = false
  }
  const s1 = l.stamp() // 1 回目の 204 のあとの読み直し
  const deliver = (seq: number, r: 'ok' | 'fail' | 'gone', n: number) => {
    if (countStep('reread', alive) === 'drop') return
    if (r === 'ok') l.learn(seq, n)
    else if (r === 'fail') l.fail(seq)
    else l.gone(seq)
  }
  const r1 = () => deliver(s1, c.r1, R1_N)
  if (c.press === 'none') leave() // 次に押さない：最初の 204 のすぐあと（R1 が届く前）
  if (c.arrive === 'beforePress') r1()
  if (c.press !== 'none') l.pressed()
  if ((WHILE as readonly string[]).includes(c.where)) leave() // 押した直後
  if (c.arrive === 'afterPressBefore204') r1()
  let s2 = 0
  let sentR2 = false
  if (c.press === '204' && countStep('204', alive) === 'send') {
    s2 = l.stamp()
    sentR2 = true
  }
  if (c.press !== 'none' && !(WHILE as readonly string[]).includes(c.where)) leave() // 押下の返事（と R2 を送った）あと
  if (c.arrive === 'afterR2SentBeforeR2') r1()
  if (c.r2 !== 'none') {
    // 表は「R2 を送るマス」だけ r2 に結果を持つ。実装が送らなかったのに結果を入れると、偽の合格になるので止める
    if (!sentR2) throw new Error(`R2 を送っていないのに、結果がある：${JSON.stringify(c)}`)
    deliver(s2, c.r2, R2_N)
  }
  if (c.arrive === 'afterR2') r1()
  return { count: l.count(), note: l.note(), sentR2 }
}

/**
 * 答えの決まり（設計書の文をそのまま式にしたもの。台帳の作りと countStep は見ない）：
 *   台帳に入るのは、離れる前に届いた返事だけ。離れたあとに届いた 204 では R2 を送らない。人が変わっても（ログアウト）入れる
 *   数＝送った順がいちばんあとの、入った成功（R2 の成功があれば R2、なければ R1 の成功、どちらもなければ最初の数）
 *   一言＝最後に送った読み直しが失敗し、その失敗が入ったあとに押していない。最後に送った R2 がまだ入っていなければ、
 *        R2 を送る前（次の押下のあと）に入った R1 の失敗の一言が残る（もっと新しい成功がまだない）
 */
function expected(c: Cell) {
  const isLeft = (LEFT as readonly string[]).includes(c.where)
  const isWhile = (WHILE as readonly string[]).includes(c.where)
  // R1 が入ったか（離れたマスで、離れる時点より前に届いたか）
  const r1In = !isLeft
    ? true
    : c.press === 'none'
      ? false // 最初の 204 のすぐあとに離れ、R1 は押す前（そのあと）に届く
      : isWhile
        ? c.arrive === 'beforePress'
        : c.arrive === 'beforePress' || c.arrive === 'afterPressBefore204'
  const r2Sent = c.press === '204' && c.where !== 'leftWhilePressing'
  const r2In = r2Sent && !isLeft
  const count = r2In && c.r2 === 'ok' ? R2_N : r1In && c.r1 === 'ok' ? R1_N : INITIAL
  const r1FailStays = r1In && c.r1 === 'fail' && !(c.press !== 'none' && c.arrive === 'beforePress') // 押す前に届いた失敗は、押して消える
  let note: boolean
  if (r2In) note = c.r2 === 'fail'
  else if (r2Sent) note = r1FailStays && c.arrive === 'afterPressBefore204' // R2 を送る前に入った R1 の失敗だけが残る
  else note = r1FailStays
  return { count, note, sentR2: r2Sent }
}

describe('♡ の数の台帳：全マスの表', () => {
  const cells = crossProduct(AXES) as Cell[]
  const { unmatched, multi, unusedRows, byRow } = classify(cells, ROWS, { timed: ['arrive', 'where'] }) // arrive＝R1 が届いた時点・where＝離れる・ログアウトした時点
  const runRows = ROWS.filter((r) => !r.impossible)
  const playable = runRows.flatMap((r) => byRow.get(r.name)!) as Cell[]
  it('マスは 900・ありえないは 699・流すのは 201（ちょうど）。どのマスもちょうど 1 行に当たり、使われない行はない', () => {
    expect(cells).toHaveLength(900)
    expect(unmatched).toEqual([])
    expect(multi).toEqual([])
    expect(unusedRows).toEqual([])
    expect(cells.length - playable.length).toBe(699)
    expect(playable).toHaveLength(201)
  })
  it.each(playable.map((c) => [JSON.stringify(c), c] as const))('%s', (_name, c) => {
    // 離れたマスも、ほかのマスと同じく expected と比べる（台帳は外れた部品のものだが、離れたあとに返事が入っていないことを見る）
    expect(play(c)).toEqual(expected(c))
  })
  it('対：離れたマスでは、離れなかった同じマスと結果がちがうものがある（離れたことで、本当に返事が入らなかった・R2 を送らなかった）', () => {
    for (const w of LEFT) {
      const lefts = playable.filter((c) => c.where === w && c.press === '204')
      const differs = lefts.filter((c) => {
        const here = play({ ...c, where: 'here', r2: w === 'leftWhilePressing' ? 'ok' : c.r2 })
        const got = play(c)
        return here.count !== got.count || here.note !== got.note || here.sentR2 !== got.sentR2
      })
      expect(differs.length, `${w}：離れたことで、入らなかった返事がある`).toBeGreaterThan(0)
    }
  })
})

describe('countStep（離れたときの決まり）', () => {
  it('いまの画面なら、204 で読み直し、読み直しの返事を入れる。離れたら、どちらも捨てる', () => {
    expect(countStep('204', true)).toBe('send')
    expect(countStep('reread', true)).toBe('learn')
    expect(countStep('204', false)).toBe('drop')
    expect(countStep('reread', false)).toBe('drop')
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
