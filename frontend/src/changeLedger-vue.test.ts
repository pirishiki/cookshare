// 変わったものの台帳の Vue へのつなぎ（決まりの本体は docs/change-ledger.md の 5 節・7 節）。
// emitChange（合図・一覧と写真への橋・5 秒と 15 秒の出し直し）・write（返事の結果で合図）・useChangeReread（読み手の部品）。
// 純粋な決まりの全マスは changeLedger.test.ts。ここは、つなぎが決まりの部品を正しく呼ぶかを、出口ごとに確かめる
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, reactive } from 'vue'
import { mount } from '@vue/test-utils'
import { COOKSHARE, type CookShare } from './context'
import { emptySignal } from './listSignal'
import { ApiError, NetworkError, SessionExpiredError } from './session'
import { CHANGE_LATER_MS, emitChange, emptyChanges, freshChanges, useChangeReread, useListReread, write } from './changeLedger'
import { PHOTO_RETRY_WAITS_MS } from './photoRetry'

function fakeCs() {
  const timers: { ms: number; fn: () => void }[] = []
  const cs = {
    changes: reactive(emptyChanges()),
    photoSignal: reactive(emptySignal()),
    notifyList: vi.fn(),
    rereadListAfter: vi.fn(),
    later: (ms: number, fn: () => void) => void timers.push({ ms, fn }),
    session: { call: vi.fn() },
  }
  return { cs: cs as unknown as CookShare & typeof cs, timers }
}
const keysOf = (cs: CookShare) => freshChanges(cs.changes, 0).items.map((i) => i.keys)

describe('emitChange：合図と橋', () => {
  it('成功：台帳の鍵だけを積み、一覧は notifyList（子の数の番号つき）、写真は photoSignal。あとの出し直しはない', () => {
    const { cs, timers } = fakeCs()
    emitChange(cs, ['recipe:1', 'list', 'listkids:2', 'photo:3'], 'changed')
    expect(keysOf(cs)).toEqual([['recipe:1']])
    expect(cs.notifyList).toHaveBeenCalledTimes(1)
    expect(cs.notifyList).toHaveBeenCalledWith([2])
    expect(cs.photoSignal.ids).toEqual([3])
    expect(cs.rereadListAfter).not.toHaveBeenCalled()
    expect(timers).toEqual([])
  })
  it('結果が分からない：すぐ 1 回・一覧と写真は rereadListAfter・5 秒と 15 秒に台帳の合図を出し直す', () => {
    const { cs, timers } = fakeCs()
    const e = new NetworkError()
    const owner = {}
    emitChange(cs, ['recipe:1', 'list', 'listkids:2', 'photo:3'], 'unsure', e, owner)
    expect(cs.changes.n).toBe(1)
    expect(cs.rereadListAfter).toHaveBeenCalledTimes(1)
    expect(cs.rereadListAfter).toHaveBeenCalledWith(e, [2], [3])
    expect(cs.notifyList).not.toHaveBeenCalled()
    expect(cs.photoSignal.ids).toEqual([3]) // 写真はすぐにも（5 秒・15 秒は rereadListAfter が出す）
    expect(timers.map((t) => t.ms)).toEqual([...CHANGE_LATER_MS])
    expect(CHANGE_LATER_MS).toEqual([5_000, 15_000])
    for (const t of timers) t.fn()
    expect(cs.changes.n).toBe(3)
    // すぐの合図は当てた読み手つき、5 秒・15 秒の出し直しは当てた読み手なし（送った画面も読み直す。再レビュー 1 回目の R1）
    expect(freshChanges(cs.changes, 0).items.map((i) => [i.keys, i.owner === owner, i.owner === null])).toEqual([
      [['recipe:1'], true, false],
      [['recipe:1'], false, true],
      [['recipe:1'], false, true],
    ])
  })
  it('結果が分からない・一覧も写真もない道：rereadListAfter を呼ばない（一覧を余分に読み直さない）', () => {
    const { cs, timers } = fakeCs()
    emitChange(cs, ['tips:4'], 'unsure', new NetworkError())
    expect(cs.rereadListAfter).not.toHaveBeenCalled()
    expect(timers).toHaveLength(2)
  })
  it('一覧だけの道（成功）：台帳には積まず、notifyList だけ', () => {
    const { cs } = fakeCs()
    emitChange(cs, ['list'], 'changed')
    expect(cs.changes.n).toBe(0)
    expect(cs.notifyList).toHaveBeenCalledWith([])
  })
  it('変わっていない：何もしない', () => {
    const { cs, timers } = fakeCs()
    emitChange(cs, ['recipe:1', 'list', 'photo:3'], 'none')
    expect(cs.changes.n).toBe(0)
    expect(cs.notifyList).not.toHaveBeenCalled()
    expect(cs.rereadListAfter).not.toHaveBeenCalled()
    expect(cs.photoSignal.n).toBe(0)
    expect(timers).toEqual([])
  })
})

describe('write：返事の結果で合図を出し、返事・エラーはそのまま返す', () => {
  const road = { road: 'putTip', id: 4 } as const
  it('成功：返事を返し、すぐ 1 回（当てた読み手の札つき）', async () => {
    const { cs } = fakeCs()
    const res = { status: 204, data: null }
    cs.session.call.mockResolvedValue(res)
    const me = {}
    await expect(write(cs, road, 'PUT', '/api/cooks/9/tip', { auth: true, body: { body: 'x' } }, () => me)).resolves.toBe(res)
    expect(cs.session.call).toHaveBeenCalledWith('PUT', '/api/cooks/9/tip', { auth: true, body: { body: 'x' } })
    expect(freshChanges(cs.changes, 0).items).toEqual([{ keys: ['tips:4'], owner: me }])
  })
  it.each([
    ['404', new ApiError(404, 'not_found', '', {}, null), 1, 0],
    ['400', new ApiError(400, 'invalid', '', {}, null), 0, 0],
    ['札切れ', new SessionExpiredError(), 0, 0],
    ['通信切れ', new NetworkError(), 1, 2],
  ] as const)('%s：エラーをそのまま投げ、合図は %i 回・あとの出し直し %i 回', async (_n, e, now, later) => {
    const { cs, timers } = fakeCs()
    cs.session.call.mockRejectedValue(e)
    await expect(write(cs, road, 'DELETE', '/api/cooks/9/tip', { auth: true })).rejects.toBe(e)
    expect(cs.changes.n).toBe(now)
    expect(timers).toHaveLength(later)
  })
  it.each([
    ['成功', undefined],
    ['404', new ApiError(404, 'not_found', '', {}, null)],
    ['通信切れ', new NetworkError()],
  ] as const)('手動の印（manual）：%s でも合図を出さない（呼ぶ側が emitChange で出す）。返事・エラーはそのまま', async (_n, e) => {
    const { cs, timers } = fakeCs()
    if (e === undefined) cs.session.call.mockResolvedValue({ status: 204, data: null })
    else cs.session.call.mockRejectedValue(e)
    const p = write(cs, road, 'DELETE', '/x', {}, undefined, 'manual')
    if (e === undefined) await expect(p).resolves.toEqual({ status: 204, data: null })
    else await expect(p).rejects.toBe(e)
    expect(cs.changes.n).toBe(0)
    expect(cs.notifyList).not.toHaveBeenCalled()
    expect(cs.rereadListAfter).not.toHaveBeenCalled()
    expect(timers).toEqual([])
  })
  // 2026-11-30、再レビュー 1 回目の R1（ユーザー決定 A）：すぐの合図には当てた読み手を付ける（送った画面は「分かりません」の一言と行をそのまま＝SC102）。
  // 結果が分からないときの 5 秒・15 秒の出し直しには付けない（送った画面も、あとでサーバーが済ませた中身を読み直す）
  it.each([
    ['成功', undefined, 0],
    ['404', new ApiError(404, 'not_found', '', {}, null), 0],
    ['通信切れ（分からない）', new NetworkError(), 2],
    ['500（分からない）', new ApiError(500, 'internal', '', {}, null), 2],
  ] as const)('%s：すぐの合図は当てた読み手つき・出し直しは %i 回で、どれも当てた読み手なし', async (_n, e, later) => {
    const { cs, timers } = fakeCs()
    if (e === undefined) cs.session.call.mockResolvedValue({ status: 204, data: null })
    else cs.session.call.mockRejectedValue(e)
    const me = {}
    await write(cs, road, 'PUT', '/x', {}, () => me).catch(() => undefined)
    expect(timers).toHaveLength(later)
    for (const t of timers) t.fn()
    const owners = freshChanges(cs.changes, 0).items.map((i) => i.owner)
    expect(owners).toEqual([me, ...Array.from({ length: later }, () => null)])
  })
  it('当てた読み手は、返事が届いた時点で決める（送ったときではない）', async () => {
    const { cs } = fakeCs()
    let resolve!: (v: unknown) => void
    cs.session.call.mockReturnValue(new Promise((r) => (resolve = r)))
    let alive = true
    const me = {}
    const p = write(cs, road, 'PUT', '/x', {}, () => (alive ? me : null))
    alive = false // 送っている間に離れた
    resolve({ status: 204, data: null })
    await p
    expect(freshChanges(cs.changes, 0).items[0].owner).toBeNull()
  })
})

describe('useListReread：先頭から読み直す一覧の画面の共通の部品（再レビュー 2 回目）', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  function setup(results: ('done' | 'failed')[], can = () => true) {
    const { cs } = fakeCs()
    const tickets: unknown[] = []
    let api!: ReturnType<typeof useListReread>
    const C = defineComponent({
      setup() {
        api = useListReread({
          cs,
          keys: () => ['mine:wants'],
          canReread: can,
          scope: () => null,
          reload: async (ticket) => {
            tickets.push(ticket)
            return results.shift() ?? 'done'
          },
        })
        return () => h('div')
      },
    })
    mount(C, { global: { provide: { [COOKSHARE as symbol]: cs } } })
    return { cs, tickets, api: () => api }
  }
  it('すぐ表示中：合図で 1 回 reload し、印の控え（had・seq）を渡す', async () => {
    const { cs, tickets } = setup([])
    emitChange(cs, ['mine:wants'], 'changed')
    await nextTick()
    expect(tickets).toHaveLength(1)
    expect(tickets[0]).toEqual(expect.objectContaining({ had: expect.any(Boolean), seq: expect.any(Number) }))
  })
  it("reload が 'failed'（追い越されたあとの読み直し直しの失敗もふくむ）なら、5 秒・10 秒でやり直す", async () => {
    const { cs, tickets } = setup(['failed', 'failed', 'done'])
    emitChange(cs, ['mine:wants'], 'changed')
    await vi.advanceTimersByTimeAsync(0)
    expect(tickets).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(PHOTO_RETRY_WAITS_MS[0])
    expect(tickets).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(PHOTO_RETRY_WAITS_MS[1])
    expect(tickets).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(tickets).toHaveLength(3)
  })
  it('canReread が偽（読み込めない・未表示・ログアウト中）なら reload しない', async () => {
    const { cs, tickets } = setup([], () => false)
    emitChange(cs, ['mine:wants'], 'changed')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(tickets).toEqual([])
  })
  it('鍵が重ならなければ reload しない', async () => {
    const { cs, tickets } = setup([])
    emitChange(cs, ['mine:stories'], 'changed')
    await nextTick()
    expect(tickets).toEqual([])
  })
})

describe('useChangeReread：読み手の部品', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  function setup(result: () => Promise<'done' | 'failed'> = async () => 'done') {
    const { cs } = fakeCs()
    const calls: number[] = []
    let api!: ReturnType<typeof useChangeReread>
    const keys = ['recipe:7']
    const C = defineComponent({
      setup() {
        api = useChangeReread({
          cs,
          keys: () => keys,
          reread: async (seq) => {
            calls.push(seq)
            return result()
          },
        })
        return () => h('div')
      },
    })
    const w = mount(C, { global: { provide: { [COOKSHARE as symbol]: cs } } })
    return { cs, calls, api: () => api, w, keys }
  }
  const emit = async (cs: CookShare, keys: string[], owner: object | null = null) => {
    emitChange(cs, keys, 'changed', undefined, owner)
    await nextTick()
  }

  it('表示中に重なる合図：1 回読み直す。重ならない合図：読み直さない', async () => {
    const { cs, calls, api } = setup()
    api().started()
    api().loaded(true)
    await emit(cs, ['recipe:8'])
    expect(calls).toEqual([])
    await emit(cs, ['recipe:7'])
    expect(calls).toHaveLength(1)
    expect(api().accept(calls[0])).toBe(true)
  })
  it('読み込み中に重なる合図：読めたあとに 1 回（2 回来ても 1 回）。読み込めなければ読み直さない', async () => {
    const a = setup()
    a.api().started()
    await emit(a.cs, ['recipe:7'])
    await emit(a.cs, ['recipe:7'])
    expect(a.calls).toEqual([])
    a.api().loaded(true)
    expect(a.calls).toHaveLength(1)
    const b = setup()
    b.api().started()
    await emit(b.cs, ['recipe:7'])
    b.api().loaded(false)
    expect(b.calls).toEqual([])
  })
  it('自分で当てた合図（token）は受けない', async () => {
    const { cs, calls, api } = setup()
    api().started()
    api().loaded(true)
    await emit(cs, ['recipe:7'], api().token)
    expect(calls).toEqual([])
  })
  it(`読み直しの失敗：${PHOTO_RETRY_WAITS_MS[0]} ms あと・そのまた ${PHOTO_RETRY_WAITS_MS[1]} ms あとにやり直し、それでも失敗ならやめる（合わせて 3 回）`, async () => {
    const { cs, calls, api } = setup(async () => 'failed')
    api().started()
    api().loaded(true)
    await emit(cs, ['recipe:7'])
    expect(calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(PHOTO_RETRY_WAITS_MS[0] - 1)
    expect(calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(PHOTO_RETRY_WAITS_MS[1])
    expect(calls).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls).toHaveLength(3)
  })
  it('やり直しを待っている間に、読み込みを始め直した・離れた：やり直さない。前に送った読み直しの返事は使わない', async () => {
    const a = setup(async () => 'failed')
    a.api().started()
    a.api().loaded(true)
    await emit(a.cs, ['recipe:7'])
    await vi.advanceTimersByTimeAsync(0) // 1 回目の失敗の返事を届け、やり直しの待ちを置かせる
    const first = a.calls[0]
    a.api().started()
    expect(a.api().accept(first)).toBe(false)
    a.api().loaded(true) // 始め直した読み込みが読めて、表示中に戻った（それでも前のやり直しは動かない）
    await vi.advanceTimersByTimeAsync(60_000)
    expect(a.calls).toHaveLength(1)
    const b = setup(async () => 'failed')
    b.api().started()
    b.api().loaded(true)
    await emit(b.cs, ['recipe:7'])
    await vi.advanceTimersByTimeAsync(0) // やり直しの待ちを置かせてから離れる
    b.w.unmount()
    await vi.advanceTimersByTimeAsync(60_000)
    await emit(b.cs, ['recipe:7'])
    expect(b.calls).toHaveLength(1)
  })
  it('新しい合図で読み直したら、前のやり直しの待ちはやめる（重ねない）', async () => {
    let n = 0
    const { cs, calls, api } = setup(async () => (++n === 1 ? 'failed' : 'done'))
    api().started()
    api().loaded(true)
    await emit(cs, ['recipe:7'])
    await emit(cs, ['recipe:7'])
    expect(calls).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls).toHaveLength(2)
  })
})
