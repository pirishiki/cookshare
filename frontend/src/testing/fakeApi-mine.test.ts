// 偽のサーバー自身の確かめ（第 3 段階 3-3 の ②-1・作りたい／定番。api-design-stage3.md の 5 節「定番・作りたいの決まり」と 8 節の `collection_limit`）。画面は使わない。
// 画面のテスト（mine-*.test.ts）が落ちたとき、偽のサーバーの不具合でないことを言えるようにするため。
// 判定の順・返事の形は、本物のサーバー（3-3 の ①）と同じ決まり。偽のサーバーは「テストの道具」なので、これらは先に通る（画面のテストと違い、落ちる側ではない）。
import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { createFakeApi, MINE_KINDS, MINE_LIMIT, MINE_LIMIT_DETAIL, MINE_PAGE, type FakeApi, type FakeUser, type MineKind } from './fakeApi'

const apiDoc = readFileSync(`${__dirname}/../../../docs/api-design-stage3.md`, 'utf8')

async function tokenOf(api: FakeApi, u: FakeUser): Promise<string> {
  const res = await api.fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: u.email, password: u.password }),
  })
  return ((await res.json()) as any).accessToken
}
async function call(api: FakeApi, method: string, path: string, token: string | null, body?: unknown) {
  const headers: Record<string, string> = {}
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (token) headers['Authorization'] = `Bearer ${token}`
  const res = await api.fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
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
const urlOf = (kind: MineKind) => (kind === 'want' ? 'want' : 'staple')
const listUrl = (kind: MineKind) => (kind === 'want' ? '/api/me/wants' : '/api/me/staples')

describe.each(MINE_KINDS)('偽のサーバー：付ける・外す（%s。PUT／DELETE /api/recipes/{id}/…）', (kind) => {
  it('PUT で付き、DELETE で外れる。何回押しても 204（付いていれば PUT は 204 のまま行は 1 行・無ければ DELETE も 204）', async () => {
    const w = await world()
    const url = `/api/recipes/${w.r.id}/${urlOf(kind)}`
    expect((await call(w.api, 'PUT', url, w.ta)).status).toBe(204)
    expect(w.api.mineHas(kind, w.a, w.r)).toBe(true)
    expect((await call(w.api, 'PUT', url, w.ta)).status).toBe(204)
    expect(w.api.mineCount(kind, w.a), '2 回目の PUT でも行は 1 行').toBe(1)
    expect((await call(w.api, 'DELETE', url, w.ta)).status).toBe(204)
    expect(w.api.mineHas(kind, w.a, w.r)).toBe(false)
    expect((await call(w.api, 'DELETE', url, w.ta)).status, '無いものの DELETE も 204').toBe(204)
  })

  it('判定の順：札 401 → 番号の形・存在 404 → 付け外し 204。読めない番号は、メソッドによらず 404（PUT・DELETE は札が先）', async () => {
    const w = await world()
    const ok = `/api/recipes/${w.r.id}/${urlOf(kind)}`
    expect((await call(w.api, 'PUT', ok, null)).status, '札なし').toBe(401)
    expect((await call(w.api, 'DELETE', ok, 'garbage')).status, '正しくない札').toBe(401)
    expect((await call(w.api, 'PUT', `/api/recipes/9999/${urlOf(kind)}`, w.ta)).status, 'レシピがない').toBe(404)
    expect((await call(w.api, 'PUT', `/api/recipes/9999/${urlOf(kind)}`, null)).status, '札が先（レシピがなくても札なしは 401）').toBe(401)
    for (const bad of ['abc', '0', '-1', '1.5', '99999999999999999999']) {
      for (const method of ['PUT', 'DELETE']) {
        expect((await call(w.api, method, `/api/recipes/${bad}/${urlOf(kind)}`, w.ta)).status, `${method} ${bad}`).toBe(404)
        expect((await call(w.api, method, `/api/recipes/${bad}/${urlOf(kind)}`, null)).status, `${method} ${bad}（札なし）は札が先`).toBe(401)
      }
      for (const method of ['GET', 'POST']) expect((await call(w.api, method, `/api/recipes/${bad}/${urlOf(kind)}`, w.ta)).status, `${method} ${bad}`).toBe(404)
    }
    const get = await call(w.api, 'GET', ok, w.ta)
    expect(get.status, '読める番号の PUT・DELETE 以外は 405').toBe(405)
    expect(get.allow).toBe('DELETE, PUT')
    expect((await call(w.api, 'POST', ok, w.ta, {})).status).toBe(405)
  })

  it('上限：新しく付けるときだけ 429 collection_limit（detail は設計書の表の文言）。すでに付いていれば上限でも 204・外すは常に通る', async () => {
    const w = await world()
    const recipes = Array.from({ length: MINE_LIMIT }, (_v, i) => w.api.seedRecipe({ author: w.o, title: `レシピ${i}` }))
    for (const x of recipes) w.api.seedMine(kind, w.a, x)
    expect(w.api.mineCount(kind, w.a), '前提：ちょうど上限').toBe(MINE_LIMIT)
    const over = await call(w.api, 'PUT', `/api/recipes/${w.r.id}/${urlOf(kind)}`, w.ta)
    expect(over.status).toBe(429)
    expect(over.body.code).toBe('collection_limit')
    expect(over.body.detail).toBe(MINE_LIMIT_DETAIL[kind])
    expect(w.api.mineHas(kind, w.a, w.r), '断ったら付かない').toBe(false)
    expect((await call(w.api, 'PUT', `/api/recipes/${recipes[0].id}/${urlOf(kind)}`, w.ta)).status, 'すでに付いている：上限でも 204').toBe(204)
    expect(w.api.mineCount(kind, w.a)).toBe(MINE_LIMIT)
    // 対：外せば、また付けられる（外すは上限で断らない）
    expect((await call(w.api, 'DELETE', `/api/recipes/${recipes[0].id}/${urlOf(kind)}`, w.ta)).status).toBe(204)
    expect((await call(w.api, 'PUT', `/api/recipes/${w.r.id}/${urlOf(kind)}`, w.ta)).status).toBe(204)
    expect(w.api.mineCount(kind, w.a)).toBe(MINE_LIMIT)
    // 別の人の数には影響しない
    expect((await call(w.api, 'PUT', `/api/recipes/${recipes[0].id}/${urlOf(kind)}`, w.tb)).status).toBe(204)
  })

  it('一覧：自分のものだけ・付けた日時の新しい順・同じ秒はレシピの番号の大きい順。1 件は一覧のカードの欄＋addedAt（UTC の ISO）', async () => {
    const w = await world()
    const r2 = w.api.seedRecipe({ author: w.o, title: '卵焼き' })
    const r3 = w.api.seedRecipe({ author: w.o, title: '味噌汁' })
    const t0 = Date.parse('2026-11-20T00:00:00Z')
    w.api.seedMine(kind, w.a, w.r, { atMs: t0 }) // 古い
    w.api.seedMine(kind, w.a, r2, { atMs: t0 + 5000 }) // 同じ秒 ×2（番号の大きい r3 が先）
    w.api.seedMine(kind, w.a, r3, { atMs: t0 + 5000 })
    w.api.seedMine(kind, w.b, w.r, { atMs: t0 + 9000 }) // 別の人の行は出ない
    const res = await call(w.api, 'GET', listUrl(kind), w.ta)
    expect(res.status).toBe(200)
    expect(res.body.items.map((i: any) => i.id)).toEqual([r3.id, r2.id, w.r.id])
    expect(res.body.nextBefore).toBeNull()
    const first = res.body.items[0]
    expect(Object.keys(first).sort()).toEqual(
      // photo は 3-5（本物も recipeCardColumns で返す。なければ null）。favorites は 3-4（一覧の 1 件に足す。api-design-stage3.md の 6 節）
      ['addedAt', 'authorDisplayName', 'childCount', 'createdAt', 'favorites', 'id', 'ingredientCount', 'isArrangement', 'photo', 'title', 'updatedAt'].sort(),
    )
    expect(first.addedAt).toBe('2026-11-20T00:00:05Z')
    expect(first.authorDisplayName).toBe(w.o.displayName)
  })

  it('20 件ずつ。nextBefore は「最後の行の付けた秒（UTC のエポック秒）-番号」。目印の「あと」から続く（目印の行は出ない）', async () => {
    const w = await world()
    const t0 = Date.parse('2026-11-20T00:00:00Z')
    const all = Array.from({ length: MINE_PAGE + 1 }, (_v, i) => w.api.seedRecipe({ author: w.o, title: `レシピ${i}` }))
    all.forEach((x, i) => w.api.seedMine(kind, w.a, x, { atMs: t0 + i * 1000 }))
    const first = await call(w.api, 'GET', listUrl(kind), w.ta)
    expect(first.body.items).toHaveLength(MINE_PAGE)
    const last = first.body.items[MINE_PAGE - 1]
    // 21 件のうち、いちばん古い（i=0）が続きに回る。最後の行は i=1
    expect(last.id).toBe(all[1].id)
    expect(first.body.nextBefore).toBe(`${(t0 + 1000) / 1000}-${all[1].id}`)
    const second = await call(w.api, 'GET', `${listUrl(kind)}?before=${first.body.nextBefore}`, w.ta)
    expect(second.body.items.map((i: any) => i.id)).toEqual([all[0].id])
    expect(second.body.nextBefore).toBeNull()
  })

  it('ちょうど 20 件なら nextBefore は null。0 件は items が []', async () => {
    const w = await world()
    expect((await call(w.api, 'GET', listUrl(kind), w.ta)).body).toEqual({ items: [], nextBefore: null })
    for (let i = 0; i < MINE_PAGE; i++) w.api.seedMine(kind, w.a, w.api.seedRecipe({ author: w.o, title: `レシピ${i}` }))
    const res = await call(w.api, 'GET', listUrl(kind), w.ta)
    expect(res.body.items).toHaveLength(MINE_PAGE)
    expect(res.body.nextBefore).toBeNull()
  })

  it('付け直す（外してまた付ける）と日時が新しくなり、先頭に移る。付いたままの PUT は日時を変えない', async () => {
    const w = await world()
    const r2 = w.api.seedRecipe({ author: w.o, title: '卵焼き' })
    w.api.seedMine(kind, w.a, w.r)
    w.api.seedMine(kind, w.a, r2) // r2 のほうが新しい
    expect((await call(w.api, 'GET', listUrl(kind), w.ta)).body.items.map((i: any) => i.id)).toEqual([r2.id, w.r.id])
    await call(w.api, 'PUT', `/api/recipes/${w.r.id}/${urlOf(kind)}`, w.ta)
    expect((await call(w.api, 'GET', listUrl(kind), w.ta)).body.items.map((i: any) => i.id), '付いたままの PUT は順を変えない').toEqual([r2.id, w.r.id])
    await call(w.api, 'DELETE', `/api/recipes/${w.r.id}/${urlOf(kind)}`, w.ta)
    w.api.tick(3)
    await call(w.api, 'PUT', `/api/recipes/${w.r.id}/${urlOf(kind)}`, w.ta)
    expect((await call(w.api, 'GET', listUrl(kind), w.ta)).body.items.map((i: any) => i.id)).toEqual([w.r.id, r2.id])
  })

  it('判定の順：メソッド 405（Allow: GET）→ 札 401 → 目印 400。目印は「秒-番号」だけ', async () => {
    const w = await world()
    const post = await call(w.api, 'POST', listUrl(kind), w.ta, {})
    expect(post.status).toBe(405)
    expect(post.allow).toBe('GET')
    expect((await call(w.api, 'GET', listUrl(kind), null)).status).toBe(401)
    expect((await call(w.api, 'GET', `${listUrl(kind)}?before=bad`, null)).status, '札が先').toBe(401)
    for (const bad of ['x', '5', '1-0', '-1-3', '1-2-3', '', '99999999999999999999-1']) {
      const res = await call(w.api, 'GET', `${listUrl(kind)}?before=${bad}`, w.ta)
      expect(res.status, `before=${bad}`).toBe(400)
      expect(res.body.fields.before).toBeTruthy()
    }
    expect((await call(w.api, 'GET', `${listUrl(kind)}?before=1-1`, w.ta)).status, '対：正しい形は 200').toBe(200)
  })

  it('レシピを消すと、一覧にも数にも入らない（ON DELETE CASCADE）。別の人の行は数えない', async () => {
    const w = await world()
    w.api.seedMine(kind, w.a, w.r)
    w.api.seedMine(kind, w.b, w.r)
    expect(w.api.mineCount(kind, w.a)).toBe(1)
    w.api.removeBehindTheScenes(w.r.id)
    expect(w.api.mineCount(kind, w.a)).toBe(0)
    expect((await call(w.api, 'GET', listUrl(kind), w.ta)).body.items).toEqual([])
    expect((await call(w.api, 'PUT', `/api/recipes/${w.r.id}/${urlOf(kind)}`, w.ta)).status, '消えたレシピは 404').toBe(404)
  })

  it('mineIds（画面のテストが「いまの正しい並び」として使う）は、一覧の返事の並びと同じ全件。付け直すと先頭へ移る。別の人・消えたレシピは入らない', async () => {
    const w = await world()
    const r2 = w.api.seedRecipe({ author: w.o, title: '卵焼き' })
    const r3 = w.api.seedRecipe({ author: w.o, title: '味噌汁' })
    const t0 = Date.parse('2026-11-01T00:00:00Z') // 偽の時計のいま（11-09）より前。付け直したレシピが、いまの時刻で先頭に来る
    w.api.seedMine(kind, w.a, w.r, { atMs: t0 })
    w.api.seedMine(kind, w.a, r2, { atMs: t0 + 5000 })
    w.api.seedMine(kind, w.a, r3, { atMs: t0 + 5000 }) // 同じ秒：番号の大きい r3 が先
    w.api.seedMine(kind, w.b, w.r, { atMs: t0 + 9000 })
    const res = await call(w.api, 'GET', listUrl(kind), w.ta)
    expect(w.api.mineIds(kind, w.a)).toEqual(res.body.items.map((i: any) => i.id))
    expect(w.api.mineIds(kind, w.a)).toEqual([r3.id, r2.id, w.r.id])
    expect(w.api.mineIds(kind, w.b), '別の人の分は別').toEqual([w.r.id])
    // 付け直す（外してまた付ける）と先頭へ移る
    expect((await call(w.api, 'DELETE', `/api/recipes/${w.r.id}/${urlOf(kind)}`, w.ta)).status).toBe(204)
    expect((await call(w.api, 'PUT', `/api/recipes/${w.r.id}/${urlOf(kind)}`, w.ta)).status).toBe(204)
    expect(w.api.mineIds(kind, w.a)[0], '付け直したレシピが先頭').toBe(w.r.id)
    // レシピが消えたら入らない（CASCADE）
    w.api.removeBehindTheScenes(r2.id)
    expect(w.api.mineIds(kind, w.a)).not.toContain(r2.id)
    expect(w.api.mineIds(kind, w.a)).toHaveLength(w.api.mineCount(kind, w.a))
  })

  it('mineBody（「いまの中身」を控える道具）は、一覧の返事の本文と同じ（1 ページ目・目印つきの 2 ページ目）。呼び出しの記録に残らない。形の合わない目印は例外', async () => {
    const w = await world()
    for (let i = 0; i < MINE_PAGE + 5; i++) w.api.seedMine(kind, w.a, w.api.seedRecipe({ author: w.o, title: `レシピ${i}` }))
    const first = await call(w.api, 'GET', listUrl(kind), w.ta)
    const second = await call(w.api, 'GET', `${listUrl(kind)}?before=${first.body.nextBefore}`, w.ta)
    const callsBefore = w.api.calls.length
    expect(w.api.mineBody(kind, w.a)).toEqual(first.body)
    expect(w.api.mineBody(kind, w.a, first.body.nextBefore)).toEqual(second.body)
    expect(w.api.mineBody(kind, w.b), '別の人は空').toEqual({ items: [], nextBefore: null })
    expect(w.api.calls, '呼び出しの記録に残らない').toHaveLength(callsBefore)
    expect(() => w.api.mineBody(kind, w.a, 'abc')).toThrow()
  })
})

describe('偽のサーバー：作りたいと定番は別々（別の表・別の数）', () => {
  it('作りたいを付けても定番は付かない（逆も同じ）。上限も別々に数える', async () => {
    const w = await world()
    await call(w.api, 'PUT', `/api/recipes/${w.r.id}/want`, w.ta)
    expect(w.api.mineHas('want', w.a, w.r)).toBe(true)
    expect(w.api.mineHas('staple', w.a, w.r)).toBe(false)
    await call(w.api, 'PUT', `/api/recipes/${w.r.id}/staple`, w.ta)
    await call(w.api, 'DELETE', `/api/recipes/${w.r.id}/want`, w.ta)
    expect(w.api.mineHas('want', w.a, w.r)).toBe(false)
    expect(w.api.mineHas('staple', w.a, w.r), '作りたいを外しても定番は残る').toBe(true)
    const many = Array.from({ length: MINE_LIMIT }, (_v, i) => w.api.seedRecipe({ author: w.o, title: `レシピ${i}` }))
    for (const x of many) w.api.seedMine('want', w.b, x)
    expect((await call(w.api, 'PUT', `/api/recipes/${w.r.id}/staple`, w.tb)).status, '作りたいが上限でも、定番は付けられる').toBe(204)
    expect((await call(w.api, 'PUT', `/api/recipes/${w.r.id}/want`, w.tb)).status, '作りたいは上限').toBe(429)
  })
})

describe('偽のサーバー：詳細の myWant・myStaple（api-design-stage3.md の 5 節）', () => {
  it('ログイン中だけ付く（真偽）。ログインなしはキーを出さない。ほかの人が付けたかは返さない', async () => {
    const w = await world()
    w.api.seedMine('want', w.a, w.r)
    w.api.seedMine('staple', w.b, w.r)
    const mine = (await call(w.api, 'GET', `/api/recipes/${w.r.id}`, w.ta)).body
    expect(mine.myWant).toBe(true)
    expect(mine.myStaple, '定番は別').toBe(false)
    const other = (await call(w.api, 'GET', `/api/recipes/${w.r.id}`, w.tb)).body
    expect(other.myWant, 'ほかの人の作りたいは見えない').toBe(false)
    expect(other.myStaple).toBe(true)
    const anon = (await call(w.api, 'GET', `/api/recipes/${w.r.id}`, null)).body
    expect('myWant' in anon, 'ログインなしはキーなし').toBe(false)
    expect('myStaple' in anon).toBe(false)
  })
})

describe('偽のサーバー：上限の文言は設計書の表のとおり（api-design-stage3.md の 8 節）', () => {
  it.each(MINE_KINDS)('%s の detail は設計書の表にある（1 文字もちがえず）', (kind) => {
    expect(apiDoc).toContain(`| ${kind === 'want' ? '作りたい' : '定番'} | ${MINE_LIMIT_DETAIL[kind]} |`)
  })
  it('上限の数は 200・一覧は 20 件（設計書の表の数）', () => {
    expect(MINE_LIMIT).toBe(200)
    expect(MINE_PAGE).toBe(20)
    expect(apiDoc).toContain('お気に入り 1,000・作りたい 200・定番 200・フォロー 500')
  })
})
