// 3-4 の画面の手順 13：ログアウトの窓の全マスの表（表 6）。mine-review-fixes.test.ts の T4 と同じ形を、3-4 で増えた出口に当てる。
// 決まりの本体は docs/screen-design-stage3.md の 2.2 節「ログアウトを押してから通信が終わるまでの窓」（明示のログアウトの通し番号・judgeExpiry）と、
// docs/screen-design-social.md の 2 節（コメントの一覧・書く・削除の 401 の行き先）。
// 軸：出口 12（お気に入り一覧の 読み直し・続き・外す・戻す／詳細の ♡ 付ける・外す／コメントの 一覧の先頭・続き・書く・消す／ユーザーの画面のフォロー 付ける・外す）
//     × 状況 3（ログアウトの通信が終わる前の窓・終わったあと・ログアウトしていない）× 返事 4（401 札切れ・401 のあと取り直せる・成功・結果が分からない）＝ 144 マス。
// 期待は状況 × 返事の 12 行（SPEC。T4 と同じ）。ただしコメントの一覧（先頭・続き）は札なしでも読めるので、ログアウトしていない札切れでもログイン画面へ動かさない
// （先頭は「読み込めませんでした」・続きはログインなしで先頭から読み直す＝comment-list-matrix.test.ts の札切れのマスと同じ）。
// ありえない組み合わせ：除くマスは 0（窓・あと × 取り直せる は、取り直しに行かず札切れと同じ結果になるが、別のマスとして走らせ、取り直さないことも確かめる）。
import { describe, it, expect, vi } from 'vitest'
import { mountAt, settle, click, controls, squash, type Ctx } from './testing/harness'
import { MSG, isFavoriteChange, isFavoritesGet, isCommentPost, isCommentDelete, type FakeApi, type FakeRequest } from './testing/fakeApi'
import { mineWorld } from './testing/mineScenes'
import { needFavBtn, isFavPressed, shownFavMessages } from './testing/favoriteScenes'
import { openFollow, needFollowBtn, isFollowPressed, shownFollowMessages, userUrl } from './testing/followScenes'
import { isFollowChange } from './testing/fakeApi'
import { followUnsure } from './followText'
import { commentsWorld, seedComments, rowIds as commentRowIds, needReload as needCommentReload, needMore as needCommentMore, isHead, isCont, typeComment, needSubmit, pressDelete, bandText, rowMsg, headIdsNow, urlOf } from './testing/commentsScenes'
import { MINE_MORE, MINE_MORE_FAIL, MINE_RELOAD, MINE_REMOVE, MINE_RESTORE, MINE_RESTORE_UNSURE } from './mineText'
import {
  FAVORITES_LOAD_FAIL, favoriteRemoved, favoriteUnsure, COMMENT_UNSURE, COMMENT_WRITE_GONE, COMMENTS_LOAD_FAIL, COMMENT_DELETE_UNSURE, COMMENT_DELETE_OTHER,
  commentLeftMessage, commentDeleteLeftMessage,
} from './socialText'

vi.setConfig({ testTimeout: 60000 })
const UNAUTH = { code: 'unauthorized', detail: MSG.unauthorized }
const LOGIN_AGAIN = 'もう一度ログインしてください'

// 3-6 で、ユーザーの画面のフォローの付ける・外す（fwPut・fwDelete）を足した（2026-11-29。docs/screen-design-social.md の 3 節「札切れ」＝♡ と同じ）
type Exit = 'favHead' | 'favMore' | 'favRemove' | 'favRestore' | 'favPut' | 'favDelete' | 'cmHead' | 'cmMore' | 'cmWrite' | 'cmDelete' | 'fwPut' | 'fwDelete'
const EXITS: readonly Exit[] = ['favHead', 'favMore', 'favRemove', 'favRestore', 'favPut', 'favDelete', 'cmHead', 'cmMore', 'cmWrite', 'cmDelete', 'fwPut', 'fwDelete']
type Situation = 'window' | 'after' | 'none'
const SITUATIONS: readonly Situation[] = ['window', 'after', 'none']
type Reply = 'expired' | 'refreshable' | 'ok' | 'unsure'
const REPLIES: readonly Reply[] = ['expired', 'refreshable', 'ok', 'unsure']
type Expect = 'silent' | 'login' | 'success' | 'unsure' | 'readable'
const SPEC: Record<`${Situation}/${Reply}`, Expect> = {
  'window/expired': 'silent',
  'window/refreshable': 'silent',
  'window/ok': 'silent',
  'window/unsure': 'silent',
  'after/expired': 'silent',
  'after/refreshable': 'silent',
  'after/ok': 'silent',
  'after/unsure': 'silent',
  'none/expired': 'login',
  'none/refreshable': 'success',
  'none/ok': 'success',
  'none/unsure': 'unsure',
}
/** 札なしでも読める出口（コメントの一覧）：本物の札切れでもログイン画面へ動かさない（readable） */
const READABLE: readonly Exit[] = ['cmHead', 'cmMore']
const CELLS = EXITS.flatMap((exit) => SITUATIONS.flatMap((situation) => REPLIES.map((reply) => ({ exit, situation, reply }))))

describe('表 6 ログアウトの窓：表の数がちょうど', () => {
  it('マスは 12 × 3 × 4 ＝ 144。期待の表は 12 行（T4 と同じ。ログイン画面へは「ログアウトしていない本物の札切れ」だけ）', () => {
    expect(CELLS).toHaveLength(144)
    expect(Object.keys(SPEC)).toHaveLength(12)
    expect(Object.entries(SPEC).filter(([, v]) => v === 'login').map(([k]) => k)).toEqual(['none/expired'])
  })
})

type Armed = {
  ctx: Ctx
  api: FakeApi
  gate: ReturnType<FakeApi['hold']>
  /** 止めた要求と同じ道に、札つきで送った数（ログインなしの読み直しは数えない＝送り直しではない） */
  sent: () => number
  here: string
  /** ログアウトが済んだあとに着く所（ログインが要る画面は一覧へ。詳細はそのまま） */
  home: string
  success: () => Promise<void> | void
  unsure: () => void
  stray: () => string[]
  readable?: () => Promise<void> | void
}
/** 止めた要求（を含む）より後に、同じ道へ札つきで送った数（開いたときの最初の読み込みは数えない） */
const authed = (api: FakeApi, req: FakeRequest) => () => {
  const i0 = api.calls.indexOf(req)
  return api.calls.slice(i0).filter((r) => r.method === req.method && r.path === req.path && r.headers['authorization'] !== undefined).length
}

const favRowIds = (ctx: Ctx) =>
  [...ctx.container.querySelectorAll<HTMLElement>('[data-testid^="mine-row-favorites-"]')].map((e) => Number(e.dataset.testid!.replace('mine-row-favorites-', '')))
const favPanel = (ctx: Ctx) => ctx.container.querySelector<HTMLElement>('[data-testid="favorites-panel"]')!
const favRow = (ctx: Ctx, id: number) => ctx.container.querySelector<HTMLElement>(`[data-testid="mine-row-favorites-${id}"]`)
const favNote = (ctx: Ctx, id: number) => ctx.container.querySelector<HTMLElement>(`[data-testid="mine-note-favorites-${id}"]`)

async function arm(exit: Exit): Promise<Armed> {
  if (exit.startsWith('fav') && exit !== 'favPut' && exit !== 'favDelete') {
    const w = mineWorld()
    const n = exit === 'favMore' ? 45 : 3
    const rs = Array.from({ length: n }, (_v, i) => w.api.seedRecipe({ author: w.owner, title: `お気に入り${i}` }))
    rs.forEach((r, i) => w.api.seedMine('favorite', w.me, r, { atMs: Date.UTC(2026, 10, 1) + i * 1000 }))
    const newest = [...rs].reverse().map((r) => r.id)
    const ctx = await mountAt('/me/favorites', { api: w.api, user: w.me })
    await settle(6)
    const target = newest[0]
    const title = rs.find((r) => r.id === target)!.title
    let gate: ReturnType<FakeApi['hold']>
    if (exit === 'favHead') {
      gate = w.api.hold((r) => isFavoritesGet(r) && r.query.before === undefined)
      click(controls(favPanel(ctx), MINE_RELOAD)[0])
    } else if (exit === 'favMore') {
      gate = w.api.hold((r) => isFavoritesGet(r) && r.query.before !== undefined)
      click(controls(favPanel(ctx), MINE_MORE)[0])
    } else if (exit === 'favRemove') {
      gate = w.api.hold(isFavoriteChange('DELETE'))
      click(controls(favRow(ctx, target)!, MINE_REMOVE)[0])
    } else {
      click(controls(favRow(ctx, target)!, MINE_REMOVE)[0])
      await settle(8)
      gate = w.api.hold(isFavoriteChange('PUT'))
      click(controls(favNote(ctx, target)!, MINE_RESTORE)[0])
    }
    await settle(4)
    expect(gate.pending, '前提：要求が止まっている').toBe(1)
    const req = gate.requests[0]
    const msgs = [FAVORITES_LOAD_FAIL, MINE_MORE_FAIL, MINE_RESTORE_UNSURE, favoriteUnsure(false), favoriteUnsure(true)]
    return {
      ctx,
      api: w.api,
      gate,
      sent: authed(w.api, req),
      here: '/me/favorites',
      home: '/',
      success: () => {
        if (exit === 'favHead') expect(favRowIds(ctx)).toEqual(newest.slice(0, 20))
        else if (exit === 'favMore') expect(favRowIds(ctx)).toHaveLength(40)
        else if (exit === 'favRemove') expect(squash(favNote(ctx, target)?.textContent ?? '')).toContain(squash(favoriteRemoved(title)))
        else expect(favRowIds(ctx)[0]).toBe(target)
      },
      unsure: () => {
        const t = squash(ctx.text())
        if (exit === 'favHead') expect(t).toContain(squash(FAVORITES_LOAD_FAIL))
        else if (exit === 'favMore') expect(t).toContain(squash(MINE_MORE_FAIL))
        else if (exit === 'favRemove') expect(squash(favRow(ctx, target)?.textContent ?? '')).toContain(squash(favoriteUnsure(false)))
        else expect(squash(favNote(ctx, target)?.textContent ?? '')).toContain(squash(MINE_RESTORE_UNSURE))
      },
      stray: () => [...msgs.filter((m) => squash(ctx.text()).includes(squash(m))), ...(ctx.has(LOGIN_AGAIN) ? [LOGIN_AGAIN] : [])],
    }
  }
  if (exit === 'favPut' || exit === 'favDelete') {
    const putting = exit === 'favPut'
    const w = mineWorld()
    if (!putting) w.api.seedMine('favorite', w.me, w.r1)
    const ctx = await mountAt(`/recipes/${w.r1.id}`, { api: w.api, user: w.me })
    await settle(6)
    const gate = w.api.hold(isFavoriteChange(putting ? 'PUT' : 'DELETE'))
    click(needFavBtn(ctx))
    await settle(4)
    expect(gate.pending, '前提：要求が止まっている').toBe(1)
    return {
      ctx,
      api: w.api,
      gate,
      sent: authed(w.api, gate.requests[0]),
      here: `/recipes/${w.r1.id}`,
      home: `/recipes/${w.r1.id}`,
      success: () => expect(isFavPressed(ctx), '確定した状態').toBe(putting),
      unsure: () => {
        expect(isFavPressed(ctx), '押す前に戻る').toBe(!putting)
        expect(shownFavMessages(ctx)).toContain(favoriteUnsure(putting))
      },
      stray: () => [...shownFavMessages(ctx), ...(ctx.has(LOGIN_AGAIN) ? [LOGIN_AGAIN] : [])],
    }
  }
  if (exit === 'fwPut' || exit === 'fwDelete') {
    // ユーザーの画面（札なしでも読める画面。ログアウトのあとも同じ /users/:id に残る）
    const putting = exit === 'fwPut'
    const f = await openFollow({ init: putting ? 'off' : 'on' })
    await settle(6)
    const gate = f.api.hold(isFollowChange(putting ? 'PUT' : 'DELETE'))
    click(needFollowBtn(f.ctx))
    await settle(4)
    expect(gate.pending, '前提：要求が止まっている').toBe(1)
    return {
      ctx: f.ctx,
      api: f.api,
      gate,
      sent: authed(f.api, gate.requests[0]),
      here: userUrl(f.t),
      home: userUrl(f.t),
      success: () => expect(isFollowPressed(f.ctx), '確定した状態').toBe(putting),
      unsure: () => {
        expect(isFollowPressed(f.ctx), '押す前に戻る').toBe(!putting)
        expect(shownFollowMessages(f.ctx, f)).toContain(followUnsure(putting))
      },
      stray: () => [...shownFollowMessages(f.ctx, f), ...(f.ctx.has(LOGIN_AGAIN) ? [LOGIN_AGAIN] : [])],
    }
  }
  // コメント
  const w = commentsWorld()
  const ids = seedComments(w, exit === 'cmMore' ? 45 : 3)
  const mineId = exit === 'cmDelete' ? w.api.seedComment(w.r1, w.me, '消すコメント') : null
  const ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me })
  await settle(6)
  let gate: ReturnType<FakeApi['hold']>
  if (exit === 'cmHead') {
    gate = w.api.hold(isHead)
    click(needCommentReload(ctx))
  } else if (exit === 'cmMore') {
    gate = w.api.hold(isCont)
    click(needCommentMore(ctx))
  } else if (exit === 'cmWrite') {
    await typeComment(ctx, 'ほくほくでした')
    gate = w.api.hold(isCommentPost)
    click(needSubmit(ctx))
  } else {
    gate = w.api.hold(isCommentDelete)
    await pressDelete(ctx, mineId!)
  }
  await settle(4)
  expect(gate.pending, '前提：要求が止まっている').toBe(1)
  const t = w.r1.title
  const msgs = [COMMENT_UNSURE, COMMENT_WRITE_GONE, COMMENTS_LOAD_FAIL, MINE_MORE_FAIL, COMMENT_DELETE_UNSURE, COMMENT_DELETE_OTHER, commentLeftMessage('unsure', t), commentLeftMessage('failed', t), commentDeleteLeftMessage(t)]
  return {
    ctx,
    api: w.api,
    gate,
    sent: authed(w.api, gate.requests[0]),
    here: urlOf(w.r1),
    home: urlOf(w.r1),
    success: async () => {
      if (exit === 'cmHead') expect(commentRowIds(ctx)).toEqual(await headIdsNow(w))
      else if (exit === 'cmMore') expect(commentRowIds(ctx)).toEqual(ids.slice(-40).reverse())
      else if (exit === 'cmWrite') expect(commentRowIds(ctx)[0]).toBe(w.api.commentIds(w.r1)[0])
      else expect(commentRowIds(ctx)).not.toContain(mineId)
    },
    unsure: () => {
      const s = squash(ctx.text())
      if (exit === 'cmHead') expect(s).toContain(squash(COMMENTS_LOAD_FAIL))
      else if (exit === 'cmMore') expect(s).toContain(squash(MINE_MORE_FAIL))
      else if (exit === 'cmWrite') expect(bandText(ctx)).toContain(squash(COMMENT_UNSURE))
      else expect(rowMsg(ctx, mineId!)).toBe(squash(COMMENT_DELETE_UNSURE))
    },
    stray: () => [...msgs.filter((m) => squash(ctx.text()).includes(squash(m))), ...(ctx.has(LOGIN_AGAIN) ? [LOGIN_AGAIN] : [])],
    // 札なしでも読める一覧の、本物の札切れ：先頭は「読み込めませんでした」・続きはログインなしで先頭から読み直す
    readable: async () => {
      if (exit === 'cmHead') expect(squash(ctx.text())).toContain(squash(COMMENTS_LOAD_FAIL))
      else {
        expect(squash(ctx.text())).not.toContain(squash(MINE_MORE_FAIL))
        expect(commentRowIds(ctx)).toEqual(await headIdsNow(w))
      }
    },
  }
}

describe('表 6 ログアウトの窓：すでに出ていた要求の 401・成功・失敗が窓の中・終わったあとに届いても、ログイン画面へ動かさず一言も出さない。本物の札切れだけが、今までどおり', () => {
  it.each(CELLS.map((c) => [`${c.exit}／${c.situation}／${c.reply}`, c] as const))('%s', async (_n, c) => {
    let want = SPEC[`${c.situation}/${c.reply}`]
    if (want === 'login' && READABLE.includes(c.exit)) want = 'readable'
    const s = await arm(c.exit)
    const logoutGate = s.api.hold('POST /api/auth/logout')
    if (c.situation !== 'none') {
      await s.ctx.openMenu()
      click(s.ctx.get('ログアウト'))
      await settle(6)
      expect(logoutGate.pending, '前提：ログアウトの通信が止まっている（窓が開いている）').toBe(1)
      if (c.situation === 'after') {
        logoutGate.releaseAll()
        await settle(10)
      }
    }
    if (c.situation === 'none' && c.reply === 'expired') s.api.revokeAllSessions()
    if (c.reply === 'expired' || c.reply === 'refreshable') s.gate.respond(401, UNAUTH)
    else if (c.reply === 'ok') s.gate.releaseAll()
    else s.gate.fail()
    await settle(12)
    if (c.situation === 'window') {
      expect(s.ctx.pathname(), '窓の中に届いても、ログイン画面へ動かない').not.toBe('/login')
      expect(s.ctx.has(LOGIN_AGAIN)).toBe(false)
      logoutGate.releaseAll()
      await settle(10)
    }
    expect(s.api.callsTo('POST /api/auth/logout'), c.situation === 'none' ? 'ログアウトしていない' : 'ログアウトは済んだ').toHaveLength(c.situation === 'none' ? 0 : 1)
    const refreshes = s.api.callsTo('POST /api/auth/refresh').length
    if (want === 'silent') {
      expect(s.ctx.pathname(), 'ログイン画面へ動かない・ログアウトのあとは行き先どおり').toBe(s.home)
      expect(s.stray(), '一言・帯を出さない').toEqual([])
      expect(s.sent(), '札つきで送り直さない（1 回）').toBe(1)
      expect(refreshes, '取り直しにも行かない').toBe(0)
    } else if (want === 'login') {
      expect(s.ctx.pathname()).toBe('/login')
      expect(s.ctx.query().redirect, '戻る先は、そのときの画面').toBe(s.here)
      expect(s.sent()).toBe(1)
    } else if (want === 'readable') {
      expect(s.ctx.pathname(), '札なしでも読める一覧：ログイン画面へ動かさない').toBe(s.here)
      await s.readable!()
    } else if (want === 'success') {
      expect(s.ctx.pathname()).toBe(s.here)
      await s.success()
      expect(s.sent(), c.reply === 'refreshable' ? '取り直して 1 回だけやり直す（2 回）' : '1 回').toBe(c.reply === 'refreshable' ? 2 : 1)
      expect(s.stray()).toEqual([])
    } else {
      expect(s.ctx.pathname()).toBe(s.here)
      s.unsure()
      expect(s.sent()).toBe(1)
    }
  })
})
