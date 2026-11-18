// 偽のサーバー自身の確かめ（2-7。frontend-test-contract.md 9 節）。画面は使わない。
// 画面のテスト（arrange-sort.test.ts）が落ちたとき、偽のサーバーの不具合でないことを言えるようにするため
import { describe, it, expect } from 'vitest'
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
  it('同じ道の n 番目の返事を差しかえられる', async () => {
    const api = seed()
    api.interceptNthList(2, () => new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } }))
    expect((await get(api, '?sort=arranged')).status).toBe(200)
    const second = await api.fetch('/api/recipes?sort=arranged')
    expect(second.headers.get('content-type')).toContain('text/html')
    expect((await get(api, '?sort=arranged')).status).toBe(200)
  })
})
