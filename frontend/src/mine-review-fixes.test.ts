// 第 3 段階 3-3 の ②-1（画面）：最初のレビュー（Sonnet）の指摘の直しを縛るテスト（落ちるテストを先に作った）。
//  - 必須 1：ログアウトを押してから通信が終わるまでの窓に、すでに出ていた要求の 401 が届いても、ログイン画面へ動かさない（全マスの表。下の「T4」）。
//  - 推奨 1：新しい守りのテスト（T1：8 秒で一言が消えるときの印の行き先／T2：戻すを送っている間は時計を止める・出口ごとに数え直す／T3：札切れで同じ人がまだログイン中）。
//  - 推奨 4：古い「外せたか分かりません」が、同じ番号の行が読み直しで戻ったときに出ない（T5）。
// 決まりの本体は docs/screen-design-stage3.md の 2.2 節「マイ記録の『自分の定番』『作りたい』（`/me`）」の「人が変わった・離れた」の箇条（ログアウトの窓の決定）と「戻す」。
// 偽の時計は setTimeout・clearTimeout だけ（vi.useFakeTimers の toFake）。返事は gate の respond・fail・release で届ける。待つのは時間でなく合図で。
import { readFileSync } from 'node:fs'
import { afterEach, describe, it, expect, vi } from 'vitest'
import { settle, click, squash, mountAt } from './testing/harness'
import { MINE_KINDS, MSG, isMineChange, isThanksPut, isTipPut, isDetailGet, type MineKind } from './testing/fakeApi'
import {
  mineWorld, seedMineList, newestFirst, openMe, mePath, tabOfKind, meRows, meNotes, needRemoveBtn, rowText, noteText, needRestoreBtn, restoreBtn, meNote, needMore, needReload, retryBtns,
  isChangeOf, isHeadRead, isMoreRead, pressRemoveHeld, removeRow, pressRestoreHeld, mePanel, loginInPlace, logoutInPlace, openMine, needMineBtn, isMinePressed, urlOf, alertText,
  shownMineMessages, switchUserTo, type MineTab,
} from './testing/mineScenes'
import { tipsWorld, needThanksBtn, deleteBtn, urlOf as tipsUrlOf } from './testing/tipsScenes'
import { COOKSHARE, type CookShare } from './context'
import { MINE_MORE_FAIL, MINE_RESTORE_UNSURE, mineLoadFail, mineUnsure } from './mineText'
import { inLogoutWindow, judgeExpiry } from './tipsLoadGuard'
import type { Ctx } from './testing/harness'

const doc = readFileSync(`${__dirname}/../../docs/screen-design-stage3.md`, 'utf8')
const csOf = (ctx: Ctx): CookShare => (ctx.container as unknown as { __vue_app__: { _context: { provides: Record<symbol, CookShare> } } }).__vue_app__._context.provides[COOKSHARE as symbol]
const UNAUTH = { code: 'unauthorized', detail: MSG.unauthorized }
const LOGIN_AGAIN = 'もう一度ログインしてください'

vi.setConfig({ testTimeout: 60000 })
afterEach(() => {
  vi.useRealTimers()
})

/** 見ている人 me の kind の一覧を n 件入れて、そのタブで `/me` を開く（偽の時計は setTimeout・clearTimeout だけ） */
async function openWith(kind: MineKind, n = 3, o: { fakeTimers?: boolean } = {}) {
  if (o.fakeTimers) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const w = mineWorld()
  const rs = seedMineList(w, kind, n)
  const tab: MineTab = tabOfKind(kind)
  const ctx = await openMe(w, tab)
  return { w, rs, ctx, kind, tab, newest: newestFirst(rs) }
}
type Opened = Awaited<ReturnType<typeof openWith>>
const noteHas = (o: Opened, id: number) => meNote(o.ctx, o.tab, id) !== null
async function advance(ms: number) {
  await vi.advanceTimersByTimeAsync(ms)
  await settle(4)
}

// ====================================================================== 設計書との突き合わせ（ログアウトの窓の決定）
describe('設計書 2.2 節：ログアウトの窓の決定が、6 つの出口・通し番号・案 A の理由を書いている（文書とテストの食いちがいを落とす）', () => {
  it('「ログアウトを押してから通信が終わるまでの窓」の箇条に、6 つの出口と、明示のログアウトの通し番号が書いてある', () => {
    const at = doc.indexOf('**ログアウトを押してから通信が終わるまでの窓**')
    expect(at, '箇条がある').toBeGreaterThan(0)
    const rest = doc.slice(at, at + 1500)
    for (const w of ['読み込み', '外す', '戻す', '付ける', '外す（詳細）', '401', 'ログイン画面へ動かさない', '通し番号']) expect(rest, w).toContain(w)
    expect(rest).toContain('6 つの出口')
  })
})

// ====================================================================== 純粋な関数：札切れの行き先（悪い例の表）
describe('judgeExpiry：札切れ（SessionExpiredError）の行き先。明示のログアウトの通し番号が進んでいれば、人がだれでも「ignore」（本物の札切れだけ login）', () => {
  type Row = { name: string; ticket: { user: number | null; logoutSeq: number }; now: { user: number | null; logoutSeq: number }; want: 'login' | 'ignore' | 'unsure' }
  const t = { user: 7, logoutSeq: 2 }
  const ROWS: Row[] = [
    { name: '通し番号が同じ・いま人がいない（取り直しもだめ＝本物の札切れ）', ticket: t, now: { user: null, logoutSeq: 2 }, want: 'login' },
    { name: '通し番号が同じ・別の人がログインしている（取り直しの間に別の人）', ticket: t, now: { user: 8, logoutSeq: 2 }, want: 'ignore' },
    { name: '通し番号が同じ・同じ人がまだログイン中（別のタブが取り直した。送れたか分からない）', ticket: t, now: { user: 7, logoutSeq: 2 }, want: 'unsure' },
    { name: '通し番号が進んだ・いま人がいない（ログアウトを押したあとの窓）', ticket: t, now: { user: null, logoutSeq: 3 }, want: 'ignore' },
    { name: '通し番号が進んだ・別の人がログインしている', ticket: t, now: { user: 8, logoutSeq: 3 }, want: 'ignore' },
    { name: '通し番号が進んだ・同じ人がまた入った（ログアウトして、同じ人でログインし直した）', ticket: t, now: { user: 7, logoutSeq: 3 }, want: 'ignore' },
  ]
  it.each(ROWS)('$name → $want', ({ ticket, now, want }) => {
    expect(judgeExpiry(ticket, now)).toBe(want)
  })
  it('表は、通し番号（同じ・進んだ）× いまの人（なし・別の人・同じ人）の 6 マスをちょうど 1 回ずつ確かめ、3 つの行き先をすべて使う', () => {
    expect(ROWS).toHaveLength(6)
    const seen = new Set(ROWS.map((r) => `${r.now.logoutSeq === r.ticket.logoutSeq ? 'same' : 'moved'}/${r.now.user === null ? 'none' : r.now.user === r.ticket.user ? 'me' : 'other'}`))
    expect(seen.size).toBe(6)
    expect(new Set(ROWS.map((r) => r.want))).toEqual(new Set(['login', 'ignore', 'unsure']))
  })
})

// ====================================================================== inLogoutWindow：「ログアウトを押して、まだだれもログインし直していない」だけが窓
describe('inLogoutWindow：窓の中だけ真（ログアウトのあとにだれかがログインし直していれば、窓の外。「送られませんでした」を伝える今までの決まりを残す）', () => {
  const ROWS = [
    { name: '通し番号が同じ・人がいない（本物の札切れ）', seq: [2, 2], user: null, want: false },
    { name: '通し番号が同じ・人がいる', seq: [2, 2], user: { id: 7 }, want: false },
    { name: '通し番号が進んだ・人がいない（ログアウトの窓）', seq: [2, 3], user: null, want: true },
    { name: '通し番号が進んだ・人がいる（ログアウトのあとにログインし直した）', seq: [2, 3], user: { id: 7 }, want: false },
  ] as const
  it.each(ROWS)('$name → $want', ({ seq, user, want }) => {
    expect(inLogoutWindow(seq[0], { user, logoutSeq: seq[1] })).toBe(want)
  })
  it('表は、通し番号（同じ・進んだ）× 人（いない・いる）の 4 マスをちょうど 1 回ずつ確かめる', () => {
    expect(ROWS).toHaveLength(4)
    expect(new Set(ROWS.map((r) => `${r.seq[0] === r.seq[1]}/${r.user === null}`)).size).toBe(4)
  })
})

// ====================================================================== session：明示のログアウトの通し番号
describe('session.state.logoutSeq：logout() のたびに進み、ログイン・取り直しの失敗では進まない', () => {
  it('ログアウトのたびに 1 ずつ進む。同じ画面でのログイン（同じ人）・札切れ（取り直しもだめ）では進まない', async () => {
    const w = mineWorld()
    const ctx = await openMe(w, 'staples')
    const s = csOf(ctx).session
    const s0 = s.state.logoutSeq
    expect(typeof s0, '数として読める').toBe('number')
    await loginInPlace(ctx, w.me)
    expect(s.state.logoutSeq, '同じ人のログインでは進まない').toBe(s0)
    // 札切れ（取り直しもだめ）：expire() は通るが、明示のログアウトではない
    w.api.revokeAllSessions()
    await s.call('GET', '/api/auth/me', { auth: true }).catch(() => undefined)
    await settle(4)
    expect(s.state.user, '前提：札切れでログアウトの状態になった').toBeNull()
    expect(s.state.logoutSeq, '札切れでは進まない').toBe(s0)
    await s.login(w.me.email, w.me.password)
    expect(s.state.logoutSeq, 'ログインでは進まない').toBe(s0)
    await s.logout()
    expect(s.state.logoutSeq, 'ログアウトで 1 進む').toBe(s0 + 1)
    await s.logout()
    expect(s.state.logoutSeq, '続けてもう一度ログアウトすれば、また 1 進む（人がいなくても進む）').toBe(s0 + 2)
  })
})

// ====================================================================== T4：ログアウトの窓の全マスの表（必須 1）
// 軸：出口（読み直し・続き・外す・戻す・付ける・外す〔詳細〕）× 対象（作りたい・定番＝「作りたいの行」「自分の定番の行」・詳細の 2 つのボタン）
//     × 状況（ログアウトの通信が終わる前の窓・終わったあと・ログアウトしていない本物の札切れ）× 返事（401 札切れ・401 のあと取り直せる・成功・結果が分からない）。
//     6 出口 × 2 対象 × 3 状況 × 4 返事 = 144 マス。状況×返事の 12 マスの期待（SPEC）は設計書 2.2 節の決めと 1 つずつ突き合わせる。
// ありえない組み合わせ（理由つき）：除くマスは 0。ただし「窓・あと × 401 のあと取り直せる」は、返事が届いた時点で session の世代が進んでいて、
//   取り直しに行かず（refresh を 0 回に保つ）そのまま札切れの例外になるので、「窓・あと × 401 札切れ」と同じ結果になる（それでも別のマスとして走らせ、取り直さないことも確かめる）。
type Exit = 'head' | 'more' | 'remove' | 'restore' | 'put' | 'delete'
const EXITS: readonly Exit[] = ['head', 'more', 'remove', 'restore', 'put', 'delete']
type Situation = 'window' | 'after' | 'none'
const SITUATIONS: readonly Situation[] = ['window', 'after', 'none']
type Reply = 'expired' | 'refreshable' | 'ok' | 'unsure'
const REPLIES: readonly Reply[] = ['expired', 'refreshable', 'ok', 'unsure']
/** 返事が届いたあとの期待：silent＝ログイン画面へ動かさず・一言も出さず・送り直さない／login＝ログイン画面へ／success＝送り直して成功の画面／unsure＝「分かりません」の一言 */
type Expect = 'silent' | 'login' | 'success' | 'unsure'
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
const PAGE_EXITS: readonly Exit[] = ['head', 'more', 'remove', 'restore']

type Cell = { exit: Exit; kind: MineKind; situation: Situation; reply: Reply }
const CELLS: Cell[] = EXITS.flatMap((exit) => MINE_KINDS.flatMap((kind) => SITUATIONS.flatMap((situation) => REPLIES.map((reply) => ({ exit, kind, situation, reply })))))
const usedSpecKeys = new Set<string>()

describe('T4 ログアウトの窓の全マスの表：表の数がちょうどで、表にないマス・使われない行がない', () => {
  it('マスは 6 × 2 × 3 × 4 = 144。期待の表（SPEC）は、状況 × 返事の 12 行がちょうど 1 つずつ（余りも不足もない）', () => {
    expect(CELLS).toHaveLength(144)
    expect(Object.keys(SPEC).sort()).toEqual(SITUATIONS.flatMap((s) => REPLIES.map((r) => `${s}/${r}`)).sort())
    expect(new Set(Object.values(SPEC))).toEqual(new Set(['silent', 'login', 'success', 'unsure']))
    // 期待の数：ログイン画面へ行くのは「ログアウトしていない本物の札切れ」だけ
    expect(Object.entries(SPEC).filter(([, v]) => v === 'login').map(([k]) => k)).toEqual(['none/expired'])
    expect(Object.entries(SPEC).filter(([, v]) => v === 'silent')).toHaveLength(8)
  })
})

/** 出口ごとの用意：要求を 1 つ出して止めたまま返す。画面の見方（成功・分からない）も返す */
async function arm(exit: Exit, kind: MineKind) {
  if (PAGE_EXITS.includes(exit)) {
    const o = await openWith(kind, exit === 'more' ? 45 : 3)
    const target = o.newest[0]
    o.w.api.clearCalls()
    let gate
    if (exit === 'head') {
      gate = o.w.api.hold(isHeadRead(kind))
      click(needReload(o.ctx))
      await settle(4)
    } else if (exit === 'more') {
      gate = o.w.api.hold(isMoreRead(kind))
      click(needMore(o.ctx))
      await settle(4)
    } else if (exit === 'remove') {
      gate = await pressRemoveHeld(o.ctx, o.w.api, kind, target)
    } else {
      await removeRow(o.ctx, kind, target)
      o.w.api.clearCalls()
      gate = await pressRestoreHeld(o.ctx, o.w.api, kind, target)
    }
    expect(gate.pending, '前提：要求が止まっている').toBe(1)
    const req = gate.requests[0]
    const see = {
      ctx: o.ctx,
      api: o.w.api,
      gate,
      sent: () => o.w.api.calls.filter((r) => r.method === req.method && r.path === req.path).length,
      here: mePath(o.tab), // 本物の札切れのとき、ログイン画面の戻り先
      home: '/', // ログアウトが済んだあとに着く所（ログインが要る画面なので、ヘッダーが一覧へ移す）
      success: (): void => {
        if (exit === 'head') expect(meRows(o.ctx, o.tab), '先頭から読み直した一覧').toEqual(o.newest.slice(0, 20))
        else if (exit === 'more') expect(meRows(o.ctx, o.tab), '続きを足した一覧').toHaveLength(40)
        else if (exit === 'remove') expect(noteHas(o, target), '外した一言').toBe(true)
        else expect(meRows(o.ctx, o.tab)[0], '戻した行が先頭').toBe(target)
      },
      unsure: (): void => {
        if (exit === 'head') {
          expect(o.ctx.has(mineLoadFail(o.tab)), '読めなかった').toBe(true)
          expect(retryBtns(o.ctx)).toHaveLength(1)
        } else if (exit === 'more') {
          expect(o.ctx.has(MINE_MORE_FAIL), '続きの失敗').toBe(true)
          expect(meRows(o.ctx, o.tab), '出した行は残す').toHaveLength(20)
        } else if (exit === 'remove') {
          expect(rowText(o.ctx, o.tab, target)).toContain(squash(mineUnsure(kind, false)))
        } else {
          expect(noteText(o.ctx, o.tab, target)).toContain(squash(MINE_RESTORE_UNSURE))
        }
      },
      stray: (): string[] => [...[MINE_MORE_FAIL, MINE_RESTORE_UNSURE, mineUnsure(kind, false), mineLoadFail(o.tab)].filter((m) => o.ctx.has(m)), ...(o.ctx.has(LOGIN_AGAIN) ? [LOGIN_AGAIN] : [])],
    }
    return see
  }
  // 詳細の「📌 作りたい」「⭐ 定番にする」（付ける＝押していない状態から押す／外す＝押している状態から押す）
  const w = await openMine({ kind, init: exit === 'delete' ? 'on' : 'off' })
  w.api.clearCalls()
  const gate = w.api.hold(isMineChange(kind))
  click(needMineBtn(w.ctx, kind))
  await settle(4)
  expect(gate.pending, '前提：要求が止まっている').toBe(1)
  const req = gate.requests[0]
  const putting = exit === 'put'
  return {
    ctx: w.ctx,
    api: w.api,
    gate,
    sent: () => w.api.calls.filter((r) => r.method === req.method && r.path === req.path).length,
    here: urlOf(w.r1),
    home: urlOf(w.r1), // 詳細はログインなしでも開ける画面なので、ログアウトが済んでも動かない
    success: (): void => expect(isMinePressed(w.ctx, kind), '確定した状態').toBe(putting),
    unsure: (): void => {
      expect(isMinePressed(w.ctx, kind), '押す前に戻る').toBe(!putting)
      expect(alertText(w.ctx)).toContain(squash(mineUnsure(kind, putting)))
    },
    stray: (): string[] => [...shownMineMessages(w.ctx), ...(w.ctx.has(LOGIN_AGAIN) ? [LOGIN_AGAIN] : [])],
  }
}

describe('T4 ログアウトの窓：すでに出ていた要求の 401・成功・失敗が窓の中・終わったあとに届いても、ログイン画面へ動かさない（必須 1）。本物の札切れだけが、今までどおりログイン画面へ', () => {
  it.each(CELLS.map((c) => [`${c.exit}／${c.kind}／${c.situation}／${c.reply}`, c] as const))('%s', async (_name, c) => {
    const expectKey = `${c.situation}/${c.reply}` as const
    usedSpecKeys.add(expectKey)
    const want = SPEC[expectKey]
    const s = await arm(c.exit, c.kind)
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
    // （本物の札切れでも取り直せるときは、画面が取り直して 1 回だけ送り直す。止めた要求は 1 回分だけなので、やり直しはそのまま通る）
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

// ====================================================================== 同じ形の既存の画面：ログアウトの窓の札切れ（作ってみた・削除・投稿・編集）
// 札切れ（SessionExpiredError）で「人がいなければログイン画面へ」と決めている所は、tipsLoadGuard.ts の inLogoutWindow（と TipsSection は judgeExpiry）を通す。
// 状況：窓（ログアウトの通信が止まっている）・本物の札切れ（ログアウトしていない。今までどおりログイン画面へ）。ログアウトのあとにだれかがログインし直した場合は、
// 今までの一言の決まり（cooks-pending.test.ts の SC3・cooks-review4.test.ts の SC57・cooks-review6.test.ts の SC64・SC70）がそのまま確かめる。
describe('同じ形の既存の画面：ログアウトの窓に届いた札切れの 401 は、ログイン画面へ動かさない。本物の札切れだけが、今までどおりログイン画面へ', () => {
  const INPUT = { title: '肉じゃが', description: '説明', minutes: 30, servings: 2, ingredients: [['じゃがいも', '3 個']] as [string, string][], steps: ['切る'] }
  /**
   * real：ログアウトしていない本物の札切れで、どうなるか（login＝ログイン画面へ／flash＝画面は動かさず「もう一度ログインしてください」の一言）。
   * kept：入力の預かりが残っているか（窓・済んだあとでも、預かりを消さない。預かりのない画面は undefined）
   */
  type Screen = {
    name: string
    real?: 'login' | 'flash'
    start: () => Promise<{ ctx: Ctx; api: ReturnType<typeof mineWorld>['api']; gate: { respond: (s: number, b?: unknown) => void; pending: number }; path: string; kept?: () => boolean }>
  }
  const SCREENS: Screen[] = [
    {
      name: '作ってみた（😋 の記録）',
      start: async () => {
        const w = mineWorld()
        const ctx = await openMeAt(w, urlOf(w.r1))
        const gate = w.api.hold((r) => r.method === 'POST' && r.path === `/api/recipes/${w.r1.id}/cooks`)
        click(ctx.get('😋 おいしかった'))
        await settle(6)
        return { ctx, api: w.api, gate, path: urlOf(w.r1), kept: () => !!ctx.stash().writer().cook.get(w.me.id, w.r1.id)?.cook }
      },
    },
    {
      name: '作ってみた（コツ送り）',
      start: async () => {
        const w = mineWorld()
        const ctx = await openMeAt(w, urlOf(w.r1))
        click(ctx.get('😋 おいしかった'))
        await settle(8)
        await ctx.type('うまくいったコツ', '弱火でじっくり')
        const gate = w.api.hold(isTipPut)
        click(ctx.get('コツを送る'))
        await settle(6)
        return { ctx, api: w.api, gate, path: urlOf(w.r1), kept: () => Object.keys(ctx.stash().writer().cook.get(w.me.id, w.r1.id)?.tips ?? {}).length > 0 }
      },
    },
    {
      name: '詳細の読み込み（札つきの GET）',
      real: 'flash',
      start: async () => {
        const w = mineWorld()
        const ctx = await openMeAt(w, '/')
        const gate = w.api.hold(isDetailGet(w.r1.id))
        void ctx.router.push(urlOf(w.r1))
        await settle(6)
        return { ctx, api: w.api, gate, path: urlOf(w.r1) }
      },
    },
    {
      name: '詳細の削除',
      start: async () => {
        const w = mineWorld()
        const mine = w.api.seedRecipe({ author: w.me, title: '自分のレシピ' })
        const ctx = await openMeAt(w, `/recipes/${mine.id}`)
        const gate = w.api.hold((r) => r.method === 'DELETE' && r.path === `/api/recipes/${mine.id}`)
        await ctx.press('削除する')
        const frame = ctx.box('このレシピを削除しますか？')!
        click(Array.from(frame.querySelectorAll('button')).find((b) => squash(b.textContent ?? '') === '削除する') as HTMLElement)
        await settle(6)
        return { ctx, api: w.api, gate, path: `/recipes/${mine.id}` }
      },
    },
    {
      name: '投稿',
      start: async () => {
        const w = mineWorld()
        const ctx = await openMeAt(w, '/recipes/new')
        await ctx.fill(INPUT)
        const gate = w.api.hold((r) => r.method === 'POST' && r.path === '/api/recipes')
        await ctx.press('投稿する')
        await settle(6)
        return { ctx, api: w.api, gate, path: '/recipes/new', kept: () => ctx.stash().writer().draft.peek() !== null }
      },
    },
    {
      name: 'みんなのコツの「なるほど」',
      start: async () => {
        const w = tipsWorld()
        const tip = w.api.seedTip({ user: w.other, recipe: w.r1, body: 'コツ', thankedBy: [w.third] })
        const ctx = await mountAt(tipsUrlOf(w.r1), { api: w.api, user: w.me })
        const gate = w.api.hold(isThanksPut)
        click(needThanksBtn(ctx, tip.tipId))
        await settle(6)
        return { ctx, api: w.api, gate, path: tipsUrlOf(w.r1) }
      },
    },
    {
      name: 'みんなのコツの「消す」（自分のコツ）',
      start: async () => {
        const w = tipsWorld()
        const tip = w.api.seedTip({ user: w.me, recipe: w.r1, body: '自分のコツ' })
        const ctx = await mountAt(tipsUrlOf(w.r1), { api: w.api, user: w.me })
        const gate = w.api.hold((r) => r.method === 'DELETE' && /^\/api\/cooks\/\d+\/tip$/.test(r.path))
        click(deleteBtn(ctx, tip.tipId))
        await settle(6)
        return { ctx, api: w.api, gate, path: tipsUrlOf(w.r1) }
      },
    },
    {
      name: '編集',
      start: async () => {
        const w = mineWorld()
        const mine = w.api.seedRecipe({ author: w.me, title: '自分のレシピ' })
        const ctx = await openMeAt(w, `/recipes/${mine.id}/edit`)
        await ctx.fill({ title: '直したタイトル' })
        const gate = w.api.hold((r) => r.method === 'PUT' && r.path === `/api/recipes/${mine.id}`)
        await ctx.press('保存する')
        await settle(6)
        return { ctx, api: w.api, gate, path: `/recipes/${mine.id}/edit`, kept: () => ctx.stash().writer().draft.peek() !== null }
      },
    },
  ]
  /** 見ている人 me でログインして、url を開く */
  const openMeAt = (w: ReturnType<typeof mineWorld>, url: string) => mountAt(url, { api: w.api, user: w.me })

  // 全マスの表：画面 8 × 状況 3（窓＝ログアウトの通信が終わる前・済んだあと・ログアウトしていない本物の札切れ）= 24 マス。
  // 期待：窓・済んだあとは、ログイン画面へ動かさず・一言を出さず・取り直しに行かず・預かりを消さない。本物の札切れは、画面ごとに real のとおり。
  type Sit = 'window' | 'after' | 'none'
  const SITS: readonly Sit[] = ['window', 'after', 'none']
  const CELLS2 = SCREENS.flatMap((s) => SITS.map((sit) => ({ s, sit })))
  it('表のマスは 8 画面 × 3 状況 = 24 ちょうど。画面の名前に重なりがない。本物の札切れの期待（real）が login・flash の両方を使う', () => {
    expect(SCREENS).toHaveLength(8)
    expect(CELLS2).toHaveLength(24)
    expect(new Set(SCREENS.map((s) => s.name)).size).toBe(8)
    expect(new Set(SCREENS.map((s) => s.real ?? 'login'))).toEqual(new Set(['login', 'flash']))
  })

  it.each(CELLS2.map((c) => [`${c.s.name}／${c.sit}`, c] as const))('%s', async (_name, { s, sit }) => {
    const o = await s.start()
    expect(o.gate.pending, '前提：要求が止まっている').toBe(1)
    const logoutGate = o.api.hold('POST /api/auth/logout')
    if (sit !== 'none') {
      await o.ctx.openMenu()
      click(o.ctx.get('ログアウト'))
      await settle(6)
      if (sit === 'window') expect(logoutGate.pending, '前提：ログアウトの通信が止まっている（窓が開いている）').toBe(1)
      else {
        logoutGate.releaseAll()
        await settle(10)
        expect(o.api.callsTo('POST /api/auth/logout'), 'ログアウトは済んだ').toHaveLength(1)
      }
    } else {
      o.api.revokeAllSessions()
    }
    o.gate.respond(401, UNAUTH)
    await settle(10)
    if (sit === 'none') {
      if ((s.real ?? 'login') === 'login') {
        expect(o.ctx.pathname()).toBe('/login')
        expect(o.ctx.query().redirect).toBe(o.path)
        // ログイン画面へ移る画面（記録・コツ送り・投稿・編集）は、入力の預かりを残して移る（ログインし直したあとに戻せる）
        if (o.kept) expect(o.kept(), '本物の札切れでも、入力の預かりが残っている').toBe(true)
      } else {
        expect(o.ctx.pathname(), '動かさず').toBe(o.path)
        expect(o.ctx.has(LOGIN_AGAIN), '一言を出す').toBe(true)
      }
      return
    }
    expect(o.ctx.pathname(), '窓の中・済んだあとに届いても、ログイン画面へ動かない').not.toBe('/login')
    expect(o.ctx.has(LOGIN_AGAIN), '「もう一度ログインしてください」を出さない').toBe(false)
    if (sit === 'window') {
      logoutGate.releaseAll()
      await settle(10)
      expect(o.api.callsTo('POST /api/auth/logout'), 'ログアウトは済んだ').toHaveLength(1)
    }
    expect(o.ctx.pathname(), 'ログアウトのあとも、ログイン画面へは動かない').not.toBe('/login')
    expect(o.ctx.has(LOGIN_AGAIN)).toBe(false)
    expect(o.api.callsTo('POST /api/auth/refresh'), '取り直しにも行かない').toHaveLength(0)
    if (o.kept) expect(o.kept(), '入力の預かりが残っている').toBe(true)
  })
})

// ====================================================================== T3：札切れで、同じ人がまだログイン中（取り直しの間に別のタブが同じ人のログインを取り直した）
describe.each(MINE_KINDS)('T3 札切れで同じ人がまだログイン中は「結果が分からない」扱い（%s）', (kind) => {
  /** 送っている間に、同じ画面で同じ人がログインし直した状態（世代が進む）にして、止めていた要求に 401 を返す */
  async function sameUserExpired(ctx: Ctx, w: { me: { email: string; password: string } }, gate: { respond: (s: number, b?: unknown) => void }) {
    await loginInPlace(ctx, w.me as never)
    gate.respond(401, UNAUTH)
    await settle(10)
  }

  it('外す：ログイン画面へ動かず、送り直さず、行は残り、行の中に「外せたか分かりません」', async () => {
    const o = await openWith(kind, 3)
    const target = o.newest[0]
    const gate = await pressRemoveHeld(o.ctx, o.w.api, kind, target)
    await sameUserExpired(o.ctx, o.w, gate)
    expect(o.ctx.pathname()).toBe('/me')
    expect(meRows(o.ctx, o.tab)).toEqual(o.newest)
    expect(rowText(o.ctx, o.tab, target)).toContain(squash(mineUnsure(kind, false)))
    expect(o.w.api.mineCalls(kind), '送り直さない').toHaveLength(1)
  })

  it('戻す：ログイン画面へ動かず、送り直さず、一言の中に「戻せたか分かりません」。「戻す」は押せる', async () => {
    const o = await openWith(kind, 3)
    const target = o.newest[0]
    await removeRow(o.ctx, kind, target)
    o.w.api.clearCalls()
    const gate = await pressRestoreHeld(o.ctx, o.w.api, kind, target)
    await sameUserExpired(o.ctx, o.w, gate)
    expect(o.ctx.pathname()).toBe('/me')
    expect(noteText(o.ctx, o.tab, target)).toContain(squash(MINE_RESTORE_UNSURE))
    expect(restoreBtn(o.ctx, o.tab, target)).not.toBeNull()
    expect(o.w.api.mineCalls(kind), '送り直さない').toHaveLength(1)
  })

  it.each([
    ['付ける', 'off', true],
    ['外す（詳細）', 'on', false],
  ] as const)('%s：ログイン画面へ動かず、送り直さず、押す前に戻り、帯に「分かりません」', async (_name, init, putting) => {
    const w = await openMine({ kind, init })
    w.api.clearCalls()
    const gate = w.api.hold(isMineChange(kind))
    click(needMineBtn(w.ctx, kind))
    await settle(4)
    await sameUserExpired(w.ctx, w, gate)
    expect(w.ctx.pathname()).toBe(urlOf(w.r1))
    expect(isMinePressed(w.ctx, kind), '押す前に戻る').toBe(!putting)
    expect(alertText(w.ctx)).toContain(squash(mineUnsure(kind, putting)))
    expect(w.api.mineCalls(kind), '送り直さない').toHaveLength(1)
  })

  it('対：本物の札切れ（人がいなくなる）は、今までどおりログイン画面へ。別の人がログインしたときは、何も混ぜない（既存の動き）', async () => {
    const o = await openWith(kind, 3)
    const target = o.newest[0]
    const gate = await pressRemoveHeld(o.ctx, o.w.api, kind, target)
    o.w.api.revokeAllSessions()
    gate.respond(401, UNAUTH)
    await settle(10)
    expect(o.ctx.pathname()).toBe('/login')
    expect(o.w.api.mineCalls(kind)).toHaveLength(1)
  })
})

// ====================================================================== T1：8 秒で一言が消えるとき、印が「戻す」にあればパネルへ移す
describe.each(MINE_KINDS)('T1 8 秒で一言が消えるときの印の行き先（%s）', (kind) => {
  it('「戻す」に印があるとき：7.9 秒は一言も印も残る。8 秒ちょうどで一言が消え、印はパネルへ移る（body に落ちない）', async () => {
    const o = await openWith(kind, 3, { fakeTimers: true })
    const target = o.newest[0]
    await removeRow(o.ctx, kind, target)
    const btn = needRestoreBtn(o.ctx, o.tab, target)
    btn.focus()
    expect(document.activeElement, '前提：印は「戻す」にある').toBe(btn)
    await advance(7_900)
    expect(noteHas(o, target), '7.9 秒：一言は残る').toBe(true)
    expect(document.activeElement, '7.9 秒：印は動かない').toBe(btn)
    await advance(100)
    expect(noteHas(o, target), '8 秒：一言が消える').toBe(false)
    expect(document.activeElement, '印がページの先頭（body）に落ちていない').not.toBe(document.body)
    expect(document.activeElement, '印はこのタブのパネル').toBe(mePanel(o.ctx))
  })

  it('対：印が別の行の「外す」にあるときは、一言が消えても印をパネルへ移さない（印を奪わない）', async () => {
    const o = await openWith(kind, 3, { fakeTimers: true })
    const target = o.newest[0]
    await removeRow(o.ctx, kind, target)
    const other = needRemoveBtn(o.ctx, o.tab, o.newest[1])
    other.focus()
    await advance(8_000)
    expect(noteHas(o, target), '8 秒：一言は消える').toBe(false)
    expect(document.activeElement, '印は別の行の「外す」のまま').toBe(other)
  })

  it('対：印が別の一言（別のレシピ）の「戻す」にあるときも、先に消える一言の時計で、印を奪わない', async () => {
    const o = await openWith(kind, 4, { fakeTimers: true })
    const [a, b] = [o.newest[0], o.newest[1]]
    await removeRow(o.ctx, kind, a) // t = 0
    await advance(3_000)
    await removeRow(o.ctx, kind, b) // t = 3 秒
    const btnB = needRestoreBtn(o.ctx, o.tab, b)
    btnB.focus()
    await advance(5_000) // t = 8 秒：a の一言が消える
    expect(noteHas(o, a)).toBe(false)
    expect(document.activeElement, 'b の「戻す」の印は動かない').toBe(btnB)
  })
})

// ====================================================================== T2：戻すを送っている間は時計を止める・出口ごとに数え直す
describe.each(MINE_KINDS)('T2 戻すを送っている間の時計（%s）', (kind) => {
  it('同じ人の札切れ（結果が分からない扱い）：送っている間の 20 秒は数えず、結果が届いてから 8 秒（7.9 秒は残り、8 秒で 1 回だけ消える）。時計は 1 本だけ', async () => {
    const o = await openWith(kind, 3, { fakeTimers: true })
    const idle = vi.getTimerCount()
    const target = o.newest[0]
    await removeRow(o.ctx, kind, target)
    expect(vi.getTimerCount(), '前提：一言の時計が 1 本').toBe(idle + 1)
    const gate = await pressRestoreHeld(o.ctx, o.w.api, kind, target)
    await advance(20_000)
    expect(noteHas(o, target), '送っている間は消えない').toBe(true)
    await loginInPlace(o.ctx, o.w.me)
    gate.respond(401, UNAUTH)
    await settle(10)
    expect(noteText(o.ctx, o.tab, target)).toContain(squash(MINE_RESTORE_UNSURE))
    expect(vi.getTimerCount(), '数え直した時計は 1 本だけ（2 本目が走らない）').toBe(idle + 1)
    await advance(7_900)
    expect(noteHas(o, target), '7.9 秒：残る').toBe(true)
    await advance(100)
    expect(noteHas(o, target), '8 秒：消える').toBe(false)
    expect(vi.getTimerCount(), '消えたあとは時計が残らない').toBe(idle)
    await advance(20_000)
    expect(noteHas(o, target), 'そのあと進めても何も起きない').toBe(false)
  })

  it('離れた：送っている間に別の画面へ移ると、部品を外すときに時計を全部止める。返事が届いても、そのあと進めても何も起きない', async () => {
    const o = await openWith(kind, 3, { fakeTimers: true })
    const idle = vi.getTimerCount()
    const target = o.newest[0]
    await removeRow(o.ctx, kind, target)
    const gate = await pressRestoreHeld(o.ctx, o.w.api, kind, target)
    await o.ctx.router.push(urlOf(o.w.r2))
    await settle(6)
    expect(vi.getTimerCount() - idle, '離れたあと、一言の時計は残らない（送っている要求の時間切れ 1 本だけ）').toBeLessThanOrEqual(1)
    gate.fail()
    await settle(8)
    await advance(20_000)
    expect(vi.getTimerCount(), '返事が届いて 20 秒たったあと、時計は残らない').toBe(idle)
    expect(o.ctx.pathname()).toBe(urlOf(o.w.r2))
  })

  it('離れた（一言が出ているだけ）：8 秒の時計が動いている一言があるまま別の画面へ移ると、部品を外すときに時計を全部止める。そのあと進めても何も起きない', async () => {
    const o = await openWith(kind, 3, { fakeTimers: true })
    const idle = vi.getTimerCount()
    await removeRow(o.ctx, kind, o.newest[0])
    await removeRow(o.ctx, kind, o.newest[1])
    expect(vi.getTimerCount(), '前提：一言 2 つぶんの時計が動いている').toBe(idle + 2)
    await o.ctx.router.push(urlOf(o.w.r2))
    await settle(6)
    expect(vi.getTimerCount(), '離れたあと、時計は残らない').toBe(idle)
    await advance(20_000)
    expect(o.ctx.pathname()).toBe(urlOf(o.w.r2))
  })

  it('人が変わった（同じ画面のままログアウト）：動いている一言の時計は、人が変わった時点で全部止まる。一言も消える', async () => {
    const o = await openWith(kind, 3, { fakeTimers: true })
    const idle = vi.getTimerCount()
    await removeRow(o.ctx, kind, o.newest[0])
    expect(vi.getTimerCount(), '前提：一言の時計が動いている').toBe(idle + 1)
    await logoutInPlace(o.ctx)
    expect(vi.getTimerCount(), '人が変わったあと、時計は残らない').toBe(idle)
    expect(meNotes(o.ctx, o.tab), '前の人の一言は出ない').toEqual([])
  })

  it('人が変わった：送っている間に別の人になると、前の人の一言と時計は消える。返事（成功）が届いても、そのあと進めても何も起きない', async () => {
    const o = await openWith(kind, 3, { fakeTimers: true })
    const idle = vi.getTimerCount()
    const target = o.newest[0]
    await removeRow(o.ctx, kind, target)
    const gate = await pressRestoreHeld(o.ctx, o.w.api, kind, target)
    await switchUserTo(o.ctx, o.w.other, mePath(o.tab))
    await settle(6)
    gate.respond(204)
    await settle(8)
    await advance(20_000)
    expect(meNotes(o.ctx, o.tab), '前の人の一言は出ない').toEqual([])
    expect(vi.getTimerCount(), '時計は残らない').toBe(idle)
  })
})

// ====================================================================== T5：古い「外せたか分かりません」が、読み直しで戻った同じ番号の行に出ない
describe.each(MINE_KINDS)('T5 古い行の中の一言を、読み直しのあとに持ちこさない（%s）', (kind) => {
  it('外すが「分からない」→（サーバーでは外れていて）読み直しで一覧から消える→同じ番号がまた付いて読み直しで戻る→古い「外せたか分かりません」は出ない', async () => {
    const o = await openWith(kind, 3)
    const target = o.newest[0]
    const rec = o.rs.find((r) => r.id === target)!
    const down = o.w.api.networkDown(isChangeOf(kind, 'DELETE', target))
    await removeRow(o.ctx, kind, target)
    down.remove()
    expect(rowText(o.ctx, o.tab, target), '前提：行の中に「分かりません」が出ている').toContain(squash(mineUnsure(kind, false)))
    // サーバーでは（返事だけ消えて）外れていた：読み直すと一覧から消える
    o.w.api.removeMineBehindTheScenes(kind, o.w.me, rec)
    click(needReload(o.ctx))
    await settle(8)
    expect(meRows(o.ctx, o.tab)).not.toContain(target)
    // 同じ番号がまた付いて、読み直しで戻る
    o.w.api.seedMine(kind, o.w.me, rec)
    click(needReload(o.ctx))
    await settle(8)
    expect(meRows(o.ctx, o.tab)).toContain(target)
    expect(rowText(o.ctx, o.tab, target), '古い一言は出ない').not.toContain(squash(mineUnsure(kind, false)))
    expect(o.ctx.has(mineUnsure(kind, false)), '画面のどこにも出ない').toBe(false)
  })

  it('対：読み直しても行が残っているあいだは、行の中の一言は残る（読み直しで消えない）', async () => {
    const o = await openWith(kind, 3)
    const target = o.newest[0]
    const down = o.w.api.networkDown(isChangeOf(kind, 'DELETE', target))
    await removeRow(o.ctx, kind, target)
    down.remove()
    click(needReload(o.ctx))
    await settle(8)
    expect(rowText(o.ctx, o.tab, target), 'サーバーにまだ行がある：一言は残る').toContain(squash(mineUnsure(kind, false)))
  })

  it('続きで戻る場合：2 ページ目の行に出した一言は、先頭へ読み直して行が消えたあと、続きで戻っても出ない', async () => {
    const o = await openWith(kind, 45)
    click(needMore(o.ctx))
    await settle(8)
    const target = o.newest[30]
    expect(meRows(o.ctx, o.tab)).toContain(target)
    const down = o.w.api.networkDown(isChangeOf(kind, 'DELETE', target))
    await removeRow(o.ctx, kind, target)
    down.remove()
    expect(rowText(o.ctx, o.tab, target)).toContain(squash(mineUnsure(kind, false)))
    click(needReload(o.ctx)) // 先頭から 20 件に閉じる：行が一覧から消える
    await settle(8)
    expect(meRows(o.ctx, o.tab)).not.toContain(target)
    click(needMore(o.ctx))
    await settle(8)
    expect(meRows(o.ctx, o.tab)).toContain(target)
    expect(rowText(o.ctx, o.tab, target), '古い一言は出ない').not.toContain(squash(mineUnsure(kind, false)))
  })
})

// ====================================================================== 推奨 2：✓ がボタンの名前に入らない（content の代替文字を空にする）
describe('推奨 2 ✓ の ::before は、代替文字を空にした書き方（ボタンの名前に入れない）', () => {
  const css = readFileSync(`${__dirname}/style.css`, 'utf8')
  // 2026-12-04：.mine-btn（作りたい・定番・♡）の ✓ は CSS をやめ、ボタンの見える文字で出す（印が 2 つ重なったため。pressed-look.test.ts）
  it('.mine-btn には ::before の ✓ を付けない（見える文字の印と重ねない）', () => {
    expect(css.indexOf(".mine-btn[aria-pressed='true']::before")).toBe(-1)
  })
  it.each(['.tip-thanks'])('%s[aria-pressed] の ::before は content: \'✓ \' / \'\'（代替文字つき）。代替文字のない書き方は残っていない', (sel) => {
    // 規則の本体（::before の { から } まで）を、文字の位置で取り出す（正規表現の特殊文字を避ける）
    const head = `${sel}[aria-pressed='true']::before`
    const at = css.indexOf(head)
    expect(at, `${sel} の ::before の規則がある`).toBeGreaterThanOrEqual(0)
    const body = css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at))
    expect(body).toMatch(/content:\s*'✓ '\s*\/\s*''\s*;/)
    expect(css.match(/content:\s*'✓ '\s*;/g), '代替文字のない ✓ は残っていない').toBeNull()
  })
})
