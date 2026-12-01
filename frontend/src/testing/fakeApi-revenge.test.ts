// 偽のサーバー自身の確かめ（第 3 段階 3-3 の ②-2・リベンジ待ち／物語／もう気にしない。api-design-stage3.md の 3 節「物語を読む」・5 節「リベンジ待ちの決まり」）。画面は使わない。
// 画面のテスト（mine-revenge-*.test.ts・mine-dismiss-*.test.ts）が落ちたとき、偽のサーバーの不具合でないことを言えるようにするため。偽のサーバーは「テストの道具」なので、これらは先に通る。
import { describe, it, expect } from 'vitest'
import { createFakeApi, REVENGE_PAGE, type FakeApi, type FakeUser } from './fakeApi'

async function tokenOf(api: FakeApi, u: FakeUser): Promise<string> {
  const res = await api.fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: u.email, password: u.password }) })
  return ((await res.json()) as { accessToken: string }).accessToken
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
  const owner = api.seedUser()
  const a = api.seedUser()
  const b = api.seedUser()
  const r1 = api.seedRecipe({ author: owner, title: '肉じゃが' })
  const r2 = api.seedRecipe({ author: owner, title: '卵焼き' })
  return { api, owner, a, b, r1, r2, ta: await tokenOf(api, a), tb: await tokenOf(api, b) }
}

describe('偽のサーバー：リベンジ待ち（GET /api/me/revenge-waiting）', () => {
  it('自分の fail をレシピごとに最新の 1 件だけ出す。cook.id の大きい順。good・他人の記録は出ない。1 件の形は {recipe, cook, canRevenge}', async () => {
    const w = await world()
    w.api.seedCook({ user: w.a, recipe: w.r1, result: 'fail', reasons: ['moisture'] }) // c1（古い）
    const c2 = w.api.seedCook({ user: w.a, recipe: w.r1, result: 'fail', reasons: ['heat'], note: 'メモ' })
    const c3 = w.api.seedCook({ user: w.a, recipe: w.r2, result: 'fail' })
    w.api.seedCook({ user: w.a, recipe: w.r2, result: 'good' })
    w.api.seedCook({ user: w.b, recipe: w.r2, result: 'fail' })
    const res = await call(w.api, 'GET', '/api/me/revenge-waiting', w.ta)
    expect(res.status).toBe(200)
    expect(res.body.items.map((i: { cook: { id: number } }) => i.cook.id)).toEqual([c3.id, c2.id])
    expect(res.body.nextBefore).toBeNull()
    expect(res.body.items[1]).toEqual({ recipe: { id: w.r1.id, title: '肉じゃが', deleted: false }, cook: { id: c2.id, reasons: ['heat'], note: 'メモ', createdAt: c2.createdAt }, canRevenge: true })
    expect('note' in res.body.items[0].cook, 'note がないときはキーを出さない').toBe(false)
  })

  it('外した記録は出ない（外した記録より古い失敗は戻らない）。外したあとの新しい失敗は出る。DELETE で戻る', async () => {
    const w = await world()
    const c1 = w.api.seedCook({ user: w.a, recipe: w.r1, result: 'fail' })
    const c2 = w.api.seedCook({ user: w.a, recipe: w.r1, result: 'fail' })
    expect((await call(w.api, 'PUT', `/api/cooks/${c2.id}/dismiss`, w.ta)).status).toBe(204)
    expect(w.api.revengeIds(w.a), 'c2 を外しても c1 は出ない').toEqual([])
    const c3 = w.api.seedCook({ user: w.a, recipe: w.r1, result: 'fail' })
    expect(w.api.revengeIds(w.a)).toEqual([c3.id])
    expect((await call(w.api, 'DELETE', `/api/cooks/${c2.id}/dismiss`, w.ta)).status).toBe(204)
    expect(w.api.revengeIds(w.a), '最新は c3 のまま').toEqual([c3.id])
    expect(c1.id).toBeLessThan(c2.id)
  })

  it('レシピが消えると recipe.deleted が真・題は記録の写し・canRevenge は偽（記録は消えない）', async () => {
    const w = await world()
    const c = w.api.seedCook({ user: w.a, recipe: w.r1, result: 'fail' })
    w.api.removeBehindTheScenes(w.r1.id)
    const res = await call(w.api, 'GET', '/api/me/revenge-waiting', w.ta)
    expect(res.body.items[0].recipe).toEqual({ id: w.r1.id, title: '肉じゃが', deleted: true })
    expect(res.body.items[0].canRevenge).toBe(false)
    expect(res.body.items[0].cook.id).toBe(c.id)
  })

  it('物語が成立した失敗は出ない（成立のあとの新しい失敗は、また出る）。V に good がないうちは出る', async () => {
    const w = await world()
    const fail = w.api.seedCook({ user: w.a, recipe: w.r1, result: 'fail' })
    const v = w.api.seedRecipe({ author: w.a, title: '改良版' })
    w.api.seedRevengeLink({ failCook: fail, version: v })
    expect(w.api.revengeIds(w.a), 'V に good がまだない').toEqual([fail.id])
    w.api.seedCook({ user: w.a, recipe: v, result: 'good' })
    expect(w.api.revengeIds(w.a), '物語が成立した').toEqual([])
    const again = w.api.seedCook({ user: w.a, recipe: w.r1, result: 'fail' })
    expect(w.api.revengeIds(w.a), '成立のあとの新しい失敗').toEqual([again.id])
  })

  it('20 件ずつ。nextBefore は cook.id の数（続きがなければ null）。before は半角数字だけで 1 以上、ほかは 400（fields.before）。札なしは 401・GET 以外は 405', async () => {
    const w = await world()
    const cs = Array.from({ length: 25 }, () => w.api.seedCook({ user: w.a, recipe: w.api.seedRecipe({ author: w.owner, title: 'x' }), result: 'fail' }))
    const p1 = (await call(w.api, 'GET', '/api/me/revenge-waiting', w.ta)).body
    expect(p1.items).toHaveLength(REVENGE_PAGE)
    expect(p1.nextBefore).toBe(cs[5].id)
    const p2 = (await call(w.api, 'GET', `/api/me/revenge-waiting?before=${p1.nextBefore}`, w.ta)).body
    expect(p2.items.map((i: { cook: { id: number } }) => i.cook.id)).toEqual(cs.slice(0, 5).map((c) => c.id).reverse())
    expect(p2.nextBefore).toBeNull()
    for (const bad of ['0', '-1', 'a', '1.5', '', '1-2']) expect((await call(w.api, 'GET', `/api/me/revenge-waiting?before=${bad}`, w.ta)).status, bad).toBe(400)
    expect((await call(w.api, 'GET', '/api/me/revenge-waiting', null)).status).toBe(401)
    const post = await call(w.api, 'POST', '/api/me/revenge-waiting', w.ta)
    expect(post.status).toBe(405)
    expect(post.allow).toBe('GET')
  })
})

describe('偽のサーバー：物語（GET /api/me/stories）', () => {
  it('V ごとに 1 件。goodCook.id の大きい順。1 件の形は {recipe, failCook, goodCook, diffRecipeId}。V が消えれば diffRecipeId は null で物語は残る', async () => {
    const w = await world()
    const s1 = w.api.seedStory({ user: w.a, recipe: w.r1, reasons: ['moisture', 'heat'], note: 'メモ' })
    const s2 = w.api.seedStory({ user: w.a, recipe: w.r2 })
    w.api.seedCook({ user: w.a, recipe: s1.version, result: 'good' }) // 同じ V に 2 回目の成功：物語は増えない
    const res = (await call(w.api, 'GET', '/api/me/stories', w.ta)).body
    expect(res.items.map((i: { goodCook: { id: number } }) => i.goodCook.id)).toEqual([s2.goodCook.id, s1.goodCook.id])
    expect(res.items[1]).toEqual({
      recipe: { id: w.r1.id, title: '肉じゃが', deleted: false },
      failCook: { id: s1.failCook.id, reasons: ['moisture', 'heat'], note: 'メモ', createdAt: s1.failCook.createdAt },
      goodCook: { id: s1.goodCook.id, recipeId: s1.version.id, createdAt: s1.goodCook.createdAt },
      diffRecipeId: s1.version.id,
    })
    w.api.removeBehindTheScenes(s1.version.id)
    w.api.removeBehindTheScenes(w.r1.id)
    const after = (await call(w.api, 'GET', '/api/me/stories', w.ta)).body
    expect(after.items[1].diffRecipeId).toBeNull()
    expect(after.items[1].recipe).toEqual({ id: w.r1.id, title: '肉じゃが', deleted: true })
    expect(after.items[1].goodCook.recipeId, 'V の番号のまま').toBe(s1.version.id)
  })

  it('成立しない：V に good がない・ほかの人が V に good を付けた・V の作者が自分でない・失敗の記録が消えた', async () => {
    const w = await world()
    const fail = w.api.seedCook({ user: w.a, recipe: w.r1, result: 'fail' })
    const v = w.api.seedRecipe({ author: w.a, title: 'V' })
    w.api.seedRevengeLink({ failCook: fail, version: v })
    expect(w.api.storyIds(w.a), 'good がない').toEqual([])
    w.api.seedCook({ user: w.b, recipe: v, result: 'good' })
    expect(w.api.storyIds(w.a), 'ほかの人の good は成立にしない').toEqual([])
    expect(w.api.storyIds(w.b)).toEqual([])
    const fail2 = w.api.seedCook({ user: w.a, recipe: w.r2, result: 'fail' })
    const v2 = w.api.seedRecipe({ author: w.owner, title: '他人の版' })
    w.api.seedRevengeLink({ failCook: fail2, version: v2 })
    w.api.seedCook({ user: w.a, recipe: v2, result: 'good' })
    expect(w.api.storyIds(w.a), 'V の作者が自分でない').toEqual([])
    const s = w.api.seedStory({ user: w.a, recipe: w.r1 })
    expect(w.api.storyIds(w.a)).toEqual([s.goodCook.id])
    w.api.removeCookBehindTheScenes(s.failCook.id)
    expect(w.api.storyIds(w.a), '失敗の記録が消えた').toEqual([])
  })

  it('20 件ずつ・nextBefore は goodCook.id の数。before の形・札・メソッドはリベンジ待ちと同じ', async () => {
    const w = await world()
    const ss = Array.from({ length: 22 }, () => w.api.seedStory({ user: w.a, recipe: w.r1 }))
    const p1 = (await call(w.api, 'GET', '/api/me/stories', w.ta)).body
    expect(p1.items).toHaveLength(20)
    expect(p1.nextBefore).toBe(ss[2].goodCook.id)
    const p2 = (await call(w.api, 'GET', `/api/me/stories?before=${p1.nextBefore}`, w.ta)).body
    expect(p2.items).toHaveLength(2)
    expect(p2.nextBefore).toBeNull()
    expect((await call(w.api, 'GET', '/api/me/stories?before=0', w.ta)).status).toBe(400)
    expect((await call(w.api, 'GET', '/api/me/stories', null)).status).toBe(401)
    expect((await call(w.api, 'DELETE', '/api/me/stories', w.ta)).status).toBe(405)
  })
})

describe('偽のサーバー：もう気にしない・戻す（PUT／DELETE /api/cooks/{id}/dismiss）', () => {
  it('PUT で外れ、DELETE で戻る。何回押しても 204。他人の記録・good の記録・ない記録は 404。読めない id は、どのメソッドでも 404。札なしは 401（札が先）', async () => {
    const w = await world()
    const f = w.api.seedCook({ user: w.a, recipe: w.r1, result: 'fail' })
    const g = w.api.seedCook({ user: w.a, recipe: w.r1, result: 'good' })
    const url = `/api/cooks/${f.id}/dismiss`
    expect((await call(w.api, 'PUT', url, w.ta)).status).toBe(204)
    expect((await call(w.api, 'PUT', url, w.ta)).status).toBe(204)
    expect(w.api.isDismissed(f.id)).toBe(true)
    expect((await call(w.api, 'DELETE', url, w.ta)).status).toBe(204)
    expect((await call(w.api, 'DELETE', url, w.ta)).status).toBe(204)
    expect(w.api.isDismissed(f.id)).toBe(false)
    expect((await call(w.api, 'PUT', url, w.tb)).status, '他人の記録').toBe(404)
    expect((await call(w.api, 'PUT', `/api/cooks/${g.id}/dismiss`, w.ta)).status, 'good の記録').toBe(404)
    expect((await call(w.api, 'DELETE', `/api/cooks/${g.id}/dismiss`, w.ta)).status).toBe(404)
    expect((await call(w.api, 'PUT', '/api/cooks/9999/dismiss', w.ta)).status).toBe(404)
    expect((await call(w.api, 'PUT', url, null)).status).toBe(401)
    for (const bad of ['abc', '0', '-1', '1.5', '99999999999999999999']) for (const m of ['PUT', 'DELETE', 'GET', 'POST']) expect((await call(w.api, m, `/api/cooks/${bad}/dismiss`, w.ta)).status, `${m} ${bad}`).toBe(404)
    const get = await call(w.api, 'GET', url, w.ta)
    expect(get.status).toBe(405)
    expect(get.allow).toBe('DELETE, PUT')
  })

  it('記録を消すと、外す・戻すは 404（記録は消える）。仕込みの道具：dismissBehindTheScenes は一覧から消し、戻せば出る', async () => {
    const w = await world()
    const f = w.api.seedCook({ user: w.a, recipe: w.r1, result: 'fail' })
    w.api.dismissBehindTheScenes(f.id)
    expect(w.api.revengeIds(w.a)).toEqual([])
    w.api.dismissBehindTheScenes(f.id, false)
    expect(w.api.revengeIds(w.a)).toEqual([f.id])
    w.api.removeCookBehindTheScenes(f.id)
    expect((await call(w.api, 'PUT', `/api/cooks/${f.id}/dismiss`, w.ta)).status).toBe(404)
    expect((await call(w.api, 'DELETE', `/api/cooks/${f.id}/dismiss`, w.ta)).status).toBe(404)
  })
})
