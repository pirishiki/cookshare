// 第 3 段階 3-3 の ②-2（画面）：ログアウトの窓の全マスの表（リベンジ待ち・物語の出口）。mine-review-fixes.test.ts の「T4」（②-1・6 つの出口 × 対象 × 状況 × 返事 4 種）と同じ形で、②-2 の出口を足す。
// 決まりの本体は docs/screen-design-stage3.md の 2.2 節「人が変わった・離れた」の「ログアウトを押してから通信が終わるまでの窓」の箇条（2.3 節は「人が変わった・離れた・札切れ・離れた先の一言は 2.2 節と同じ」）。
// 同じ形のものを探して足したもの：読み込み（リベンジ待ち・物語の、先頭と続き）・もう気にしない・戻す の 6 つの出口が、ログアウトの窓に届いた 401 を、札切れとして扱わない。
// 状況（窓・済んだあと・ログアウトしていない本物の札切れ）× 返事（401 札切れ・401 のあと取り直せる・成功・結果が分からない）の期待は、②-1 の SPEC と同じ（2.2 節の決め）。
// 6 出口 × 3 状況 × 4 返事 ＝ 72 マス（マスの数はちょうどで縛る）。実装がまだ無い間は、全部落ちる（落ちるテストを先に）。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { settle, click, squash } from './testing/harness'
import { MSG } from './testing/fakeApi'
import {
  mineWorld, seedTabList, openMe, mePath, meRows, meNote, needMore, needReload, retryBtns, isTabHeadRead, isTabMoreRead, pressDismissHeld, pressUndoHeld, dismissRow, rowText, noteText, panelHas, type MineTab,
} from './testing/mineScenes'
import { MINE_MORE_FAIL, MINE_DISMISS_UNSURE, MINE_RESTORE_UNSURE, mineLoadFail } from './mineText'

const UNAUTH = { code: 'unauthorized', detail: MSG.unauthorized }
const LOGIN_AGAIN = 'もう一度ログインしてください'

vi.setConfig({ testTimeout: 60000 })
afterEach(() => {
  vi.useRealTimers()
})

type Exit = { name: string; tab: MineTab; op: 'head' | 'more' | 'dismiss' | 'undo' }
const EXITS: readonly Exit[] = [
  { name: 'リベンジ待ち：読み直し', tab: 'revenge', op: 'head' },
  { name: 'リベンジ待ち：続き', tab: 'revenge', op: 'more' },
  { name: 'リベンジ待ち：もう気にしない', tab: 'revenge', op: 'dismiss' },
  { name: 'リベンジ待ち：戻す', tab: 'revenge', op: 'undo' },
  { name: '物語：読み直し', tab: 'stories', op: 'head' },
  { name: '物語：続き', tab: 'stories', op: 'more' },
]
type Situation = 'window' | 'after' | 'none'
const SITUATIONS: readonly Situation[] = ['window', 'after', 'none']
type Reply = 'expired' | 'refreshable' | 'ok' | 'unsure'
const REPLIES: readonly Reply[] = ['expired', 'refreshable', 'ok', 'unsure']
type Expect = 'silent' | 'login' | 'success' | 'unsure'
/** 期待（②-1 の mine-review-fixes.test.ts の SPEC と同じ。2.2 節の決め）：窓・済んだあとは 4 つの返事とも静か。本物の札切れ（none）だけが、それぞれ login・success・success・unsure */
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
type Cell = { exit: Exit; situation: Situation; reply: Reply }
const CELLS: Cell[] = EXITS.flatMap((exit) => SITUATIONS.flatMap((situation) => REPLIES.map((reply) => ({ exit, situation, reply }))))
const usedSpecKeys = new Set<string>()

describe('ログアウトの窓の全マスの表（②-2 の出口）：表の数がちょうどで、期待の表に余り・不足がない', () => {
  it('マスは 6 × 3 × 4 = 72。期待の表（SPEC）は、状況 × 返事の 12 行がちょうど 1 つずつ。ログイン画面へ行くのは「ログアウトしていない本物の札切れ」だけ・静かなのは 8 行', () => {
    expect(EXITS).toHaveLength(6)
    expect(CELLS).toHaveLength(72)
    expect(Object.keys(SPEC).sort()).toEqual(SITUATIONS.flatMap((s) => REPLIES.map((r) => `${s}/${r}`)).sort())
    expect(Object.entries(SPEC).filter(([, v]) => v === 'login').map(([k]) => k)).toEqual(['none/expired'])
    expect(Object.entries(SPEC).filter(([, v]) => v === 'silent')).toHaveLength(8)
    expect(new Set(EXITS.map((e) => e.name)).size, '出口の名前が重ならない').toBe(6)
  })
})

/** 出口ごとの用意：要求を 1 つ出して止めたまま返す。画面の見方（成功・分からない）も返す */
async function arm(exit: Exit) {
  const { tab, op } = exit
  const w = mineWorld()
  const list = seedTabList(w, tab, op === 'more' ? 45 : 3)
  const ctx = await openMe(w, tab)
  const target = list.ids[0]
  // 開いたときの最初の読み込みを数えない（②-1 の mine-review-fixes.test.ts の arm と同じ。読み直し・続きの道は最初の読み込みと同じなので、消さないと sent() が 1 つ多い）
  w.api.clearCalls()
  let gate
  if (op === 'head') {
    gate = w.api.hold(isTabHeadRead(tab))
    click(needReload(ctx))
    await settle(4)
  } else if (op === 'more') {
    gate = w.api.hold(isTabMoreRead(tab))
    click(needMore(ctx))
    await settle(4)
  } else if (op === 'dismiss') {
    w.api.clearCalls()
    gate = await pressDismissHeld(ctx, w.api, target)
  } else {
    await dismissRow(ctx, target)
    w.api.clearCalls()
    gate = await pressUndoHeld(ctx, w.api, target)
  }
  expect(gate.pending, '前提：要求が止まっている').toBe(1)
  const req = gate.requests[0]
  return {
    ctx,
    api: w.api,
    gate,
    sent: () => w.api.calls.filter((r) => r.method === req.method && r.path === req.path).length,
    here: mePath(tab), // 本物の札切れのとき、ログイン画面の戻り先
    home: '/', // ログアウトが済んだあとに着く所（ログインが要る画面なので、ヘッダーが一覧へ移す）
    success: (): void => {
      if (op === 'head') expect(meRows(ctx, tab), '先頭から読み直した一覧').toEqual(list.ids.slice(0, 20))
      else if (op === 'more') expect(meRows(ctx, tab), '続きを足した一覧').toHaveLength(40)
      else if (op === 'dismiss') expect(meNote(ctx, tab, target), '外した一言').not.toBeNull()
      else expect(meRows(ctx, tab), '戻した行が一覧に出る').toContain(target)
    },
    unsure: (): void => {
      if (op === 'head') {
        expect(panelHas(ctx, mineLoadFail(tab)), '読めなかった').toBe(true)
        expect(retryBtns(ctx)).toHaveLength(1)
      } else if (op === 'more') {
        expect(panelHas(ctx, MINE_MORE_FAIL), '続きの失敗').toBe(true)
        expect(meRows(ctx, tab), '出した行は残す').toHaveLength(20)
      } else if (op === 'dismiss') {
        expect(rowText(ctx, tab, target)).toContain(squash(MINE_DISMISS_UNSURE))
      } else {
        expect(noteText(ctx, tab, target)).toContain(squash(MINE_RESTORE_UNSURE))
      }
    },
    stray: (): string[] => [...[MINE_MORE_FAIL, MINE_RESTORE_UNSURE, MINE_DISMISS_UNSURE, mineLoadFail(tab)].filter((m) => ctx.has(m)), ...(ctx.has(LOGIN_AGAIN) ? [LOGIN_AGAIN] : [])],
  }
}

describe('ログアウトの窓（②-2 の出口）：すでに出ていた要求の 401・成功・失敗が窓の中・終わったあとに届いても、ログイン画面へ動かさない。本物の札切れだけが、今までどおりログイン画面へ', () => {
  it.each(CELLS.map((c) => [`${c.exit.name}／${c.situation}／${c.reply}`, c] as const))('%s', async (_name, c) => {
    const expectKey = `${c.situation}/${c.reply}` as const
    usedSpecKeys.add(expectKey)
    const want = SPEC[expectKey]
    const s = await arm(c.exit)
    const logoutGate = s.api.hold('POST /api/auth/logout')
    // ---- 状況
    if (c.situation === 'window') {
      await s.ctx.openMenu()
      click(s.ctx.get('ログアウト'))
      await settle(6)
      expect(logoutGate.pending, '前提：ログアウトの通信が止まっている（窓が開いている）').toBe(1)
    } else if (c.situation === 'after') {
      await s.ctx.openMenu()
      click(s.ctx.get('ログアウト'))
      await settle(6)
      logoutGate.releaseAll()
      await settle(10)
      expect(logoutGate.pending).toBe(0)
      expect(s.api.callsTo('POST /api/auth/logout'), 'ログアウトは済んだ').toHaveLength(1)
    }
    // ---- 返事（止めていた要求に届ける）
    if (c.situation === 'none' && c.reply === 'expired') s.api.revokeAllSessions() // 取り直しもだめ
    if (c.reply === 'expired' || c.reply === 'refreshable') s.gate.respond(401, UNAUTH)
    else if (c.reply === 'ok') s.gate.releaseAll()
    else s.gate.fail()
    await settle(10)
    expect(s.gate.pending, '止めた要求は、すべて返事を届けた').toBe(0)
    if (c.situation === 'window') {
      expect(s.ctx.pathname(), '窓の中に届いても、ログイン画面へ動かない').not.toBe('/login')
      expect(s.ctx.has(LOGIN_AGAIN), '「もう一度ログインしてください」を出さない').toBe(false)
      logoutGate.releaseAll()
      await settle(10)
      expect(s.api.callsTo('POST /api/auth/logout'), 'ログアウトは済んだ').toHaveLength(1)
    }
    // ---- 期待
    const refreshes = s.api.callsTo('POST /api/auth/refresh').length
    if (want === 'silent') {
      expect(s.ctx.pathname(), 'ログイン画面へ動かない・ログアウトのあとは行き先どおり').toBe(s.home)
      expect(s.stray(), '一言・帯を出さない').toEqual([])
      expect(s.sent(), '送り直さない（要求は 1 回）').toBe(1)
      expect(refreshes, '取り直しにも行かない').toBe(0)
    } else if (want === 'login') {
      expect(s.ctx.pathname()).toBe('/login')
      expect(s.ctx.query().redirect, '戻る先は、そのときの画面').toBe(s.here)
      expect(s.sent(), '送り直さない').toBe(1)
    } else if (want === 'success') {
      expect(s.ctx.path()).toBe(s.here)
      s.success()
      expect(s.sent(), c.reply === 'refreshable' ? '取り直して 1 回だけやり直す（2 回）' : '1 回').toBe(c.reply === 'refreshable' ? 2 : 1)
      expect(s.stray()).toEqual([])
    } else {
      expect(s.ctx.path()).toBe(s.here)
      s.unsure()
      expect(s.sent()).toBe(1)
    }
  })

  it('（最後に）期待の表の 12 行は、全部のマスのどれかに使われた（使われない行がない）', () => {
    expect([...usedSpecKeys].sort()).toEqual(Object.keys(SPEC).sort())
  })
})
