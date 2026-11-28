// 付け外しの部品を作るときの最初の状態の決め方（mineToggle.ts の judgeToggleStart）の全マスの表。
// 2026-11-28、3-4 の画面の最初のレビュー M2：送っている間に出た詳細の GET が、付け外しの返事のあとに古い中身で届くと、
// 戻った画面が「押す前」の状態で開いた。決まりの本体は docs/screen-design-social.md の 1 節「送っている間に離れて戻る」。
// 軸：記録 5（なし・送っている最中・終わった〔付いた・外れた・分からない〕）× 人 3（同じ人・別の人・ログインなし）
//     × 順 2（GET を送ったのが、終わる前・終わったあと）＝ 30 マス。ありえないマスはない（記録なし・送っている最中にも「順」は意味を持たないが、
//     どちらの値でも流して、答えが順によらないことを確かめる）。画面に当てはめた確かめは src/mine-toggle-inflight.test.ts。
import { describe, it, expect } from 'vitest'
import { judgeToggleStart } from './mineToggle'
import { crossProduct, classify, type Row } from './testing/matrixRows'

const AXES = {
  entry: ['none', 'running', 'endedOn', 'endedOff', 'endedUnsure'],
  who: ['same', 'other', 'guest'],
  order: ['getBeforeEnd', 'getAfterEnd'],
} as const

// 答えの行（設計書の決まりをそのまま書く。どのマスもちょうど 1 行に当たる）
const ROWS: (Row & { want: 'loaded' | 'wait' | 'on' | 'off' })[] = [
  { name: '記録がない：読み込みの中身', m: { entry: ['none'] }, want: 'loaded' },
  { name: '別の人・ログインなし：前の人の操作は混ぜない', m: { entry: ['running', 'endedOn', 'endedOff', 'endedUnsure'], who: ['other', 'guest'] }, want: 'loaded' },
  { name: '同じ人の操作が送っている最中：終わるまで待つ', m: { entry: ['running'], who: ['same'] }, want: 'wait' },
  { name: '同じ人・GET が終わったあと：GET は結果を知っている', m: { entry: ['endedOn', 'endedOff', 'endedUnsure'], who: ['same'], order: ['getAfterEnd'] }, want: 'loaded' },
  { name: '同じ人・GET が終わる前・結果が分からない：中身のまま', m: { entry: ['endedUnsure'], who: ['same'], order: ['getBeforeEnd'] }, want: 'loaded' },
  { name: '同じ人・GET が終わる前・付いた：結果に合わせる', m: { entry: ['endedOn'], who: ['same'], order: ['getBeforeEnd'] }, want: 'on' },
  { name: '同じ人・GET が終わる前・外れた：結果に合わせる', m: { entry: ['endedOff'], who: ['same'], order: ['getBeforeEnd'] }, want: 'off' },
]

const ME = 7
const OTHER = 8

/** マスから、関数に渡す値を作る（記録の終わった番号は 10。GET の番号は、終わる前なら 5・あとなら 11） */
function input(c: Record<string, string>) {
  const user = c.who === 'other' ? OTHER : ME
  const me = c.who === 'guest' ? null : ME
  const loadedAt = c.order === 'getBeforeEnd' ? 5 : 11
  if (c.entry === 'none') return { entry: undefined, me, loadedAt }
  if (c.entry === 'running') return { entry: { user, endedAt: null, result: null }, me, loadedAt }
  const result = c.entry === 'endedOn' ? true : c.entry === 'endedOff' ? false : null
  return { entry: { user, endedAt: 10, result }, me, loadedAt }
}

describe('付け外しの最初の状態（judgeToggleStart）：全マスの表', () => {
  const cells = crossProduct(AXES)
  const { unmatched, multi, unusedRows, byRow } = classify(cells, ROWS, { timed: ['order'], untimed: ['entry', 'who'] }) // order＝GET を送った時点と、付け外しが終わった時点の前後（除く行はない）
  it('マスは 5 × 3 × 2 ＝ 30。どのマスもちょうど 1 行に当たり、使われない行はない', () => {
    expect(cells).toHaveLength(30)
    expect(unmatched).toEqual([])
    expect(multi).toEqual([])
    expect(unusedRows).toEqual([])
  })
  for (const row of ROWS) {
    it.each(byRow.get(row.name)!.map((c) => [JSON.stringify(c), c] as const))(`${row.name}：%s`, (_n, c) => {
      const x = input(c)
      const got = judgeToggleStart(x.entry, x.me, x.loadedAt)
      if (row.want === 'loaded' || row.want === 'wait') expect(got).toEqual({ kind: row.want })
      else expect(got).toEqual({ kind: 'ended', on: row.want === 'on' })
    })
  }
  it('端：番号は 1 つずつ進むので同じ番号は来ないが、来ても結果に合わせる側（結果は確かに届いた値）。1 つあとなら中身', () => {
    expect(judgeToggleStart({ user: ME, endedAt: 10, result: true }, ME, 10)).toEqual({ kind: 'ended', on: true })
    expect(judgeToggleStart({ user: ME, endedAt: 10, result: true }, ME, 11)).toEqual({ kind: 'loaded' })
  })
})
