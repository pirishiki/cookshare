// 偽のサーバー自身の確かめ（第 3 段階 3-4・♡ お気に入り。api-design-stage3.md の 6 節「お気に入り」と 8 節の `collection_limit`）。画面は使わない。
// 本物のサーバー（backend/social.go・mine.go の favorite）と同じ決まり：付ける・外すは作りたい・定番と同じ（5 節）・上限は 1,000・
// 詳細の最上段に favorites（ログインなしでも）と favoritedByMe（ログイン中だけ。ログインなしはキーごと出さない）・一覧の 1 件に favorites。
// 3-4 の画面の準備の手順 1（kakeibo-notes の「CookShare 3-4 画面 準備.md」）。偽のサーバーに足す前に、落ちるのを見る。
import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { createFakeApi, FAVORITE_LIMIT, FAVORITE_LIMIT_DETAIL, MINE_PAGE, type FakeApi, type FakeUser } from './fakeApi'

const apiDoc = readFileSync(`${__dirname}/../../../docs/api-design-stage3.md`, 'utf8')

async function tokenOf(api: FakeApi, u: FakeUser): Promise<string> {
  const res = await api.fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: u.email, password: u.password }),
  })
  return ((await res.json()) as any).accessToken
}
async function call(api: FakeApi, method: string, path: string, token: string | null) {
  const headers: Record<string, string> = {}
  if (token) headers['Authorization'] = `Bearer ${token}`
  const res = await api.fetch(path, { method, headers })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null, allow: res.headers.get('Allow') }
}
async function world() {
  const api = createFakeApi()
  const o = api.seedUser() // レシピの作者
  const a = api.seedUser()
  const b = api.seedUser()
  const r = api.seedRecipe({ author: o, title: '肉じゃが' })
  return { api, o, a, b, r, ta: await tokenOf(api, a), tb: await tokenOf(api, b) }
}
const fav = (id: number | string) => `/api/recipes/${id}/favorite`

describe('偽のサーバー：♡ お気に入りを付ける・外す（PUT／DELETE /api/recipes/{id}/favorite）', () => {
  it('PUT で付き、DELETE で外れる。何回押しても 204（2 回目の PUT でも行は 1 行・無いものの DELETE も 204）', async () => {
    const w = await world()
    expect((await call(w.api, 'PUT', fav(w.r.id), w.ta)).status).toBe(204)
    expect(w.api.mineHas('favorite', w.a, w.r)).toBe(true)
    expect((await call(w.api, 'PUT', fav(w.r.id), w.ta)).status).toBe(204)
    expect(w.api.mineCount('favorite', w.a), '2 回目の PUT でも行は 1 行').toBe(1)
    expect((await call(w.api, 'DELETE', fav(w.r.id), w.ta)).status).toBe(204)
    expect(w.api.mineHas('favorite', w.a, w.r)).toBe(false)
    expect((await call(w.api, 'DELETE', fav(w.r.id), w.ta)).status, '無いものの DELETE も 204').toBe(204)
  })

  it('判定の順は作りたい・定番と同じ：札 401 → 番号の形・存在 404。読める番号の PUT・DELETE 以外は 405（Allow: DELETE, PUT）', async () => {
    const w = await world()
    expect((await call(w.api, 'PUT', fav(w.r.id), null)).status, '札なし').toBe(401)
    expect((await call(w.api, 'PUT', fav(9999), w.ta)).status, 'レシピがない').toBe(404)
    for (const bad of ['abc', '0', '-1']) expect((await call(w.api, 'DELETE', fav(bad), w.ta)).status, `読めない番号 ${bad}`).toBe(404)
    const get = await call(w.api, 'GET', fav(w.r.id), w.ta)
    expect(get.status).toBe(405)
    expect(get.allow).toBe('DELETE, PUT')
  })

  it('上限は 1,000：新しく付けるときだけ 429 collection_limit（detail は設計書の 8 節の表の文言）。すでに付いていれば 204・外すは常に通る', async () => {
    expect(FAVORITE_LIMIT, '設計書の 8 節の表（お気に入り 1,000）').toBe(1000)
    const row = apiDoc.split('\n').find((l) => l.startsWith('| お気に入り | '))
    expect(row, '設計書の 8 節の文言の表に、お気に入りの行がある').toBeDefined()
    expect(FAVORITE_LIMIT_DETAIL, '文言は設計書の表の文字のまま').toBe(row!.split('|')[2].trim())
    const w = await world()
    const recipes = Array.from({ length: FAVORITE_LIMIT }, (_v, i) => w.api.seedRecipe({ author: w.o, title: `レシピ${i}` }))
    for (const x of recipes) w.api.seedMine('favorite', w.a, x)
    expect(w.api.mineCount('favorite', w.a), '前提：ちょうど上限').toBe(FAVORITE_LIMIT)
    const over = await call(w.api, 'PUT', fav(w.r.id), w.ta)
    expect(over.status).toBe(429)
    expect(over.body.code).toBe('collection_limit')
    expect(over.body.detail).toBe(FAVORITE_LIMIT_DETAIL)
    expect((await call(w.api, 'PUT', fav(recipes[0].id), w.ta)).status, 'すでに付いている：上限でも 204').toBe(204)
    expect((await call(w.api, 'DELETE', fav(recipes[0].id), w.ta)).status, '外すは上限でも通る').toBe(204)
    expect(w.api.mineCount('favorite', w.a)).toBe(FAVORITE_LIMIT - 1)
  })

  it('お気に入りの上限は、作りたい・定番と別々に数える（作りたいが 200 件でも、お気に入りは付けられる）', async () => {
    const w = await world()
    const recipes = Array.from({ length: 200 }, (_v, i) => w.api.seedRecipe({ author: w.o, title: `作りたい${i}` }))
    for (const x of recipes) w.api.seedMine('want', w.a, x)
    expect((await call(w.api, 'PUT', fav(w.r.id), w.ta)).status).toBe(204)
  })
})

describe('偽のサーバー：詳細と一覧の ♡ の数（favorites・favoritedByMe）', () => {
  it('詳細の最上段に favorites（全員の数。ログインなしでも）。favoritedByMe はログイン中だけ（ログインなしはキーごとない）', async () => {
    const w = await world()
    w.api.seedMine('favorite', w.a, w.r)
    w.api.seedMine('favorite', w.b, w.r)
    const anon = await call(w.api, 'GET', `/api/recipes/${w.r.id}`, null)
    expect(anon.body.favorites).toBe(2)
    expect('favoritedByMe' in anon.body, 'ログインなしはキーごとない').toBe(false)
    const asA = await call(w.api, 'GET', `/api/recipes/${w.r.id}`, w.ta)
    expect(asA.body.favorites).toBe(2)
    expect(asA.body.favoritedByMe).toBe(true)
    const to = await tokenOf(w.api, w.o)
    expect((await call(w.api, 'GET', `/api/recipes/${w.r.id}`, to)).body.favoritedByMe, '作者は付けていない').toBe(false)
  })

  it('PUT・DELETE のあとに読み直すと、数がそのつど数えた値になる（足し引きでなく数え直し）', async () => {
    const w = await world()
    await call(w.api, 'PUT', fav(w.r.id), w.ta)
    await call(w.api, 'PUT', fav(w.r.id), w.tb)
    expect((await call(w.api, 'GET', `/api/recipes/${w.r.id}`, null)).body.favorites).toBe(2)
    await call(w.api, 'DELETE', fav(w.r.id), w.ta)
    expect((await call(w.api, 'GET', `/api/recipes/${w.r.id}`, null)).body.favorites).toBe(1)
  })

  it('一覧の 1 件（レシピの一覧・作りたい・定番・お気に入りの一覧）に favorites が付き、favoritedByMe は付かない', async () => {
    const w = await world()
    w.api.seedMine('favorite', w.b, w.r)
    w.api.seedMine('want', w.a, w.r)
    w.api.seedMine('favorite', w.a, w.r)
    const list = await call(w.api, 'GET', '/api/recipes', null)
    const item = list.body.items.find((x: any) => x.id === w.r.id)
    expect(item.favorites).toBe(2)
    expect('favoritedByMe' in item).toBe(false)
    for (const path of ['/api/me/wants', '/api/me/favorites']) {
      const got = await call(w.api, 'GET', path, w.ta)
      expect(got.status, path).toBe(200)
      expect(got.body.items[0].favorites, path).toBe(2)
      expect('favoritedByMe' in got.body.items[0], path).toBe(false)
    }
  })
})

describe('偽のサーバー：お気に入りの一覧（GET /api/me/favorites）', () => {
  it('札がないと 401・GET 以外は 405。並びと目印は作りたい・定番と同じ（付けた日時の新しい順・20 件ずつ・nextBefore は <秒>-<番号>）', async () => {
    const w = await world()
    expect((await call(w.api, 'GET', '/api/me/favorites', null)).status).toBe(401)
    expect((await call(w.api, 'POST', '/api/me/favorites', w.ta)).status).toBe(405)
    const recipes = Array.from({ length: MINE_PAGE + 1 }, (_v, i) => w.api.seedRecipe({ author: w.o, title: `R${i}` }))
    recipes.forEach((x, i) => w.api.seedMine('favorite', w.a, x, { atMs: Date.UTC(2026, 10, 1) + i * 1000 }))
    const first = await call(w.api, 'GET', '/api/me/favorites', w.ta)
    expect(first.body.items).toHaveLength(MINE_PAGE)
    expect(first.body.items[0].id, 'いちばん新しいものが先頭').toBe(recipes[MINE_PAGE].id)
    expect(first.body.nextBefore).toMatch(/^\d+-\d+$/)
    const next = await call(w.api, 'GET', `/api/me/favorites?before=${first.body.nextBefore}`, w.ta)
    expect(next.body.items.map((x: any) => x.id)).toEqual([recipes[0].id])
    expect(next.body.nextBefore).toBeNull()
    expect((await call(w.api, 'GET', '/api/me/favorites?before=abc', w.ta)).status, '目印の形がまちがい').toBe(400)
  })

  it('ほかの人のお気に入り・作りたいは入らない（人ごと・種類ごと）', async () => {
    const w = await world()
    w.api.seedMine('favorite', w.b, w.r)
    w.api.seedMine('want', w.a, w.r)
    expect((await call(w.api, 'GET', '/api/me/favorites', w.ta)).body.items).toEqual([])
  })
})
