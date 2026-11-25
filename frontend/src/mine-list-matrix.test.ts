// 第 3 段階 3-3 の ②-1（画面）：マイ記録（`/me`）の一覧の全マスの表（読み込み・読み進め。SC99・SC100・SC103）。
// 決まりの本体は docs/screen-design-stage3.md の 2.2 節の「マイ記録の一覧の全マスの表」と「読み進め」「外す」「戻す」「人が変わった・離れた」、
// 2.1 節「読み直しの返事と、なるほど・消すの成功の順番」「読み進めの全マスの表」（遅れた返事の判定は src/tipsLoadGuard.ts の judgeReply と同じ）。
// CLAUDE.md の 4 節の 8（状態を持つ作りは、最初に全マスの表を作り、設計書と 1 マスずつ突き合わせ、表にないマスが落ちるテストにする）。
// 雛形：tips-matrix.test.ts の「読み進めの全マスの表」。部品は src/testing/matrixRows.ts（軸の直積・マスを行の表のちょうど 1 行に当てる）。
// 作り（マスの数・ありえないマスの数は、describe の toBe がちょうどで縛る。ここには書かない）：
//  1. 軸の直積を自動で作り、設計書の表（題で matrixAxesAfter が読む）の軸と、1 つずつ突き合わせる（設計書に値が増えたら落ちる）。
//  2. 各マスを、行の表のちょうど 1 行に当てる（どの行にも当たらない・2 行に当たる・どのマスにも当たらない行があれば落ちる）。
//  3. 「ありえない」の行は理由つき（黙って除かない）。ありえないマスは、実行しない。
//  4. ありえなくないマスを、1 つずつ画面で実行して確かめる（assertListCell）。待つのは合図（gate）で。返事の「成功より古い中身」は fakeApi.mineBody で控える。
// 「外す・戻すの成功との順番」は、一覧を読む返事が、外すの成功の前に届くか・あとに届くか（あとなら、外した行を出さず、先頭から 1 回だけ読み直す）。
// 実装の画面がまだ無い間は、実行するマスが全部落ちる（落ちるテストを先に）。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { mountAt, settle, click, isDisabled, squash } from './testing/harness'
import { MSG, type Gate } from './testing/fakeApi'
import { sectionOf, matrixAxesAfter } from './testing/tipsDoc'
import { crossProduct, classify, type Cell, type Row } from './testing/matrixRows'
import { runEmptied } from './testing/mineEmptyScenes'
import {
  mineWorld, seedMineList, newestFirst, openMe, mePath, kindOfTab, tabBtn, meRows, meNote, needMore, needReload, needRestoreBtn, moreBtn, retryBtns, isHeadRead, isMoreRead, pressRemoveHeld,
  removeRow, serverHead, logoutInPlace, everyMeTrace, strayMeMessages, meTraceCount, panelHas, restoreBtn, selectedTabs, urlOf, noteText, type MineTab,
} from './testing/mineScenes'
import { MINE_MORE_FAIL, MINE_RECIPE_GONE, mineLoadFail, type MineKindTab } from './mineText'

const doc = readFileSync(`${__dirname}/../../docs/screen-design-stage3.md`, 'utf8')
const sec22 = sectionOf(doc, '## 2.2 ')

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

// ---------------------------------------------------------------- 軸（設計書の「軸 | 値」の表と 1 つずつ突き合わせる）
const AXES = {
  タブ: ['staples', 'wants'],
  読み方: ['open', 'more', 'head', 'moreFailHead'],
  結果: ['ok', 'fail', 'expired'],
  状況: ['as_is', 'changed', 'overlap', 'left', 'tabswitch', 'during_head', 'login', 'emptied', 'emptied_left'],
  順番: ['none', 'before', 'after'],
} as const
/** 設計書の値の頭の文字（設計書の値は、この文字で始まる） */
const DOC_HEAD: Record<keyof typeof AXES, readonly string[]> = {
  タブ: ['自分の定番', '作りたい'],
  読み方: ['開く', '続き（', '先頭から（', '続きの失敗のあとの先頭から'],
  結果: ['成功', '失敗', '札切れ'],
  状況: [
    'そのまま',
    '人が変わった',
    '別の読み直しが重なった',
    '離れた',
    'タブを替えた',
    '読み直し中の続き',
    '同じ画面のまま別の人がログイン',
    '全件外して空（続きあり）',
    '全件外して空で、続きを自動で読んでいる間に離れた',
  ],
  順番: ['外す', '返事が外す／戻すの成功の前', '返事が外す／戻すの成功のあと'],
}
/**
 * 設計書の「順番」の最初の値は「外す・戻すの成功なし」（1 つの値）だが、値を「・」で区切って読む部品（tipsDoc.ts の matrixAxesAfter）では
 * 「外す」「戻すの成功なし」の 2 つに割れる（報告の「設計書の直し」：「外す／戻すの成功なし」と書けば割れない）。割れた 2 つを 1 つに戻してから比べる。
 * すでに割れない書き方なら、そのまま通す
 */
function joinSplitFirst(values: string[]): string[] {
  return values[0] === '外す' && values[1] === '戻すの成功なし' ? [`${values[0]}・${values[1]}`, ...values.slice(2)] : values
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
const ALL_M = ['open', 'more', 'head', 'moreFailHead']
/** 一覧に行がすでにある読み方（開く以外） */
const LISTY = ['more', 'head', 'moreFailHead']
const RES2 = ['ok', 'fail']
const ALL_R = ['ok', 'fail', 'expired']
const BA = ['before', 'after']
const ROWS: Row[] = [
  // ---- そのまま
  { name: 'そのまま×全部の読み方×成功・失敗×成功なし', m: { 状況: ['as_is'], 読み方: ALL_M, 結果: RES2, 順番: ['none'] } },
  { name: 'そのまま×続き・先頭から×成功・失敗×成功との順番', m: { 状況: ['as_is'], 読み方: LISTY, 結果: RES2, 順番: BA } },
  {
    name: 'ありえない：開く×成功との順番',
    m: { 状況: ['as_is'], 読み方: ['open'], 結果: RES2, 順番: BA },
    impossible: '最初の読み込みが返るまで、そのタブには行がなく「外す」「戻す」を押せない。外す・戻すの成功が、最初の読み込みの返事の前後に確定することがない（別のタブの成功は、このタブの一覧に関わらない）',
  },
  { name: 'そのまま×札切れ×成功なし', m: { 状況: ['as_is'], 読み方: ALL_M, 結果: ['expired'], 順番: ['none'] } },
  {
    name: 'ありえない：札切れ×成功との順番',
    m: { 状況: ['as_is'], 読み方: ALL_M, 結果: ['expired'], 順番: BA },
    impossible: '札切れ（取り直しもだめ）は、ログイン画面へ移って部品が外れる。そのあとの外す・戻すの成功の返事は「離れたあとの返事」で、順番は結果に効かない（「離れた」のマスと、判定の関数の表 tipsLoadGuard.test.ts で確かめる）',
  },
  // ---- 人が変わった
  { name: '人が変わった×全部の読み方×成功・失敗×成功なし', m: { 状況: ['changed'], 読み方: ALL_M, 結果: RES2, 順番: ['none'] } },
  {
    name: 'ありえない：人が変わった×成功との順番',
    m: { 状況: ['changed'], 読み方: ALL_M, 結果: ALL_R, 順番: BA },
    impossible: '人が変わったときは、その返事（成功も失敗も）をもとから捨てる。外す・戻すの成功との順番は結果に効かない（順番は「そのまま」のマスで確かめる。2.1 節の読み進めの表と同じ扱い）',
  },
  {
    name: 'ありえない：人が変わった×札切れ',
    m: { 状況: ['changed'], 読み方: ALL_M, 結果: ['expired'], 順番: ['none'] },
    impossible: 'ログアウトのあとに届く返事が 401 になるのは当たり前で、「札切れ」と「人が変わった」の区別がつかない。どちらも前の人の行を出さず、出ていくだけ（「人が変わった×失敗」と同じ見え方）',
  },
  // ---- 別の読み直しが重なった
  { name: '重なった×続き・先頭から×成功・失敗×成功なし', m: { 状況: ['overlap'], 読み方: LISTY, 結果: RES2, 順番: ['none'] } },
  {
    name: 'ありえない：重なった×開く',
    m: { 状況: ['overlap'], 読み方: ['open'] },
    impossible: '最初の読み込みの間は、そのタブに「先頭から読み直す」も「戻す」もなく、2 本目の先頭からの読み直しを始められない',
  },
  {
    name: 'ありえない：重なった×成功との順番',
    m: { 状況: ['overlap'], 読み方: LISTY, 結果: RES2, 順番: BA },
    impossible: '重なったときは、古いほうの返事をもとから捨てる（あとから始まった読み直しが結果を出す）。外す・戻すの成功との順番は効かない（「そのまま」のマスで確かめる）',
  },
  {
    name: 'ありえない：重なった×札切れ',
    m: { 状況: ['overlap'], 読み方: LISTY, 結果: ['expired'] },
    impossible: '札切れはログイン画面へ移って部品が外れる。重なっていたもう 1 本の返事は「離れたあとの返事」になり、「離れた」のマスで確かめる',
  },
  // ---- 離れた
  { name: '離れた×全部の読み方×成功・失敗・札切れ×成功なし', m: { 状況: ['left'], 読み方: ALL_M, 結果: ALL_R, 順番: ['none'] } },
  {
    name: 'ありえない：離れた×成功との順番',
    m: { 状況: ['left'], 読み方: ALL_M, 結果: ALL_R, 順番: BA },
    impossible: '離れたあとの返事（成功も失敗も）は、もとから捨てる。外す・戻すの成功との順番は効かない（「そのまま」のマスで確かめる）',
  },
  // ---- タブを替えた
  { name: 'タブを替えた×全部の読み方×成功・失敗×成功なし', m: { 状況: ['tabswitch'], 読み方: ALL_M, 結果: RES2, 順番: ['none'] } },
  { name: 'タブを替えた×続き・先頭から×成功・失敗×成功との順番', m: { 状況: ['tabswitch'], 読み方: LISTY, 結果: RES2, 順番: BA } },
  {
    name: 'ありえない：タブを替えた×開く×成功との順番',
    m: { 状況: ['tabswitch'], 読み方: ['open'], 結果: RES2, 順番: BA },
    impossible: '最初の読み込みが返るまで、そのタブには行がなく「外す」「戻す」を押せない（そのままの「開く×成功との順番」と同じ理由）',
  },
  {
    name: 'ありえない：タブを替えた×札切れ',
    m: { 状況: ['tabswitch'], 読み方: ALL_M, 結果: ['expired'] },
    impossible: '札切れはログイン画面へ移る（タブを替えても替えなくても同じ。戻る先が、いまの fullPath になるだけ）。「そのまま×札切れ」のマスで確かめる',
  },
  // ---- 読み直し中の続き
  { name: '読み直し中の続き×続き×成功・失敗×成功なし', m: { 状況: ['during_head'], 読み方: ['more'], 結果: RES2, 順番: ['none'] } },
  {
    name: 'ありえない：読み直し中の続き×続き×成功との順番・札切れ',
    m: { 状況: ['during_head'], 読み方: ['more'], 結果: ALL_R, 順番: BA },
    impossible: '読み直している間の「もっと見る」は押せず、続きの要求を送らないので、続きの返事と成功の順番がない。先頭からの読み直しと成功の順番は「そのまま」のマスで確かめる',
  },
  {
    name: 'ありえない：読み直し中の続き×続き×札切れ×成功なし',
    m: { 状況: ['during_head'], 読み方: ['more'], 結果: ['expired'], 順番: ['none'] },
    impossible: '読み直し中の続きは要求を送らないので、続きの札切れがない（先頭からの札切れは「そのまま×札切れ」で確かめる）',
  },
  {
    name: 'ありえない：読み直し中の続き×続き以外',
    m: { 状況: ['during_head'], 読み方: ['open', 'head', 'moreFailHead'] },
    impossible: '読み直し中の続きは、読み方が「続き」のときだけ。先頭から読み直している間は「先頭から読み直す」も押せず（2 回押しは 1 回）、重ねて押せない。最初の読み込みの間には「もっと見る」がない',
  },
  // ---- 全件外して空・続きあり（指摘 4。設計書 2.2 節「読み進め」の末尾）
  { name: '全件外して空（続きあり）×開く×成功・失敗・札切れ×成功なし', m: { 状況: ['emptied', 'emptied_left'], 読み方: ['open'], 結果: ALL_R, 順番: ['none'] } },
  {
    name: 'ありえない：全件外して空×開く×成功との順番',
    m: { 状況: ['emptied', 'emptied_left'], 読み方: ['open'], 結果: ALL_R, 順番: BA },
    impossible: "続きの自動読みは、外す・戻すの成功が確定した「あと」に要求を出す（全件外して空になった結果、読み始める）ので、返事の前に成功が確定する場面がない。成功のあとに届く返事の扱いは「そのまま」のマスで確かめる",
  },
  {
    name: 'ありえない：全件外して空×開く以外の読み方',
    m: { 状況: ['emptied', 'emptied_left'], 読み方: LISTY },
    impossible: "全件外して空になる形は、読み方によらず MineTabPanel の同じ 1 つの判定を通る。読み方「開く」（先頭の 20 件を出したあとに全部外す）のマスで確かめる",
  },
  // ---- 同じ画面のまま別の人がログイン
  {
    name: 'ありえない：同じ画面のまま別の人がログイン',
    m: { 状況: ['login'] },
    impossible:
      '同じ画面のままログインする道が製品にない（ログインはログイン画面＝別のルートへ移って行うので部品が外れる＝「離れた」。別のタブとの同期もない）。念のための守りは、mine-page.test.ts の手書きの場面（loginInPlace）で確かめる',
  },
]
const label = (c: Cell) => `${c.タブ}×${c.読み方}×${c.結果}×${c.状況}×${c.順番}`
const cells = crossProduct(AXES as unknown as Record<string, readonly string[]>)
const result = classify(cells, ROWS)
const impossible = new Set(ROWS.filter((r) => r.impossible).flatMap((r) => result.byRow.get(r.name)!.map(label)))
const realCells = cells.filter((c) => !impossible.has(label(c)))

describe('全マスの表：軸と行（検査の部品と表そのものの確かめ）', () => {
  it('部品：割れた「順番」の最初の値だけを 1 つに戻す（悪い例の表。すでに割れない書き方なら、そのまま）', () => {
    expect(joinSplitFirst(['外す', '戻すの成功なし', 'あ', 'い'])).toEqual(['外す・戻すの成功なし', 'あ', 'い'])
    expect(joinSplitFirst(['外す／戻すの成功なし', 'あ', 'い'])).toEqual(['外す／戻すの成功なし', 'あ', 'い'])
    expect(joinSplitFirst(['外す', 'あ'])).toEqual(['外す', 'あ'])
    expect(joinSplitFirst([])).toEqual([])
  })

  it('設計書の軸の表（5 つの軸）と、ここの軸の値が、1 つずつ同じ（値が増える・減る・並びがちがうと落ちる）', () => {
    const axes = matrixAxesAfter(sec22, 'マイ記録の一覧の全マスの表')
    expectAxesMatch({ ...axes, 順番: joinSplitFirst(axes.順番 ?? []) }, AXES, DOC_HEAD)
    // ありえない状況の説明（設計書の状況の値の中にある）と、ここの理由が同じものを指している
    expect(axes.状況[6]).toContain('ありえない')
    expect(axes.状況[1]).toContain('同じ画面のままログアウト')
    expect(axes.状況[5]).toContain('続きのときだけ')
    expect(axes.状況[7], '全件外して空の説明が、続きの自動読みと書いている').toContain('続きを自動で')
  })

  it('軸の直積は タブ × 読み方 × 結果 × 状況 × 順番 のマス。どのマスも、ちょうど 1 行に当たる。どのマスにも当たらない行はない', () => {
    expect(cells).toHaveLength(2 * 4 * 3 * 9 * 3)
    expect(cells).toHaveLength(648)
    expect(result.unmatched.map(label), '表にないマス').toEqual([])
    expect(result.multi.map((m) => `${label(m.cell)}：${m.rows.join('・')}`), '2 行に当たるマス').toEqual([])
    expect(result.unusedRows, '使われない行').toEqual([])
  })

  it('ありえないマスと実際に確かめるマスの数（ちょうど）。ありえない行には、どれも理由がある（空でない）', () => {
    // 確かめるマス（タブごと）：そのまま 8＋12＋4・人が変わった 8・重なった 6・離れた 12・タブを替えた 8＋12・読み直し中の続き 2・全件外して空 3＋3 ＝ 78 ×タブ 2
    expect(realCells).toHaveLength(156)
    expect(impossible.size).toBe(492)
    for (const r of ROWS.filter((x) => x.name.startsWith('ありえない'))) {
      expect(r.impossible?.trim().length ?? 0, `${r.name} の理由`).toBeGreaterThan(20)
    }
    // 対：ありえない行以外の行は、理由を持たない（確かめる行に「ありえない」が混ざらない）
    expect(ROWS.filter((r) => !r.name.startsWith('ありえない') && r.impossible)).toEqual([])
    expect(ROWS.filter((r) => r.impossible)).toHaveLength(ROWS.filter((r) => r.name.startsWith('ありえない')).length)
  })

  it('確かめるマスは、タブ・読み方・結果・順番の全部の値に当たる（どの値も空振りでない）。状況「同じ画面のまま別の人がログイン」だけは、確かめるマスがちょうど 0', () => {
    for (const axis of ['タブ', '読み方', '結果', '状況', '順番'] as const)
      for (const v of AXES[axis]) {
        const n = realCells.filter((c) => c[axis] === v).length
        if (v === 'login') expect(n, `${axis}=${v}`).toBe(0)
        else expect(n, `${axis}=${v}`).toBeGreaterThan(0)
      }
    // タブごとにちょうど同じ数（片方のタブだけ確かめて、もう片方が抜ける形を落とす）
    expect(realCells.filter((c) => c.タブ === 'staples')).toHaveLength(78)
    expect(realCells.filter((c) => c.タブ === 'wants')).toHaveLength(78)
    // 「開く」は、成功との順番を持たない（ありえない）・札切れ以外の全部の状況で確かめる
    expect(realCells.filter((c) => c.読み方 === 'open' && c.順番 !== 'none')).toEqual([])
  })
})

// ---------------------------------------------------------------- 1 マスの実行
const unauthorized = { code: 'unauthorized', detail: MSG.unauthorized }

/** del404＝順番「あと」の外すが 204 でなく 404（レシピが消えていた）で終わる変種。404 も成功に数えるので、結果は 204 のときと同じ（外した行を古い返事で戻さない） */
async function assertListCell(c: Cell, del404 = false) {
  const tab = c.タブ as MineKindTab // 定番・作りたい（種類を持つタブ）
  // 全件外して空・続きあり：20 件を全部外し、続きを自動で 1 回読む（部品は testing/mineEmptyScenes.ts。4 つのタブで同じ）
  if (c.状況 === 'emptied' || c.状況 === 'emptied_left') return runEmptied(tab, c.結果 === 'ok' ? 'ok' : c.結果 === 'fail' ? 'fail' : 'expired', c.状況 === 'emptied_left')
  const kind = kindOfTab(tab)
  const otherTab: MineTab = tab === 'staples' ? 'wants' : 'staples'
  const otherKind = kindOfTab(otherTab)
  const [m, r, st, o] = [c.読み方, c.結果, c.状況, c.順番]
  const w = mineWorld()
  const rs = seedMineList(w, kind, 45) // 1 ページ目 20・2 ページ目 20・3 ページ目 5
  const newest = newestFirst(rs)
  const others = seedMineList(w, otherKind, 3) // もう一方のタブ（見えているタブに混ざらないことの確認）
  const target = newest[0] // 1 ページ目のいちばん上の行（外す・戻すの相手）
  const targetRecipe = rs[rs.length - 1]
  const headReads = () => w.api.mineGets(kind).filter((q) => q.query.before === undefined).length

  // ---- 読み直し中の続き（先頭からの読み直しと続きの両方を止める）
  if (st === 'during_head') {
    const ctx = await openMe(w, tab)
    const gHead = w.api.hold(isHeadRead(kind))
    const gMore = w.api.hold(isMoreRead(kind))
    click(needReload(ctx))
    await settle(6)
    expect(gHead.pending, '読み直しの要求が本当に止まっている').toBe(1)
    expect(isDisabled(needMore(ctx)), '読み直している間は「もっと見る」を押せない').toBe(true)
    click(needMore(ctx))
    await settle(4)
    expect(gMore.pending, '続きの要求は送らない').toBe(0)
    // 別のタブで付け直された：目印（20 番目の行）より上の行が、先頭へ動く（古い目印で続きを読むと、1 件抜けてずれる場面）
    const moved = rs.find((x) => x.id === newest[5])!
    w.api.removeMineBehindTheScenes(kind, w.me, moved)
    w.api.seedMine(kind, w.me, moved)
    if (r === 'ok') gHead.releaseAll()
    else gHead.fail()
    await settle(8)
    gMore.remove()
    const withBefore = () => w.api.mineGets(kind).filter((q) => q.query.before !== undefined).length
    if (r === 'ok') {
      expect(meRows(ctx, tab), '先頭からの読み直しの結果だけ（古い目印の続きは混ざらない）').toEqual(serverHead(w.api, kind, w.me, 20))
      expect(isDisabled(needMore(ctx)), '読み終えたら、また押せる').toBe(false)
      click(needMore(ctx)) // 対：読み終えてから押す続きは、新しい目印で読む（抜けがない）
      await settle(8)
      expect(meRows(ctx, tab), '先頭 40 件の全順番（20 番目の次の行も抜けない）').toEqual(serverHead(w.api, kind, w.me, 40))
      expect(withBefore(), '続きの要求は、読み終えてから押した 1 回だけ').toBe(1)
    } else {
      expect(panelHas(ctx, mineLoadFail(tab))).toBe(true)
      expect(retryBtns(ctx)).toHaveLength(1)
      expect(meRows(ctx, tab)).toEqual([])
      expect(withBefore(), '読み直している間に続きを送っていない').toBe(0)
    }
    return
  }

  // ---- 読み始める（返事は止めておく）
  let ctx: Awaited<ReturnType<typeof openMe>>
  let gate: Gate
  const needRestore = st === 'overlap' && (m === 'head' || m === 'moreFailHead') // 2 本目の先頭からの読み直しは、戻すの成功で始める
  if (m === 'open') {
    ctx = await mountAt('/', { api: w.api, user: w.me })
    gate = w.api.hold(isHeadRead(kind))
    await ctx.router.push(mePath(tab))
    await settle(6)
  } else {
    ctx = await openMe(w, tab)
    if (needRestore) await removeRow(ctx, kind, target) // 戻すの一言を出しておく
    if (m === 'head') {
      click(needMore(ctx))
      await settle(8)
    }
    if (m === 'moreFailHead') {
      const down = w.api.networkDown(isMoreRead(kind))
      click(needMore(ctx))
      await settle(8)
      down.remove()
      expect(panelHas(ctx, MINE_MORE_FAIL), '前提：続きが失敗している').toBe(true)
    }
    gate = w.api.hold(m === 'more' ? isMoreRead(kind) : isHeadRead(kind))
    click(m === 'more' ? needMore(ctx) : needReload(ctx))
    await settle(6)
  }
  expect(gate.pending, '読み込みの要求が本当に止まっている').toBe(1)
  const held = gate.requests[0]
  // 返事（成功）の中身：読み始めた時点の中身（外す・戻すの成功より古い）
  const stale = w.api.mineBody(kind, w.me, held.query.before)
  // 順番の軸：外す（要求は止めておき、返事の前か・あとかで成功を確定させる）
  const del = o !== 'none' ? await pressRemoveHeld(ctx, w.api, kind, target) : null

  // ---- 状況
  if (st === 'changed') await logoutInPlace(ctx)
  else if (st === 'left') {
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
  } else if (st === 'tabswitch') {
    click(tabBtn(ctx, otherTab))
    await settle(8)
    expect(meRows(ctx, otherTab), '替えた先のタブは、自分の一覧').toEqual(newestFirst(others))
    expect(selectedTabs(ctx)).toEqual([otherTab])
  } else if (st === 'overlap') {
    if (m === 'more') click(needReload(ctx)) // 続きを待っている間に、先頭からの読み直し
    else click(needRestoreBtn(ctx, tab, target)) // 先頭から読んでいる間に、戻すの成功で 2 本目の先頭からの読み直し
    await settle(10)
    expect(meRows(ctx, tab), '前提：あとから始まった先頭からの読み直しの結果').toEqual(serverHead(w.api, kind, w.me, 20))
  }

  // ---- 返事（順番「あと」は、外すの成功を先に確定させる）
  const readsBefore = w.api.mineGets(kind).length
  if (o === 'after') {
    // 外すの 404 も「成功が確定した」に数える（2026-11-25 にユーザーが A で決定）。レシピは、古い返事を控えたあとに消す
    if (del404) {
      w.api.removeBehindTheScenes(target)
      del!.respond(404, { code: 'not_found', detail: MSG.notFound })
    } else del!.release()
    await settle(8)
  }
  const headsBeforeAnswer = headReads()
  if (r === 'ok') gate.respond(200, stale)
  else if (r === 'fail') gate.fail()
  else {
    w.api.revokeAllSessions() // 取り直しもだめ
    gate.respond(401, unauthorized)
  }
  await settle(10)
  if (o === 'before') {
    del!.release()
    await settle(8)
  }
  const headsAfterAnswer = headReads() - headsBeforeAnswer

  // ---- 期待
  // 札切れ（取り直しもだめ）：ログイン画面へ（戻る先は fullPath）。読み直しを繰り返さない。離れたあとなら、動かさない
  if (r === 'expired') {
    if (st === 'left') {
      expect(ctx.pathname(), '離れたあとの札切れで、ログイン画面へ動かさない').toBe(urlOf(w.r2))
      expect(meTraceCount(ctx)).toBe(0)
    } else {
      expect(ctx.pathname()).toBe('/login')
      expect(ctx.query().redirect, '戻る先は同じ /me?tab=…').toBe(mePath(tab))
    }
    // 読み直しを繰り返さない：ログイン画面へ移ったあと、読む要求が増え続けない（人がいなくなったための 1 回の読み直しまでは許す。離れたあとは 1 回も増やさない）
    const settled = w.api.mineGets(kind).length
    await settle(20)
    expect(w.api.mineGets(kind), '読む要求が増え続けない').toHaveLength(settled)
    if (st === 'left') expect(settled, '離れたあとの返事で、読み直さない').toBe(readsBefore)
    else expect(settled - readsBefore, '札切れのあとの読み直しは、多くて 1 回').toBeLessThanOrEqual(1)
    return
  }

  if (st === 'changed') {
    // 人が変わった：前の人の行・返事（成功も失敗も）を出さない
    expect(everyMeTrace(ctx), '前の人の行・一言が出ていない').toEqual([])
    expect(strayMeMessages(ctx)).toEqual([])
    return
  }
  if (st === 'left') {
    expect(ctx.pathname()).toBe(urlOf(w.r2))
    expect(meTraceCount(ctx), '離れた先に /me の部品はない').toBe(0)
    expect(strayMeMessages(ctx), '離れた先に、読み込みの失敗の言葉を混ぜない').toEqual([])
    expect(w.api.mineGets(kind), '返事のあとに読み直さない').toHaveLength(readsBefore)
    // 対（A→B→A）：戻ると、新しい画面は最初の 20 件。離れたあとに届いた返事は混ざっていない
    await ctx.router.push(mePath(tab))
    await settle(10)
    expect(meRows(ctx, tab)).toEqual(newest.slice(0, 20))
    return
  }
  if (st === 'overlap') {
    expect(meRows(ctx, tab), '古い返事（成功も失敗も）を混ぜない。あとから始まった読み直しの結果のまま').toEqual(serverHead(w.api, kind, w.me, 20))
    expect(panelHas(ctx, MINE_MORE_FAIL)).toBe(false)
    expect(panelHas(ctx, mineLoadFail(tab))).toBe(false)
    expect(retryBtns(ctx)).toHaveLength(0)
    if (needRestore) expect(meNote(ctx, tab, target), '戻した行の一言は消えている').toBeNull()
    expect(meRows(ctx, tab)[0], needRestore ? '戻した行が先頭' : '先頭の行').toBe(needRestore ? target : newest[0])
    return
  }
  if (st === 'tabswitch') {
    // 見えているタブ（もう一方）には、もとのタブの返事が混ざらない
    expect(meRows(ctx, otherTab)).toEqual(newestFirst(others))
    expect(everyMeTrace(ctx).every((t) => t.startsWith(`mine-row-${otherTab}-`)), '見えているタブに、もとのタブの行・一言が混ざらない').toBe(true)
    expect(strayMeMessages(ctx)).toEqual([])
    click(tabBtn(ctx, tab))
    await settle(10)
    expect(selectedTabs(ctx)).toEqual([tab])
  }

  // ---- そのまま・タブを替えて戻した（もとのタブの返事は、もとのタブの状態に入っている）
  const base = m === 'more' ? newest.slice(0, 40) : newest.slice(0, 20)
  const rows = meRows(ctx, tab)
  if (o === 'after') {
    // 成功のあとに届いた返事（成功も失敗も）は、使わずに捨てて、先頭から 1 回だけ読み直す。外した行を出さない
    expect(rows, '先頭から読み直し直した 1 ページ目（外した行を出さない）').toEqual(serverHead(w.api, kind, w.me, 20))
    expect(rows).not.toContain(target)
    expect(panelHas(ctx, MINE_MORE_FAIL)).toBe(false)
    expect(panelHas(ctx, mineLoadFail(tab))).toBe(false)
    expect(retryBtns(ctx)).toHaveLength(0)
    expect(headsAfterAnswer, '読み直し直すのは 1 回だけ').toBe(1)
    if (del404) expect(noteText(ctx, tab, target), '外すの 404 の一言（「このレシピは削除されました」）は、読み直しで消えない').toContain(squash(MINE_RECIPE_GONE))
    else expect(restoreBtn(ctx, tab, target), '外した行の一言（戻す）は、読み直しで消えない').not.toBeNull()
    expect(w.api.mineHas(kind, w.me, targetRecipe)).toBe(false)
    return
  }
  const removed = o === 'before'
  const without = (ids: number[]) => (removed ? ids.filter((id) => id !== target) : ids)
  expect(headsAfterAnswer, '読み直し直さない').toBe(0)
  if (r === 'ok') {
    expect(rows, m === 'more' ? '続きの成功は行を足す' : '先頭からの成功は 20 件に閉じる').toEqual(without(base))
    expect(panelHas(ctx, MINE_MORE_FAIL)).toBe(false)
    expect(panelHas(ctx, mineLoadFail(tab))).toBe(false)
    expect(retryBtns(ctx)).toHaveLength(0)
  } else if (m === 'more') {
    expect(rows, '続きの失敗は、すでに出した行を残す').toEqual(without(newest.slice(0, 20)))
    expect(panelHas(ctx, MINE_MORE_FAIL)).toBe(true)
    expect(retryBtns(ctx)).toHaveLength(1)
    expect(panelHas(ctx, mineLoadFail(tab))).toBe(false)
  } else {
    expect(rows, '先頭からの失敗は、行を消す').toEqual([])
    expect(panelHas(ctx, mineLoadFail(tab))).toBe(true)
    expect(retryBtns(ctx)).toHaveLength(1)
    expect(panelHas(ctx, MINE_MORE_FAIL)).toBe(false)
  }
  if (removed) {
    expect(rows).not.toContain(target)
    expect(w.api.mineHas(kind, w.me, targetRecipe), 'サーバーでは外れている').toBe(false)
    // 一覧が読めている（行が出ている）ときは、外した一言も出る
    if (r === 'ok' || m === 'more') expect(restoreBtn(ctx, tab, target)).not.toBeNull()
  } else {
    expect(w.api.mineHas(kind, w.me, targetRecipe), '外していないので、サーバーは変わらない').toBe(true)
  }
  expect(moreBtn(ctx) === null || !isDisabled(moreBtn(ctx)!), '読み終えたあと、「もっと見る」は押せる').toBe(true)
}

// 外すの 404 の変種（順番「あと」。そのまま×成功・失敗×続き・先頭から）：外す・戻すの 204 と同じ結果になる（2026-11-25 にユーザーが A で決定）
const del404Cells = realCells.filter((c) => c.状況 === 'as_is' && c.順番 === 'after' && c.結果 !== 'expired')
describe('全マスの表の「順番：あと」を、外すの 404 でも確かめる', () => {
  it('変種のマス数（ちょうど）：タブ 2 × 読み方 3 × 成功・失敗 2 ＝ 12', () => {
    expect(del404Cells).toHaveLength(12)
  })
  it.each(del404Cells.map((c) => [`${label(c)}（外すが 404）`, c] as const))('%s', async (_name, c) => {
    await assertListCell(c, true)
  })
})

describe('全マスの表：確かめるマスを 1 つずつ画面で実行する', () => {
  it.each(realCells.map((c) => [label(c), c] as const))('%s', async (_name, c) => {
    await assertListCell(c)
  })
})
