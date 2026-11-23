// 偽のサーバー自身の確かめ（第 3 段階 3-2・みんなのコツ・なるほど・コツを消す・届いたこと。api-design-stage3.md の 4 節）。画面は使わない。
// 画面のテスト（tips-*.test.ts）が落ちたとき、偽のサーバーの不具合でないことを言えるようにするため。
// 判定の順・返事の形は、本物（backend/tips.go の listTips・changeThanks・deleteCookTip・listReceived）と同じ。
// 偽のサーバーは「テストの道具」なので、これらは先に通る（画面のテストと違い、落ちる側ではない）。
import { describe, it, expect } from 'vitest'
import { createFakeApi, TIPS_PAGE, RECEIVED_MAX, type FakeApi, type FakeUser } from './fakeApi'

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
  const c = api.seedUser()
  const r = api.seedRecipe({ author: o, title: '肉じゃが' })
  return { api, o, a, b, c, r, to: await tokenOf(api, o), ta: await tokenOf(api, a), tb: await tokenOf(api, b), tc: await tokenOf(api, c) }
}
const tips = (api: FakeApi, rid: number, t: string | null, q = '') => call(api, 'GET', `/api/recipes/${rid}/tips${q}`, t)

describe('偽のサーバー：コツの一覧（GET /api/recipes/{id}/tips）', () => {
  it('なるほどの多い順・同数は番号の大きい順。各行の形は 6 つ（mine の行にだけ cookId）', async () => {
    const w = await world()
    const t1 = w.api.seedTip({ user: w.a, recipe: w.r, body: 'A のコツ' })
    const t2 = w.api.seedTip({ user: w.b, recipe: w.r, body: 'B のコツ', thankedBy: [w.a, w.c] })
    const t3 = w.api.seedTip({ user: w.c, recipe: w.r, body: 'C のコツ', thankedBy: [w.a] })
    const t4 = w.api.seedTip({ user: w.o, recipe: w.r, body: 'O のコツ' })
    const res = await tips(w.api, w.r.id, w.ta)
    expect(res.status).toBe(200)
    // なるほど: B=2・C=1・A=0（t1）・O=0（t4）。同数 0 は番号の大きい順（t4 が t1 より先）
    expect(res.body.items.map((i: any) => i.id)).toEqual([t2.tipId, t3.tipId, t4.tipId, t1.tipId])
    expect(res.body.nextBefore).toBeNull()
    const mine = res.body.items.find((i: any) => i.id === t1.tipId)
    expect(Object.keys(mine).sort()).toEqual(['author', 'body', 'cookId', 'id', 'mine', 'thankedByMe', 'thanks'])
    expect(mine).toMatchObject({ mine: true, thankedByMe: false, thanks: 0, cookId: t1.cook.id, author: { id: w.a.id, displayName: w.a.displayName } })
    const other = res.body.items.find((i: any) => i.id === t2.tipId)
    expect(Object.keys(other).sort(), '他人の行には cookId のキーがない').toEqual(['author', 'body', 'id', 'mine', 'thankedByMe', 'thanks'])
    expect(other).toMatchObject({ mine: false, thankedByMe: true, thanks: 2 })
  })

  it('札なしでも 200（mine・thankedByMe は偽。cookId はどの行にもない）。札が付いているのに正しくなければ 401', async () => {
    const w = await world()
    w.api.seedTip({ user: w.a, recipe: w.r, body: 'A のコツ', thankedBy: [w.b] })
    const anon = await tips(w.api, w.r.id, null)
    expect(anon.status).toBe(200)
    expect(anon.body.items).toHaveLength(1)
    expect(anon.body.items[0]).toMatchObject({ mine: false, thankedByMe: false, thanks: 1 })
    expect('cookId' in anon.body.items[0]).toBe(false)
    expect((await tips(w.api, w.r.id, 'garbage')).status).toBe(401)
  })

  it('20 件ずつ。続きがあれば nextBefore は最後の行の「なるほどの数-番号」。目印の「あと」から続く（目印の行は出ない）', async () => {
    const w = await world()
    for (let i = 0; i < TIPS_PAGE + 1; i++) w.api.seedTip({ user: w.a, recipe: w.r, body: `コツ${i}` })
    const first = await tips(w.api, w.r.id, null)
    expect(first.body.items).toHaveLength(TIPS_PAGE)
    const last = first.body.items[TIPS_PAGE - 1]
    expect(first.body.nextBefore).toBe(`0-${last.id}`)
    const second = await tips(w.api, w.r.id, null, `?before=${first.body.nextBefore}`)
    expect(second.body.items).toHaveLength(1)
    expect(second.body.nextBefore).toBeNull()
    expect(second.body.items[0].id).toBeLessThan(last.id)
  })

  it('ちょうど 20 件なら nextBefore は null', async () => {
    const w = await world()
    for (let i = 0; i < TIPS_PAGE; i++) w.api.seedTip({ user: w.a, recipe: w.r, body: `コツ${i}` })
    const res = await tips(w.api, w.r.id, null)
    expect(res.body.items).toHaveLength(TIPS_PAGE)
    expect(res.body.nextBefore).toBeNull()
  })

  it('判定の順：メソッド 405（Allow: GET）→ 札 401 → 目印 400 → レシピがない 404。読めない番号は 404', async () => {
    const w = await world()
    const post = await call(w.api, 'POST', `/api/recipes/${w.r.id}/tips`, w.ta, {})
    expect(post.status).toBe(405)
    expect(post.allow).toBe('GET')
    expect((await call(w.api, 'GET', `/api/recipes/${w.r.id}/tips?before=1-1`, 'garbage')).status).toBe(401)
    for (const bad of ['x', '1', '1-0', '-1-3', '1-2-3', '', '99999999999999999999-1']) {
      const res = await tips(w.api, w.r.id, null, `?before=${bad}`)
      expect(res.status, `before=${bad}`).toBe(400)
      expect(res.body.fields.before).toBeTruthy()
    }
    expect((await tips(w.api, 9999, null, '?before=bad')).status, '目印の形のまちがいは、レシピがないより先').toBe(400)
    expect((await tips(w.api, 9999, null)).status).toBe(404)
    expect((await call(w.api, 'GET', '/api/recipes/abc/tips', null)).status).toBe(404)
    expect((await call(w.api, 'GET', '/api/recipes/0/tips', null)).status).toBe(404)
  })

  it('レシピを消すと、コツは出ない（404）。コツを消すと一覧から消える', async () => {
    const w = await world()
    const t = w.api.seedTip({ user: w.a, recipe: w.r, body: 'A のコツ' })
    w.api.removeTipBehindTheScenes(t.cook.id)
    expect((await tips(w.api, w.r.id, null)).body.items).toEqual([])
    w.api.removeBehindTheScenes(w.r.id)
    expect((await tips(w.api, w.r.id, null)).status).toBe(404)
  })
})

describe('偽のサーバー：なるほど（PUT／DELETE /api/tips/{id}/thanks）', () => {
  it('PUT で付き、DELETE で外れる。何回押しても 204 で同じ結果（付いていれば PUT は 204 のまま・無ければ DELETE も 204）', async () => {
    const w = await world()
    const t = w.api.seedTip({ user: w.a, recipe: w.r, body: 'コツ' })
    const url = `/api/tips/${t.tipId}/thanks`
    expect((await call(w.api, 'PUT', url, w.tb)).status).toBe(204)
    expect((await call(w.api, 'PUT', url, w.tb)).status).toBe(204)
    expect(w.api.thanksCount(t.tipId), '2 回押しても 1 行').toBe(1)
    expect((await call(w.api, 'PUT', url, w.tc)).status).toBe(204)
    expect(w.api.thanksCount(t.tipId)).toBe(2)
    expect((await call(w.api, 'DELETE', url, w.tb)).status).toBe(204)
    expect((await call(w.api, 'DELETE', url, w.tb)).status).toBe(204)
    expect(w.api.thankedBy(t.tipId)).toEqual([w.c.id])
  })

  it('判定の順：札 401 → コツがない 404 → 自分のコツは PUT が 403・DELETE は 204 で何もしない', async () => {
    const w = await world()
    const t = w.api.seedTip({ user: w.a, recipe: w.r, body: 'コツ' })
    const url = `/api/tips/${t.tipId}/thanks`
    expect((await call(w.api, 'PUT', url, null)).status).toBe(401)
    expect((await call(w.api, 'PUT', `/api/tips/9999/thanks`, w.tb)).status).toBe(404)
    const own = await call(w.api, 'PUT', url, w.ta)
    expect(own.status).toBe(403)
    expect(own.body.code).toBe('forbidden')
    expect((await call(w.api, 'DELETE', url, w.ta)).status).toBe(204)
    expect(w.api.thanksCount(t.tipId), '自分のコツへのなるほどは付かない').toBe(0)
    const bad = await call(w.api, 'POST', url, w.tb, {})
    expect(bad.status).toBe(405)
    expect(bad.allow).toBe('PUT, DELETE')
    expect((await call(w.api, 'PUT', '/api/tips/abc/thanks', w.tb)).status).toBe(404)
  })

  it('コツを消すとなるほども消え、同じ番号は戻らない（付け直すと新しい番号の別のコツ）', async () => {
    const w = await world()
    const t = w.api.seedTip({ user: w.a, recipe: w.r, body: 'コツ', thankedBy: [w.b] })
    expect((await call(w.api, 'DELETE', `/api/cooks/${t.cook.id}/tip`, w.ta)).status).toBe(204)
    expect(w.api.thanksCount(t.tipId)).toBe(0)
    expect((await call(w.api, 'PUT', `/api/tips/${t.tipId}/thanks`, w.tc)).status, '消えたコツへ').toBe(404)
    expect((await call(w.api, 'PUT', `/api/cooks/${t.cook.id}/tip`, w.ta, { body: '新しいコツ' })).status).toBe(204)
    const again = w.api.tipIdOf(t.cook)
    expect(again).not.toBe(t.tipId)
    expect(w.api.thanksCount(again!)).toBe(0)
  })

  it('置きかえ（PUT /api/cooks/{id}/tip）では番号もなるほども変わらない', async () => {
    const w = await world()
    const t = w.api.seedTip({ user: w.a, recipe: w.r, body: '前のコツ', thankedBy: [w.b] })
    expect((await call(w.api, 'PUT', `/api/cooks/${t.cook.id}/tip`, w.ta, { body: '直したコツ' })).status).toBe(204)
    expect(w.api.tipIdOf(t.cook)).toBe(t.tipId)
    expect(w.api.thanksCount(t.tipId)).toBe(1)
    const list = await tips(w.api, w.r.id, null)
    expect(list.body.items[0]).toMatchObject({ id: t.tipId, body: '直したコツ', thanks: 1 })
  })
})

describe('偽のサーバー：コツを消す（DELETE /api/cooks/{id}/tip）', () => {
  it('本人の記録のコツは 204。記録は残る。2 回目・他人・ない・コツのない記録は 404', async () => {
    const w = await world()
    const t = w.api.seedTip({ user: w.a, recipe: w.r, body: 'コツ' })
    const noTip = w.api.seedCook({ user: w.a, recipe: w.r, result: 'good' })
    const failed = w.api.seedCook({ user: w.a, recipe: w.r, result: 'fail' })
    const url = `/api/cooks/${t.cook.id}/tip`
    expect((await call(w.api, 'DELETE', url, null)).status).toBe(401)
    expect((await call(w.api, 'DELETE', url, w.tb)).status, '他人の記録（あることを教えない）').toBe(404)
    expect((await call(w.api, 'DELETE', url, w.ta)).status).toBe(204)
    expect(w.api.cooks.some((c) => c.id === t.cook.id), '記録は残る').toBe(true)
    expect((await call(w.api, 'DELETE', url, w.ta)).status, '2 回目').toBe(404)
    expect((await call(w.api, 'DELETE', `/api/cooks/${noTip.id}/tip`, w.ta)).status, 'コツのない good').toBe(404)
    expect((await call(w.api, 'DELETE', `/api/cooks/${failed.id}/tip`, w.ta)).status, 'fail の記録').toBe(404)
    expect((await call(w.api, 'DELETE', '/api/cooks/9999/tip', w.ta)).status).toBe(404)
  })

  it('PUT と DELETE 以外は 405（Allow: PUT, DELETE）', async () => {
    const w = await world()
    const t = w.api.seedTip({ user: w.a, recipe: w.r, body: 'コツ' })
    const res = await call(w.api, 'GET', `/api/cooks/${t.cook.id}/tip`, w.ta)
    expect(res.status).toBe(405)
    expect(res.allow).toBe('PUT, DELETE')
  })
})

describe('偽のサーバー：届いたこと（GET /api/me/received）', () => {
  it('自分のレシピに付いた、ほかの人の good だけ。新しい順。形は 5 つ。fail・自分の記録・ほかの人のレシピは出ない', async () => {
    const w = await world()
    const mine2 = w.api.seedRecipe({ author: w.o, title: '卵焼き' })
    const others = w.api.seedRecipe({ author: w.a, title: 'ほかの人のレシピ' })
    const c1 = w.api.seedCook({ user: w.a, recipe: w.r, result: 'good' })
    w.api.seedCook({ user: w.b, recipe: w.r, result: 'fail', reasons: ['taste'], note: 'ひみつ' })
    const c3 = w.api.seedCook({ user: w.b, recipe: mine2, result: 'good' })
    w.api.seedCook({ user: w.o, recipe: w.r, result: 'good' }) // 自分の記録
    w.api.seedCook({ user: w.b, recipe: others, result: 'good' }) // ほかの人のレシピ
    const res = await call(w.api, 'GET', '/api/me/received', w.to)
    expect(res.status).toBe(200)
    expect(res.body.items.map((i: any) => i.cookId)).toEqual([c3.id, c1.id])
    expect(Object.keys(res.body.items[0]).sort()).toEqual(['cookId', 'cooker', 'createdAt', 'recipeId', 'recipeTitle'])
    expect(res.body.items[0]).toMatchObject({ recipeId: mine2.id, recipeTitle: '卵焼き', cooker: { id: w.b.id, displayName: w.b.displayName } })
    expect(JSON.stringify(res.body)).not.toContain('ひみつ')
  })

  it('?recipe= はそのレシピの分だけ。自分のレシピでない・ない・消えたレシピは 200 で {items: []}。消えたレシピの記録は出ない', async () => {
    const w = await world()
    const r2 = w.api.seedRecipe({ author: w.o, title: '卵焼き' })
    const other = w.api.seedRecipe({ author: w.a, title: 'A のレシピ' })
    const c1 = w.api.seedCook({ user: w.a, recipe: w.r, result: 'good' })
    w.api.seedCook({ user: w.b, recipe: r2, result: 'good' })
    w.api.seedCook({ user: w.b, recipe: other, result: 'good' })
    const only = await call(w.api, 'GET', `/api/me/received?recipe=${w.r.id}`, w.to)
    expect(only.body.items.map((i: any) => i.cookId)).toEqual([c1.id])
    expect((await call(w.api, 'GET', `/api/me/received?recipe=${other.id}`, w.to)).body).toEqual({ items: [] })
    expect((await call(w.api, 'GET', '/api/me/received?recipe=9999', w.to)).body).toEqual({ items: [] })
    w.api.removeBehindTheScenes(r2.id)
    expect((await call(w.api, 'GET', '/api/me/received', w.to)).body.items.map((i: any) => i.recipeId)).toEqual([w.r.id])
  })

  it('判定の順：札 401 → recipe の形 400（fields.recipe）。2 つ付いたら最初の値。405（Allow: GET）。50 件まで', async () => {
    const w = await world()
    expect((await call(w.api, 'GET', '/api/me/received', null)).status).toBe(401)
    for (const bad of ['', 'abc', '0', '-1', '1.5', '01x', '99999999999999999999']) {
      const res = await call(w.api, 'GET', `/api/me/received?recipe=${bad}`, w.to)
      expect(res.status, `recipe=${bad}`).toBe(400)
      expect(res.body.fields.recipe).toBeTruthy()
    }
    w.api.seedCook({ user: w.a, recipe: w.r, result: 'good' })
    const twice = await call(w.api, 'GET', `/api/me/received?recipe=${w.r.id}&recipe=abc`, w.to)
    expect(twice.status).toBe(200)
    expect(twice.body.items).toHaveLength(1)
    const post = await call(w.api, 'POST', '/api/me/received', w.to, {})
    expect(post.status).toBe(405)
    expect(post.allow).toBe('GET')
    for (let i = 0; i < RECEIVED_MAX + 5; i++) w.api.seedCook({ user: w.b, recipe: w.r, result: 'good' })
    expect((await call(w.api, 'GET', '/api/me/received', w.to)).body.items).toHaveLength(RECEIVED_MAX)
  })
})

describe('偽のサーバー：kind（一覧・詳細・家系図）', () => {
  it('一覧の 1 件の kind は、仕込んだ値のとおり（壊れた値も）。仕込まなければ入れない。詳細の arrange.kind は仕込みのとおり', async () => {
    const api = createFakeApi()
    const o = api.seedUser()
    const rev = api.seedRecipe({ author: o, title: 'R', kind: 'revenge', arrange: { kind: 'revenge', parentRecipeId: 1 } })
    const weird = api.seedRecipe({ author: o, title: 'W', kind: { x: 1 } })
    const plain = api.seedRecipe({ author: o, title: 'P' })
    const list = await (await api.fetch('/api/recipes')).json()
    const by = (id: number) => list.items.find((i: any) => i.id === id)
    expect(by(rev.id).kind).toBe('revenge')
    expect(by(weird.id).kind).toEqual({ x: 1 })
    expect('kind' in by(plain.id)).toBe(false)
    const detail = await (await api.fetch(`/api/recipes/${rev.id}`)).json()
    expect(detail.recipe.arrange.kind).toBe('revenge')
  })
})
