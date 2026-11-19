// 偽のサーバー自身の確かめ（2-7。frontend-test-contract.md 9 節）。画面は使わない。
// 画面のテスト（arrange-sort.test.ts）が落ちたとき、偽のサーバーの不具合でないことを言えるようにするため
import { describe, it, expect, vi } from 'vitest'
import { createFakeApi } from './fakeApi'

const get = async (api: ReturnType<typeof createFakeApi>, q: string) => {
  const res = await api.fetch('/api/recipes' + q)
  return { status: res.status, body: (await res.json()) as any }
}
function seed() {
  const api = createFakeApi()
  const me = api.seedUser()
  api.seedMany(25, me)
  api.setChildCount(3, 5)
  api.setChildCount(12, 2)
  api.setChildCount(7, 2)
  return api
}

describe('偽のサーバー：sort=arranged', () => {
  it('子の多い順・同数は id の大きい順。目印は <子の数>-<id>。仕込んだ値だけで並べる（親子の関係はない）', async () => {
    const api = seed()
    const { status, body } = await get(api, '?sort=arranged')
    expect(status).toBe(200)
    expect(body.items.slice(0, 3).map((i: any) => i.id)).toEqual([3, 12, 7])
    expect(body.items[0].childCount).toBe(5)
    expect(body.items[0].isArrangement).toBe(false)
    expect(body.items).toHaveLength(20)
    expect(body.nextBefore).toBe(`0-${body.items[19].id}`)
    const next = await get(api, `?sort=arranged&before=${body.nextBefore}`)
    expect(next.body.items.map((i: any) => i.id)).toEqual([6, 5, 4, 2, 1])
    expect(next.body.nextBefore).toBeNull()
    expect(body.items.length + next.body.items.length).toBe(25)
  })
  it('2 欄を持たない仕込みは 0・偽。ほかの並びの返事にも 2 欄が入る', async () => {
    const api = createFakeApi()
    api.seedRecipe()
    const { body } = await get(api, '')
    expect(body.items[0]).toMatchObject({ childCount: 0, isArrangement: false })
  })
  it('目印の形がまちがいなら 400（fields.before）。ほかの sort は 400（fields.sort）', async () => {
    const api = seed()
    for (const b of ['42', '', '3-', '-4', '3-0', '3-4-5', '+3-4', '9223372036854775808-1', '1-9223372036854775808']) {
      const r = await get(api, `?sort=arranged&before=${encodeURIComponent(b)}`)
      expect(r.status, b).toBe(400)
      expect(r.body.fields.before, b).toBeTruthy()
    }
    for (const s of ['Arranged', '', 'foo']) {
      const r = await get(api, `?sort=${s}`)
      expect(r.status, s).toBe(400)
      expect(r.body.fields.sort, s).toBeTruthy()
    }
  })
  it('呼び出しの記録から sort と before を取り出せる。先頭の取り直しだけを失敗させられる（続きは失敗させない）', async () => {
    const api = seed()
    await get(api, '?sort=arranged') // 最初の読み込み（失敗させる前）
    api.failHeadRefetch('500', { sort: 'arranged' })
    const refetch = await get(api, '?sort=arranged')
    expect(refetch.status).toBe(500)
    const cont = await get(api, '?sort=arranged&before=0-8')
    expect(cont.status).toBe(200)
    const again = await get(api, '?sort=arranged') // times の既定は 1 回
    expect(again.status).toBe(200)
    expect(api.listParams().map((p) => [p.sort, p.before])).toEqual([
      ['arranged', undefined],
      ['arranged', undefined],
      ['arranged', '0-8'],
      ['arranged', undefined],
    ])
  })
  it('LS25 用：1 件の childCount・isArrangement に、どんな JSON の値も入れられ（欠けも）、並びには使わない', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    api.seedMany(4, me)
    api.setChildCount(1, 3) // 並びは仕込んだ childCount だけ：id1 が先頭
    api.setListRaw(1, { childCount: '3', isArrangement: 'true' })
    api.setListRaw(2, { childCount: null, isArrangement: 1 })
    api.setListRaw(3, { childCount: undefined, isArrangement: undefined }) // 欠ける
    api.setListRaw(4, { childCount: 9007199254740992, isArrangement: null })
    const { body } = await get(api, '?sort=arranged')
    expect(body.items.map((i: any) => i.id)).toEqual([1, 4, 3, 2])
    expect(body.items[0]).toMatchObject({ childCount: '3', isArrangement: 'true' })
    expect(body.items[1]).toMatchObject({ childCount: 9007199254740992, isArrangement: null })
    expect('childCount' in body.items[2]).toBe(false)
    expect('isArrangement' in body.items[2]).toBe(false)
    expect(body.items[3]).toMatchObject({ childCount: null, isArrangement: 1 })
    api.setListRaw(1, undefined) // 重ねを外すと、仕込んだ値に戻る
    const again = await get(api, '?sort=arranged')
    expect(again.body.items[0]).toMatchObject({ id: 1, childCount: 3, isArrangement: false })
  })
  it('止めた返事の中身を、届ける前に差しかえられる（releaseMapped）。差しかえない（undefined）ならそのまま', async () => {
    const api = seed()
    const gate = api.hold((r) => r.path === '/api/recipes')
    const p1 = get(api, '?sort=arranged')
    expect(gate.pending).toBe(1)
    gate.releaseMapped((b) => {
      b.items[0].childCount = 99
      return b
    })
    expect((await p1).body.items[0]).toMatchObject({ id: 3, childCount: 99 })
    const gate2 = api.hold((r) => r.path === '/api/recipes')
    const p2 = get(api, '?sort=arranged')
    gate2.releaseMapped(() => undefined)
    expect((await p2).body.items[0]).toMatchObject({ id: 3, childCount: 5 })
    expect(api.recipes.find((r) => r.id === 3)!.childCount).toBe(5) // サーバーの仕込みは変わらない
  })
  it('releaseLast：いちばん最後に止めた要求だけを先に処理する（残りは、あとで releaseMapped などで届けられる）', async () => {
    const api = seed()
    const gate = api.hold((r) => r.path === '/api/recipes', { times: 3 })
    const ps = [get(api, '?sort=arranged'), get(api, '?sort=arranged'), get(api, '?sort=arranged')]
    expect(gate.pending).toBe(3)
    gate.releaseLast()
    expect((await ps[2]).status).toBe(200)
    expect(gate.pending).toBe(2)
    gate.releaseMapped((b) => ({ ...b, marker: 1 }))
    expect((await ps[0]).body.marker).toBe(1)
    gate.release()
    expect((await ps[1]).body.marker).toBeUndefined()
  })
  it('listItemOf：いまの仕込みから一覧の 1 件を作る（呼び出しの記録には残らない）', () => {
    const api = seed()
    api.setListRaw(3, { childCount: '5' })
    const n = api.calls.length
    expect(api.listItemOf(3)).toMatchObject({ id: 3, childCount: '5', isArrangement: false })
    expect(api.listItemOf(12)).toMatchObject({ id: 12, childCount: 2 })
    expect(api.calls.length).toBe(n)
  })
  it('JSON でも code もない 403（HTML）を返せる（LS28）。画面の返事の形：text/html', async () => {
    const api = seed()
    api.replyHtml((r) => r.path === '/api/recipes', 403)
    const res = await api.fetch('/api/recipes?sort=arranged')
    expect(res.status).toBe(403)
    expect(res.headers.get('content-type')).toContain('text/html')
    expect((await get(api, '?sort=arranged')).status).toBe(200) // times の既定は 1 回
  })
  it('hangUntilTimeout：signal が中止されるまで返事を返さず、中止されると失敗する。processAfterMs なら、そのあとサーバーだけが処理を済ませる', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const api = createFakeApi()
      const me = api.seedUser()
      api.seedMany(2, me)
      api.hangUntilTimeout((r) => r.method === 'DELETE', { processAfterMs: 1000 })
      const login = await api.fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: me.email, password: me.password }),
      })
      const token = ((await login.json()) as any).accessToken as string
      const ac = new AbortController()
      const p = api.fetch('/api/recipes/1', { method: 'DELETE', signal: ac.signal, headers: { Authorization: `Bearer ${token}` } })
      let state = 'pending'
      p.then(
        () => (state = 'resolved'),
        (e) => (state = e.name),
      )
      await vi.advanceTimersByTimeAsync(60_000)
      expect(state, '中止されるまでは待ち続ける').toBe('pending')
      expect(api.calls[1].signal).toBe(ac.signal) // calls[0] はログイン
      ac.abort()
      await vi.advanceTimersByTimeAsync(0)
      expect(state).toBe('AbortError')
      expect(api.recipes).toHaveLength(2) // サーバーはまだ処理していない
      await vi.advanceTimersByTimeAsync(1000)
      expect(api.recipes.map((r) => r.id)).toEqual([2]) // 1 秒あとに削除が済む
    } finally {
      vi.useRealTimers()
    }
  })
  it('同じ道の n 番目の返事を差しかえられる', async () => {
    const api = seed()
    api.interceptNthList(2, () => new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } }))
    expect((await get(api, '?sort=arranged')).status).toBe(200)
    const second = await api.fetch('/api/recipes?sort=arranged')
    expect(second.headers.get('content-type')).toContain('text/html')
    expect((await get(api, '?sort=arranged')).status).toBe(200)
  })
})
