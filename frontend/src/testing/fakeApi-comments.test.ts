// 偽のサーバー自身の確かめ（第 3 段階 3-4・コメント。api-design-stage3.md の 6 節「コメント」と 8 節）。画面は使わない。
// 判定の順・文言は本物のサーバー（backend/social.go の createComment・insertComment・listComments・deleteComment）と同じ。
// 速さ（write_rate）・DB の満杯（storage_full）は、偽のサーバーでは数えない（ほかの書き足す道と同じ。画面のテストは replyError で返す）。
// 3-4 の画面の準備の手順 2。画面の全マスの表の「ありえない」の理由（消す道は 400・409・429 を返さない など）も、ここで確かめる。
import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { createFakeApi, COMMENTS_PAGE, COMMENT_LIMIT, COMMENT_TEXT, type FakeApi, type FakeUser } from './fakeApi'

const apiDoc = readFileSync(`${__dirname}/../../../docs/api-design-stage3.md`, 'utf8')
/** 設計書の表の行「| 場面 | 文言 |」の文言。同じ頭の行が 2 つあるとき（8 節の上限の表と文言の表）は、後ろの行（文言の表）を使う */
const docRow = (head: string) => {
  const row = [...apiDoc.split('\n')].reverse().find((l) => l.startsWith(`| ${head} | `))
  if (!row) throw new Error(`設計書に行がない：${head}`)
  return row.split('|')[2].trim()
}

async function tokenOf(api: FakeApi, u: FakeUser): Promise<string> {
  const res = await api.fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: u.email, password: u.password }),
  })
  return ((await res.json()) as any).accessToken
}
async function call(api: FakeApi, method: string, path: string, token: string | null, opts: { body?: unknown; raw?: string; key?: string } = {}) {
  const headers: Record<string, string> = {}
  if (opts.body !== undefined || opts.raw !== undefined) headers['Content-Type'] = 'application/json'
  if (token) headers['Authorization'] = `Bearer ${token}`
  if (opts.key !== undefined) headers['Idempotency-Key'] = opts.key
  const res = await api.fetch(path, { method, headers, body: opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body)) })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null, allow: res.headers.get('Allow') }
}
async function world() {
  const api = createFakeApi()
  const o = api.seedUser() // レシピの作者
  const a = api.seedUser()
  const b = api.seedUser()
  const r = api.seedRecipe({ author: o, title: '肉じゃが' })
  const r2 = api.seedRecipe({ author: o, title: '豚汁' })
  return { api, o, a, b, r, r2, ta: await tokenOf(api, a), tb: await tokenOf(api, b), to: await tokenOf(api, o) }
}
const url = (id: number | string) => `/api/recipes/${id}/comments`

describe('偽のサーバー：コメントの文言は設計書の表のまま', () => {
  it('6 節の表と 8 節の表の文字と同じ', () => {
    expect(COMMENT_TEXT.empty).toBe(docRow('本文が空（ない・`null`・見えない字だけも）'))
    expect(COMMENT_TEXT.shape).toBe(docRow('本文が文字でない'))
    expect(COMMENT_TEXT.long).toBe(docRow('本文が 501 字以上'))
    expect(COMMENT_TEXT.other).toBe(docRow('他人のコメントを消そうとした（403）'))
    expect(COMMENT_TEXT.gone).toBe(docRow('書く道の 404（レシピがない・番号札のコメントが消えた）'))
    expect(COMMENT_TEXT.limit).toBe(docRow('1 つのレシピのコメント'))
    expect(COMMENT_LIMIT).toBe(1000)
    expect(COMMENTS_PAGE).toBe(20)
  })
})

describe('偽のサーバー：コメントを書く（POST /api/recipes/{id}/comments）', () => {
  it('201 で 1 件の形 {id, author:{id, displayName}, body, createdAt, mine:true}。本文は前後の空白を取る（途中の改行は保つ）', async () => {
    const w = await world()
    const res = await call(w.api, 'POST', url(w.r.id), w.ta, { body: { body: '  おいしい\nまた作る  ' }, key: 'k1' })
    expect(res.status).toBe(201)
    expect(Object.keys(res.body).sort()).toEqual(['author', 'body', 'createdAt', 'id', 'mine'])
    expect(res.body.body).toBe('おいしい\nまた作る')
    expect(res.body.author).toEqual({ id: w.a.id, displayName: w.a.displayName })
    expect(res.body.mine).toBe(true)
    expect(w.api.commentCount(w.r)).toBe(1)
  })

  it('同じ番号札の 2 回目は、本文を見ずに最初のコメントを 200 で返す（1 件のまま）。番号札なしなら 2 回で 2 件', async () => {
    const w = await world()
    const first = await call(w.api, 'POST', url(w.r.id), w.ta, { body: { body: '1 回目' }, key: 'k1' })
    const again = await call(w.api, 'POST', url(w.r.id), w.ta, { body: { body: 'ちがう文' }, key: 'k1' })
    expect(again.status).toBe(200)
    expect(again.body).toEqual(first.body)
    expect(w.api.commentCount(w.r)).toBe(1)
    await call(w.api, 'POST', url(w.r.id), w.ta, { body: { body: '札なし' } })
    await call(w.api, 'POST', url(w.r.id), w.ta, { body: { body: '札なし' } })
    expect(w.api.commentCount(w.r)).toBe(3)
  })

  it('済みの番号札のコメントが消えていたら 404（生き返らせない）・別のレシピのコメントの番号札は 409', async () => {
    const w = await world()
    const first = await call(w.api, 'POST', url(w.r.id), w.ta, { body: { body: '1 回目' }, key: 'k1' })
    expect((await call(w.api, 'POST', url(w.r2.id), w.ta, { body: { body: 'x' }, key: 'k1' })).status, '別のレシピ').toBe(409)
    await call(w.api, 'DELETE', `/api/comments/${first.body.id}`, w.ta)
    const gone = await call(w.api, 'POST', url(w.r.id), w.ta, { body: { body: '1 回目' }, key: 'k1' })
    expect(gone.status).toBe(404)
    expect(gone.body.detail).toBe(COMMENT_TEXT.gone)
    expect(w.api.commentCount(w.r)).toBe(0)
  })

  it('400 で断った番号札は記録しない（直して同じ札で送れる）。札は人ごと（別の人の同じ札は別のコメント）', async () => {
    const w = await world()
    expect((await call(w.api, 'POST', url(w.r.id), w.ta, { body: { body: '' }, key: 'k1' })).status).toBe(400)
    expect((await call(w.api, 'POST', url(w.r.id), w.ta, { body: { body: '直した' }, key: 'k1' })).status).toBe(201)
    expect((await call(w.api, 'POST', url(w.r.id), w.tb, { body: { body: 'b の文' }, key: 'k1' })).status, '別の人の同じ札').toBe(201)
    expect(w.api.commentCount(w.r)).toBe(2)
  })

  it('本文の 400：JSON のオブジェクトでなければ fields なし。空・null・ない・見えない字だけ・文字でない・使えない字・501 字は fields.body', async () => {
    const w = await world()
    for (const raw of ['[]', '"x"', 'not json']) {
      const res = await call(w.api, 'POST', url(w.r.id), w.ta, { raw, key: 'k' })
      expect(res.status, raw).toBe(400)
      expect(res.body.fields, raw).toBeUndefined()
    }
    const cases: [unknown, string][] = [
      [{}, COMMENT_TEXT.empty],
      [{ body: null }, COMMENT_TEXT.empty],
      [{ body: '' }, COMMENT_TEXT.empty],
      [{ body: '   \n ' }, COMMENT_TEXT.empty],
      [{ body: 3 }, COMMENT_TEXT.shape],
      [{ body: 'a\u0000b' }, '使えない文字がふくまれています'],
      [{ body: 'あ'.repeat(501) }, COMMENT_TEXT.long],
    ]
    for (const [body, msg] of cases) {
      const res = await call(w.api, 'POST', url(w.r.id), w.ta, { body, key: 'k' })
      expect(res.status, JSON.stringify(body)).toBe(400)
      expect(res.body.fields?.body, JSON.stringify(body)).toBe(msg)
    }
    expect((await call(w.api, 'POST', url(w.r.id), w.ta, { body: { body: 'あ'.repeat(500) }, key: 'k' })).status, '500 字ちょうどは通る').toBe(201)
  })

  it('判定の順：札 401 → 番号札の形 400 → 本文 400 → レシピ 404 → 上限 429（1 つのレシピに 1,000 件）', async () => {
    const w = await world()
    expect((await call(w.api, 'POST', url(w.r.id), null, { body: { body: 'x' } })).status).toBe(401)
    const longKey = await call(w.api, 'POST', url(w.r.id), w.ta, { body: { body: 'x' }, key: 'k'.repeat(256) })
    expect(longKey.status).toBe(400)
    expect(longKey.body.fields.idempotencyKey).toBeDefined()
    expect((await call(w.api, 'POST', url(9999), w.ta, { body: { body: '' }, key: 'k' })).status, '本文が先').toBe(400)
    const noRecipe = await call(w.api, 'POST', url(9999), w.ta, { body: { body: 'x' }, key: 'k' })
    expect(noRecipe.status).toBe(404)
    expect(noRecipe.body.detail).toBe(COMMENT_TEXT.gone)
    for (let i = 0; i < COMMENT_LIMIT; i++) w.api.seedComment(w.r, w.b, `c${i}`)
    const over = await call(w.api, 'POST', url(w.r.id), w.ta, { body: { body: 'x' }, key: 'k2' })
    expect(over.status).toBe(429)
    expect(over.body.code).toBe('collection_limit')
    expect(over.body.detail).toBe(COMMENT_TEXT.limit)
    expect((await call(w.api, 'POST', url(w.r.id), w.ta, { body: { body: 'x' }, key: 'k2' })).status, '429 の札は記録しない（もう一度も 429）').toBe(429)
  })

  it('ありえないの確かめ：書く道は 403・204 を返さない（作者のレシピでも書ける）', async () => {
    const w = await world()
    expect((await call(w.api, 'POST', url(w.r.id), w.to, { body: { body: '作者' }, key: 'k' })).status).toBe(201)
  })
})

describe('偽のサーバー：コメントを読む（GET /api/recipes/{id}/comments）', () => {
  it('札なしでも読める（mine は全部偽）・札が正しくなければ 401・新しい順・20 件ずつ・nextBefore は数か null', async () => {
    const w = await world()
    const ids = Array.from({ length: COMMENTS_PAGE + 1 }, (_v, i) => w.api.seedComment(w.r, i === 0 ? w.a : w.b, `c${i}`))
    const anon = await call(w.api, 'GET', url(w.r.id), null)
    expect(anon.status).toBe(200)
    expect(anon.body.items).toHaveLength(COMMENTS_PAGE)
    expect(anon.body.items[0].id, '新しい順').toBe(ids[COMMENTS_PAGE])
    expect(anon.body.items.every((c: any) => c.mine === false)).toBe(true)
    expect(typeof anon.body.nextBefore).toBe('number')
    const next = await call(w.api, 'GET', `${url(w.r.id)}?before=${anon.body.nextBefore}`, w.ta)
    expect(next.body.items.map((c: any) => c.id)).toEqual([ids[0]])
    expect(next.body.items[0].mine, '自分のものだけ真').toBe(true)
    expect(next.body.nextBefore).toBeNull()
    expect((await call(w.api, 'GET', url(w.r.id), 'garbage')).status).toBe(401)
  })

  it('判定の順：札 401 → ? の値が読めない 400（fields なし）→ before の形 400（fields.before）→ レシピ 404。0 件は空の一覧', async () => {
    const w = await world()
    const badQuery = await call(w.api, 'GET', `${url(w.r.id)}?before=%zz`, null)
    expect(badQuery.status).toBe(400)
    expect(badQuery.body.fields).toBeUndefined()
    for (const bad of ['abc', '0', '-1', '1.5']) {
      const res = await call(w.api, 'GET', `${url(w.r.id)}?before=${bad}`, null)
      expect(res.status, bad).toBe(400)
      expect(res.body.fields.before, bad).toBeDefined()
    }
    expect((await call(w.api, 'GET', url(9999), null)).status).toBe(404)
    expect((await call(w.api, 'GET', url(w.r.id), null)).body).toEqual({ items: [], nextBefore: null })
  })

  it('番号として読めない id は、メソッドと札によらず 404・ほかのメソッドは 405', async () => {
    const w = await world()
    for (const method of ['GET', 'POST', 'PUT']) expect((await call(w.api, method, url('abc'), null)).status, method).toBe(404)
    const put = await call(w.api, 'PUT', url(w.r.id), w.ta)
    expect(put.status).toBe(405)
  })
})

describe('偽のサーバー：コメントを消す（DELETE /api/comments/{id}）', () => {
  it('自分のものは 204・2 回目は 404・他人のもの（作者のレシピでも）は 403・札なしは 401', async () => {
    const w = await world()
    const mine = w.api.seedComment(w.r, w.a, '自分の')
    const others = w.api.seedComment(w.r, w.b, '他人の')
    expect((await call(w.api, 'DELETE', `/api/comments/${mine}`, null)).status).toBe(401)
    const forbidden = await call(w.api, 'DELETE', `/api/comments/${others}`, w.to)
    expect(forbidden.status, '作者でも他人のコメントは消せない').toBe(403)
    expect(forbidden.body.detail).toBe(COMMENT_TEXT.other)
    expect((await call(w.api, 'DELETE', `/api/comments/${mine}`, w.ta)).status).toBe(204)
    expect((await call(w.api, 'DELETE', `/api/comments/${mine}`, w.ta)).status, '2 回目').toBe(404)
    expect(w.api.commentCount(w.r)).toBe(1)
  })

  it('ありえないの確かめ：消す道は 400・409・429 を返さない（上限のレシピでも消せる。読めない番号は 404）', async () => {
    const w = await world()
    for (let i = 0; i < COMMENT_LIMIT; i++) w.api.seedComment(w.r, w.a, `c${i}`)
    const first = w.api.commentIds(w.r)[0]
    expect((await call(w.api, 'DELETE', `/api/comments/${first}`, w.ta)).status).toBe(204)
    expect((await call(w.api, 'DELETE', '/api/comments/abc', w.ta)).status).toBe(404)
    expect((await call(w.api, 'GET', `/api/comments/${first}`, w.ta)).status, 'DELETE 以外は 405').toBe(405)
  })

  it('レシピを消すと、そのレシピのコメントも消える（番号札の 2 回目も 404）', async () => {
    const w = await world()
    await call(w.api, 'POST', url(w.r.id), w.ta, { body: { body: 'x' }, key: 'k1' })
    w.api.removeBehindTheScenes(w.r.id)
    expect(w.api.commentCount(w.r)).toBe(0)
    expect((await call(w.api, 'POST', url(w.r.id), w.ta, { body: { body: 'x' }, key: 'k1' })).status).toBe(404)
  })
})
