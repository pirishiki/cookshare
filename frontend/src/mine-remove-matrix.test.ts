// 第 3 段階 3-3 の ②-1（画面）：マイ記録（`/me`）の「外す・戻す」の全マスの表（SC101〜SC103）。
// 決まりの本体は docs/screen-design-stage3.md の 2.2 節の「外す・戻すの全マスの表」と、「外す」「戻す」「外すの失敗」「人が変わった・離れた」。
// CLAUDE.md の 4 節の 8（状態を持つ作りは、最初に全マスの表を作り、設計書と 1 マスずつ突き合わせ、表にないマスが落ちるテストにする）。
// 雛形：tips-matrix.test.ts の「消す」の表・mine-toggle-matrix.test.ts。部品は src/testing/matrixRows.ts。
// 作り（マスの数・ありえないマスの数は、describe の toBe がちょうどで縛る。ここには書かない）：
//  1. 軸の直積を自動で作り、設計書の表（題で matrixAxesAfter が読む）の軸と、1 つずつ突き合わせる。
//  2. 各マスを、行の表のちょうど 1 行に当てる（どの行にも当たらない・2 行に当たる・どのマスにも当たらない行があれば落ちる）。
//  3. 「ありえない」の行は理由つき（黙って除かない）。ありえないマスは実行しない。
//  4. ありえなくないマスを、1 つずつ画面で実行して確かめる（assertRemoveCell）。待つのは合図（gate）で。
// 設計書の表には、軸「順番（状況が「読み直した」のとき）」＝読み直しの返事が、外す・戻すの返事の前に届く・あとに届く、がある（2026-11-25 に足された）。
// 順番は読み直した状況だけが持ち、ほかの状況は none（読み直さないのに前・あと、読み直したのに none は、ありえない行）。
// 実装の画面がまだ無い間は、実行するマスが全部落ちる（落ちるテストを先に）。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { settle, click, isDisabled, squash } from './testing/harness'
import { MINE_LIMIT, MINE_LIMIT_DETAIL, MSG, type Gate } from './testing/fakeApi'
import { describeNeverProofs, fakeLogin, send } from './testing/neverProofs'
import { sectionOf, matrixAxesAfter } from './testing/tipsDoc'
import { crossProduct, classify, type Cell, type Row } from './testing/matrixRows'
import {
  shownLeftMessages, leftMessageFor, mineWorld, seedMineList, newestFirst, openMe, mePath, kindOfTab, tabBtn, meRows, meNotes, needRemoveBtn, rowText, noteText, needRestoreBtn, restoreBtn, meNote, needReload, isHeadRead,
  pressRemoveHeld, pressRestoreHeld, removeRow, serverHead, switchUserTo, everyMeTrace, strayMeMessages, meTraceCount, selectedTabs, urlOf, alertText, type MineTab,
} from './testing/mineScenes'
import { MINE_RECIPE_GONE, MINE_RESTORE_UNSURE, mineRemoved, mineUnsure, type MineKindTab } from './mineText'

const doc = readFileSync(`${__dirname}/../../docs/screen-design-stage3.md`, 'utf8')
const sec22 = sectionOf(doc, '## 2.2 ')

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

// ---------------------------------------------------------------- 軸（設計書の「軸 | 値」の表と 1 つずつ突き合わせる）
const AXES = {
  タブ: ['staples', 'wants'],
  出来事: ['remove', 'restore'],
  結果: ['204', 'unsure', '404', '401r', '401n', '429'],
  状況: ['here', 'left', 'changed', 'tabswitch', 'reread'],
  // 設計書の軸の名前は「順番（状況が「読み直した」のとき）」。読み直した状況だけ前・あとがあり、ほかは none
  順番: ['none', 'before', 'after'],
  対象: ['own', 'first', 'gone'],
} as const
/** 設計書での「順番」の軸の名前（状況が「読み直した」のときだけ前・あとがある、という注つき） */
const DOC_ORDER_AXIS = '順番（状況が「読み直した」のとき）'
/** 設計書の値の頭の文字（設計書の値は、この文字で始まる） */
const DOC_HEAD: Record<keyof typeof AXES, readonly string[]> = {
  タブ: ['自分の定番', '作りたい'],
  出来事: ['外す', '戻す'],
  結果: ['204', '結果が分からない', '404', '401（取り直せる）', '401（取り直せない）', '429（戻すだけ'],
  状況: ['この画面にいる同じ人', '離れた', '人が変わった', 'タブを替えた', '読み直した'],
  順番: [], // 設計書の値は「…の前に届く・あとに届く」の 1 つの文（「・」で割れる）。下の軸の確かめで、文のまま見る
  対象: ['自分の行（普通）', '別のタブで先に外されていた', '外したレシピが、戻す前に消された'],
}
/** 設計書の表の軸（名前・並び・値の数・各値の頭の文字）と、テストの軸が、1 つずつ同じか */
function expectAxesMatch(docAxes: Record<string, string[]>, axes: Record<string, readonly string[]>, heads: Record<string, readonly string[]>) {
  expect(Object.keys(docAxes), '軸の名前と並び').toEqual(Object.keys(axes))
  for (const axis of Object.keys(axes)) {
    expect(docAxes[axis], `軸「${axis}」の値の数`).toHaveLength(axes[axis].length)
    expect(heads[axis], `軸「${axis}」の頭の文字の数`).toHaveLength(axes[axis].length)
    docAxes[axis].forEach((v, i) => expect(v.startsWith(heads[axis][i]), `設計書の「${axis}」の ${i + 1} つ目「${v}」は「${heads[axis][i]}」で始まる`).toBe(true))
  }
}

// ---------------------------------------------------------------- 行の表（どのマスも、ちょうど 1 行に当たる）
/** 読み直さない状況（順番は none だけ）・読み直した状況（順番は前・あと） */
const PLAIN = ['here', 'left', 'changed', 'tabswitch']
/**
 * 順番の軸の組み合わせを、行ごとに足す：もとの「ある」行を、「読み直さない状況×none」と「読み直した×前・あと」の 2 つのある行と、
 * 「読み直さないのに前・あと」「読み直したのに none」の 2 つのありえない行に分ける（一覧の表・tips-matrix.test.ts の withOrder と同じ作り）。
 * もとからありえない行は、順番によらず、そのまま
 */
function withOrder(rows: Row[]): Row[] {
  return rows.flatMap((r): Row[] =>
    r.impossible
      ? [r]
      : [
          { name: `${r.name}×読み直さない`, m: { ...r.m, 状況: PLAIN, 順番: ['none'] } },
          { name: `${r.name}×読み直した`, m: { ...r.m, 状況: ['reread'], 順番: ['before', 'after'] } },
          { name: `ありえない：${r.name}×読み直さないのに順番`, m: { ...r.m, 状況: PLAIN, 順番: ['before', 'after'] }, impossible: '定義上ない：読み直していない状況には、読み直しの返事がないので、前・あとの順番がない（時点：状況は、送ってから返事が届くまでの間に起きたこと。その間に読み直していなければ、比べる返事がない）' },
          { name: `ありえない：${r.name}×読み直したのに順番なし`, m: { ...r.m, 状況: ['reread'], 順番: ['none'] }, impossible: '定義上ない：読み直した状況には、読み直しの返事が必ずあり、外す・戻すの返事の前か・あとかのどちらか（時点：順番は、送っている間に出した読み直しの返事が届いた時点と、この返事が届いた時点の前後。読み直しの失敗も返事として数える）' },
        ],
  )
}
const ROWS: Row[] = withOrder([
  // ありえない（理由つき。ありえないマスは実行しない）
  // 外すの 429：道（定番・作りたい）ごとに主張を書く。本物の外す道（backend/mine.go の deleteMark）は上限・満杯・速さを見ない
  ...(['staples', 'wants'] as const).map(
    (tab): Row => ({
      name: `ありえない：外すの 429（${tab}）`,
      m: { タブ: [tab], 出来事: ['remove'], 結果: ['429'] },
      impossible: '返らない：外す道は上限で断らない（api-design-stage3.md の 5 節・8 節。外す（DELETE）は常に通る）。設計書の表の結果の注：外すはありえない（時点：どの状況・順番・対象でも、この道は上限を見ないので 429 を返さない）',
      never: { road: `DELETE /api/recipes/{id}/${tab === 'staples' ? 'staple' : 'want'}`, status: [429] },
    }),
  ),
  {
    name: 'ありえない：外す×外したレシピが戻す前に消された',
    m: { 出来事: ['remove'], 対象: ['gone'], 結果: ['204', 'unsure', '404', '401r', '401n'] },
    impossible: '定義上ない：対象「外したレシピが、戻す前に消された」は戻すの対象（戻す：404）。外すには「戻す前」がない（外すでレシピが消えていれば、自分の行（普通）への 404）（時点：対象は、サーバーがこの要求を読んだ時点のレシピと行の状態）',
  },
  {
    name: 'ありえない：戻す×別のタブで先に外されていた',
    m: { 出来事: ['restore'], 対象: ['first'] },
    impossible: '定義上ない：対象「別のタブで先に外されていた（外す：204 で同じ状態）」は外すの対象。戻すにはない（時点：対象は、サーバーがこの要求を読んだ時点のレシピと行の状態）',
  },
  ...(['staples', 'wants'] as const).flatMap((tab): Row[] => {
    const road = `PUT /api/recipes/{id}/${tab === 'staples' ? 'staple' : 'want'}`
    return [
      {
        name: `ありえない：戻す×自分の行（普通）×404（${tab}）`,
        m: { タブ: [tab], 出来事: ['restore'], 対象: ['own'], 結果: ['404'] },
        impossible: '返らない：レシピが生きていれば、戻す（PUT）は 404 を返さない。消えていれば、対象は「外したレシピが、戻す前に消された」になる（時点：対象は、サーバーがこの要求を読んだ時点のレシピと行の状態）',
        never: { road, status: [404], when: 'レシピが生きている', realTest: 'TestNever_MineRestoreStatuses' },
      },
      {
        name: `ありえない：戻す×外したレシピが戻す前に消された×204・429（${tab}）`,
        m: { タブ: [tab], 出来事: ['restore'], 対象: ['gone'], 結果: ['204', '429'] },
        impossible: '返らない：消えたレシピへの戻すは、204・429 にならない（レシピの確認が先で 404）（時点：対象は、サーバーがこの要求を読んだ時点のレシピと行の状態）',
        never: { road, status: [204, 429], when: 'レシピが消えた（上限の数まで付けてある）', realTest: 'TestNever_MineRestoreStatuses' },
      },
    ]
  }),
  // ある（2026-11-27：別のタブで先に外されていた × 204 以外、消された × 結果が分からない・401（取り直せない）は、「普通のマスと同じ動き」で除いていたが、起きるので確かめる）
  { name: '外す×自分の行×204・分からない・404・401', m: { 出来事: ['remove'], 対象: ['own'], 結果: ['204', 'unsure', '404', '401r', '401n'] } },
  { name: '外す×別のタブで先に外されていた', m: { 出来事: ['remove'], 対象: ['first'], 結果: ['204', 'unsure', '404', '401r', '401n'] } },
  { name: '戻す×自分の行×204・分からない・401・429', m: { 出来事: ['restore'], 対象: ['own'], 結果: ['204', 'unsure', '401r', '401n', '429'] } },
  { name: '戻す×消された×404・分からない・401', m: { 出来事: ['restore'], 対象: ['gone'], 結果: ['404', 'unsure', '401r', '401n'] } },
])
const label = (c: Cell) => `${c.タブ}×${c.出来事}×${c.結果}×${c.状況}×${c.順番}×${c.対象}`
const cells = crossProduct(AXES as unknown as Record<string, readonly string[]>)
const result = classify(cells, ROWS, { timed: ['状況', '順番', '対象'], untimed: ['タブ', '出来事', '結果'] }) // 状況＝送ってから返事までに起きたこと・順番＝読み直しの返事との前後・対象＝サーバーが読んだ時点の状態
const impossible = new Set(ROWS.filter((r) => r.impossible).flatMap((r) => result.byRow.get(r.name)!.map(label)))
const realCells = cells.filter((c) => !impossible.has(label(c)))
/** 実行の単位：1 マスが 1 回の実行（順番の軸が設計書に入ったので、マスと実行は同じ数） */
type Run = { name: string; c: Cell; order: 'before' | 'after' | null }
// 「返らない」の主張の確かめ：外す（DELETE）は本物の Go のテスト（上限 200 件・満杯でも外す）、戻す（PUT）は偽のサーバー（本物と同じ判定の順：レシピの確認 404 → 上限 429）
async function restoreStatuses(tab: 'staples' | 'wants', gone: boolean): Promise<number[]> {
  const w = mineWorld()
  const kind = kindOfTab(tab)
  const target = w.api.seedRecipe({ author: w.owner, title: '外したレシピ' })
  const token = await fakeLogin(w.api, w.me)
  const put = () => send(w.api, 'PUT', `/api/recipes/${target.id}/${kind}`, { token })
  const got: number[] = []
  if (!gone) got.push(await put(), await put()) // 生きているレシピ：付ける・もう付いている
  seedMineList(w, kind, MINE_LIMIT) // 上限の数まで付けてある
  if (gone) w.api.removeBehindTheScenes(target.id)
  got.push(await put())
  if (gone) expect(got, '前提：消えたレシピは 404').toEqual([404])
  return got
}
describeNeverProofs('外す・戻すの全マスの表', ROWS, {
  'ありえない：外すの 429（staples）': { goTest: ['TestMine_MR11_Limit', 'TestMine_MR24_FullStorageDoesNotBlockMarks'] },
  'ありえない：外すの 429（wants）': { goTest: ['TestMine_MR11_Limit', 'TestMine_MR24_FullStorageDoesNotBlockMarks'] },
  'ありえない：戻す×自分の行（普通）×404（staples）': () => restoreStatuses('staples', false),
  'ありえない：戻す×自分の行（普通）×404（wants）': () => restoreStatuses('wants', false),
  'ありえない：戻す×外したレシピが戻す前に消された×204・429（staples）': () => restoreStatuses('staples', true),
  'ありえない：戻す×外したレシピが戻す前に消された×204・429（wants）': () => restoreStatuses('wants', true),
})
const runs: Run[] =realCells.map((c): Run => ({ name: label(c), c, order: c.順番 === 'none' ? null : (c.順番 as 'before' | 'after') }))

describe('全マスの表：軸と行（検査の部品と表そのものの確かめ）', () => {
  it('設計書の軸の表（5 つの軸）と、ここの軸の値が、1 つずつ同じ（値が増える・減る・並びがちがうと落ちる）', () => {
    const axes = matrixAxesAfter(sec22, '外す・戻すの全マスの表')
    // 順番の軸：設計書の値は 1 つの文（「…の前に届く・あとに届く」。「・」で割れる）なので、つなぎ直して文のまま見る。ほかの軸は 1 つずつ突き合わせる
    const orderParts = axes[DOC_ORDER_AXIS]
    expect(orderParts, `設計書に軸「${DOC_ORDER_AXIS}」がある`).toBeDefined()
    const orderText = orderParts.join('・')
    expect(orderText).toContain('読み直しの返事が')
    expect(orderText).toContain('の返事の前に届く')
    expect(orderText).toContain('あとに届く')
    const { [DOC_ORDER_AXIS]: _order, ...docRest } = axes
    void _order
    const { 順番: _ours, ...ours } = AXES
    void _ours
    const { 順番: _head, ...heads } = DOC_HEAD
    void _head
    expect(Object.keys(axes), '軸の名前と並び（順番は 5 つ目）').toEqual(['タブ', '出来事', '結果', '状況', DOC_ORDER_AXIS, '対象'])
    expectAxesMatch(docRest, ours, heads)
    expect(axes.結果[5], '設計書が「外すの 429 はありえない」と書いている').toContain('外すはありえない')
    expect(axes.対象[1]).toContain('204 で同じ状態')
    expect(axes.対象[2]).toContain('戻す：404')
  })

  it('軸の直積は タブ × 出来事 × 結果 × 状況 × 順番 × 対象 のマス。どのマスも、ちょうど 1 行に当たる。どのマスにも当たらない行はない', () => {
    expect(cells).toHaveLength(2 * 2 * 6 * 5 * 3 * 3)
    expect(cells).toHaveLength(1080)
    expect(result.unmatched.map(label), '表にないマス').toEqual([])
    expect(result.multi.map((m) => `${label(m.cell)}：${m.rows.join('・')}`), '2 行に当たるマス').toEqual([])
    expect(result.unusedRows, '使われない行').toEqual([])
  })

  it('ありえないマスと実際に確かめるマスの数（ちょうど）。ありえない行には、どれも理由がある（空でない）', () => {
    // 確かめるマス：（外す 自分の行 5＋別のタブで先に 5・戻す 自分の行 5＋消された 4 の 19 通り）×（読み直さない状況 4×none ＋ 読み直した 1×前・あと 2）6×タブ 2 ＝ 228。実行は 1 マス 1 回
    expect(realCells).toHaveLength(228)
    expect(impossible.size).toBe(852)
    expect(runs).toHaveLength(228)
    for (const r of ROWS.filter((x) => x.name.startsWith('ありえない'))) {
      expect(r.impossible?.trim().length ?? 0, `${r.name} の理由`).toBeGreaterThan(20)
    }
    expect(ROWS.filter((r) => !r.name.startsWith('ありえない') && r.impossible)).toEqual([])
    expect(ROWS.filter((r) => r.impossible)).toHaveLength(ROWS.filter((r) => r.name.startsWith('ありえない')).length)
  })

  it('確かめるマスは、全部の値に当たる（どの値も空振りでない）。タブごとに同じ数', () => {
    for (const axis of ['タブ', '出来事', '結果', '状況', '順番', '対象'] as const)
      for (const v of AXES[axis]) expect(realCells.filter((c) => c[axis] === v).length, `${axis}=${v}`).toBeGreaterThan(0)
    expect(realCells.filter((c) => c.タブ === 'staples')).toHaveLength(114)
    expect(realCells.filter((c) => c.タブ === 'wants')).toHaveLength(114)
    expect(realCells.filter((c) => c.出来事 === 'remove')).toHaveLength(120)
    expect(realCells.filter((c) => c.出来事 === 'restore')).toHaveLength(108)
    // 順番は、読み直した状況のときだけ前・あと（ほかは none）
    expect(realCells.filter((c) => c.順番 !== 'none').every((c) => c.状況 === 'reread')).toBe(true)
    expect(realCells.filter((c) => c.状況 === 'reread' && c.順番 === 'none')).toEqual([])
  })
})

// ---------------------------------------------------------------- 1 マスの実行
const unauthorized = { code: 'unauthorized', detail: MSG.unauthorized }

async function assertRemoveCell(run: Run) {
  const { c, order } = run
  const tab = c.タブ as MineKindTab // 定番・作りたい（種類を持つタブ）
  const kind = kindOfTab(tab)
  const otherTab: MineTab = tab === 'staples' ? 'wants' : 'staples'
  const otherKind = kindOfTab(otherTab)
  const [ev, res, st, tg] = [c.出来事, c.結果, c.状況, c.対象]
  const removing = ev === 'remove'
  const w = mineWorld()
  const rs = seedMineList(w, kind, 3)
  const newest = newestFirst(rs) // [いちばん新しい, 真ん中, いちばん古い]
  const target = newest[1] // 外す・戻すの相手（真ん中の行）
  const targetRecipe = rs.find((r) => r.id === target)!
  const title = targetRecipe.title
  const others = seedMineList(w, otherKind, 2) // もう一方のタブ
  // 別の人（作者）。同じレシピを付けている／付けていない：前の人の返事が、新しい人の状態を書きかえないことを見る
  if (removing) w.api.seedMine(kind, w.owner, targetRecipe)
  const ctx = await openMe(w, tab)
  expect(meRows(ctx, tab), '前提：一覧が出ている').toEqual(newest)

  // ---- 準備
  if (!removing) {
    await removeRow(ctx, kind, target) // 戻すの一言を出す
    expect(meNote(ctx, tab, target), '前提：外したあとの一言が出ている').not.toBeNull()
  }
  if (removing && tg === 'first') w.api.removeMineBehindTheScenes(kind, w.me, targetRecipe) // 別のタブで先に外された
  // 外す×404×読み直しの返事があと：古い返事（外した行がまだある中身）を控えてから消す（404 を成功に数えないと、古い返事で行が戻る＝F4 の確かめ）
  const lateRemoval = removing && res === '404' && st === 'reread' && order === 'after'
  if (res === '404' && !lateRemoval) w.api.removeBehindTheScenes(target) // レシピが消えた（外す：消えた古い画面から・戻す：外したあとに消された）
  // 読み直した一覧に、その行がもうないか（サーバーが先に外していた・レシピが消えた・戻す前なのでまだ戻っていない）
  const rowGoneFromList = res === '404' || (removing && tg === 'first') || (!removing && tg === 'gone')
  if (!removing && tg === 'gone' && res !== '404') w.api.removeBehindTheScenes(target) // 戻す×消された×401（取り直せる）：やり直しが 404 になる
  w.api.clearCalls()

  // ---- 押す（要求は止めておく）
  const gate: Gate = removing ? await pressRemoveHeld(ctx, w.api, kind, target) : await pressRestoreHeld(ctx, w.api, kind, target)
  const calls = () => w.api.mineCalls(kind).length
  const listReads = () => w.api.mineGets(kind)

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
    expect(meRows(ctx, otherTab)).toEqual(newestFirst(others))
  } else if (st === 'reread') {
    // 送っている間に、先頭から読み直す
    if (order === 'before') {
      click(needReload(ctx))
      await settle(8)
      // 読み直した一覧：外すは、サーバーがまだ外していないので行がある（消えたレシピは一覧にない）。戻すは、まだ戻っていないので行がない
      if (removing && !rowGoneFromList) {
        expect(meRows(ctx, tab), '読み直した一覧にも、まだ行がある').toContain(target)
        expect(isDisabled(needRemoveBtn(ctx, tab, target)), '読み直した行の「外す」も、送っている間は押せない').toBe(true)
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
      const head = w.api.hold(isHeadRead(kind))
      click(needReload(ctx))
      await settle(4)
      expect(head.pending, '読み直しの要求が本当に止まっている').toBe(1)
      const stale = w.api.mineBody(kind, w.me) // 押した時点の中身（外す・戻すの成功より古い）
      if (lateRemoval) {
        // 別のタブで先に外されていたときは、古い返事にも行はない（サーバーがもう外している）
        if (tg !== 'first') expect(stale.items.map((i: { id: number }) => i.id), '前提：古い返事には、外す行がまだある').toContain(target)
        w.api.removeBehindTheScenes(target)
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
      gate.respond(429, { code: 'collection_limit', detail: MINE_LIMIT_DETAIL[kind] })
  }
  await settle(12)
  const readsAfterAction = listReads().length
  await finishReread() // 順番「あと」：読み直しの返事が、外す・戻すの返事のあとに届く
  // 成功が確定したか（読み直しの返事を捨てて、読み直し直す）：204・取り直したあとの 204・外すの 404（設計書 2.2 節「外すの失敗」。2026-11-25 にユーザーが A で決定）。
  // 戻すの 404・429・分からないは、成功に数えない
  const success = res === '204' || res === '401r' || (removing && res === '404')

  // ---- 期待
  // 人が変わった：いまの画面に何も混ぜない。新しい人の札で送り直さない
  if (st === 'changed') {
    expect(calls(), `${label(c)}：新しい人の札で送り直さない`).toBe(1)
    expect(everyMeTrace(ctx).filter((t) => t.startsWith('mine-note-')), '前の人の一言を出さない').toEqual([])
    expect(strayMeMessages(ctx), '前の人の失敗の言葉を出さない').toEqual([])
    expect(shownLeftMessages(ctx, kind, [title]), '前の人の返事の「離れた先の一言」も、新しい人の画面に出さない').toEqual([])
    expect(ctx.has(mineRemoved(kind, title)), '前の人の「外しました」を出さない').toBe(false)
    expect(alertText(ctx)).toBe('')
    expect(ctx.path(), 'ログイン画面へ動かさない').toBe(mePath(tab))
    // 新しい人（作者）の状態は変わらない：外すでは付けたまま・戻すでは付いていないまま（レシピが消えたマスは、新しい人の行も消えている）
    if (res !== '404') {
      expect(w.api.mineHas(kind, w.owner, targetRecipe), '新しい人の状態は、前の人の返事で変わらない').toBe(removing)
      if (removing) expect(meRows(ctx, tab), '新しい人の一覧に、同じレシピの行が残る').toContain(target)
      else expect(meRows(ctx, tab)).not.toContain(target)
    }
    return
  }
  // 離れた：離れた先に何も混ぜない（成功の一言も、失敗の言葉も）。要求の数・サーバーの状態は、部品と関係なく決まる
  if (st === 'left') {
    expect(ctx.pathname(), '離れた先のまま（ログイン画面へも動かさない）').toBe(urlOf(w.r2))
    expect(meTraceCount(ctx)).toBe(0)
    expect(ctx.has(mineRemoved(kind, title))).toBe(false)
    // 離れた先の一言（設計書 2.2 節「人が変わった・離れた」。2026-11-25 にユーザーが A で決定）：分からない・404・429 のときだけ、mineLeftMessage と同じ文言（429 は detail）。
    // 成功（204・取り直したあとの 204）・札を取り直せない 401 は出さない。「消された×401（取り直せる）」は、やり直しが 404 になるので 404 と同じ
    const leftRes = res === 'unsure' || res === '404' || res === '429' ? res : res === '401r' && !removing && tg === 'gone' ? '404' : 'none'
    expect(shownLeftMessages(ctx, kind, [title]), `${label(c)}：離れた先の一言`).toEqual(leftMessageFor(leftRes, kind, title))
    expect(strayMeMessages(ctx), 'この画面の中の言い方は出さない（429 の detail だけは、離れた先の一言そのもの）').toEqual(res === '429' ? [MINE_LIMIT_DETAIL[kind]] : [])
    expect(calls()).toBe(res === '401r' ? 2 : 1)
    // サーバー：成功（204・取り直したあとの 204）だけ変わる。外すの 404 は、レシピがないので付いていない
    if (removing) expect(w.api.mineHas(kind, w.me, targetRecipe)).toBe(res === '401n' || res === 'unsure' ? tg !== 'first' : false)
    else expect(w.api.mineHas(kind, w.me, targetRecipe)).toBe(res === '204' || (res === '401r' && tg !== 'gone'))
    return
  }
  if (st === 'tabswitch') {
    if (res === '401n') {
      expect(ctx.pathname(), '取り直せなければ、ログイン画面へ').toBe('/login')
      expect(ctx.query().redirect).toMatch(/^\/me\?tab=(staples|wants)$/)
      expect(calls()).toBe(1)
      return
    }
    expect(meRows(ctx, otherTab), '見えているタブは、そのまま').toEqual(newestFirst(others))
    expect(everyMeTrace(ctx).every((t) => t.startsWith(`mine-row-${otherTab}-`)), 'もとのタブの行・一言が、見えているタブに混ざらない').toBe(true)
    expect(strayMeMessages(ctx)).toEqual([])
    click(tabBtn(ctx, tab))
    await settle(10)
    expect(selectedTabs(ctx)).toEqual([tab])
  } else if (res === '401n') {
    // この画面（here）・読み直した：取り直せなければ、ログイン画面へ。ログイン後に自動では外さない・戻さない
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.query().redirect, '戻る先は同じ /me?tab=…').toBe(mePath(tab))
    expect(calls(), '送り直さない').toBe(1)
    expect(w.api.mineHas(kind, w.me, targetRecipe), 'サーバーは変わらない').toBe(tg !== 'first' && removing ? true : false)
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
      expect(meRows(ctx, tab), '行を外す。ほかの行は残る').toEqual(restSame(newest))
      expect(noteText(ctx, tab, target)).toContain(squash(mineRemoved(kind, title)))
      expect(needRestoreBtn(ctx, tab, target)).not.toBeNull()
      expect(w.api.mineHas(kind, w.me, targetRecipe), 'サーバーでも外れている').toBe(false)
      expect(strayMeMessages(ctx)).toEqual([])
    } else if (res === '404') {
      expect(meRows(ctx, tab), '消えたレシピの行を外す').toEqual(restSame(newest))
      expect(noteText(ctx, tab, target)).toContain(squash(MINE_RECIPE_GONE))
      expect(restoreBtn(ctx, tab, target), '「戻す」は出さない').toBeNull()
      expect(noteText(ctx, tab, target), '「外しました」とは言わない').not.toContain(squash(mineRemoved(kind, title)))
    } else if (st === 'reread' && rowGoneFromList) {
      // 結果が分からない × 別のタブで先に外されていた × 読み直した：読み直した一覧（サーバーのいまの中身）に行がないので、
      // 行も一言も出さない（外れているのが事実。結果が分からない一言を、ない行に付けない）
      expect(meRows(ctx, tab), '読み直した一覧のとおり、行はない').toEqual(restSame(newest))
      expect(meNotes(ctx, tab), '戻すの一言は出さない').toEqual([])
      expect(strayMeMessages(ctx), '行のない一言を出さない').toEqual([])
      expect(w.api.mineHas(kind, w.me, targetRecipe), '別のタブで外したまま').toBe(false)
    } else {
      // 結果が分からない：行は残り、行の中に一言。押す前の状態に戻って、もう一度押せる。サーバーは変わらない（別のタブで先に外されていれば、外れたまま）
      expect(meRows(ctx, tab), '外れたか分からないので、行は残す').toContain(target)
      expect(rowText(ctx, tab, target)).toContain(squash(mineUnsure(kind, false)))
      expect(rowText(ctx, tab, target)).not.toContain('できませんでした')
      expect(isDisabled(needRemoveBtn(ctx, tab, target)), 'もう一度押せる').toBe(false)
      expect(meNotes(ctx, tab), '外せていないので、戻すの一言は出さない').toEqual([])
      expect(w.api.mineHas(kind, w.me, targetRecipe)).toBe(tg !== 'first')
    }
    // 順番「あと」で成功したときは、読み直しの返事（外した行がまだある古い中身）を捨てて、読み直し直している
    if (st === 'reread' && order === 'after' && success) expect(listReads().length - readsAfterAction, '読み直し直すのは 1 回だけ').toBe(1)
    if (st === 'reread' && order === 'after' && success) expect(meRows(ctx, tab), '外した行を、古い中身で生き返らせない').not.toContain(target)
    return
  }
  // 戻す。「消された×401（取り直せる）」は、取り直してやり直した戻すが 404 になる（消えたレシピは戻せない）ので、404 と同じ終わり方
  const restoreEnd = tg === 'gone' && res === '401r' ? '404' : res
  if (restoreEnd === '204' || restoreEnd === '401r') {
    expect(meNote(ctx, tab, target), '一言が消える').toBeNull()
    expect(meRows(ctx, tab), '先頭から読み直した一覧：戻した行が先頭').toEqual(serverHead(w.api, kind, w.me))
    expect(meRows(ctx, tab)[0]).toBe(target)
    expect(w.api.mineHas(kind, w.me, targetRecipe)).toBe(true)
    // 順番：前なら、読み直しのあとに戻すが成功して、もう 1 回読み直す（合計 2 回）。あとなら、あとから始まった読み直しが勝ち、古い返事は捨てる
    if (st === 'reread') expect(meRows(ctx, tab), '古い中身（戻す前）で上書きしない').toContain(target)
  } else if (restoreEnd === '404') {
    expect(noteText(ctx, tab, target)).toContain(squash(MINE_RECIPE_GONE))
    expect(restoreBtn(ctx, tab, target), '「戻す」は消す').toBeNull()
    expect(noteText(ctx, tab, target), '外しました の文は置きかえる').not.toContain(squash(mineRemoved(kind, title)))
    expect(meRows(ctx, tab)).not.toContain(target)
  } else if (res === 'unsure') {
    expect(noteText(ctx, tab, target)).toContain(squash(MINE_RESTORE_UNSURE))
    expect(isDisabled(needRestoreBtn(ctx, tab, target)), 'もう一度押せる').toBe(false)
    expect(meRows(ctx, tab), '戻せたか分からないので、一覧には戻さない').not.toContain(target)
    expect(w.api.mineHas(kind, w.me, targetRecipe)).toBe(false)
  } else {
    expect(noteText(ctx, tab, target), 'detail をそのまま').toContain(squash(MINE_LIMIT_DETAIL[kind]))
    expect(noteText(ctx, tab, target), '「分かりません」を付けない').not.toContain('分かりません')
    expect(meRows(ctx, tab)).not.toContain(target)
    expect(w.api.mineHas(kind, w.me, targetRecipe)).toBe(false)
  }
}

describe('全マスの表：確かめるマスを 1 つずつ画面で実行する', () => {
  it.each(runs.map((r) => [r.name, r] as const))('%s', async (_name, run) => {
    await assertRemoveCell(run)
  })
})
