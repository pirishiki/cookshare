// hold で止めた要求に、画面の時間切れの中止が来たら、理由を出してテストを落とす（testing/fakeApi.ts の hold）。
// hold は中止を受けないので、時間切れの場面を hold で作ると時間切れが起きず、別の理由の失敗を「再現できた」と取りちがえる
// （2026-11-26 の 3-5 写真で実際に起きた）。時間切れの場面は hangUntilTimeout で作る
import { describe, it, expect } from 'vitest'
import { createFakeApi } from './fakeApi'

// 偽のサーバーは、呼んだその場で要求を止める（時間は待たない。積まれた処理を 1 回流すだけ）
const tick = () => Promise.resolve()

function setup() {
  const reports: string[] = []
  const api = createFakeApi({ onHeldAbort: (m) => reports.push(m) })
  const ctrl = new AbortController()
  const gate = api.hold((r) => r.path === '/api/recipes')
  const send = () => void api.fetch('/api/recipes', { signal: ctrl.signal }).catch(() => {})
  return { reports, ctrl, gate, send }
}

describe('hold と中止', () => {
  it('止めている間に中止されたら、hangUntilTimeout を使うように知らせる', async () => {
    const { reports, ctrl, gate, send } = setup()
    send()
    await tick()
    expect(gate.pending, '前提：止まっている').toBe(1)
    ctrl.abort()
    expect(reports).toHaveLength(1)
    expect(reports[0]).toContain('hangUntilTimeout')
    expect(reports[0]).toContain('GET /api/recipes')
  })
  it('mayAbort を付けた hold は、中止されても知らせない', async () => {
    const reports: string[] = []
    const api = createFakeApi({ onHeldAbort: (m) => reports.push(m) })
    const ctrl = new AbortController()
    const gate = api.hold((r) => r.path === '/api/recipes', { mayAbort: true })
    void api.fetch('/api/recipes', { signal: ctrl.signal }).catch(() => {})
    await tick()
    expect(gate.pending, '前提：止まっている').toBe(1)
    ctrl.abort()
    expect(reports).toEqual([])
  })
  // 2 つのテストにまたがる形。前のテストで止めたままの要求が、あとで本物の時間切れになることがある（前のテストの結果には響かない）
  let leftover: ReturnType<typeof setup>
  it('準備：止めたまま、テストを終える', async () => {
    leftover = setup()
    leftover.send()
    await tick()
    expect(leftover.gate.pending).toBe(1)
  })
  it('置いたテストが終わったあとの中止は、知らせない', () => {
    leftover.ctrl.abort()
    expect(leftover.reports).toEqual([])
  })
  it.each(['release','fail', 'releaseLast'] as const)('%s で返事を返したあとの中止は、何も知らせない', async (how) => {
    const { reports, ctrl, gate, send } = setup()
    send()
    await tick()
    gate[how]()
    await tick()
    ctrl.abort()
    expect(reports).toEqual([])
  })
})
