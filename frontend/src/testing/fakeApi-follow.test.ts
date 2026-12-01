// 偽のサーバー自身の確かめ（第 3 段階 3-6・フォロー。api-design-stage3.md の 7 節「フォロー」と 8 節の `collection_limit`）。画面は使わない。
// 本物のサーバー（backend/follow.go）と同じ決まり：判定の順（番号として読めない 404 → メソッド 405 → 札 401 → 相手がいない 404 → 自分自身 400 → 付ける・外す）・
// ユーザーを読む（札なしでも読める・followedByMe はログイン中だけ・メール／ユーザー名は返さない）・人の一覧（新しい順・20 件ずつ・before=<秒>-<番号>）。
// 3-6 の画面のテストの手順 1：偽のサーバーに足してから、画面のテストを書く（画面のテストは、この偽のサーバーの返事を前提にする）。
import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import {
  createFakeApi, FOLLOW_LIMIT, FOLLOW_LIMIT_DETAIL, FOLLOW_SELF_DETAIL, FOLLOW_PAGE, isFollowChange, isUserGet, isPeopleGet, type FakeApi, type FakeUser,
} from './fakeApi'
import { tap } from './tap'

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
  const a = api.seedUser() // 見る人・付ける人
  const b = api.seedUser() // 相手
  const c = api.seedUser()
  return { api, a, b, c, ta: await tokenOf(api, a), tb: await tokenOf(api, b) }
}
const user = (id: number | string) => `/api/users/${id}`
const follow = (id: number | string) => `/api/users/${id}/follow`
const OTHERS = ['abc', '0', '-1', '01', '1.5', '99999999999999999999']

describe('偽のサーバー：ユーザーを読む（GET /api/users/{id}）', () => {
  it('返事は { id, displayName, followers, following } とログイン中だけ followedByMe。メール・ユーザー名は返さない（F5）', async () => {
    const w = await world()
    w.api.seedFollow(w.a, w.b)
    w.api.seedFollow(w.c, w.b)
    w.api.seedFollow(w.b, w.c)
    const asA = await call(w.api, 'GET', user(w.b.id), w.ta)
    expect(asA.status).toBe(200)
    expect(Object.keys(asA.body).sort()).toEqual(['displayName', 'followedByMe', 'followers', 'following', 'id'])
    expect(asA.body).toEqual({ id: w.b.id, displayName: w.b.displayName, followers: 2, following: 1, followedByMe: true })
    const text = JSON.stringify(asA.body)
    expect(text, 'メールを返さない').not.toContain(w.b.email)
    expect(text, 'ユーザー名を返さない').not.toContain(w.b.username)
  })

  it('札なしでも読める（F1）。followedByMe はキーごと出さない（F2）。付いていない人から見れば false。自分自身を見たときも false', async () => {
    const w = await world()
    w.api.seedFollow(w.a, w.b)
    const anon = await call(w.api, 'GET', user(w.b.id), null)
    expect(anon.status).toBe(200)
    expect('followedByMe' in anon.body, 'ログインなしはキーごとない').toBe(false)
    expect(anon.body.followers).toBe(1)
    expect((await call(w.api, 'GET', user(w.b.id), w.tb)).body.followedByMe, 'b は b をフォローしていない').toBe(false)
    expect((await call(w.api, 'GET', user(w.a.id), w.ta)).body.followedByMe, '自分自身を見たときは false').toBe(false)
    expect((await call(w.api, 'GET', user(w.a.id), w.tb)).body.followedByMe, '対：b から見た a（b は a をフォローしていない）').toBe(false)
  })

  it('札が付いているのに正しくないときは 401（読めるのは「札なし」のときだけ）。いない人は 404', async () => {
    const w = await world()
    expect((await call(w.api, 'GET', user(w.b.id), 'でたらめ')).status).toBe(401)
    expect((await call(w.api, 'GET', user(99999), null)).status).toBe(404)
    expect((await call(w.api, 'GET', user(99999), w.ta)).status).toBe(404)
  })

  it('番号として読めない id は、メソッドと札によらず 404。読める番号の GET 以外は 405（Allow: GET）。/api/users/ の下の知らない道も 404', async () => {
    const w = await world()
    for (const bad of OTHERS) {
      for (const method of ['GET', 'POST', 'PUT']) expect((await call(w.api, method, user(bad), w.ta)).status, `${method} ${bad}`).toBe(404)
      expect((await call(w.api, 'GET', user(bad), null)).status, `札なし ${bad}`).toBe(404)
    }
    const post = await call(w.api, 'POST', user(w.b.id), w.ta)
    expect(post.status).toBe(405)
    expect(post.allow).toBe('GET')
    expect((await call(w.api, 'GET', `${user(w.b.id)}/x`, null)).status).toBe(404)
    expect((await call(w.api, 'GET', `${user(w.b.id)}/`, null)).status).toBe(404)
  })

  it('数はそのつど数える（足し引きでなく数え直し）。利用者が消えたら、その人の行も数から消える（CASCADE）', async () => {
    const w = await world()
    await call(w.api, 'PUT', follow(w.b.id), w.ta)
    await call(w.api, 'PUT', follow(w.b.id), await tokenOf(w.api, w.c))
    expect((await call(w.api, 'GET', user(w.b.id), null)).body.followers).toBe(2)
    await call(w.api, 'DELETE', follow(w.b.id), w.ta)
    expect((await call(w.api, 'GET', user(w.b.id), null)).body.followers).toBe(1)
    w.api.removeUserBehindTheScenes(w.c)
    expect((await call(w.api, 'GET', user(w.b.id), null)).body.followers, '消えた人のフォローは数えない').toBe(0)
  })

  it('setUserRaw：最上段に重ねる。undefined の欄は返事から欠ける（形が外れた値・キーなしの確かめ用）', async () => {
    const w = await world()
    w.api.setUserRaw(w.b, { followers: '3', followedByMe: undefined })
    const r = await call(w.api, 'GET', user(w.b.id), w.ta)
    expect(r.body.followers).toBe('3')
    expect('followedByMe' in r.body).toBe(false)
  })
})

describe('偽のサーバー：フォローを付ける・外す（PUT／DELETE /api/users/{id}/follow）', () => {
  it('PUT で付き、DELETE で外れる。何回押しても 204（2 回目の PUT でも行は 1 行・付けた日時は変わらない・無いものの DELETE も 204）', async () => {
    const w = await world()
    expect((await call(w.api, 'PUT', follow(w.b.id), w.ta)).status).toBe(204)
    expect(w.api.isFollowing(w.a, w.b)).toBe(true)
    const first = w.api.peopleBody(w.b, 'followers').items[0].followedAt
    w.api.tick(5)
    expect((await call(w.api, 'PUT', follow(w.b.id), w.ta)).status).toBe(204)
    expect(w.api.followersOf(w.b), '2 回目の PUT でも行は 1 行').toBe(1)
    expect(w.api.peopleBody(w.b, 'followers').items[0].followedAt, '付けた日時を変えない').toBe(first)
    expect((await call(w.api, 'DELETE', follow(w.b.id), w.ta)).status).toBe(204)
    expect(w.api.isFollowing(w.a, w.b)).toBe(false)
    expect((await call(w.api, 'DELETE', follow(w.b.id), w.ta)).status, '無いものの DELETE も 204').toBe(204)
    expect(w.api.followCalls()).toHaveLength(4)
    expect(w.api.followCalls('PUT')).toHaveLength(2)
  })

  it('判定の順（7 節）：番号として読めない 404（メソッドと札によらず）→ メソッド 405（Allow: DELETE, PUT。札より先）→ 札 401 → 相手がいない 404 → 自分自身 400', async () => {
    const w = await world()
    for (const bad of OTHERS) {
      expect((await call(w.api, 'PUT', follow(bad), null)).status, `札なし PUT ${bad}`).toBe(404)
      expect((await call(w.api, 'GET', follow(bad), null)).status, `札なし GET ${bad}`).toBe(404)
    }
    const get = await call(w.api, 'GET', follow(w.b.id), null) // 札なしでも、メソッドの 405 が先
    expect(get.status).toBe(405)
    expect(get.allow).toBe('DELETE, PUT')
    expect((await call(w.api, 'POST', follow(w.b.id), w.ta)).status).toBe(405)
    expect((await call(w.api, 'PUT', follow(w.b.id), null)).status, '札なし').toBe(401)
    expect((await call(w.api, 'DELETE', follow(w.b.id), 'でたらめ')).status, '札が正しくない').toBe(401)
    expect((await call(w.api, 'PUT', follow(99999), w.ta)).status, '相手がいない').toBe(404)
    expect((await call(w.api, 'DELETE', follow(99999), w.ta)).status, '相手がいない（外す）').toBe(404)
    // 札の人がもういない（札は正しい形・人が消えた）は 401
    const tc = await tokenOf(w.api, w.c)
    w.api.removeUserBehindTheScenes(w.c)
    expect((await call(w.api, 'PUT', follow(w.b.id), tc)).status, '札の人がもういない').toBe(401)
  })

  it('自分自身は PUT・DELETE のどちらも 400（F4）。code は invalid・detail は設計書のとおり・fields なし（F12）。行は作らない', async () => {
    const w = await world()
    expect(apiDoc, '設計書に自分自身の detail がある').toContain(`「${FOLLOW_SELF_DETAIL}」`)
    for (const method of ['PUT', 'DELETE']) {
      const r = await call(w.api, method, follow(w.a.id), w.ta)
      expect(r.status, method).toBe(400)
      expect(r.body.code).toBe('invalid')
      expect(r.body.detail).toBe(FOLLOW_SELF_DETAIL)
      expect('fields' in r.body, 'fields なし').toBe(false)
    }
    expect(w.api.followingOf(w.a)).toBe(0)
  })

  it('上限は 500：新しく付けるときだけ 429 collection_limit（detail は設計書の 8 節の表の文言）。すでに付いていれば 204・外すは常に通る', async () => {
    expect(FOLLOW_LIMIT, '設計書の 8 節の表（フォロー 500）').toBe(500)
    const row = apiDoc.split('\n').find((l) => l.startsWith('| フォロー | '))
    expect(row, '設計書の 8 節の文言の表に、フォローの行がある').toBeDefined()
    expect(FOLLOW_LIMIT_DETAIL, '文言は設計書の表の文字のまま').toBe(row!.split('|')[2].trim())
    const w = await world()
    const people = Array.from({ length: FOLLOW_LIMIT }, () => w.api.seedUser())
    for (const p of people) w.api.seedFollow(w.a, p)
    expect(w.api.followingOf(w.a), '前提：ちょうど上限').toBe(FOLLOW_LIMIT)
    const over = await call(w.api, 'PUT', follow(w.b.id), w.ta)
    expect(over.status).toBe(429)
    expect(over.body.code).toBe('collection_limit')
    expect(over.body.detail).toBe(FOLLOW_LIMIT_DETAIL)
    expect((await call(w.api, 'PUT', follow(people[0].id), w.ta)).status, 'すでに付いている：上限でも 204').toBe(204)
    expect((await call(w.api, 'DELETE', follow(people[0].id), w.ta)).status, '外すは上限でも通る').toBe(204)
    expect((await call(w.api, 'DELETE', follow(w.b.id), w.ta)).status, '外すは 429 を返さない（付いていなくても 204）').toBe(204)
    expect(w.api.followingOf(w.a)).toBe(FOLLOW_LIMIT - 1)
  })

  it('isFollowChange・isUserGet・isPeopleGet は、道の形だけを見て、方法・id・種類・before で絞れる', async () => {
    const w = await world()
    await call(w.api, 'PUT', follow(w.b.id), w.ta)
    await call(w.api, 'GET', user(w.b.id), null)
    await call(w.api, 'GET', `${user(w.b.id)}/followers`, null)
    await call(w.api, 'GET', `${user(w.b.id)}/following?before=1-1`, null)
    expect(w.api.callsTo(isFollowChange('PUT', w.b.id))).toHaveLength(1)
    expect(w.api.callsTo(isFollowChange('DELETE'))).toHaveLength(0)
    expect(w.api.callsTo(isFollowChange(undefined, w.c.id))).toHaveLength(0)
    expect(w.api.callsTo(isUserGet(w.b.id))).toHaveLength(1)
    expect(w.api.callsTo(isUserGet(w.c.id))).toHaveLength(0)
    expect(w.api.callsTo(isPeopleGet())).toHaveLength(2)
    expect(w.api.callsTo(isPeopleGet('followers'))).toHaveLength(1)
    expect(w.api.callsTo(isPeopleGet(undefined, w.b.id, true))).toHaveLength(1)
    expect(w.api.callsTo(isPeopleGet(undefined, w.b.id, false))).toHaveLength(1)
    expect(w.api.callsTo(isPeopleGet(undefined, w.c.id))).toHaveLength(0)
  })
})

describe('偽のサーバー：人の一覧（GET /api/users/{id}/followers・/following）', () => {
  it('1 件は { id, displayName, followedAt }。followers＝その人をフォローしている人・following＝その人がフォローしている人。0 件でも items は []・nextBefore は null', async () => {
    const w = await world()
    const empty = await call(w.api, 'GET', `${user(w.b.id)}/followers`, null)
    expect(empty.status).toBe(200)
    expect(empty.body).toEqual({ items: [], nextBefore: null })
    w.api.seedFollow(w.a, w.b)
    w.api.seedFollow(w.b, w.c)
    const followers = await call(w.api, 'GET', `${user(w.b.id)}/followers`, null)
    expect(followers.body.items).toHaveLength(1)
    expect(Object.keys(followers.body.items[0]).sort(), 'メール・ユーザー名・followedByMe を付けない').toEqual(['displayName', 'followedAt', 'id'])
    expect(followers.body.items[0].id).toBe(w.a.id)
    expect(followers.body.items[0].displayName).toBe(w.a.displayName)
    expect(followers.body.items[0].followedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/)
    const following = await call(w.api, 'GET', `${user(w.b.id)}/following`, null)
    expect(following.body.items.map((i: any) => i.id)).toEqual([w.c.id])
  })

  it('並びはフォローした日時（秒）の新しい順・同じ秒は相手の番号の大きい順。20 件ずつ・ちょうど 20 件なら nextBefore は null・続きは before=<秒>-<番号>', async () => {
    const w = await world()
    const t0 = Date.parse('2026-11-09T09:00:00Z')
    const fans = Array.from({ length: 45 }, () => w.api.seedUser())
    // 45 人を 1 秒おきに（ただし 5 人は同じ秒）フォロー。いちばん新しい人が先頭
    fans.forEach((f, i) => w.api.seedFollow(f, w.b, { atMs: t0 + (i < 5 ? 0 : i) * 1000 }))
    const page1 = await call(w.api, 'GET', `${user(w.b.id)}/followers`, null)
    expect(page1.body.items).toHaveLength(FOLLOW_PAGE)
    expect(page1.body.items[0].id, '先頭はいちばん新しい人').toBe(fans[44].id)
    expect(page1.body.nextBefore).toMatch(/^\d+-\d+$/)
    const page2 = await call(w.api, 'GET', `${user(w.b.id)}/followers?before=${page1.body.nextBefore}`, null)
    expect(page2.body.items).toHaveLength(FOLLOW_PAGE)
    const page3 = await call(w.api, 'GET', `${user(w.b.id)}/followers?before=${page2.body.nextBefore}`, null)
    expect(page3.body.items, '45 − 40 ＝ 残り 5 人（同じ秒の 5 人。番号の大きい順）').toHaveLength(5)
    expect(page3.body.items.map((i: any) => i.id)).toEqual(fans.slice(0, 5).map((f) => f.id).reverse())
    expect(page3.body.nextBefore).toBeNull()
    const ids = [...page1.body.items, ...page2.body.items, ...page3.body.items].map((i: any) => i.id)
    expect(new Set(ids).size, '重なりも抜けもない').toBe(45)
    // ちょうど 20 件で終わるときは null（21 件目がない）
    const w2 = await world()
    for (let i = 0; i < FOLLOW_PAGE; i++) w2.api.seedFollow(w2.api.seedUser(), w2.b)
    const exact = await call(w2.api, 'GET', `${user(w2.b.id)}/followers`, null)
    expect(exact.body.items).toHaveLength(FOLLOW_PAGE)
    expect(exact.body.nextBefore).toBeNull()
  })

  it('判定の順：札が正しくない 401 → before の形 400（fields.before）→ その人がいない 404。札なしは読める。番号として読めない id は 404・GET 以外は 405（Allow: GET）', async () => {
    const w = await world()
    expect((await call(w.api, 'GET', `${user(w.b.id)}/followers`, 'でたらめ')).status).toBe(401)
    expect((await call(w.api, 'GET', `${user(99999)}/followers`, 'でたらめ')).status, '札が先').toBe(401)
    for (const bad of ['abc', '1-0', '0-', '-1-2', '1-2-3', '1_2']) {
      const r = await call(w.api, 'GET', `${user(w.b.id)}/following?before=${bad}`, null)
      expect(r.status, bad).toBe(400)
      expect(Object.keys(r.body.fields ?? {}), bad).toEqual(['before'])
    }
    expect((await call(w.api, 'GET', `${user(99999)}/followers?before=abc`, null)).status, 'before の形が先').toBe(400)
    expect((await call(w.api, 'GET', `${user(99999)}/following`, null)).status).toBe(404)
    for (const bad of OTHERS) expect((await call(w.api, 'GET', `${user(bad)}/followers`, null)).status, bad).toBe(404)
    const post = await call(w.api, 'POST', `${user(w.b.id)}/followers`, null)
    expect(post.status).toBe(405)
    expect(post.allow).toBe('GET')
  })

  it('利用者が消えたら、その人の行は一覧から消える（CASCADE）。消えた人の一覧は 404', async () => {
    const w = await world()
    w.api.seedFollow(w.a, w.b)
    w.api.seedFollow(w.c, w.b)
    w.api.removeUserBehindTheScenes(w.c)
    expect((await call(w.api, 'GET', `${user(w.b.id)}/followers`, null)).body.items.map((i: any) => i.id)).toEqual([w.a.id])
    expect((await call(w.api, 'GET', `${user(w.c.id)}/followers`, null)).status).toBe(404)
  })
})

describe('偽のサーバーの道具：hold の respondRaw と followScenes の tap（3-6 の画面のテストが使う）', () => {
  it('gate.respondRaw は、止めた要求に本文を文字のまま返す（JSON でない・code のない JSON の 4xx を作れる）', async () => {
    const w = await world()
    const gate = w.api.hold(isUserGet(w.b.id))
    const p = call(w.api, 'GET', user(w.b.id), null)
    await Promise.resolve()
    expect(gate.pending).toBe(1)
    gate.respondRaw(404, '{"detail":"x"}')
    const r = await p
    expect(r.status).toBe(404)
    expect(r.body).toEqual({ detail: 'x' })
    const gate2 = w.api.hold(isUserGet(w.b.id))
    const res2 = w.api.fetch(user(w.b.id))
    await Promise.resolve()
    gate2.respondRaw(200, '<html></html>', 'text/html; charset=utf-8')
    const html = await res2
    expect(html.headers.get('Content-Type')).toContain('text/html')
    expect(await html.text()).toBe('<html></html>')
  })
})

describe('偽のサーバーの道具：tap（要求ごとに好きな順で返す）', () => {
  it('2 つの要求を、後に来たほうから先に返せる。release は処理して返し、map で返事を差しかえ、fail は通信切れ、respond は決めた返事。pending は返す前のものだけ', async () => {
    const w = await world()
    w.api.seedFollow(w.a, w.b)
    const t = tap(w.api, isUserGet(w.b.id))
    const p1 = call(w.api, 'GET', user(w.b.id), null)
    const p2 = call(w.api, 'GET', user(w.b.id), null)
    const p3 = call(w.api, 'GET', user(w.b.id), null).catch((e) => ({ status: -1, error: String(e) }))
    const p4 = call(w.api, 'GET', user(w.b.id), null)
    expect(t.all).toHaveLength(4)
    expect(t.pending()).toHaveLength(4)
    t.all[1].release((b) => ({ ...b, followers: 9 })) // 2 つ目を先に（差しかえて）
    t.all[2].fail()
    t.all[3].respond(404, { code: 'not_found', detail: 'x' })
    expect(t.pending(), '返していないのは 1 つ目だけ').toEqual([t.all[0]])
    expect((await p2).body.followers).toBe(9)
    expect(((await p3) as any).status).toBe(-1)
    expect((await p4).status).toBe(404)
    t.all[0].release()
    expect((await p1).body.followers, 'ふつうに処理した数').toBe(1)
    expect(t.pending()).toHaveLength(0)
  })
})
