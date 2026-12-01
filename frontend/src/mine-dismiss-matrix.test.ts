// 第 3 段階 3-3 の ②-2（画面）：マイ記録（`/me`）の「リベンジ待ち」の「もう気にしない・戻す」の全マスの表（設計書 2.3 節「全マスの表」の B。SC108・SC109）。
// 決まりの本体は docs/screen-design-stage3.md の 2.3 節「もう気にしない・戻す」と、2.2 節の「外す・戻すの全マスの表」（出来事・状況・順番の軸と、「外す」「戻す」「外すの失敗」「人が変わった・離れた」）。
// CLAUDE.md の 4 節の 8（状態を持つ作りは、最初に全マスの表を作り、設計書と 1 マスずつ突き合わせ、表にないマスが落ちるテストにする）。雛形：mine-remove-matrix.test.ts（②-1。同じ作り）。
// 作り（マスの数・ありえないマスの数は、describe の toBe がちょうどで縛る）：
//  1. 軸の直積を自動で作り、設計書の表（2.3 節の B の「軸 | 値」と、2.2 節の表の「順番」）の軸と、1 つずつ突き合わせる。
//  2. 各マスを、行の表のちょうど 1 行に当てる。「ありえない」の行は理由つき。ありえないマスは実行しない。
//  3. ありえなくないマスを、1 つずつ画面で実行して確かめる（assertDismissCell）。待つのは合図（gate）で。
// 設計書の B の「結果」は 429（戻すだけ）を持つが、api-design-stage3.md の 5 節は dismiss を上限（collection_limit）で断らないと書く＝戻す（DELETE）の 429 は画面の設計書だけにある（報告の「設計書との食いちがい」）。
// 実装の画面がまだ無い間は、実行するマスが全部落ちる（落ちるテストを先に）。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { settle, click, isDisabled, squash } from './testing/harness'
import { MSG, DISMISS_429_DETAIL, type Gate } from './testing/fakeApi'
import { sectionOf, matrixAxesAfter } from './testing/tipsDoc'
import { crossProduct, classify, type Cell, type Row } from './testing/matrixRows'
import { describeNeverProofs, fakeLogin, send } from './testing/neverProofs'
import {
  mineWorld, seedTabList, openMe, mePath, tabBtn, meRows, meNotes, needRemoveBtn, rowText, noteText, needRestoreBtn, restoreBtn, meNote, needReload, isTabHeadRead, tabReads, tabHead,
  pressDismissHeld, pressUndoHeld, dismissRow, switchUserTo, everyMeTrace, strayMeMessages, strayRevengeMessages, meTraceCount, selectedTabs, urlOf, alertText, shownRevengeLeft, revengeLeftFor,
  shownTitle, type MineTab,
} from './testing/mineScenes'
import { removeRow, seedMineList, kindOfTab, panelHas, moreBtn, isTabMoreRead } from './testing/mineScenes'
import { MINE_LOADING, mineEmpty, MINE_RECORD_GONE, MINE_RECIPE_GONE, MINE_RESTORE_UNSURE, MINE_DISMISS_UNSURE, MINE_REVENGE_DISABLED_WHY, mineDismissed } from './mineText'

const doc = readFileSync(`${__dirname}/../../docs/screen-design-stage3.md`, 'utf8')
const sec22 = sectionOf(doc, '## 2.2 ')
const sec23 = sectionOf(doc, '## 2.3 ')
const TAB: MineTab = 'revenge'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

// ---------------------------------------------------------------- 軸
const AXES = {
  出来事: ['dismiss', 'restore'],
  結果: ['204', 'unsure', '404', '401r', '401n', '429'],
  状況: ['here', 'left', 'changed', 'tabswitch', 'reread'],
  順番: ['none', 'before', 'after'],
  対象: ['ordinary', 'deleted', 'sibling', 'first', 'gone', 'last'],
} as const
const DOC_B_HEAD: Record<'出来事' | '結果' | '状況' | '対象', readonly string[]> = {
  出来事: ['もう気にしない', '戻す'],
  結果: ['204', '結果が分からない', '404', '401（取り直せる）', '401（取り直せない）', '429（戻すだけ'],
  状況: ['この画面にいる同じ人', '離れた', '人が変わった', 'タブを替えた', '読み直した'],
  対象: ['普通の行', '削除済みのレシピの行', '同じレシピの別の記録の一言が出ている', '別のタブで先に外されていた', '外した記録が戻す前に消された', '全件外して空（続きあり）'],
}
const DOC_ORDER_AXIS = '順番（状況が「読み直した」のとき）'

// ---------------------------------------------------------------- 行の表（どのマスも、ちょうど 1 行に当たる）
const PLAIN = ['here', 'left', 'changed', 'tabswitch']
const LIVE = ['ordinary', 'deleted', 'sibling']
/**
 * 順番の軸の組み合わせを、行ごとに足す：もとの「ある」行を、「読み直さない状況×none」と「読み直した×前・あと」の 2 つのある行と、
 * 「読み直さないのに前・あと」「読み直したのに none」の 2 つのありえない行に分ける（mine-remove-matrix.test.ts の withOrder と同じ作り）。もとからありえない行は、そのまま
 */
function withOrder(rows: Row[]): Row[] {
  return rows.flatMap((r): Row[] =>
    r.impossible
      ? [r]
      : [
          { name: `${r.name}×読み直さない`, m: { ...r.m, 状況: PLAIN, 順番: ['none'] } },
          { name: `${r.name}×読み直した`, m: { ...r.m, 状況: ['reread'], 順番: ['before', 'after'] } },
          { name: `ありえない：${r.name}×読み直さないのに順番`, m: { ...r.m, 状況: PLAIN, 順番: ['before', 'after'] }, impossible: '定義上ない：読み直していない状況には、読み直しの返事がないので、前・あとの順番がない（時点：状況は、送ってから返事が届くまでの間に起きたこと。その間に読み直していなければ、比べる返事がない）' },
          { name: `ありえない：${r.name}×読み直したのに順番なし`, m: { ...r.m, 状況: ['reread'], 順番: ['none'] }, impossible: '定義上ない：読み直した状況には、読み直しの返事が必ずあり、もう気にしない・戻すの返事の前か・あとかのどちらか（時点：順番は、送っている間に出した読み直しの返事が届いた時点と、この返事が届いた時点の前後。読み直しの失敗も返事として数える）' },
        ],
  )
}
const LAST = ['last']
/** 記録が生きている対象（戻すが 404 を返さない）：普通・削除済みのレシピ・別の記録の一言・全件外して空 */
const ALIVE = [...LIVE, ...LAST]
// 2026-11-27：「全件外して空（続きあり）」の対象は、もう気にしないの 3 マス（この画面×204・404・401 取り直せる）だけを流し、ほかの結果・状況・戻すは
// 「ふつうの行と同じ判定を通る」で除いていた。「別のタブで先に外されていた × 204 以外」「消された × 分からない・401（取り直せない）」も「普通の行と同じ動き」で除いていた。
// どれも起きるので、ほかの対象と同じ withOrder の行に入れて確かめる（全件外して空は assertLastCell が流し、続きの自動読みとの重なりも見る）
const ROWS: Row[] = withOrder([
  // ありえない（理由つき。ありえないマスは実行しない）
  {
    name: 'ありえない：もう気にしないの 429',
    m: { 出来事: ['dismiss'], 結果: ['429'] },
    impossible: '返らない：もう気にしない（PUT）は上限で断らない（api-design-stage3.md の 5 節：dismiss は L1・上限で断らない。backend/mine.go の handleDismissRoute に 429 の道がない）（時点：どの状況・順番・対象でも、この道は上限を見ないので 429 を返さない）',
    never: { road: 'PUT /api/cooks/{id}/dismiss', status: [429] },
  },
  {
    name: 'ありえない：もう気にしない×外した記録が戻す前に消された',
    m: { 出来事: ['dismiss'], 対象: ['gone'], 結果: ['204', 'unsure', '404', '401r', '401n'] },
    impossible: '定義上ない：対象「外した記録が戻す前に消された」は戻すの対象（戻す：404）。もう気にしないには「戻す前」がない（記録が消えていれば、普通の行への 404）（時点：対象は、サーバーがこの要求を読んだ時点の記録の状態）',
  },
  {
    name: 'ありえない：戻す×別のタブで先に外されていた',
    m: { 出来事: ['restore'], 対象: ['first'] },
    impossible: '定義上ない：対象「別のタブで先に外されていた（204 で同じ状態）」はもう気にしないの対象。戻すにはない（時点：対象は、サーバーがこの要求を読んだ時点の記録の状態）',
  },
  {
    name: 'ありえない：戻す×生きている記録×404',
    m: { 出来事: ['restore'], 対象: ALIVE, 結果: ['404'] },
    impossible: '返らない：記録が生きていれば、戻す（DELETE）は 404 を返さない。消えていれば、対象は「外した記録が戻す前に消された」になる（時点：対象は、サーバーがこの要求を読んだ時点の記録の状態）',
    never: { road: 'DELETE /api/cooks/{id}/dismiss', status: [404], when: '記録が生きている', realTest: 'TestNever_UndismissStatuses' },
  },
  {
    name: 'ありえない：戻す×外した記録が戻す前に消された×204・429',
    m: { 出来事: ['restore'], 対象: ['gone'], 結果: ['204', '429'] },
    impossible: '返らない：消えた記録への戻すは、204・429 にならない（記録の確認が先で 404）（時点：対象は、サーバーがこの要求を読んだ時点の記録の状態）',
    never: { road: 'DELETE /api/cooks/{id}/dismiss', status: [204, 429], when: '記録が消えた', realTest: 'TestNever_UndismissStatuses' },
  },
  // ある
  { name: 'もう気にしない×生きている記録×204・分からない・404・401', m: { 出来事: ['dismiss'], 対象: ALIVE, 結果: ['204', 'unsure', '404', '401r', '401n'] } },
  { name: 'もう気にしない×別のタブで先に外されていた', m: { 出来事: ['dismiss'], 対象: ['first'], 結果: ['204', 'unsure', '404', '401r', '401n'] } },
  { name: '戻す×生きている記録×204・分からない・401・429', m: { 出来事: ['restore'], 対象: ALIVE, 結果: ['204', 'unsure', '401r', '401n', '429'] } },
  { name: '戻す×消された×404・分からない・401', m: { 出来事: ['restore'], 対象: ['gone'], 結果: ['404', 'unsure', '401r', '401n'] } },
])
const label = (c: Cell) => `${c.出来事}×${c.結果}×${c.状況}×${c.順番}×${c.対象}`
const cells = crossProduct(AXES as unknown as Record<string, readonly string[]>)
const result = classify(cells, ROWS, { timed: ['状況', '順番', '対象'], untimed: ['出来事', '結果'] }) // 状況＝送ってから返事までに起きたこと・順番＝読み直しの返事との前後・対象＝サーバーが読んだ時点の記録の状態
const impossible = new Set(ROWS.filter((r) => r.impossible).flatMap((r) => result.byRow.get(r.name)!.map(label)))
const realCells = cells.filter((c) => !impossible.has(label(c)))
type Run = { name: string; c: Cell; order: 'before' | 'after' | null }
const runs: Run[] = realCells.map((c): Run => ({ name: label(c), c, order: c.順番 === 'none' ? null : (c.順番 as 'before' | 'after') }))

// 「返らない」の主張の確かめ：もう気にしない（PUT）の 429 は本物の Go のテスト、戻す（DELETE）は偽のサーバー（本物と同じ判定の順：札 → 自分の fail の記録 404 → 204）
async function undismissStatuses(gone: boolean): Promise<number[]> {
  const w = mineWorld()
  const cook = w.api.seedCook({ user: w.me, recipe: w.r1, result: 'fail' })
  const token = await fakeLogin(w.api, w.me)
  const path = `/api/cooks/${cook.id}/dismiss`
  const got: number[] = []
  if (!gone) got.push(await send(w.api, 'DELETE', path, { token })) // 外していない記録を戻す
  expect(await send(w.api, 'PUT', path, { token }), '前提：外した').toBe(204)
  if (gone) w.api.removeCookBehindTheScenes(cook.id)
  got.push(await send(w.api, 'DELETE', path, { token }))
  if (gone) expect(got, '前提：消えた記録は 404').toEqual([404])
  return got
}
describeNeverProofs('もう気にしない・戻すの全マスの表', ROWS, {
  'ありえない：もう気にしないの 429': { goTest: 'TestNever_DismissNo429' },
  'ありえない：戻す×生きている記録×404': () => undismissStatuses(false),
  'ありえない：戻す×外した記録が戻す前に消された×204・429': () => undismissStatuses(true),
})

describe('全マスの表：軸と行（検査の部品と表そのものの確かめ）', () => {
  it('設計書の軸の表（2.3 節の B の 4 つの軸と、2.2 節の「外す・戻すの全マスの表」の順番）と、ここの軸の値が、1 つずつ同じ。タブの軸は「タブ `リベンジ待ち` を足し」', () => {
    const b = matrixAxesAfter(sec23, 'B. もう気にしない・戻す')
    expect(Object.keys(b), '2.3 節の B の軸の名前と並び').toEqual(['出来事', '結果', '状況', '対象'])
    for (const axis of ['出来事', '結果', '状況', '対象'] as const) {
      const key = axis
      expect(b[axis], `軸「${axis}」の値の数`).toHaveLength(AXES[key].length)
      b[axis].forEach((v, i) => expect(v.startsWith(DOC_B_HEAD[axis][i]), `設計書の「${axis}」の ${i + 1} つ目「${v}」は「${DOC_B_HEAD[axis][i]}」で始まる`).toBe(true))
    }
    expect(b.結果[5], '設計書が「429（戻すだけ）」と書いている').toContain('戻すだけ')
    expect(b.対象[3]).toContain('204 で同じ状態')
    expect(b.対象[4]).toContain('戻す：404')
    expect(sec23, '2.3 節の B が、タブ `リベンジ待ち` を足すと書いている').toContain('タブ `リベンジ待ち` を足し')
    expect(sec23).toContain('mine-dismiss-matrix.test.ts')
    // 順番：2.2 節の「外す・戻すの全マスの表」の軸（2.3 節の B は「ほかの軸〔出来事・状況・順番〕は同じ」と言う）
    const a = matrixAxesAfter(sec22, '外す・戻すの全マスの表')
    const orderText = (a[DOC_ORDER_AXIS] ?? []).join('・')
    expect(a[DOC_ORDER_AXIS], `2.2 節に軸「${DOC_ORDER_AXIS}」がある`).toBeDefined()
    expect(orderText).toContain('読み直しの返事が')
    expect(orderText).toContain('の返事の前に届く')
    expect(orderText).toContain('あとに届く')
    expect(sec23).toContain('ほかの軸〔出来事・状況・順番〕は同じ')
  })

  it('軸の直積は 出来事 × 結果 × 状況 × 順番 × 対象 のマス。どのマスも、ちょうど 1 行に当たる。どのマスにも当たらない行はない', () => {
    expect(cells).toHaveLength(2 * 6 * 5 * 3 * 6)
    expect(cells).toHaveLength(1080)
    expect(result.unmatched.map(label), '表にないマス').toEqual([])
    expect(result.multi.map((m) => `${label(m.cell)}：${m.rows.join('・')}`), '2 行に当たるマス').toEqual([])
    expect(result.unusedRows, '使われない行').toEqual([])
  })

  it('ありえないマスと実際に確かめるマスの数（ちょうど）。ありえない行には、どれも理由がある（空でない）', () => {
    // 確かめるマス：（もう気にしない 生きている記録 4×5＋別のタブ 5＝25・戻す 生きている記録 4×5＋消された 4＝24 の 49 通り）×（読み直さない状況 4×none ＋ 読み直した 1×前・あと 2）6 ＝ 294。実行は 1 マス 1 回
    expect(realCells).toHaveLength(294)
    expect(impossible.size).toBe(786)
    expect(runs).toHaveLength(294)
    for (const r of ROWS.filter((x) => x.name.startsWith('ありえない'))) expect(r.impossible?.trim().length ?? 0, `${r.name} の理由`).toBeGreaterThan(20)
    expect(ROWS.filter((r) => !r.name.startsWith('ありえない') && r.impossible)).toEqual([])
    expect(ROWS.filter((r) => r.impossible)).toHaveLength(ROWS.filter((r) => r.name.startsWith('ありえない')).length)
  })

  it('確かめるマスは、全部の値に当たる（どの値も空振りでない）。対象ごとの数もちょうど。順番は、読み直した状況のときだけ前・あと', () => {
    for (const axis of ['出来事', '結果', '状況', '順番', '対象'] as const)
      for (const v of AXES[axis]) expect(realCells.filter((c) => c[axis] === v).length, `${axis}=${v}`).toBeGreaterThan(0)
    expect(realCells.filter((c) => c.出来事 === 'dismiss')).toHaveLength(150)
    expect(realCells.filter((c) => c.出来事 === 'restore')).toHaveLength(144)
    for (const t of ALIVE) expect(realCells.filter((c) => c.対象 === t), t).toHaveLength(60)
    expect(realCells.filter((c) => c.対象 === 'first')).toHaveLength(30)
    expect(realCells.filter((c) => c.対象 === 'gone')).toHaveLength(24)
    expect(realCells.filter((c) => c.順番 !== 'none').every((c) => c.状況 === 'reread')).toBe(true)
    expect(realCells.filter((c) => c.状況 === 'reread' && c.順番 === 'none')).toEqual([])
  })
})

// ---------------------------------------------------------------- 1 マスの実行
const unauthorized = { code: 'unauthorized', detail: MSG.unauthorized }

/**
 * 全件外して空（続きあり）：先頭の 20 件のうち 19 件を外し、最後の 1 行に、もう気にしない・戻すを流す（設計書 2.2 節「読み進め」の末尾の続きの自動読み）。
 * もう気にしない：最後の 1 行を外す（成功すれば行が 0 件・続きが残り、空の文も「もっと見る」も出さず、続きを自動で読む）。
 * 戻す：最後の 1 行を外して空にし、続きの自動読みを止めておいて、外した直後の一言の「戻す」を押す（自動読みの最中の戻す）。
 * 状況・順番は、ほかの対象と同じ作り（離れた・人が変わった・タブを替えた・読み直しの返事が前／あと）。終わりの一覧は、場合ごとにちょうどで比べる
 */
async function assertLastCell(run: Run) {
  const { c, order } = run
  const tab = TAB
  const otherTab: MineTab = 'staples'
  const [ev, res, st] = [c.出来事, c.結果, c.状況]
  const removing = ev === 'dismiss'
  const w = mineWorld()
  const list = seedTabList(w, tab, 45)
  const others = seedTabList(w, otherTab, 2)
  const ctx = await openMe(w, tab)
  for (const id of list.ids.slice(0, 19)) await dismissRow(ctx, id) // 19 件を先に外す（行が 1 件残る）
  const last = list.ids[19]
  const lastTitle = list.recipes[19].title
  const after20 = list.ids.slice(20, 40) // 続きの 1 ページ（最後の行を外したあとの、サーバーの先頭の 20 件と同じ）
  expect(meRows(ctx, tab), '前提：行が 1 件残っている').toEqual([last])
  expect(moreBtn(ctx), '前提：続きがある（「もっと見る」が出ている）').not.toBeNull()
  const moreGate = w.api.hold(isTabMoreRead(tab)) // 続きの自動読み（止めておき、最後に返す）
  if (!removing) {
    await dismissRow(ctx, last) // 外して空にする：続きの自動読みが始まる
    expect(meRows(ctx, tab), '前提：行が 0 件').toEqual([])
    expect(moreGate.pending, '前提：続きを自動で読んでいる').toBe(1)
    expect(needRestoreBtn(ctx, tab, last), '前提：外した一言の「戻す」が押せる').not.toBeNull()
  }
  const lateRemoval = removing && res === '404' && st === 'reread' && order === 'after'
  if (res === '404' && !lateRemoval) w.api.removeCookBehindTheScenes(last)
  w.api.clearCalls()
  const gate: Gate = removing ? await pressDismissHeld(ctx, w.api, last) : await pressUndoHeld(ctx, w.api, last)
  const calls = () => w.api.dismissCalls().length

  // ---- 状況（ほかの対象と同じ作り）
  let finishReread = async () => {}
  if (st === 'left') {
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
  } else if (st === 'changed') {
    await switchUserTo(ctx, w.owner, mePath(tab))
    await settle(6)
  } else if (st === 'tabswitch') {
    click(tabBtn(ctx, otherTab))
    await settle(8)
    expect(meRows(ctx, otherTab)).toEqual(others.ids)
  } else if (st === 'reread') {
    if (order === 'before') {
      click(needReload(ctx))
      await settle(8)
    } else {
      const head = w.api.hold(isTabHeadRead(tab))
      click(needReload(ctx))
      await settle(4)
      expect(head.pending, '読み直しの要求が本当に止まっている').toBe(1)
      const stale = w.api.revengeBody(w.me)
      if (lateRemoval) w.api.removeCookBehindTheScenes(last)
      finishReread = async () => {
        head.respond(200, stale)
        await settle(10)
      }
    }
  }

  // ---- 結果
  switch (res) {
    case '204':
      if (st === 'changed') gate.respond(204)
      else gate.release()
      break
    case 'unsure':
      gate.fail()
      break
    case '404':
      gate.respond(404, { code: 'not_found', detail: MSG.notFound })
      break
    case '401r':
      gate.respond(401, unauthorized)
      break
    case '401n':
      if (st !== 'changed') w.api.revokeAllSessions()
      gate.respond(401, unauthorized)
      break
    default:
      gate.respond(429, { code: 'write_rate', detail: DISMISS_429_DETAIL })
  }
  await settle(12)
  await finishReread()
  const morePendingBeforeRelease = moreGate.pending
  moreGate.releaseAll() // 続きの自動読みの返事（止めていたもの）を、最後に返す
  await settle(10)
  const success = res === '204' || res === '401r' || (removing && res === '404')
  const shown = shownTitle(lastTitle, false)

  // ---- 期待
  if (st === 'changed') {
    expect(calls(), '新しい人の札で送り直さない').toBe(1)
    expect(everyMeTrace(ctx).filter((t) => t.startsWith('mine-note-')), '前の人の一言を出さない').toEqual([])
    expect([...strayMeMessages(ctx), ...strayRevengeMessages(ctx)], '前の人の失敗の言葉を出さない').toEqual([])
    expect(ctx.path(), 'ログイン画面へ動かさない').toBe(mePath(tab))
    expect(meRows(ctx, tab), '新しい人の一覧（サーバーの中身）だけ').toEqual(tabHead(w.api, tab, w.owner))
    return
  }
  if (st === 'left') {
    expect(ctx.pathname(), '離れた先のまま').toBe(urlOf(w.r2))
    expect(meTraceCount(ctx)).toBe(0)
    const leftRes = res === 'unsure' || res === '404' || res === '429' ? res : 'none'
    expect(shownRevengeLeft(ctx, [shown]), `${label(c)}：離れた先の一言`).toEqual(revengeLeftFor(leftRes, shown))
    // もう気にしない：離れたあとの返事では、もとの画面の続きを自動で読まない（要求を出さない）
    if (removing) expect(morePendingBeforeRelease, '離れたあとに、続きの自動読みを始めない').toBe(0)
    const dismissed = res === '404' ? false : removing ? success : !success
    expect(w.api.isDismissed(last), 'サーバーの外した印').toBe(dismissed)
    return
  }
  if (res === '401n') {
    expect(ctx.pathname(), '取り直せなければ、ログイン画面へ').toBe('/login')
    expect(calls(), '送り直さない').toBe(1)
    expect(w.api.isDismissed(last), 'サーバーは変わらない').toBe(!removing)
    return
  }
  if (st === 'tabswitch') {
    expect([...strayMeMessages(ctx), ...strayRevengeMessages(ctx)]).toEqual([])
    click(tabBtn(ctx, tab))
    await settle(10)
    expect(selectedTabs(ctx)).toEqual([tab])
  }
  expect(calls(), '要求の数').toBe(res === '401r' ? 2 : 1)
  expect(panelHas(ctx, mineEmpty(tab)), '続きが残っているのに、空の文を出さない').toBe(false)
  // 終わりの一覧（ちょうど）。headNow＝サーバーのいまの先頭の 20 件
  const headNow = tabHead(w.api, tab, w.me)
  let want: number[]
  if (removing) {
    // 読み直しが先なら、読み直した 20 件から外した行を除いた 19 件（404 は記録を先に消してあるので、読み直した一覧にもともとなく 20 件）
    if (success) want = st === 'reread' && order === 'before' && res !== '404' ? list.ids.slice(20, 39) : after20
    else want = st === 'reread' ? [last, ...list.ids.slice(20, 39)] : [last] // 外れていない：読み直した一覧のまま／最後の 1 行が残る
  } else if (success) want = headNow // 戻した：先頭から読み直す（自動読みの古い返事は捨てる）
  else want = after20 // 戻っていない：続きの自動読み（または読み直し）の中身
  expect(meRows(ctx, tab), `${label(c)}：終わりの一覧`).toEqual(want)
  if (removing && success) expect(meRows(ctx, tab)).not.toContain(last)
  if (!removing && success) expect(meRows(ctx, tab), '戻した行が出る').toContain(last)
  if (removing && !success) expect(rowText(ctx, tab, last)).toContain(squash(MINE_DISMISS_UNSURE))
  if (!removing && !success) expect(noteText(ctx, tab, last)).toContain(squash(res === 'unsure' ? MINE_RESTORE_UNSURE : DISMISS_429_DETAIL))
}

async function assertDismissCell(run: Run) {
  const { c, order } = run
  if (c.対象 === 'last') return assertLastCell(run)
  const tab = TAB
  const otherTab: MineTab = 'staples'
  const [ev, res, st, tg] = [c.出来事, c.結果, c.状況, c.対象]
  const removing = ev === 'dismiss'
  const w = mineWorld()
  const list = seedTabList(w, tab, 3)
  const others = seedTabList(w, otherTab, 2) // もう一方のタブ
  // 外す・戻すの相手：普通は真ん中の行。別の記録の一言が出ているときは、同じレシピのあとの記録（あとで足す）
  let target = list.ids[1]
  let targetRecipe = list.recipes[1]
  if (tg === 'deleted') w.api.removeBehindTheScenes(targetRecipe.id) // 元のレシピが消えている行（canRevenge が偽）
  const ownerCook = w.api.seedCook({ user: w.owner, recipe: targetRecipe, result: 'fail' }) // 別の人（作者）の同じレシピへの失敗の記録（前の人の返事が、新しい人の状態を書きかえないことの確認）
  const ctx = await openMe(w, tab)
  expect(meRows(ctx, tab), '前提：一覧が出ている').toEqual(list.ids)
  let base = list.ids
  let sibling: number | null = null
  if (tg === 'sibling') {
    // 同じレシピの先頭の記録を外して一言を出し、そのレシピに新しい失敗が付いたので読み直す（記録ごとに別々の一言）
    sibling = list.ids[0]
    await dismissRow(ctx, sibling)
    expect(meNote(ctx, tab, sibling), '前提：先に外した記録の一言が出ている').not.toBeNull()
    target = w.api.seedCook({ user: w.me, recipe: list.recipes[0], result: 'fail' }).id
    targetRecipe = list.recipes[0]
    click(needReload(ctx))
    await settle(8)
    base = [target, list.ids[1], list.ids[2]]
    expect(meRows(ctx, tab), '前提：同じレシピの新しい記録の行が先頭に出て、先に外した記録の一言は残っている').toEqual(base)
    expect(meNote(ctx, tab, sibling)).not.toBeNull()
  }
  const shown = shownTitle(targetRecipe.title, tg === 'deleted')

  // ---- 準備
  if (!removing) {
    await dismissRow(ctx, target) // 戻すの一言を出す
    expect(meNote(ctx, tab, target), '前提：外したあとの一言が出ている').not.toBeNull()
  }
  if (removing && tg === 'first') w.api.dismissBehindTheScenes(target) // 別のタブで先に外された
  // もう気にしない×404×読み直しの返事があと：古い返事（外した行がまだある中身）を控えてから消す（404 を成功に数えないと、古い返事で行が戻る）
  const lateRemoval = removing && res === '404' && st === 'reread' && order === 'after'
  if (res === '404' && !lateRemoval) w.api.removeCookBehindTheScenes(target) // 記録が消えた（外す：消えた古い画面から・戻す：外したあとに消された）
  // 読み直した一覧に、その行がもうないか（サーバーが先に外していた・記録が消えた・戻す前なのでまだ戻っていない）
  const rowGoneFromList = res === '404' || (removing && tg === 'first') || (!removing && tg === 'gone')
  if (!removing && tg === 'gone' && res !== '404') w.api.removeCookBehindTheScenes(target) // 戻す×消された×401（取り直せる）：やり直しが 404 になる
  w.api.clearCalls()

  // ---- 押す（要求は止めておく）
  const gate: Gate = removing ? await pressDismissHeld(ctx, w.api, target) : await pressUndoHeld(ctx, w.api, target)
  const calls = () => w.api.dismissCalls().length
  const listReads = () => tabReads(w.api, tab)

  // ---- 状況
  let finishReread = async () => {}
  if (st === 'left') {
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
  } else if (st === 'changed') {
    await switchUserTo(ctx, w.owner, mePath(tab))
    await settle(6)
  } else if (st === 'tabswitch') {
    click(tabBtn(ctx, otherTab))
    await settle(8)
    expect(meRows(ctx, otherTab)).toEqual(others.ids)
  } else if (st === 'reread') {
    // 送っている間に、先頭から読み直す
    if (order === 'before') {
      click(needReload(ctx))
      await settle(8)
      // 読み直した一覧：外すは、サーバーがまだ外していないので行がある（消えた記録は一覧にない）。戻すは、まだ戻っていないので行がない
      if (removing && !rowGoneFromList) {
        expect(meRows(ctx, tab), '読み直した一覧にも、まだ行がある').toContain(target)
        expect(isDisabled(needRemoveBtn(ctx, tab, target)), '読み直した行の「もう気にしない」も、送っている間は押せない').toBe(true)
        click(needRemoveBtn(ctx, tab, target))
        await settle(4)
        expect(gate.pending, '2 本目を送らない').toBe(1)
        expect(calls()).toBe(1)
      }
      if (!removing) {
        expect(meRows(ctx, tab), '読み直した一覧に、戻す前の行はない').not.toContain(target)
        expect(meNote(ctx, tab, target), '読み直しても、一言は消えない').not.toBeNull()
      }
    } else {
      const head = w.api.hold(isTabHeadRead(tab))
      click(needReload(ctx))
      await settle(4)
      expect(head.pending, '読み直しの要求が本当に止まっている').toBe(1)
      const stale = w.api.revengeBody(w.me) // 押した時点の中身（外す・戻すの成功より古い）
      if (lateRemoval) {
        // 別のタブで先に外されていたときは、古い返事にも行はない（サーバーがもう外している）
        if (tg !== 'first') expect(stale.items.map((i: { cook: { id: number } }) => i.cook.id), '前提：古い返事には、外す行がまだある').toContain(target)
        w.api.removeCookBehindTheScenes(target)
      }
      finishReread = async () => {
        head.respond(200, stale)
        await settle(10)
      }
    }
  }

  // ---- 結果（止めていた要求に、決めた返事を返す）
  switch (res) {
    case '204':
      if (st === 'changed') gate.respond(204)
      else gate.release()
      break
    case 'unsure':
      gate.fail()
      break
    case '404':
      gate.respond(404, { code: 'not_found', detail: MSG.notFound })
      break
    case '401r':
      gate.respond(401, unauthorized)
      break
    case '401n':
      if (st !== 'changed') w.api.revokeAllSessions() // 人が変わったあとは、いまの人の札まで使えなくしない（前の人の返事の 401 だけを届ける）
      gate.respond(401, unauthorized)
      break
    default:
      gate.respond(429, { code: 'write_rate', detail: DISMISS_429_DETAIL })
  }
  await settle(12)
  const readsAfterAction = listReads().length
  await finishReread() // 順番「あと」：読み直しの返事が、外す・戻すの返事のあとに届く
  // 成功が確定したか（読み直しの返事を捨てて、読み直し直す）：204・取り直したあとの 204・もう気にしないの 404（設計書 2.3 節の G2）。戻すの 404・429・分からないは数えない
  const success = res === '204' || res === '401r' || (removing && res === '404')

  // ---- 期待
  // 人が変わった：いまの画面に何も混ぜない。新しい人の札で送り直さない
  if (st === 'changed') {
    expect(calls(), `${label(c)}：新しい人の札で送り直さない`).toBe(1)
    expect(everyMeTrace(ctx).filter((t) => t.startsWith('mine-note-')), '前の人の一言を出さない').toEqual([])
    // 「元のレシピが削除されたため…」だけは例外：対象が「削除済みのレシピの行」のとき、新しい人（作者）の記録も同じ（消えた）レシピのものなので、
    // 新しい人自身の行に、その理由が正しく出る（設計書 2.3 節「リベンジ待ちの 1 行」）。前の人の言葉ではないことを、その理由が新しい人の行の中にあることで確かめる
    const stray = [...strayMeMessages(ctx), ...strayRevengeMessages(ctx)].filter((t) => t !== MINE_REVENGE_DISABLED_WHY)
    expect(stray, '前の人の失敗の言葉を出さない').toEqual([])
    expect(ctx.has(MINE_REVENGE_DISABLED_WHY), '押せない理由は、削除済みのレシピの行のときだけ（新しい人の行の中に）出る').toBe(tg === 'deleted')
    if (tg === 'deleted') expect(rowText(ctx, tab, ownerCook.id), '押せない理由は、新しい人の行の中にある').toContain(squash(MINE_REVENGE_DISABLED_WHY))
    expect(shownRevengeLeft(ctx, [shown]), '前の人の返事の「離れた先の一言」も、新しい人の画面に出さない').toEqual([])
    expect(ctx.has(mineDismissed(shown)), '前の人の「外しました」を出さない').toBe(false)
    expect(alertText(ctx)).toBe('')
    expect(ctx.path(), 'ログイン画面へ動かさない').toBe(mePath(tab))
    expect(w.api.isDismissed(ownerCook.id), '新しい人の記録の状態は、前の人の返事で変わらない').toBe(false)
    expect(meRows(ctx, tab), '新しい人の一覧は、新しい人の記録だけ').toEqual([ownerCook.id])
    return
  }
  // 離れた：離れた先に何も混ぜない（成功の一言も、失敗の言葉も）
  if (st === 'left') {
    expect(ctx.pathname(), '離れた先のまま（ログイン画面へも動かさない）').toBe(urlOf(w.r2))
    expect(meTraceCount(ctx)).toBe(0)
    expect(ctx.has(mineDismissed(shown))).toBe(false)
    // 離れた先の一言（設計書 2.3 節「もう気にしない・戻す」の G3）：分からない・404・429 のときだけ。成功（204・取り直したあとの 204）・札を取り直せない 401 は出さない。
    // 「消された×401（取り直せる）」は、やり直しが 404 になるので 404 と同じ
    const leftRes = res === 'unsure' || res === '404' || res === '429' ? res : res === '401r' && !removing && tg === 'gone' ? '404' : 'none'
    expect(shownRevengeLeft(ctx, [shown]), `${label(c)}：離れた先の一言`).toEqual(revengeLeftFor(leftRes, shown))
    expect(strayRevengeMessages(ctx), 'この画面の中の言い方は出さない（429 の detail だけは、離れた先の一言そのもの）').toEqual(res === '429' ? [DISMISS_429_DETAIL] : [])
    expect(calls()).toBe(res === '401r' ? 2 : 1)
    // サーバー：成功（204・取り直したあとの 204）だけ変わる。記録が消えていれば、外れた印もない
    const cookGone = res === '404' || tg === 'gone'
    const dismissed = cookGone ? false : removing ? res === '204' || res === '401r' || tg === 'first' : !(res === '204' || res === '401r')
    expect(w.api.isDismissed(target), 'サーバーの外した印').toBe(dismissed)
    return
  }
  if (st === 'tabswitch') {
    if (res === '401n') {
      expect(ctx.pathname(), '取り直せなければ、ログイン画面へ').toBe('/login')
      expect(ctx.query().redirect).toMatch(/^\/me\?tab=(revenge|staples|wants|stories)$/)
      expect(calls()).toBe(1)
      return
    }
    expect(meRows(ctx, otherTab), '見えているタブは、そのまま').toEqual(others.ids)
    expect(everyMeTrace(ctx).every((t) => t.startsWith(`mine-row-${otherTab}-`)), 'もとのタブの行・一言が、見えているタブに混ざらない').toBe(true)
    expect([...strayMeMessages(ctx), ...strayRevengeMessages(ctx)]).toEqual([])
    click(tabBtn(ctx, tab))
    await settle(10)
    expect(selectedTabs(ctx)).toEqual([tab])
  } else if (res === '401n') {
    // この画面（here）・読み直した：取り直せなければ、ログイン画面へ。ログイン後に自動では外さない・戻さない
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.query().redirect, '戻る先は同じ /me?tab=…').toBe(mePath(tab))
    expect(calls(), '送り直さない').toBe(1)
    expect(w.api.isDismissed(target), 'サーバーは変わらない').toBe((removing && tg === 'first') || (!removing && tg !== 'gone'))
    await ctx.logIn(w.me)
    await settle(8)
    expect(ctx.path()).toBe(mePath(tab))
    expect(calls(), 'ログイン後に自動では外さない・戻さない').toBe(1)
    return
  }

  // ---- この画面（here）・読み直した・タブを替えて戻した：期待は同じ（外す・戻すの返事のあとの画面）
  expect(calls(), `${label(c)}：要求の数`).toBe(res === '401r' ? 2 : 1)
  const restSame = (ids: number[]) => ids.filter((id) => id !== target)
  if (removing) {
    if (res === '204' || res === '401r') {
      expect(meRows(ctx, tab), '行を外す。ほかの行は残る').toEqual(restSame(base))
      expect(noteText(ctx, tab, target)).toContain(squash(mineDismissed(shown)))
      expect(needRestoreBtn(ctx, tab, target)).not.toBeNull()
      expect(w.api.isDismissed(target), 'サーバーでも外れている').toBe(true)
      expect(meNotes(ctx, tab), '外した記録の分の一言だけ（記録ごとに別々）').toContain(target)
    } else if (res === '404') {
      expect(meRows(ctx, tab), '消えた記録の行を外す').toEqual(restSame(base))
      expect(noteText(ctx, tab, target)).toContain(squash(MINE_RECORD_GONE))
      expect(restoreBtn(ctx, tab, target), '「戻す」は出さない').toBeNull()
      expect(noteText(ctx, tab, target), '「外しました」とは言わない').not.toContain(squash(mineDismissed(shown)))
    } else if (st === 'reread' && rowGoneFromList) {
      // 結果が分からない × 別のタブで先に外されていた × 読み直した：読み直した一覧（サーバーのいまの中身）に行がないので、行も一言も出さない（外れているのが事実）
      expect(meRows(ctx, tab), '読み直した一覧のとおり、行はない').toEqual(restSame(base))
      expect(meNote(ctx, tab, target), '戻すの一言は出さない').toBeNull()
      expect([...strayMeMessages(ctx), ...strayRevengeMessages(ctx)], '行のない一言を出さない').toEqual([])
      expect(w.api.isDismissed(target), '別のタブで外したまま').toBe(true)
    } else {
      // 結果が分からない：行は残り、行の中に一言。押す前の状態に戻って、もう一度押せる。サーバーは変わらない（別のタブで先に外されていれば、外れたまま）
      expect(meRows(ctx, tab), '外れたか分からないので、行は残す').toContain(target)
      expect(rowText(ctx, tab, target)).toContain(squash(MINE_DISMISS_UNSURE))
      expect(rowText(ctx, tab, target)).not.toContain('できませんでした')
      expect(isDisabled(needRemoveBtn(ctx, tab, target)), 'もう一度押せる').toBe(false)
      expect(meNote(ctx, tab, target), '外せていないので、戻すの一言は出さない').toBeNull()
      expect(w.api.isDismissed(target)).toBe(tg === 'first')
    }
    // 順番「あと」で成功したときは、読み直しの返事（外した行がまだある古い中身）を捨てて、読み直し直している
    if (st === 'reread' && order === 'after' && success) expect(listReads().length - readsAfterAction, '読み直し直すのは 1 回だけ').toBe(1)
    if (st === 'reread' && order === 'after' && success) expect(meRows(ctx, tab), '外した行を、古い中身で生き返らせない').not.toContain(target)
  } else {
    // 戻す。「消された×401（取り直せる）」は、取り直してやり直した戻すが 404 になる（消えた記録は戻せない）ので、404 と同じ終わり方
    const restoreEnd = tg === 'gone' && res === '401r' ? '404' : res
    if (restoreEnd === '204' || restoreEnd === '401r') {
      expect(meNote(ctx, tab, target), '一言が消える').toBeNull()
      expect(meRows(ctx, tab), '先頭から読み直した一覧（サーバーの並びのまま）').toEqual(tabHead(w.api, tab, w.me))
      expect(meRows(ctx, tab), '戻した行が出る').toContain(target)
      expect(w.api.isDismissed(target)).toBe(false)
      if (st === 'reread') expect(meRows(ctx, tab), '古い中身（戻す前）で上書きしない').toContain(target)
    } else if (restoreEnd === '404') {
      expect(meRows(ctx, tab), '戻す 404 のあとは、一覧を先頭から読み直した中身で置きかわる（設計書 2.3 節）').toEqual(tabHead(w.api, tab, w.me))
      expect(noteText(ctx, tab, target)).toContain(squash(MINE_RECORD_GONE))
      expect(restoreBtn(ctx, tab, target), '「戻す」は消す').toBeNull()
      expect(noteText(ctx, tab, target), '外しました の文は置きかえる').not.toContain(squash(mineDismissed(shown)))
      expect(meRows(ctx, tab)).not.toContain(target)
    } else if (res === 'unsure') {
      expect(noteText(ctx, tab, target)).toContain(squash(MINE_RESTORE_UNSURE))
      expect(isDisabled(needRestoreBtn(ctx, tab, target)), 'もう一度押せる').toBe(false)
      expect(meRows(ctx, tab), '戻せたか分からないので、一覧には戻さない').not.toContain(target)
      expect(w.api.isDismissed(target), '記録が消えていれば、外した印もない').toBe(tg !== 'gone')
    } else {
      expect(noteText(ctx, tab, target), 'detail をそのまま').toContain(squash(DISMISS_429_DETAIL))
      expect(noteText(ctx, tab, target), '「分かりません」を付けない').not.toContain('分かりません')
      expect(meRows(ctx, tab)).not.toContain(target)
      expect(w.api.isDismissed(target)).toBe(true)
    }
  }
  // 同じレシピの別の記録の一言（記録ごとに別々）：この操作で消えない・巻き込まれない
  if (sibling !== null) {
    expect(noteText(ctx, tab, sibling), '先に外した別の記録の一言は、そのまま残る').toContain(squash(mineDismissed(shown)))
    expect(restoreBtn(ctx, tab, sibling), '別の記録の「戻す」も残る').not.toBeNull()
    expect(w.api.isDismissed(sibling), '別の記録の外した印は変わらない').toBe(true)
  }
}

describe('全マスの表：確かめるマスを 1 つずつ画面で実行する', () => {
  it.each(runs.map((r) => [r.name, r] as const))('%s', async (_name, run) => {
    await assertDismissCell(run)
  })
})

// ---------------------------------------------------------------- 戻す×404 のあとの読み直し（設計書 2.3 節「もう気にしない・戻す」：戻す 404 のあとも一覧を先頭から読み直す）
describe('戻す×404：読み直しが 1 回あり、先頭の中身で置きかわる（外すの 404 が「成功が確定した」と数えるのと同じにそろえる）', () => {
  it('リベンジ待ち：同じレシピの c1・c2。c2 を外して一言が出ている間に c2 が消え、戻す 404 → 読み直しが 1 回あり、c1 が一覧に出る', async () => {
    const w = mineWorld()
    const list = seedTabList(w, 'revenge', 2) // 別のレシピの行 2 つ
    const recipe = w.api.seedRecipe({ author: w.owner, title: '同じレシピ' })
    const c1 = w.api.seedCook({ user: w.me, recipe, result: 'fail', reasons: ['moisture'] })
    const c2 = w.api.seedCook({ user: w.me, recipe, result: 'fail', reasons: ['moisture'] }) // 新しいほうだけが一覧に出る（レシピごとに最新 1 件）
    const ctx = await openMe(w, 'revenge')
    expect(meRows(ctx, 'revenge'), '前提：c2 だけが出ている（c1 は出ない）').toEqual([c2.id, ...list.ids])
    await dismissRow(ctx, c2.id)
    expect(meNote(ctx, 'revenge', c2.id), '前提：c2 の「戻す」の一言が出ている').not.toBeNull()
    w.api.removeCookBehindTheScenes(c2.id) // c2 が消えた。いまのサーバーでは、c1 が最新で、外されていない
    w.api.clearCalls()
    click(needRestoreBtn(ctx, 'revenge', c2.id))
    await settle(10)
    expect(noteText(ctx, 'revenge', c2.id), '一言は「この記録は見つかりませんでした」に置きかわる').toContain(squash(MINE_RECORD_GONE))
    expect(restoreBtn(ctx, 'revenge', c2.id), '「戻す」は消える').toBeNull()
    expect(tabReads(w.api, 'revenge'), '一覧を先頭から読み直したのは 1 回').toHaveLength(1)
    expect(tabReads(w.api, 'revenge')[0].query.before, '先頭から（目印なし）').toBeUndefined()
    expect(tabHead(w.api, 'revenge', w.me), '前提：サーバーの先頭に c1 がある').toContain(c1.id)
    expect(meRows(ctx, 'revenge'), '先頭の中身で置きかわる（c1 が一覧に出る）').toEqual(tabHead(w.api, 'revenge', w.me))
    expect(meRows(ctx, 'revenge')).toContain(c1.id)
  })

  it.each([['staples'], ['wants']] as const)('%s：外して一言が出ている間にレシピが消え、別の画面で付けた新しい行がある → 戻す 404 → 読み直しが 1 回あり、新しい行が先頭に出る', async (tab) => {
    const w = mineWorld()
    const kind = kindOfTab(tab)
    const rs = seedMineList(w, kind, 3)
    const target = rs[1]
    const ctx = await openMe(w, tab)
    await removeRow(ctx, kind, target.id)
    expect(meNote(ctx, tab, target.id), '前提：「戻す」の一言が出ている').not.toBeNull()
    w.api.removeBehindTheScenes(target.id) // 外したレシピが、戻す前に消された
    const later = w.api.seedRecipe({ author: w.owner, title: 'あとから付けた' })
    w.api.seedMine(kind, w.me, later) // 別のタブで付けた（先頭に来る）
    w.api.clearCalls()
    click(needRestoreBtn(ctx, tab, target.id))
    await settle(10)
    expect(noteText(ctx, tab, target.id), '「このレシピは削除されました」に置きかわる').toContain(squash(MINE_RECIPE_GONE))
    expect(restoreBtn(ctx, tab, target.id)).toBeNull()
    expect(tabReads(w.api, tab), '一覧を先頭から読み直したのは 1 回').toHaveLength(1)
    expect(meRows(ctx, tab), '先頭の中身で置きかわる').toEqual(tabHead(w.api, tab, w.me))
    expect(meRows(ctx, tab)[0], 'あとから付けた行が先頭').toBe(later.id)
  })

  it('対：戻すが 404 でなく結果が分からないときは、読み直さない（読み直すのは 404 の確定のときだけ）', async () => {
    const w = mineWorld()
    seedTabList(w, 'revenge', 3)
    const ctx = await openMe(w, 'revenge')
    const id = meRows(ctx, 'revenge')[1]
    await dismissRow(ctx, id)
    w.api.clearCalls()
    const gate = await pressUndoHeld(ctx, w.api, id)
    gate.fail()
    await settle(10)
    expect(noteText(ctx, 'revenge', id)).toContain(squash(MINE_RESTORE_UNSURE))
    expect(tabReads(w.api, 'revenge'), '読み直さない').toHaveLength(0)
  })
})
