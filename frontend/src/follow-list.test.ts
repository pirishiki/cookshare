// 3-6 の画面：人の一覧（/users/:id/followers・/users/:id/following。views/FollowListView.vue を想定）。SC126（もとの SO10）。決まりの本体は docs/screen-design-social.md の 3 節
// 「人の一覧」と「3-6 の画面の細部」の G11・G12（札なしで読む・見出しと戻るリンク・20 件ずつ・同じ番号は 1 つ・0 件・404・失敗・遅れた返事）。
// 読み進め・遅れた返事の札の確かめは screen-design-stage3.md の 2.1 節「読み進め」と frontend/src/tipsLoadGuard.ts（書き写さない）。
// 落ちる理由（今）：src/followText.ts・views/FollowListView.vue・/users/:id/followers・/following の道がまだない。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, click, isDisabled, squash, type Ctx } from './testing/harness'
import { isPeopleGet, json, type FakeApi, type FakeUser } from './testing/fakeApi'
import { UNCERTAIN_KINDS } from './testing/cooksScenes'
import { logoutInPlace } from './testing/mineScenes'
import { followWorld, peopleUrl, userUrl, followBtn, showsGone } from './testing/followScenes'
import { FOLLOWERS_TITLE, FOLLOWING_TITLE, BACK_TO_USER, PEOPLE_EMPTY, PEOPLE_LOAD_FAIL, USER_GONE } from './followText'
import { MINE_MORE, MINE_MORE_FAIL, MINE_RETRY, MINE_RELOAD, MINE_LOADING } from './mineText'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

type Kind = 'followers' | 'following'
const PAGE = 20
// 「もっと見る」「先頭から読み直す」は印（data-testid）で探す：読んでいる間は文言が「読み込んでいます…」に変わるため（4-1 の画面の小さい C-F7）
const btnOf = (ctx: Ctx, id: string): HTMLElement | null => ctx.container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
function needBtn(ctx: Ctx, id: string): HTMLElement {
  const b = btnOf(ctx, id)
  if (!b) throw new Error(`ボタン（data-testid="${id}"）が出ていない`)
  return b
}
const T0 = Date.parse('2026-11-09T09:00:00Z')

/** t の n 人の「相手」を、1 秒ずつ時間をずらして作る（i が大きいほど新しい。人の名前は 人01・人02…）。kind が followers なら相手が t をフォロー、following なら t が相手をフォロー */
function seedPeople(api: FakeApi, t: FakeUser, n: number, kind: Kind): FakeUser[] {
  const people: FakeUser[] = []
  for (let i = 1; i <= n; i++) {
    const p = api.seedUser({ displayName: `人${String(i).padStart(2, '0')}` })
    if (kind === 'followers') api.seedFollow(p, t, { atMs: T0 + i * 1000 })
    else api.seedFollow(t, p, { atMs: T0 + i * 1000 })
    people.push(p)
  }
  return people
}
/** 一覧の行（表示名へのリンク）の、番号と表示名を上から順に。見出し・戻るリンクは除く（FollowListView.vue が行の外に置く） */
function rows(ctx: Ctx, t: FakeUser): { id: number; name: string }[] {
  return Array.from(ctx.container.querySelectorAll('a[href^="/users/"]'))
    .filter((a) => a.getAttribute('href') !== userUrl(t) && !/\/(followers|following)$/.test(a.getAttribute('href') ?? ''))
    .map((a) => ({ id: Number(a.getAttribute('href')!.replace('/users/', '')), name: squash(a.textContent ?? '') }))
}
const names = (ctx: Ctx, t: FakeUser) => rows(ctx, t).map((r) => r.name)
const expectNames = (people: FakeUser[]) => people.map((p) => squash(p.displayName))
/** 新しい順（番号の大きい人が上） */
const newestFirst = (people: FakeUser[]) => [...people].reverse()
const title = (kind: Kind) => (kind === 'followers' ? FOLLOWERS_TITLE : FOLLOWING_TITLE)
const reads = (api: FakeApi, kind?: Kind) => api.peopleGets(kind)

async function open(n: number, kind: Kind = 'followers', o: { as?: 'me' | 'anon' } = {}) {
  const w = followWorld()
  const people = seedPeople(w.api, w.t, n, kind)
  const ctx = await mountAt(peopleUrl(w.t, kind), o.as === 'anon' ? { api: w.api } : { api: w.api, user: w.me })
  return { ...w, people, ctx }
}

describe('SC126：人の一覧（読み方・1 行・見出し）', () => {
  it.each(['followers', 'following'] as const)('%s：札を付けずに読む（ログイン中でも）。見出し・「← ユーザーの画面へ」（/users/:id）・新しい順の行（表示名が /users/{行の id} へのリンク）', async (kind) => {
    const w = await open(3, kind)
    const got = reads(w.api, kind)
    expect(got, '開いたとき 1 回読む').toHaveLength(1)
    expect(got[0].path).toBe(`/api/users/${w.t.id}/${kind}`)
    expect(got[0].query.before, '最初の読み込みに目印はない').toBeUndefined()
    expect(got[0].headers['authorization'], 'ログイン中でも札を付けない（G11）').toBeUndefined()
    expect(w.ctx.has(title(kind)), '見出し').toBe(true)
    const back = w.ctx.find(BACK_TO_USER)
    expect(back, '戻るリンク').not.toBeNull()
    expect(w.ctx.hrefOf(back)).toBe(userUrl(w.t))
    expect(names(w.ctx, w.t), '新しい順').toEqual(expectNames(newestFirst(w.people)))
    expect(rows(w.ctx, w.t).map((r) => r.id)).toEqual(newestFirst(w.people).map((p) => p.id))
    expect(followBtn(w.ctx), '行にフォローのボタンを置かない（S7）').toBeNull()
    expect(w.ctx.buttons(/^フォロー/), '「フォロー」「フォロー中」のボタンがない').toHaveLength(0)
  })

  it('ログインなしでも読める（札なし）。メール・ユーザー名・フォローした日時は出さない（行は表示名だけ）', async () => {
    const w = await open(2, 'followers', { as: 'anon' })
    expect(reads(w.api), '前提：開いたとき 1 回読む').toHaveLength(1)
    expect(reads(w.api)[0].headers['authorization']).toBeUndefined()
    expect(names(w.ctx, w.t), '前提：行が出ている').toHaveLength(2)
    expect(names(w.ctx, w.t)).toEqual(expectNames(newestFirst(w.people)))
    for (const p of w.people) {
      expect(w.ctx.text()).not.toContain(p.email)
      expect(w.ctx.text()).not.toContain(p.username)
    }
    expect(w.ctx.text()).not.toMatch(/\d{4}-\d\d-\d\d/)
  })

  it('0 件は「まだいません」。「もっと見る」は出さない。見出しと戻るリンクは出る', async () => {
    const w = await open(0)
    expect(w.ctx.has(PEOPLE_EMPTY)).toBe(true)
    expect(rows(w.ctx, w.t)).toEqual([])
    expect(btnOf(w.ctx, "people-more")).toBeNull()
    expect(w.ctx.has(title('followers'))).toBe(true)
    expect(w.ctx.find(BACK_TO_USER)).not.toBeNull()
  })

  it('そのユーザーがいない（404）：「このユーザーは見つかりません」。行・もう一度読む・もっと見るは出さない（読み込みの失敗とは別の文）', async () => {
    const w = followWorld()
    const ctx = await mountAt('/users/99999/followers', { api: w.api, user: w.me })
    expect(ctx.has(USER_GONE)).toBe(true)
    expect(ctx.has(PEOPLE_LOAD_FAIL)).toBe(false)
    expect(btnOf(ctx, "people-more")).toBeNull()
    expect(ctx.buttons(MINE_RETRY)).toHaveLength(0)
  })

  it('一覧の道を読んだあとにそのユーザーが消えた（もっと見るが 404）：出した行は残し、続きの失敗の文は出さずに「このユーザーは見つかりません」', async () => {
    const w = await open(PAGE + 5)
    w.api.removeUserBehindTheScenes(w.t)
    await w.ctx.press(needBtn(w.ctx, "people-more"))
    await settle(6)
    expect(showsGone(w.ctx)).toBe(true)
  })
})

describe('SC126：20 件ずつ「もっと見る」・同じ番号は 1 つ', () => {
  it('21 人：1 回目は新しい 20 人と「もっと見る」。押すと before に nextBefore を付けて読み、残り 1 人を足す（重なりなし）。最後は「もっと見る」が消える', async () => {
    const w = await open(PAGE + 1)
    expect(names(w.ctx, w.t)).toHaveLength(PAGE)
    const head = reads(w.api)[0]
    const more = btnOf(w.ctx, "people-more")
    expect(more, '続きがあるので「もっと見る」').not.toBeNull()
    await w.ctx.press(more!)
    const got = reads(w.api)
    expect(got, '続きは 1 回').toHaveLength(2)
    expect(got[1].query.before, '目印は 1 回目の返事の nextBefore').toBe(w.api.peopleBody(w.t, 'followers').nextBefore)
    expect(got[1].headers['authorization'], '続きも札なし').toBeUndefined()
    expect(names(w.ctx, w.t)).toEqual(expectNames(newestFirst(w.people)))
    expect(btnOf(w.ctx, "people-more"), '最後まで読んだら「もっと見る」は消える').toBeNull()
    expect(head.query.before).toBeUndefined()
  })

  it('ちょうど 20 人：「もっと見る」は出さない（nextBefore が null）', async () => {
    const w = await open(PAGE)
    expect(names(w.ctx, w.t)).toHaveLength(PAGE)
    expect(btnOf(w.ctx, "people-more")).toBeNull()
  })

  it('読み進めている間に、外して付け直した人（先頭に移る）が続きの返事に重ねて出ても、同じ番号の行は 1 つにまとめる（重複を出さない）', async () => {
    const w = await open(PAGE + 3)
    // 続きの返事に、1 ページ目にもいる人（番号 = 先頭の人）の行をもう 1 つ混ぜる
    const dup = newestFirst(w.people)[0]
    w.api.intercept(
      (r) => isPeopleGet('followers', w.t.id, true)(r),
      async (_r, next) => {
        const res = await next()
        const b = await res.clone().json()
        return json(res.status, { ...b, items: [{ id: dup.id, displayName: dup.displayName, followedAt: '2026-11-09T10:00:00Z' }, ...b.items] })
      },
    )
    await w.ctx.press(needBtn(w.ctx, "people-more"))
    await settle(6)
    const ids = rows(w.ctx, w.t).map((r) => r.id)
    expect(new Set(ids).size, '同じ番号の行は 1 つ').toBe(ids.length)
    expect(ids).toHaveLength(PAGE + 3)
  })

  it('続きを読んでいる間は「もっと見る」を押せない（aria-disabled）。2 回押しても続きは 1 回だけ読む。「先頭から読み直す」も押せない', async () => {
    const w = await open(PAGE + 1)
    const gate = w.api.hold(isPeopleGet('followers', w.t.id, true))
    const more = needBtn(w.ctx, "people-more")
    click(more)
    await settle(4)
    expect(gate.pending, '前提：続きが止まっている').toBe(1)
    expect(isDisabled(needBtn(w.ctx, "people-more"))).toBe(true)
    click(needBtn(w.ctx, "people-more"))
    await settle(4)
    expect(reads(w.api), '2 回押しても続きは 1 回').toHaveLength(2)
    const reload = btnOf(w.ctx, "people-reload")
    if (reload) {
      click(reload)
      await settle(4)
      expect(reads(w.api), '読んでいる間は先頭から読み直さない').toHaveLength(2)
    }
    gate.release()
    await settle(6)
    expect(names(w.ctx, w.t)).toHaveLength(PAGE + 1)
  })

  it('「先頭から読み直す」：先頭から読み直し、読み進めた分は閉じる。読み直しのあいだに増えた人も出る', async () => {
    const w = await open(PAGE + 1)
    await w.ctx.press(needBtn(w.ctx, "people-more"))
    expect(names(w.ctx, w.t)).toHaveLength(PAGE + 1)
    const newcomer = w.api.seedUser({ displayName: '新人' })
    w.api.seedFollow(newcomer, w.t, { atMs: T0 + 999_000 })
    await w.ctx.press(needBtn(w.ctx, "people-reload"))
    await settle(6)
    expect(names(w.ctx, w.t)[0]).toBe('新人')
    expect(names(w.ctx, w.t), '読み進めた分は閉じ、先頭の 1 ページだけ').toHaveLength(PAGE)
    expect(btnOf(w.ctx, "people-more")).not.toBeNull()
  })
})

describe('SC126：読めない（最初の失敗・続きの失敗）', () => {
  it.each(UNCERTAIN_KINDS.map((k) => [k.name, k] as const))('最初の読み込みが失敗（%s）：「読み込めませんでした」と「もう一度読む」。行・もっと見るは出さない。もう一度読むで読める', async (_n, kind) => {
    const w = followWorld()
    seedPeople(w.api, w.t, 2, 'followers')
    kind.arm(w.api, isPeopleGet('followers', w.t.id))
    const ctx = await mountAt(peopleUrl(w.t, 'followers'), { api: w.api, user: w.me })
    expect(ctx.has(PEOPLE_LOAD_FAIL)).toBe(true)
    expect(ctx.has(USER_GONE), '読めないことと見つからないことを取りちがえない').toBe(false)
    expect(rows(ctx, w.t)).toEqual([])
    expect(btnOf(ctx, "people-more")).toBeNull()
    await ctx.press(ctx.get(MINE_RETRY))
    expect(ctx.has(PEOPLE_LOAD_FAIL)).toBe(false)
    expect(names(ctx, w.t)).toHaveLength(2)
  })

  it.each(UNCERTAIN_KINDS.map((k) => [k.name, k] as const))('続きの読み込みが失敗（%s）：出した行は残し、「つづきを読み込めませんでした」と「もう一度読む」。もう一度読むで続きが読める', async (_n, kind) => {
    const w = await open(PAGE + 3)
    kind.arm(w.api, isPeopleGet('followers', w.t.id, true))
    await w.ctx.press(needBtn(w.ctx, "people-more"))
    await settle(6)
    expect(names(w.ctx, w.t), '出した行は残す').toHaveLength(PAGE)
    expect(w.ctx.has(MINE_MORE_FAIL)).toBe(true)
    // 「つづきを読み込めませんでした」は「読み込めませんでした」を含むので、has（含むか）ではなく、その文字ちょうどの要素の数で比べる
    expect(w.ctx.count(PEOPLE_LOAD_FAIL), '最初の失敗の文は出さない').toBe(0)
    await w.ctx.press(w.ctx.get(MINE_RETRY))
    expect(names(w.ctx, w.t)).toEqual(expectNames(newestFirst(w.people)))
    expect(w.ctx.has(MINE_MORE_FAIL)).toBe(false)
  })
})

describe('SC126：押した操作が終わったときの印の行き先（再レビュー 3 回目の指摘 1・4・5・分かれ道 G23。行き先は 1 つの関数で決める）', () => {
  const where = () => `${document.activeElement?.tagName}:${squash(document.activeElement?.textContent ?? '')}`
  it('続きの失敗のあとの「もう一度読む」が読めて、まだ続きがある：印は足した最初の行へ（コツの一覧と同じ決まり：足した行があればそこ）', async () => {
    const w = await open(PAGE * 2 + 3)
    w.api.replyWith(isPeopleGet('followers', w.t.id, true), 500, { code: 'x', detail: 'x' }, { times: 1 })
    await w.ctx.press(needBtn(w.ctx, "people-more"))
    await settle(8)
    const retry = w.ctx.get(MINE_RETRY)
    retry.focus()
    click(retry)
    await settle(12)
    expect(names(w.ctx, w.t), '前提：2 ページ目まで読めた').toHaveLength(PAGE * 2)
    expect(document.activeElement?.getAttribute('href'), '足した最初の行').toBe(userUrl(newestFirst(w.people)[PAGE]))
  })
  it('最後のページで足した行が 0 件（重複・空の返事）：印は見出しへ', async () => {
    const w = await open(PAGE + 1)
    w.api.replyWith(isPeopleGet('followers', w.t.id, true), 200, { items: [], nextBefore: null }, { times: 1 })
    const more = needBtn(w.ctx, "people-more")
    more.focus()
    click(more)
    await settle(12)
    expect(btnOf(w.ctx, "people-more"), '前提：もっと見るは消えた').toBeNull()
    expect(document.activeElement?.tagName).toBe('H1')
  })
  it('最初の読み込みの「もう一度読む」がまた失敗：印は、出し直した「もう一度読む」へ', async () => {
    const w = followWorld()
    w.api.seedFollow(w.api.seedUser(), w.t)
    w.api.replyWith(isPeopleGet('followers', w.t.id), 500, { code: 'x', detail: 'x' }, { times: 2 })
    const ctx = await mountAt(peopleUrl(w.t, 'followers'), { api: w.api, user: w.me })
    const b = ctx.get(MINE_RETRY)
    b.focus()
    click(b)
    await settle(12)
    expect(ctx.has(PEOPLE_LOAD_FAIL), '前提：また失敗').toBe(true)
    expect(where()).toBe(`BUTTON:${squash(MINE_RETRY)}`)
  })
  it('最初の読み込みの「もう一度読む」が読めた：印は見出しへ', async () => {
    const w = followWorld()
    w.api.seedFollow(w.api.seedUser(), w.t)
    w.api.replyWith(isPeopleGet('followers', w.t.id), 500, { code: 'x', detail: 'x' }, { times: 1 })
    const ctx = await mountAt(peopleUrl(w.t, 'followers'), { api: w.api, user: w.me })
    const b = ctx.get(MINE_RETRY)
    b.focus()
    click(b)
    await settle(12)
    expect(document.activeElement?.tagName).toBe('H1')
  })
  it('「先頭から読み直す」が失敗して読み込みの失敗の画面になる：印は「もう一度読む」へ', async () => {
    const w = await open(2)
    w.api.replyWith(isPeopleGet('followers', w.t.id), 500, { code: 'x', detail: 'x' }, { times: 1 })
    const b = needBtn(w.ctx, "people-reload")
    b.focus()
    click(b)
    await settle(12)
    expect(w.ctx.has(PEOPLE_LOAD_FAIL), '前提').toBe(true)
    expect(where()).toBe(`BUTTON:${squash(MINE_RETRY)}`)
  })
  it('「もっと見る」が失敗して帯に替わる：印は帯の「もう一度読む」へ', async () => {
    const w = await open(PAGE + 3)
    w.api.replyWith(isPeopleGet('followers', w.t.id, true), 500, { code: 'x', detail: 'x' }, { times: 1 })
    const more = needBtn(w.ctx, "people-more")
    more.focus()
    click(more)
    await settle(12)
    expect(w.ctx.has(MINE_MORE_FAIL), '前提').toBe(true)
    expect(where()).toBe(`BUTTON:${squash(MINE_RETRY)}`)
  })
  it('読んでいる間に「もっと見る」をもう一度押す（キーボード）：始まらない 2 回目は控えを取らず、最後のページが届いたら印は足した最初の行へ（再レビュー 4 回目の必須 1・G26）', async () => {
    const w = await open(PAGE + 1)
    const gate = w.api.hold(isPeopleGet('followers', w.t.id, true))
    const more = needBtn(w.ctx, "people-more")
    more.focus()
    more.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    more.click() // キーボードの Enter と同じ（pointerdown を伴わない click）
    await settle(4)
    expect(gate.pending, '前提：続きが止まっている').toBe(1)
    more.click() // 読んでいる間のもう一度
    await settle(4)
    gate.release()
    await settle(12)
    expect(document.activeElement?.getAttribute('href'), '足した最初の行').toBe(userUrl(newestFirst(w.people)[PAGE]))
  })
  it('読んでいる間に「先頭から読み直す」を押す（キーボード）：始まらないので控えを上書きせず、最後のページが届いたら印は足した最初の行へ（G26）', async () => {
    const w = await open(PAGE + 1)
    const gate = w.api.hold(isPeopleGet('followers', w.t.id, true))
    const more = needBtn(w.ctx, "people-more")
    more.focus()
    more.click()
    await settle(4)
    expect(gate.pending, '前提').toBe(1)
    needBtn(w.ctx, "people-reload").click()
    await settle(4)
    more.focus()
    gate.release()
    await settle(12)
    expect(document.activeElement?.getAttribute('href'), '足した最初の行').toBe(userUrl(newestFirst(w.people)[PAGE]))
  })
  it('「先頭から読み直す」が読めて、まだ続きがある：押したボタンが消えなくても、印が行き場を失ったら見出しへ（先頭からの読み込みの成功は見出し。G27・再レビュー 5 回目の指摘 1）', async () => {
    const w = await open(PAGE * 2 + 5)
    const gate = w.api.hold(isPeopleGet('followers', w.t.id))
    const reload = needBtn(w.ctx, "people-reload")
    reload.focus()
    click(reload)
    await settle(4)
    expect(gate.pending, '前提：先頭からの読み直しが止まっている').toBe(1)
    // 読んでいる間は文言も変える（送るボタンの「送っています…」と同じ考え。4-1 の画面の小さい C-F7）
    expect(squash(reload.textContent ?? ''), '読んでいる間の文言').toBe(squash(MINE_LOADING))
    reload.blur() // 読み直しの間に、印が行き場を失った（押したボタンが書きかえで外れたのと同じ）
    gate.release()
    await settle(12)
    expect(btnOf(w.ctx, "people-more"), '前提：続きがある').not.toBeNull()
    expect(document.activeElement?.tagName, '「もっと見る」ではなく見出し').toBe('H1')
  })
  it('「もっと見る」の返事が重複だけ（足した行が 0）で、まだ続きがある：印は「もっと見る」へ（再レビュー 5 回目の指摘 1）', async () => {
    const w = await open(PAGE + 5)
    const firstPage = newestFirst(w.people).slice(0, 2).map((p) => ({ id: p.id, displayName: p.displayName, followedAt: '2026-11-09T09:00:00Z' }))
    const gate = w.api.hold(isPeopleGet('followers', w.t.id, true))
    const more = needBtn(w.ctx, "people-more")
    more.focus()
    click(more)
    await settle(4)
    expect(gate.pending, '前提：続きが止まっている').toBe(1)
    more.blur() // 読んでいる間に、印が行き場を失った
    gate.respond(200, { items: firstPage, nextBefore: '1764000000-1' })
    await settle(12)
    expect(names(w.ctx, w.t), '前提：足した行は 0（重複はまとめる）').toHaveLength(PAGE)
    expect(squash(document.activeElement?.textContent ?? ''), '「もっと見る」へ').toBe(squash(MINE_MORE))
  })
  it('最初の読み込みの「もう一度読む」が読めて、まだ続きがある：印は見出しへ（先頭からの読み込みが読めたら見出し。G27）', async () => {
    const w = followWorld()
    seedPeople(w.api, w.t, PAGE * 2 + 5, 'followers')
    w.api.replyWith(isPeopleGet('followers', w.t.id), 500, { code: 'x', detail: 'x' }, { times: 1 })
    const ctx = await mountAt(peopleUrl(w.t, 'followers'), { api: w.api, user: w.me })
    const b = ctx.get(MINE_RETRY)
    b.focus()
    click(b)
    await settle(12)
    expect(btnOf(ctx, "people-more"), '前提：続きがある').not.toBeNull()
    expect(document.activeElement?.tagName).toBe('H1')
  })
  it('「もっと見る」を押して返事を待っている間に、別の一覧へ移った：前の操作の返事が届いても、その控えで新しい画面の印を動かさない', async () => {
    const w = await open(PAGE + 3)
    w.api.seedFollow(w.t, w.api.seedUser())
    const gate = w.api.hold(isPeopleGet('followers', w.t.id, true))
    const more = needBtn(w.ctx, "people-more")
    more.focus()
    click(more)
    await settle(4)
    expect(gate.pending, '前提：続きが止まっている').toBe(1)
    await w.ctx.router.push(peopleUrl(w.t, 'following'))
    await settle(12)
    gate.release()
    await settle(12)
    expect(w.ctx.has(FOLLOWING_TITLE), '前提：移った先').toBe(true)
    expect(document.activeElement?.tagName, '前の控えで見出しへ飛ばない').not.toBe('H1')
  })
  it('失敗した「もう一度読む」のあと、別の一覧へ移っただけなら、印を見出しへ動かさない（前の控えを持ち越さない）', async () => {
    const w = followWorld()
    w.api.seedFollow(w.api.seedUser(), w.t)
    w.api.seedFollow(w.t, w.api.seedUser())
    w.api.replyWith(isPeopleGet('followers', w.t.id), 500, { code: 'x', detail: 'x' }, { times: 2 })
    const ctx = await mountAt(peopleUrl(w.t, 'followers'), { api: w.api, user: w.me })
    const b = ctx.get(MINE_RETRY)
    b.focus()
    click(b)
    await settle(12)
    await ctx.router.push(peopleUrl(w.t, 'following'))
    await settle(12)
    expect(document.activeElement?.tagName, '見出しへ飛ばない').not.toBe('H1')
  })
})

describe('SC126：押したボタンが消えたときの印（再レビュー 2 回目の R3・R4。C3）', () => {
  it('「先頭から読み直す」を押して 404：印は「このユーザーは見つかりません」の文へ', async () => {
    const w = await open(2)
    const btn = needBtn(w.ctx, "people-reload")
    btn.focus()
    w.api.removeUserBehindTheScenes(w.t)
    click(btn)
    await settle(12)
    expect(showsGone(w.ctx)).toBe(true)
    expect(squash(document.activeElement?.textContent ?? '')).toBe(squash(USER_GONE))
  })
  it('最後のページの「もっと見る」：押したボタンは消えるので、印は足した最初の行（のリンク）へ', async () => {
    const w = await open(PAGE + 1)
    const more = needBtn(w.ctx, "people-more")
    more.focus()
    click(more)
    await settle(12)
    expect(btnOf(w.ctx, "people-more"), '前提：もっと見るは消えた').toBeNull()
    const oldest = newestFirst(w.people)[PAGE]
    expect(document.activeElement?.getAttribute('href'), '足した最初の行').toBe(userUrl(oldest))
  })
})

describe('SC126：404 で画面を替えたときの印（再レビュー 1 回目の推奨 4・C3）', () => {
  it('「もっと見る」を押して 404（その人が途中で消えた）：押したボタンは消えるので、印は「このユーザーは見つかりません」の文へ移る', async () => {
    const w = await open(PAGE + 1)
    const more = needBtn(w.ctx, "people-more")
    more.focus()
    expect(document.activeElement, '前提：押すボタンに印がある').toBe(more)
    w.api.removeUserBehindTheScenes(w.t)
    click(more)
    await settle(12)
    expect(showsGone(w.ctx), '前提：画面が替わった').toBe(true)
    expect(squash(document.activeElement?.textContent ?? ''), '印の行き先').toBe(squash(USER_GONE))
  })
})

describe('SC126：遅れた返事（離れた・:id が変わった・札切れ・人が変わった）', () => {
  it('最初の読み込みの返事が、別の画面へ離れたあとに届いても、いまの画面に混ぜない（移った先は、移った先の一覧のまま）', async () => {
    const w = followWorld()
    seedPeople(w.api, w.t, 2, 'followers')
    const gate = w.api.hold(isPeopleGet('followers', w.t.id))
    const ctx = await mountAt(peopleUrl(w.t, 'followers'), { api: w.api, user: w.me })
    expect(gate.pending, '前提：最初の読み込みが止まっている').toBe(1)
    await ctx.router.push(userUrl(w.t2))
    await settle(6)
    gate.release()
    await settle(8)
    expect(ctx.pathname()).toBe(userUrl(w.t2))
    expect(ctx.has('人01'), '前の一覧の行を、移った先に出さない').toBe(false)
  })

  it('/users/1/followers → /users/2/followers に変わったとき：前の返事が遅れて届いても入れず、いまの :id の一覧だけを出す。遅れた返事が失敗でも「読み込めませんでした」を出さない', async () => {
    const w = followWorld()
    const firsts = seedPeople(w.api, w.t, 2, 'followers')
    const seconds = [w.api.seedUser({ displayName: '別人A' }), w.api.seedUser({ displayName: '別人B' })]
    seconds.forEach((p, i) => w.api.seedFollow(p, w.t2, { atMs: T0 + (i + 1) * 1000 }))
    for (const fail of [false, true]) {
      const slow = w.api.hold(isPeopleGet('followers', w.t.id))
      const ctx = await mountAt(peopleUrl(w.t, 'followers'), { api: w.api, user: w.me })
      expect(slow.pending, '前提：t の一覧の読み込みが止まっている').toBe(1)
      await ctx.router.push(peopleUrl(w.t2, 'followers'))
      await settle(8)
      expect(names(ctx, w.t2)).toEqual(['別人B', '別人A'])
      if (fail) slow.fail()
      else slow.release()
      await settle(8)
      expect(names(ctx, w.t2), `遅れた返事（${fail ? '失敗' : '成功'}）を入れない`).toEqual(['別人B', '別人A'])
      expect(ctx.has(PEOPLE_LOAD_FAIL)).toBe(false)
      for (const p of firsts) expect(ctx.has(p.displayName)).toBe(false)
    }
  })

  it('続きの返事が、別のユーザーの一覧に変わったあとに届いても、入れない（行を足さず・続きの失敗も出さない）', async () => {
    const w = followWorld()
    seedPeople(w.api, w.t, PAGE + 2, 'followers')
    w.api.seedFollow(w.api.seedUser({ displayName: '別人A' }), w.t2, { atMs: T0 + 1000 })
    const ctx = await mountAt(peopleUrl(w.t, 'followers'), { api: w.api, user: w.me })
    const gate = w.api.hold(isPeopleGet('followers', w.t.id, true))
    await ctx.press(needBtn(ctx, "people-more"))
    expect(gate.pending, '前提：続きが止まっている').toBe(1)
    await ctx.router.push(peopleUrl(w.t2, 'followers'))
    await settle(8)
    gate.release()
    await settle(8)
    expect(names(ctx, w.t2)).toEqual(['別人A'])
    gate.remove()
  })

  it('札を付けないので、札切れ・人の入れかわりで動きを変えない：札が全部切れていても読める（ログイン画面へ動かさない）。その場でログアウトしても、行はそのまま・読み直さない', async () => {
    const w = followWorld()
    seedPeople(w.api, w.t, 3, 'followers')
    w.api.revokeAllSessions()
    const ctx = await mountAt(peopleUrl(w.t, 'followers'), { api: w.api }) // 札のない開き方（札が切れた状態と同じ）
    expect(ctx.pathname()).toBe(peopleUrl(w.t, 'followers'))
    expect(names(ctx, w.t)).toHaveLength(3)

    const v = followWorld()
    seedPeople(v.api, v.t, 3, 'followers')
    const c2 = await mountAt(peopleUrl(v.t, 'followers'), { api: v.api, user: v.me })
    expect(names(c2, v.t)).toHaveLength(3)
    const before = reads(v.api).length
    await logoutInPlace(c2)
    expect(c2.pathname(), 'ログアウトで動かさない').toBe(peopleUrl(v.t, 'followers'))
    expect(names(c2, v.t), '行はそのまま').toHaveLength(3)
    expect(reads(v.api), '読み直さない').toHaveLength(before)
  })
})
