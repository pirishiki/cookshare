// 3-6 の画面：ユーザーの画面（/users/:id）。SC124（もとの SO8）。決まりの本体は docs/screen-design-social.md の 3 節（「3-6 の画面の細部」と「3-6 の画面の文言」）と、
// docs/api-design-stage3.md の 7 節（返事の形）。押したときの全マスは follow-toggle-matrix.test.ts・数の読み直しは follow-count-matrix.test.ts。ここは、
//   ①開いたとき（札つき／札なし・読み込み中・失敗ともう一度読む・404）②数の表示（0・形が外れた値）③自分自身の画面④メール／ユーザー名を出さない
//   ⑤:id が変わる（/users/1 → /users/2。前の返事が遅れて届いても入れない）⑥人が変わった直後の「確認中」と読み直し⑦ログインなしで押す→ログイン画面
//   ⑧作者の名前のリンク（詳細・コメント・コツ。author.id が形の外れた値ならリンクにしない）
// 落ちる理由（今）：src/followText.ts・views/UserView.vue・/users/:id の道がまだない（実装の手順で作る）。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, click, isDisabled, controls, squash, type Ctx } from './testing/harness'
import { isUserGet, isFollowChange, json, type FakeApi } from './testing/fakeApi'
import { UNCERTAIN_KINDS } from './testing/cooksScenes'
import { loginInPlace, logoutInPlace, mineWorld } from './testing/mineScenes'
import {
  followWorld, openFollow, userUrl, followBtn, needFollowBtn, isFollowPressed, hasPressedMark, showsChecking, followersText, followingText,
  followersOf, followingOf, showsGone, followRequests, BAD_FOLLOWED,
} from './testing/followScenes'
import {
  FOLLOWERS_LINK, FOLLOWING_LINK, USER_GONE, USER_LOAD_FAIL, FOLLOW_STATE_UNSURE, FOLLOW_BUTTON, FOLLOW_PRESSED_MARK,
} from './followText'
import { FAVORITES_TITLE } from './socialText'
import { MINE_RETRY } from './mineText'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

const LOADING = '読み込み中…'

describe('SC124：開いたとき', () => {
  it('ログイン中：札を付けてちょうど 1 回読み、表示名・「フォロワー {n} 人」「フォロー中 {n} 人」（それぞれ人の一覧へのリンク）・押していない「フォロー」を出す', async () => {
    const w = await openFollow({ init: 'off', others: 3 })
    const { ctx, api, t } = w
    api.seedFollow(t, api.seedUser()) // t がフォローしている人 1 人（開いたあとなので画面は変わらない。読み直しの対で使う）
    expect(ctx.pathname()).toBe(userUrl(t))
    expect(ctx.has(t.displayName), '表示名').toBe(true)
    expect(followersText(ctx, t)).toBe(followersOf(3))
    expect(followingText(ctx, t)).toBe(followingOf(0))
    expect(ctx.hrefOf(ctx.container.querySelector(`a[href="/users/${t.id}/followers"]`))).toBe(`/users/${t.id}/followers`)
    expect(isFollowPressed(ctx), '押していない').toBe(false)
    expect(hasPressedMark(ctx), '付いていないときは、見た目の印も出さない').toBe(false)
    const reads = api.userGets(t.id)
    expect(reads, '開いたとき、そのユーザーを 1 回読む').toHaveLength(1)
    expect(reads[0].headers['authorization'] ?? '', 'ログイン中は札を付けて読む（followedByMe のため）').toMatch(/^Bearer /)
  })

  it('押している人：followedByMe が true なら aria-pressed が真で、ボタンの中に見た目の印「✓ フォロー中」（名前は「フォロー」のまま）', async () => {
    const w = await openFollow({ init: 'on', others: 1 })
    expect(isFollowPressed(w.ctx)).toBe(true)
    expect(hasPressedMark(w.ctx), '色だけで区別しない').toBe(true)
    expect(followBtn(w.ctx)).not.toBeNull() // 名前は「フォロー」のまま（付いていても変えない）
    expect(followersText(w.ctx, w.t), '自分の分もふくむ').toBe(followersOf(2))
  })

  // 2026-12-04：本物の画面で「フォロー ✓ フォロー中」と 2 回出てくどかった（ユーザーの指摘）。見える文字は印だけにする。
  // 読み上げの名前（aria-label）は「フォロー」のまま変えない（G8）
  it('押している人：ボタンの見える文字は、ちょうど「✓ フォロー中」だけ（「フォロー」を前に重ねない）。読み上げの名前は「フォロー」', async () => {
    const w = await openFollow({ init: 'on', others: 1 })
    const btn = followBtn(w.ctx)!
    expect(squash(btn.textContent ?? '')).toBe(squash(FOLLOW_PRESSED_MARK))
    expect(btn.getAttribute('aria-label')).toBe(FOLLOW_BUTTON)
  })

  it('押していない人：ボタンの見える文字は、ちょうど「フォロー」だけ（印は出さない）', async () => {
    const w = await openFollow({ init: 'off', others: 1 })
    const btn = followBtn(w.ctx)!
    expect(squash(btn.textContent ?? '')).toBe(squash(FOLLOW_BUTTON))
    expect(isFollowPressed(w.ctx)).toBe(false)
  })

  it.each(BAD_FOLLOWED.map((v) => [JSON.stringify(v), v] as const))('followedByMe が形の外れた値 %s なら押していない扱い（ちょうど true のときだけ押している）', async (_n, v) => {
    const w = await openFollow({ init: 'bad', bad: v })
    expect(isFollowPressed(w.ctx)).toBe(false)
    expect(hasPressedMark(w.ctx)).toBe(false)
  })
  it('followedByMe がキーなし（ログイン中なのに返事にない）なら押していない扱い', async () => {
    const w = await openFollow({ init: 'nokey' })
    expect(isFollowPressed(w.ctx)).toBe(false)
  })

  it('ログインなし：札を付けずに読む（札なしでも読める）。数は出て、「フォロー」は押していない。対：ログイン中は札を付ける（上のテスト）', async () => {
    const w = await openFollow({ init: 'off', others: 2, as: 'anon' })
    expect(w.ctx.has(w.t.displayName)).toBe(true)
    expect(followersText(w.ctx, w.t)).toBe(followersOf(2))
    expect(isFollowPressed(w.ctx)).toBe(false)
    const reads = w.api.userGets(w.t.id)
    expect(reads).toHaveLength(1)
    expect(reads[0].headers['authorization'], '札なし').toBeUndefined()
  })

  it('読んでいる間は「読み込み中…」。数・ボタンはまだ出さない。届いたら消える', async () => {
    const w = followWorld()
    const gate = w.api.hold(isUserGet(w.t.id))
    const ctx = await mountAt(userUrl(w.t), { api: w.api })
    expect(gate.pending, '前提：読み込みが本当に止まっている').toBe(1)
    expect(ctx.has(LOADING)).toBe(true)
    expect(followBtn(ctx), '読み込み中にボタンは出さない').toBeNull()
    gate.release()
    await settle(6)
    expect(ctx.has(LOADING)).toBe(false)
    expect(ctx.has(w.t.displayName)).toBe(true)
  })

  it.each(UNCERTAIN_KINDS.map((k) => [k.name, k] as const))('読めない（%s）：「ユーザーを読み込めませんでした」と「もう一度読む」。ボタン・数は出さない。もう一度読むで読める', async (_n, kind) => {
    const w = followWorld()
    kind.arm(w.api, isUserGet(w.t.id))
    const ctx = await mountAt(userUrl(w.t), { api: w.api, user: w.me })
    expect(ctx.has(USER_LOAD_FAIL)).toBe(true)
    expect(ctx.has(USER_GONE), '読めないことと見つからないことを取りちがえない').toBe(false)
    expect(followBtn(ctx)).toBeNull()
    expect(followersText(ctx, w.t)).toBeNull()
    const before = w.api.userGets(w.t.id).length
    await ctx.press(MINE_RETRY)
    expect(w.api.userGets(w.t.id), 'もう一度読むで、1 回読み直す').toHaveLength(before + 1)
    expect(ctx.has(USER_LOAD_FAIL)).toBe(false)
    expect(ctx.has(w.t.displayName)).toBe(true)
    expect(isFollowPressed(ctx)).toBe(false)
  })

  it('404（そのユーザーがいない）：「このユーザーは見つかりません」。ボタン・数・もう一度読むは出さない（読み込みの失敗とは別の文）', async () => {
    const w = followWorld()
    const ctx = await mountAt('/users/99999', { api: w.api, user: w.me })
    expect(showsGone(ctx)).toBe(true)
    expect(ctx.has(USER_LOAD_FAIL)).toBe(false)
    expect(followBtn(ctx)).toBeNull()
    expect(ctx.container.querySelector('a[href^="/users/99999/"]')).toBeNull()
    expect(ctx.buttons(MINE_RETRY)).toHaveLength(0)
  })
})

describe('SC124：数の表示', () => {
  it('0 人も出す（「フォロワー 0 人」「フォロー中 0 人」）。リンクは人の一覧へ', async () => {
    const w = await openFollow({ init: 'off', others: 0 })
    expect(followersText(w.ctx, w.t)).toBe(followersOf(0))
    expect(followingText(w.ctx, w.t)).toBe(followingOf(0))
  })

  it.each([-1, 1.5, '3', null, [2]].map((v) => [JSON.stringify(v), v] as const))('followers が形の外れた値 %s：数のないリンク「フォロワー」だけ（リンクは残る）。フォロー中は数のまま', async (_n, v) => {
    const w = followWorld()
    w.api.seedFollow(w.t, w.api.seedUser())
    w.api.setUserRaw(w.t, { followers: v })
    const ctx = await mountAt(userUrl(w.t), { api: w.api, user: w.me })
    expect(followersText(ctx, w.t)).toBe(FOLLOWERS_LINK)
    expect(followingText(ctx, w.t)).toBe(followingOf(1))
  })
  it.each([-1, 0.5, 'x', null, {}].map((v) => [JSON.stringify(v), v] as const))('following が形の外れた値 %s：数のないリンク「フォロー中」だけ。フォロワーは数のまま', async (_n, v) => {
    const w = followWorld()
    w.api.setUserRaw(w.t, { following: v })
    const ctx = await mountAt(userUrl(w.t), { api: w.api, user: w.me })
    expect(followingText(ctx, w.t)).toBe(FOLLOWING_LINK)
    expect(followersText(ctx, w.t)).toBe(followersOf(0))
  })
  it('followers・following のキーなし：どちらも数のないリンク（読めない返事にしない。画面は出る）', async () => {
    const w = followWorld()
    w.api.setUserRaw(w.t, { followers: undefined, following: undefined })
    const ctx = await mountAt(userUrl(w.t), { api: w.api, user: w.me })
    expect(followersText(ctx, w.t)).toBe(FOLLOWERS_LINK)
    expect(followingText(ctx, w.t)).toBe(FOLLOWING_LINK)
    expect(followBtn(ctx)).not.toBeNull()
  })
})

describe('SC124：自分自身の画面・メール／ユーザー名を出さない', () => {
  it('自分自身の画面：「フォロー」を出さず、「お気に入りしたレシピ」（/me/favorites）へのリンクを出す。表示名・数は出る。対：ほかの人の画面にはそのリンクはなく、「フォロー」がある', async () => {
    const w = followWorld()
    const mine = await mountAt(userUrl(w.me), { api: w.api, user: w.me })
    expect(mine.has(w.me.displayName)).toBe(true)
    expect(followBtn(mine), '自分自身にボタンはない').toBeNull()
    const link = mine.find(FAVORITES_TITLE)
    expect(link, '「お気に入りしたレシピ」のリンク').not.toBeNull()
    expect(mine.hrefOf(link)).toBe('/me/favorites')
    expect(followersText(mine, w.me)).not.toBeNull()

    const other = await mountAt(userUrl(w.t), { api: w.api, user: w.me })
    expect(followBtn(other)).not.toBeNull()
    expect(other.find(FAVORITES_TITLE), 'ほかの人の画面に出さない').toBeNull()
  })

  it('自分自身を押す道はない：古い画面の 400 だけが残る（ボタンがないので、要求を送らない）', async () => {
    const w = followWorld()
    const ctx = await mountAt(userUrl(w.me), { api: w.api, user: w.me })
    expect(followersText(ctx, w.me), '前提：自分自身の画面が開いている').not.toBeNull()
    expect(followBtn(ctx)).toBeNull()
    expect(followRequests(w.api)).toBe(0)
  })

  it('メール・ユーザー名は出さない（返事にもないが、画面にも出ない）。他人の画面でも自分の画面でも', async () => {
    const w = followWorld()
    for (const who of [w.t, w.me]) {
      const ctx = await mountAt(userUrl(who), { api: w.api, user: w.me })
      const text = ctx.text()
      expect(text).not.toContain(who.email)
      expect(text).not.toContain(who.username)
      expect(ctx.has(who.displayName)).toBe(true)
    }
  })

  it('ユーザーの画面には、そのユーザーのレシピの一覧を出さない（S6。一覧の作者の絞り込みは作らない）', async () => {
    const w = followWorld()
    w.api.seedRecipe({ author: w.t, title: 'さくらのレシピ' })
    const ctx = await mountAt(userUrl(w.t), { api: w.api, user: w.me })
    expect(followersText(ctx, w.t), '前提：ユーザーの画面が開いている').not.toBeNull()
    expect(ctx.has(w.t.displayName)).toBe(true)
    expect(ctx.has('さくらのレシピ')).toBe(false)
  })
})

describe('SC124：:id が変わる（/users/1 → /users/2）', () => {
  it('前の部品を外して読み直す：移った先は、移った先の表示名・数・押した状態になる（前の人の状態を残さない）', async () => {
    const w = await openFollow({ init: 'on', others: 2 })
    const { ctx, api, t, t2 } = w
    api.seedFollow(api.seedUser(), t2)
    expect(isFollowPressed(ctx)).toBe(true)
    const gate = api.hold(isUserGet(t2.id))
    await ctx.router.push(userUrl(t2))
    await settle(6)
    expect(gate.pending, '前提：移った先の読み込みが止まっている').toBe(1)
    expect(ctx.has(t.displayName), '読んでいる間に、前のユーザーの表示名を残さない').toBe(false)
    // hasPressedMark はボタンが無いと例外を出すので、ボタンがあるときだけ印を見る
    expect(followBtn(ctx) !== null && hasPressedMark(ctx), '読んでいる間に、前のユーザーの「押している」を残さない').toBe(false)
    gate.release()
    await settle(6)
    expect(ctx.has(t2.displayName)).toBe(true)
    expect(ctx.has(t.displayName)).toBe(false)
    expect(followersText(ctx, t2)).toBe(followersOf(1))
    expect(isFollowPressed(ctx), '移った先は押していない（t2 は付けていない）').toBe(false)
  })

  it('前のユーザーの読み込みの返事が、移ったあとに遅れて届いても、いまの画面に入れない（表示名・数・押した状態・読み込み失敗の画面のどれも）', async () => {
    const w = followWorld()
    w.api.seedFollow(w.me, w.t)
    w.api.seedFollow(w.api.seedUser(), w.t)
    w.api.seedFollow(w.api.seedUser(), w.t2)
    const slow = w.api.hold(isUserGet(w.t.id))
    const ctx = await mountAt(userUrl(w.t), { api: w.api, user: w.me })
    expect(slow.pending, '前提：t の読み込みが止まっている').toBe(1)
    await ctx.router.push(userUrl(w.t2))
    await settle(6)
    expect(ctx.has(w.t2.displayName)).toBe(true)
    slow.release() // t の返事が、移ったあとに届く
    await settle(8)
    expect(ctx.has(w.t2.displayName), '移った先のまま').toBe(true)
    expect(ctx.has(w.t.displayName)).toBe(false)
    expect(followersText(ctx, w.t2)).toBe(followersOf(1))
    expect(isFollowPressed(ctx), 't を押している記録を、t2 に入れない').toBe(false)
  })

  it('遅れた返事が失敗でも、いまの画面を「読み込めませんでした」に替えない。対：いまの画面の読み込みが失敗なら出る', async () => {
    const w = followWorld()
    const slow = w.api.hold(isUserGet(w.t.id))
    const ctx = await mountAt(userUrl(w.t), { api: w.api, user: w.me })
    await ctx.router.push(userUrl(w.t2))
    await settle(6)
    slow.fail()
    await settle(8)
    expect(ctx.has(USER_LOAD_FAIL)).toBe(false)
    expect(ctx.has(w.t2.displayName)).toBe(true)
    // 対：いまの画面（t2）の読み込みの失敗は出る
    UNCERTAIN_KINDS[0].arm(w.api, isUserGet(w.t.id))
    await ctx.router.push(userUrl(w.t))
    await settle(8)
    expect(ctx.has(USER_LOAD_FAIL)).toBe(true)
  })

  it('送っている間に /users/:id が変わっても、送った要求は前のユーザーあてのまま 1 回だけ。移った先のボタンは押せる（旗が移った先に残らない）', async () => {
    const w = await openFollow({ init: 'off', others: 1 })
    const gate = w.api.hold(isFollowChange('PUT', w.t.id))
    click(needFollowBtn(w.ctx))
    await settle(4)
    expect(gate.pending).toBe(1)
    await w.ctx.router.push(userUrl(w.t2))
    await settle(6)
    expect(isDisabled(needFollowBtn(w.ctx)), '移った先のボタンは、前のユーザーの送信中に巻き込まれない').toBe(false)
    expect(isFollowPressed(w.ctx)).toBe(false)
    gate.release()
    await settle(8)
    expect(w.api.isFollowing(w.me, w.t)).toBe(true)
    expect(w.api.isFollowing(w.me, w.t2), '移った先は付かない').toBe(false)
    expect(followRequests(w.api)).toBe(1)
  })
})

describe('SC124：404 で画面を替えたときの印（フォーカス。最初のレビューの R4・C3）', () => {
  it('押したボタンが 404 で消えたら、印は「このユーザーは見つかりません」の文へ移る（body に落とさない＝読み上げで「押しても何も起きない」にしない）', async () => {
    const w = await openFollow({ init: 'off', others: 1 })
    const btn = needFollowBtn(w.ctx)
    btn.focus()
    expect(document.activeElement, '前提：押すボタンに印がある').toBe(btn)
    w.api.removeUserBehindTheScenes(w.t)
    click(btn)
    await settle(12)
    expect(showsGone(w.ctx), '前提：画面が替わった').toBe(true)
    expect(squash(document.activeElement?.textContent ?? ''), '印の行き先').toBe(squash(USER_GONE))
  })
})

describe('SC124：404 で画面を替えたとき、ほかへ動かした印は奪わない（再レビュー 1 回目の推奨 5）', () => {
  it('押したあと、404 が届く前に画面のほかの所をクリックしていれば、印を「見つかりません」の文へ動かさない', async () => {
    const w = await openFollow({ init: 'off', others: 1 })
    const gate = w.api.hold(isFollowChange('PUT'))
    const btn = needFollowBtn(w.ctx)
    btn.focus()
    click(btn)
    await settle(4)
    expect(gate.pending, '前提：押した PUT が止まっている').toBe(1)
    // 画面のほかの所をクリックした（印はボタンから外れる）
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    btn.blur()
    gate.respond(404, { code: 'not_found', detail: '見つかりません' })
    await settle(12)
    expect(showsGone(w.ctx), '前提：画面が替わった').toBe(true)
    expect(squash(document.activeElement?.textContent ?? '') === squash(USER_GONE), 'クリックで外した印を奪わない').toBe(false)
  })
})

describe('SC124：「見つかりません」の外れ方（再レビュー 2 回目の R2・R3。G18）', () => {
  it('押下の 404 で「見つかりません」→ :id が別のユーザーへ変わると、その人の画面が出る（前の相手の「見つかりません」を持ち越さない）', async () => {
    const w = await openFollow({ init: 'off', others: 1 })
    const gate = w.api.hold(isFollowChange('PUT'))
    click(needFollowBtn(w.ctx))
    await settle(4)
    gate.respond(404, { code: 'not_found', detail: 'x' })
    await settle(12)
    expect(showsGone(w.ctx), '前提：見つかりません').toBe(true)
    await w.ctx.router.push(userUrl(w.t2))
    await settle(12)
    expect(showsGone(w.ctx), '移った先は見つかりませんにしない').toBe(false)
    expect(followBtn(w.ctx), '移った先のボタン').not.toBeNull()
  })
  it('押下の 404 で「見つかりません」→ 別の人がログイン：見つかりませんのまま・読み直しをくり返さない', async () => {
    const w = await openFollow({ init: 'off', others: 1 })
    const gate = w.api.hold(isFollowChange('PUT'))
    click(needFollowBtn(w.ctx))
    await settle(4)
    gate.respond(404, { code: 'not_found', detail: 'x' })
    await settle(12)
    expect(showsGone(w.ctx), '前提').toBe(true)
    await loginInPlace(w.ctx, w.third)
    await settle(30)
    const n = w.api.callsTo(isUserGet(w.t.id)).length
    await settle(30)
    expect(w.api.callsTo(isUserGet(w.t.id)).length, 'くり返さない').toBe(n)
    expect(showsGone(w.ctx), '見つかりませんのまま').toBe(true)
  })
  it('ログアウトのあとの読み直しが 404 で「見つかりません」→ 別の人がログインしても、見つかりませんのまま', async () => {
    const w = await openFollow({ init: 'on', others: 1 })
    w.api.removeUserBehindTheScenes(w.t)
    await logoutInPlace(w.ctx)
    await settle(20)
    expect(showsGone(w.ctx), '前提').toBe(true)
    await loginInPlace(w.ctx, w.third)
    await settle(30)
    expect(showsGone(w.ctx)).toBe(true)
  })
  it('ログアウトのあとの読み直しが失敗 → 同じ人がその場でログインし直す：札つきで読み直し、その人の押した状態が出る', async () => {
    const w = await openFollow({ init: 'on', others: 1 })
    w.api.replyWith((r) => r.path === `/api/users/${w.t.id}` && !r.headers['authorization'], 500, { code: 'x', detail: 'x' }, { times: 1 })
    await logoutInPlace(w.ctx)
    await settle(20)
    w.api.clearCalls()
    await loginInPlace(w.ctx, w.me)
    await settle(30)
    const authed = w.api.callsTo(isUserGet(w.t.id)).filter((r) => (r.headers['authorization'] ?? '').startsWith('Bearer'))
    expect(authed.length, '札つきで読み直した').toBeGreaterThanOrEqual(1)
    expect(isFollowPressed(w.ctx), 'A は t をフォローしている').toBe(true)
  })
})

describe('SC124：「もう一度読む」のあとの印（再レビュー 2 回目の R3・R4。C3）', () => {
  it('もう一度読む → 404：印は「このユーザーは見つかりません」の文へ', async () => {
    const w = followWorld()
    w.api.replyWith((r) => r.path === `/api/users/${w.t.id}`, 500, { code: 'x', detail: 'x' }, { times: 1 })
    const ctx = await mountAt(userUrl(w.t), { api: w.api, user: w.me })
    w.api.removeUserBehindTheScenes(w.t)
    const btn = ctx.get(MINE_RETRY)
    btn.focus()
    click(btn)
    await settle(12)
    expect(showsGone(ctx)).toBe(true)
    expect(squash(document.activeElement?.textContent ?? '')).toBe(squash(USER_GONE))
  })
  it('もう一度読む → 成功：押したボタンは消えるので、印は見出し（表示名）へ', async () => {
    const w = followWorld()
    w.api.replyWith((r) => r.path === `/api/users/${w.t.id}`, 500, { code: 'x', detail: 'x' }, { times: 1 })
    const ctx = await mountAt(userUrl(w.t), { api: w.api, user: w.me })
    const btn = ctx.get(MINE_RETRY)
    btn.focus()
    click(btn)
    await settle(12)
    expect(followBtn(ctx), '前提：読めた').not.toBeNull()
    expect(document.activeElement?.tagName, '印は見出しへ（body に落とさない）').toBe('H1')
  })
})

describe('SC124：押した操作が終わったときの印（再レビュー 3 回目の指摘 1・5・分かれ道 G23）', () => {
  it('もう一度読む → また失敗：印は、出し直した「もう一度読む」へ（body に落とさない）', async () => {
    const w = followWorld()
    w.api.replyWith((r) => r.path === `/api/users/${w.t.id}`, 500, { code: 'x', detail: 'x' }, { times: 2 })
    const ctx = await mountAt(userUrl(w.t), { api: w.api, user: w.me })
    const btn = ctx.get(MINE_RETRY)
    btn.focus()
    click(btn)
    await settle(12)
    expect(ctx.has(USER_LOAD_FAIL), '前提：また失敗').toBe(true)
    expect(squash(document.activeElement?.textContent ?? ''), '印の行き先').toBe(squash(MINE_RETRY))
  })
  it('押した（204）あと、:id が別のユーザーへ変わっただけなら、前の控えで印を見出しへ動かさない（再レビュー 2 回目の R7 の守り）', async () => {
    const w = await openFollow({ init: 'off', others: 1 })
    const btn = needFollowBtn(w.ctx)
    btn.focus()
    click(btn)
    await settle(12)
    expect(isFollowPressed(w.ctx), '前提：204').toBe(true)
    await w.ctx.router.push(userUrl(w.t2))
    await settle(12)
    expect(followBtn(w.ctx), '前提：移った先が出た').not.toBeNull()
    expect(document.activeElement?.tagName, '見出しへ飛ばない').not.toBe('H1')
  })
})

describe('SC124：自分自身の画面では、確かめられなかった一言を出さない（再レビュー 3 回目の指摘 3・分かれ道 G24）', () => {
  it('取り直しが 500 で自分の画面を開く：ボタンがないので「フォローしているか確かめられませんでした」は出さない', async () => {
    const w = followWorld()
    const ctx = await mountAt('/', { api: w.api, user: w.me })
    w.api.expireAccessTokens()
    w.api.replyWith((r) => r.path === '/api/auth/refresh', 500, { code: 'x', detail: 'x' }, { times: 1000 })
    await ctx.router.push(userUrl(w.me))
    await settle(60)
    expect(ctx.has(FAVORITES_TITLE), '前提：自分の画面（お気に入りしたレシピのリンク）').toBe(true)
    expect(ctx.has(FOLLOW_STATE_UNSURE)).toBe(false)
  })
})

describe('SC124：札の取り直しが使えないとき、確かめられなかったことを黙らない（再レビュー 2 回目の R1・分かれ道 G20）', () => {
  it('取り直しが 500：札なしで読んだ中身を出し、「フォローしているか確かめられませんでした」を一言で出す（フォロー済みでも押していない表示になるため）', async () => {
    const w = followWorld()
    w.api.seedFollow(w.me, w.t)
    const ctx = await mountAt('/', { api: w.api, user: w.me })
    w.api.expireAccessTokens()
    w.api.replyWith((r) => r.path === '/api/auth/refresh', 500, { code: 'x', detail: 'x' }, { times: 1000 })
    await ctx.router.push(userUrl(w.t))
    await settle(60)
    expect(ctx.has(FOLLOW_STATE_UNSURE), '確かめられなかった一言').toBe(true)
  })
})

describe('SC124：札の取り直しが使えないとき（再レビュー 1 回目の必須 1・分かれ道 G19）', () => {
  it('取り直し（refresh）が 500 のとき：札なしで読んだ中身を出し、読み直しをくり返さない（GET はちょうど 2 回）。ボタンは「確認中」にせず押せる', async () => {
    const w = followWorld()
    const ctx = await mountAt('/', { api: w.api, user: w.me })
    w.api.expireAccessTokens()
    w.api.replyWith((r) => r.path === '/api/auth/refresh', 500, { code: 'x', detail: 'x' }, { times: 1000 })
    w.api.clearCalls()
    await ctx.router.push(userUrl(w.t))
    await settle(60)
    // 札つきの 1 回（取り直しが 500）と、札なしの 1 回。そのあとは読まない
    expect(w.api.callsTo(isUserGet(w.t.id)), 'ユーザーを読む回数（くり返さない）').toHaveLength(2)
    await settle(60)
    expect(w.api.callsTo(isUserGet(w.t.id)), 'しばらくたっても増えない').toHaveLength(2)
    expect(showsChecking(ctx), '読み始めた人といまの人は同じなので、確認中にしない').toBe(false)
    expect(isDisabled(needFollowBtn(ctx)), '押せる').toBe(false)
  })
})

describe('SC124：開いた読み込みの最中に人が変わる（最初のレビューの R1）', () => {
  it('最初の読み込みの返事が届く前に別の人になっても、「確認中」のまま止まらない（いまの人でもう一度読み、その人の状態で出す）', async () => {
    const w = followWorld()
    w.api.seedFollow(w.me, w.t) // 前の人は押している
    const gate = w.api.hold(isUserGet(w.t.id))
    const ctx = await mountAt(userUrl(w.t), { api: w.api, user: w.me })
    expect(gate.pending, '前提：最初の読み込みが止まっている').toBe(1)
    await loginInPlace(ctx, w.third)
    gate.releaseAll()
    await settle(20)
    expect(showsChecking(ctx), '確認中のまま止まらない').toBe(false)
    expect(isDisabled(needFollowBtn(ctx)), '押せる').toBe(false)
    expect(isFollowPressed(ctx), 'いまの人（third）は押していない').toBe(false)
  })
})

describe('SC124：人が変わった直後の「確認中」と読み直し（G10）', () => {
  it('同じ画面のまま別の人になった（人が変わった）：読み直しが届くまで、ボタンは「確認中」で押せず（aria-disabled）、前の人の「押している」を出さない。届いたら新しい人の状態で出る', async () => {
    const w = await openFollow({ init: 'on', others: 1, thirdHas: false })
    expect(isFollowPressed(w.ctx)).toBe(true)
    const gate = w.api.hold(isUserGet(w.t.id))
    await loginInPlace(w.ctx, w.third)
    expect(gate.pending, '前提：新しい人の読み直しが止まっている').toBe(1)
    expect(gate.requests[0].headers['authorization'] ?? '', '新しい人の札で読み直す').toMatch(/^Bearer /)
    expect(showsChecking(w.ctx), 'ボタンの中に「確認中」').toBe(true)
    expect(isDisabled(needFollowBtn(w.ctx))).toBe(true)
    expect(hasPressedMark(w.ctx), '前の人の押した状態を出さない').toBe(false)
    const before = followRequests(w.api)
    click(needFollowBtn(w.ctx))
    await settle(6)
    expect(followRequests(w.api), '確認中は押しても送らない').toBe(before)
    expect(w.ctx.pathname(), '押してもログイン画面へ動かさない').toBe(userUrl(w.t))
    w.api.seedFollow(w.third, w.t) // サーバーでは、新しい人は t をフォローしている
    gate.release()
    await settle(8)
    expect(showsChecking(w.ctx)).toBe(false)
    expect(isDisabled(needFollowBtn(w.ctx))).toBe(false)
    expect(isFollowPressed(w.ctx), '新しい人の followedByMe で出す').toBe(true)
  })

  it('確認中の間に、前の人の読み直しの返事が遅れて届いても、新しい人の状態を書きかえない', async () => {
    const w = await openFollow({ init: 'on', others: 0 })
    const stale = w.api.hold(isUserGet(w.t.id)) // 前の人の（人が変わる前に出ていた）読み直しを作る：ログインし直す前に押して 204 → 読み直し
    const press = w.api.hold(isFollowChange('DELETE', w.t.id))
    click(needFollowBtn(w.ctx))
    await settle(4)
    press.release()
    await settle(6)
    expect(stale.pending, '前提：前の人の 204 のあとの読み直しが止まっている').toBe(1)
    const fresh = w.api.hold(isUserGet(w.t.id))
    await loginInPlace(w.ctx, w.third)
    expect(fresh.pending, '前提：新しい人の読み直しが止まっている').toBe(1)
    stale.release() // 前の人の読み直し（followedByMe は false、数は 0）が先に届く
    await settle(6)
    expect(showsChecking(w.ctx), '前の人の返事では、確認中を終えない').toBe(true)
    w.api.seedFollow(w.third, w.t)
    fresh.release()
    await settle(8)
    expect(isFollowPressed(w.ctx)).toBe(true)
    expect(followersText(w.ctx, w.t)).toBe(followersOf(1))
  })

  it('ログアウトして人がいなくなったとき：札なしで読み直す。ボタンは押せる（確認中にしない）が、押すとログイン画面へ（要求は送らない）。前の人の「押している」は出さない', async () => {
    const w = await openFollow({ init: 'on', others: 1 })
    const gate = w.api.hold(isUserGet(w.t.id))
    await logoutInPlace(w.ctx)
    expect(gate.pending, '前提：ログアウトのあとの読み直しが止まっている').toBe(1)
    expect(gate.requests[0].headers['authorization'], '札なしで読み直す').toBeUndefined()
    expect(showsChecking(w.ctx), 'ログアウトでは確認中にしない').toBe(false)
    expect(isFollowPressed(w.ctx), '前の人の押した状態を出さない').toBe(false)
    expect(isDisabled(needFollowBtn(w.ctx))).toBe(false)
    gate.release()
    await settle(6)
    expect(followersText(w.ctx, w.t)).toBe(followersOf(2))
    w.api.clearCalls()
    click(needFollowBtn(w.ctx))
    await settle(8)
    expect(w.ctx.pathname()).toBe('/login')
    expect(w.ctx.query().redirect).toBe(userUrl(w.t))
    expect(followRequests(w.api)).toBe(0)
  })
})

describe('SC124：ログインなしで押す', () => {
  it('ログインなしで押すと、要求を送らずログイン画面へ移る（戻る先は同じ /users/:id）。ログインしたあとに自動ではフォローしない', async () => {
    const w = await openFollow({ init: 'off', others: 1, as: 'anon' })
    w.api.clearCalls()
    click(needFollowBtn(w.ctx))
    await settle(6)
    expect(w.ctx.pathname()).toBe('/login')
    expect(w.ctx.query().redirect, '戻る先は同じユーザーの画面').toBe(userUrl(w.t))
    expect(followRequests(w.api), '要求を送らない').toBe(0)
    expect(w.api.userGets(), '読み直しも送らない').toHaveLength(0)
    await w.ctx.logIn(w.me)
    expect(w.ctx.pathname(), 'ログインして戻る').toBe(userUrl(w.t))
    expect(w.api.isFollowing(w.me, w.t), '自動ではフォローしない').toBe(false)
    expect(followRequests(w.api)).toBe(0)
    expect(isFollowPressed(w.ctx)).toBe(false)
  })
})

// ---------------------------------------------------------------- 作者の名前のリンク（F6：詳細・コメント・コツ。一覧のカードからは開かない）
/** 作者 t のレシピ r1 とコメント・コツを持つ世界。見る人は me */
function authorWorld() {
  const w = mineWorld()
  const author = w.owner // レシピの作者（みどり）
  const third = w.api.seedUser({ displayName: '第三者' })
  const c = w.api.seedComment(w.r1, w.other, 'おいしそう')
  const tip = w.api.seedTip({ user: w.other, recipe: w.r1, body: '水を少なめに' })
  return { ...w, author, third, commentId: c, tipId: tip.tipId }
}
/** 要素の中の、ユーザーの画面へのリンク（href が /users/ で始まるもの）の href の一覧 */
const userLinks = (root: ParentNode) => Array.from(root.querySelectorAll('a[href^="/users/"]')).map((a) => a.getAttribute('href'))
/** 返事の本文を直す（形の外れた author.id の確かめ用。サーバーの状態は変えない） */
function mapBody(api: FakeApi, match: Parameters<FakeApi['intercept']>[0], fn: (b: any) => any) {
  api.intercept(
    match,
    async (_req, next) => {
      const res = await next()
      const body = await res.clone().json()
      return json(res.status, fn(body))
    },
    { times: Infinity },
  )
}
const BAD_IDS: readonly unknown[] = [0, -1, 1.5, '3', null, undefined, [2]]
const detailBody = (ctx: Ctx) => ctx.container

describe('SC124：作者の名前のリンク', () => {
  it('詳細：作者の表示名が /users/{author.id} へのリンク。押すとそのユーザーの画面が開く（表示名・数・フォロー）', async () => {
    const w = authorWorld()
    const ctx = await mountAt(`/recipes/${w.r1.id}`, { api: w.api, user: w.me })
    const link = controls(detailBody(ctx), w.author.displayName).find((e) => e.tagName === 'A' && e.getAttribute('href') === `/users/${w.author.id}`)
    expect(link, '作者の名前のリンク').toBeDefined()
    await ctx.press(link!)
    expect(ctx.pathname()).toBe(userUrl(w.author))
    expect(ctx.has(w.author.displayName)).toBe(true)
    expect(followBtn(ctx), '他人なので「フォロー」がある').not.toBeNull()
    expect(followersText(ctx, w.author)).toBe(followersOf(0))
  })

  it.each(BAD_IDS.map((v) => [String(JSON.stringify(v)), v] as const))('詳細：author.id が形の外れた値（%s）なら、名前は文字のまま出し、リンクにしない（何もない道を指さない）', async (_n, v) => {
    const w = authorWorld()
    // 対（前提）：形の合った id なら、同じ画面で名前がリンクになる（リンクがもともと出ない実装で、緑にならないように）
    const good = await mountAt(`/recipes/${w.r1.id}`, { api: w.api, user: w.me })
    expect(controls(detailBody(good), w.author.displayName).filter((e) => e.tagName === 'A' && e.getAttribute('href') === `/users/${w.author.id}`), '前提：形の合った id はリンク').toHaveLength(1)
    // detailTopRaw は返事の最上段（recipe の外）に足す道具で、recipe.author を書きかえない。recipe.author の中は authorRaw で上書きする
    w.r1.authorRaw = { id: v }
    const ctx = await mountAt(`/recipes/${w.r1.id}`, { api: w.api, user: w.me })
    expect(ctx.has(w.author.displayName), '名前は出す').toBe(true)
    expect(controls(detailBody(ctx), w.author.displayName).filter((e) => e.tagName === 'A' && (e.getAttribute('href') ?? '').startsWith('/users/'))).toHaveLength(0)
  })

  it('コメント：書いた人の表示名が /users/{author.id} へのリンク。形の外れた author.id の行はリンクにしない（対：ほかの行はリンク）', async () => {
    const w = authorWorld()
    const c2 = w.api.seedComment(w.r1, w.third, 'もう 1 件')
    mapBody(w.api, (r) => r.method === 'GET' && /^\/api\/recipes\/\d+\/comments$/.test(r.path), (b) => ({
      ...b,
      items: b.items.map((it: any) => (it.id === c2 ? { ...it, author: { ...it.author, id: 'x' } } : it)),
    }))
    const ctx = await mountAt(`/recipes/${w.r1.id}`, { api: w.api, user: w.me })
    const row1 = ctx.container.querySelector(`[data-testid="comment-${w.commentId}"]`)!
    const row2 = ctx.container.querySelector(`[data-testid="comment-${c2}"]`)!
    expect(row1, '前提：コメントの行が出ている').not.toBeNull()
    expect(userLinks(row1)).toEqual([`/users/${w.other.id}`])
    expect(squash(row2.textContent ?? '')).toContain(w.third.displayName)
    expect(userLinks(row2), '形の外れた id はリンクにしない').toEqual([])
  })

  it('コツ：書いた人の表示名が /users/{author.id} へのリンク。形の外れた author.id の行はリンクにしない', async () => {
    const w = authorWorld()
    const tip2 = w.api.seedTip({ user: w.third, recipe: w.r1, body: 'もう 1 件のコツ' })
    mapBody(w.api, (r) => r.method === 'GET' && /^\/api\/recipes\/\d+\/tips$/.test(r.path), (b) => ({
      ...b,
      items: b.items.map((it: any) => (it.id === tip2.tipId ? { ...it, author: { ...it.author, id: 0 } } : it)),
    }))
    const ctx = await mountAt(`/recipes/${w.r1.id}`, { api: w.api, user: w.me })
    const row1 = ctx.container.querySelector(`[data-testid="tip-${w.tipId}"]`)!
    const row2 = ctx.container.querySelector(`[data-testid="tip-${tip2.tipId}"]`)!
    expect(row1, '前提：コツの行が出ている').not.toBeNull()
    expect(userLinks(row1)).toEqual([`/users/${w.other.id}`])
    expect(squash(row2.textContent ?? '')).toContain(w.third.displayName)
    expect(userLinks(row2)).toEqual([])
  })

  it('一覧のカードからは開かない（一覧の 1 件に作者の番号がないため。F6）：カードの作者名はリンクにしない', async () => {
    const w = authorWorld()
    const detail = await mountAt(`/recipes/${w.r1.id}`, { api: w.api, user: w.me })
    expect(userLinks(detail.container), '前提：詳細には作者へのリンクがある').toContain(`/users/${w.author.id}`)
    const ctx = await mountAt('/', { api: w.api, user: w.me })
    expect(ctx.has(w.r1.title)).toBe(true)
    expect(userLinks(ctx.container), '一覧には /users/ へのリンクがない').toEqual([])
  })

})
