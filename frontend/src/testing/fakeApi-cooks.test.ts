// 偽のサーバー自身の確かめ（第 3 段階 3-1・作ってみた。api-design-stage3.md の 3 節・4 節）。画面は使わない。
// 画面のテスト（cooks-*.test.ts）が落ちたとき、偽のサーバーの不具合でないことを言えるようにするため。
// 数え方・firstTime・failReasons・myLast・番号札・400 の欄は、本物（backend/cooks.go）と同じ決まりのとおり。
import { describe, it, expect } from 'vitest'
import { createFakeApi, MSG, type FakeApi, type FakeUser } from './fakeApi'

async function tokenOf(api: FakeApi, u: FakeUser): Promise<string> {
  const res = await api.fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: u.email, password: u.password }),
  })
  return ((await res.json()) as any).accessToken
}
async function call(api: FakeApi, method: string, path: string, token: string | null, body?: unknown, key?: string) {
  const headers: Record<string, string> = {}
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (token) headers['Authorization'] = `Bearer ${token}`
  if (key) headers['Idempotency-Key'] = key
  const res = await api.fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
}
async function world() {
  const api = createFakeApi()
  const o = api.seedUser() // 作者
  const a = api.seedUser()
  const b = api.seedUser()
  const r = api.seedRecipe({ author: o, title: '肉じゃが' })
  return { api, o, a, b, r, ta: await tokenOf(api, a), tb: await tokenOf(api, b), to: await tokenOf(api, o) }
}
const cook = (api: FakeApi, rid: number, t: string, body: unknown, key?: string) => call(api, 'POST', `/api/recipes/${rid}/cooks`, t, body, key)

describe('偽のサーバー：作ってみたの記録', () => {
  it('CK1・CK3：good は 201。作った人の数は人数（同じ人は 1 人）。2 回目の成功は firstTime が false', async () => {
    const { api, r, ta, tb } = await world()
    const first = await cook(api, r.id, ta, { result: 'good' }, 'k1')
    expect(first.status).toBe(201)
    expect(first.body).toMatchObject({ cookers: 1, firstTime: true, cook: { recipeId: r.id, result: 'good', reasons: [] } })
    const again = await cook(api, r.id, ta, { result: 'good' }, 'k2')
    expect(again.body).toMatchObject({ cookers: 1, firstTime: false })
    const other = await cook(api, r.id, tb, { result: 'good' }, 'k3')
    expect(other.body).toMatchObject({ cookers: 2, firstTime: true })
    expect(api.cooks).toHaveLength(3) // 記録の件数は 3、人の数は 2
  })
  it('CK2：同じ番号札は 200 で最初の記録。記録は増えない', async () => {
    const { api, r, ta } = await world()
    const a = await cook(api, r.id, ta, { result: 'good' }, 'k1')
    const b = await cook(api, r.id, ta, { result: 'good' }, 'k1')
    expect(b.status).toBe(200)
    expect(b.body.cook.id).toBe(a.body.cook.id)
    expect(api.cooks).toHaveLength(1)
  })
  it('CK13：記録を消したあとの同じ番号札は 404（生き返らせない）', async () => {
    const { api, r, ta } = await world()
    await cook(api, r.id, ta, { result: 'good' }, 'k1')
    api.cooks.splice(0, 1)
    expect((await cook(api, r.id, ta, { result: 'good' }, 'k1')).status).toBe(404)
  })
  it('CK7：形のまちがいは 400（欄ごと）で、番号札を記録しない。直して同じ番号札で送れる', async () => {
    const { api, r, ta } = await world()
    const bad = await cook(api, r.id, ta, { result: 'good', reasons: ['taste'] }, 'k1')
    expect(bad.status).toBe(400)
    expect(bad.body.fields.reasons).toBe(MSG.cookReasonsOnGood)
    const rows: [unknown, string, string][] = [
      [{}, 'result', MSG.cookResultBad],
      [{ result: 'ok' }, 'result', MSG.cookResultBad],
      [{ result: 'good', note: 'メモ' }, 'note', MSG.cookNoteOnGood],
      [{ result: 'fail', tip: 'コツ' }, 'tip', MSG.cookTipOnFail],
      [{ result: 'fail', reasons: ['taste', 'taste'] }, 'reasons', MSG.cookReasonsBad],
      [{ result: 'fail', reasons: ['salty'] }, 'reasons', MSG.cookReasonsBad],
      [{ result: 'fail', note: 'あ'.repeat(501) }, 'note', MSG.cookNoteLong],
      [{ result: 'good', tip: 'あ'.repeat(201) }, 'tip', MSG.cookTipLong],
      [{ result: 'fail', note: 'a\u0000b' }, 'note', MSG.badChars],
    ]
    for (const [body, field, msg] of rows) {
      const res = await cook(api, r.id, ta, body, 'k1')
      expect(res.status, JSON.stringify(body)).toBe(400)
      expect(res.body.fields[field], JSON.stringify(body)).toBe(msg)
    }
    expect(api.cooks).toHaveLength(0)
    expect((await cook(api, r.id, ta, { result: 'good' }, 'k1')).status).toBe(201) // 同じ番号札で通る
  })
  it('CK10：500 字・200 字ちょうどは通る（数えるのは文字。絵文字は 1 字）。空白・見えない字だけは「付けない」', async () => {
    const { api, r, ta } = await world()
    const ok = await cook(api, r.id, ta, { result: 'fail', note: '🍙'.repeat(500) })
    expect(ok.status).toBe(201)
    const empty = await cook(api, r.id, ta, { result: 'fail', note: ' ​ ' })
    expect(empty.status).toBe(201)
    expect(empty.body.cook.note).toBeUndefined()
    expect((await cook(api, r.id, ta, { result: 'good', tip: 'あ'.repeat(200) })).status).toBe(201)
  })
  it('CK8・認証：レシピがなければ 404、札がなければ 401', async () => {
    const { api, r, ta } = await world()
    expect((await cook(api, 999, ta, { result: 'good' })).status).toBe(404)
    expect((await cook(api, r.id, 'x', { result: 'good' })).status).toBe(401)
    expect((await call(api, 'POST', `/api/recipes/${r.id}/cooks`, null, { result: 'good' })).status).toBe(401)
  })
})

describe('偽のサーバー：詳細の cookers・failReasons・myLast', () => {
  it('cookers は誰でも（札なしでも）。failReasons は作者だけ（人の数）。myLast は本人だけ', async () => {
    const { api, r, ta, tb, to } = await world()
    await cook(api, r.id, ta, { result: 'fail', reasons: ['moisture'], note: '塩が多かった' })
    await cook(api, r.id, tb, { result: 'fail', reasons: ['moisture', 'heat'] })
    await cook(api, r.id, ta, { result: 'fail', reasons: ['moisture'] }) // 同じ人の 2 回目は数えない
    await cook(api, r.id, tb, { result: 'good' })
    const anon = (await call(api, 'GET', `/api/recipes/${r.id}`, null)).body
    expect(anon.cookers).toBe(1)
    expect(anon.failReasons).toBeUndefined()
    expect(anon.myLast).toBeUndefined()
    const owner = (await call(api, 'GET', `/api/recipes/${r.id}`, to)).body
    expect(owner.failReasons).toEqual({ taste: 0, moisture: 2, heat: 1, other: 0 })
    expect(owner.myLast).toBeUndefined()
    const mine = (await call(api, 'GET', `/api/recipes/${r.id}`, ta)).body
    expect(mine.failReasons).toBeUndefined()
    expect(mine.myLast).toMatchObject({ result: 'fail', reasons: ['moisture'] })
    expect(mine.myLast.note).toBeUndefined() // 2 回目には note がない
    // CK17：fail → good の順なら、myLast は直近の good
    expect((await call(api, 'GET', `/api/recipes/${r.id}`, tb)).body.myLast.result).toBe('good')
  })
  it('CK5：note は、本人の myLast にだけある。ほかの人の返事の全文に出ない', async () => {
    const { api, r, ta, tb, to } = await world()
    await cook(api, r.id, ta, { result: 'fail', note: '塩が多かった' })
    expect(JSON.stringify((await call(api, 'GET', `/api/recipes/${r.id}`, ta)).body)).toContain('塩が多かった')
    for (const t of [tb, to, null]) expect(JSON.stringify((await call(api, 'GET', `/api/recipes/${r.id}`, t)).body)).not.toContain('塩が多かった')
  })
  it('札が付いているのに正しくない詳細は 401（未ログインと同じ 200 にしない）。札がなければ 200', async () => {
    const { api, r } = await world()
    expect((await call(api, 'GET', `/api/recipes/${r.id}`, 'bad-token')).status).toBe(401)
    expect((await call(api, 'GET', `/api/recipes/${r.id}`, null)).status).toBe(200)
  })
})

describe('偽のサーバー：PUT /api/cooks/{id}/tip', () => {
  it('本人の good だけ：置きかえ・204。fail は 400。他人の記録は 404。空・201 字・使えない字は 400', async () => {
    const { api, r, ta, tb } = await world()
    const good = (await cook(api, r.id, ta, { result: 'good' })).body.cook.id
    const fail = (await cook(api, r.id, ta, { result: 'fail' })).body.cook.id
    expect((await call(api, 'PUT', `/api/cooks/${good}/tip`, ta, { body: '水を少なめに' })).status).toBe(204)
    expect(api.cooks.find((c) => c.id === good)!.tip).toBe('水を少なめに')
    expect((await call(api, 'PUT', `/api/cooks/${good}/tip`, ta, { body: '水をもっと少なく' })).status).toBe(204)
    expect(api.cooks.find((c) => c.id === good)!.tip).toBe('水をもっと少なく')
    expect((await call(api, 'PUT', `/api/cooks/${fail}/tip`, ta, { body: 'コツ' })).status).toBe(400)
    expect((await call(api, 'PUT', `/api/cooks/${good}/tip`, tb, { body: 'コツ' })).status).toBe(404)
    expect((await call(api, 'PUT', `/api/cooks/${good}/tip`, null, { body: 'コツ' })).status).toBe(401)
    for (const body of ['', ' ​ ', 'あ'.repeat(201), 'a\u0000b']) {
      expect((await call(api, 'PUT', `/api/cooks/${good}/tip`, ta, { body })).status, body).toBe(400)
    }
    expect(api.cooks.find((c) => c.id === good)!.tip).toBe('水をもっと少なく') // 400 では変わらない
    // body が文字でないときの文言は本物（backend/cooks.go の readTipBody）と同じ（レビュー指摘 11）
    const shape = await call(api, 'PUT', `/api/cooks/${good}/tip`, ta, { body: 5 })
    expect(shape.status).toBe(400)
    expect(shape.body.fields.body).toBe(MSG.cookTipShape)
    expect(MSG.cookTipShape).toBe('コツの形がちがいます')
  })
})
