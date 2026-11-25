// 第 3 段階 3-3 の ②-2（画面）：マイ記録（`/me`）の一覧の全マスの表に、タブ「リベンジ待ち」「物語」を足したもの（設計書 2.3 節の「全マスの表」の A）。SC106・SC107・SC110・SC109 の読み込みの側。
// 決まりの本体は docs/screen-design-stage3.md の 2.3 節「全マスの表」の A と、2.2 節の「マイ記録の一覧の全マスの表」（読み方・結果・状況・順番の 4 つの軸は 2.2 節のものをそのまま使う。書き写さない）。
// CLAUDE.md の 4 節の 8（状態を持つ作りは、最初に全マスの表を作り、設計書と 1 マスずつ突き合わせ、表にないマスが落ちるテストにする）。雛形：mine-list-matrix.test.ts（②-1。同じ作り）。
// 作り（マスの数・ありえないマスの数は、describe の toBe がちょうどで縛る）：
//  1. 軸の直積を自動で作り、設計書の表（題で matrixAxesAfter が読む）の 4 つの軸と、1 つずつ突き合わせる。タブの軸は 2.3 節の「タブ `リベンジ待ち`・`物語` を足す」と突き合わせる。
//  2. 各マスを、行の表のちょうど 1 行に当てる。「ありえない」の行は理由つき（黙って除かない）。ありえないマスは実行しない。
//  3. ありえなくないマスを、1 つずつ画面で実行して確かめる（assertRevengeCell）。待つのは合図（gate）で。返事の「成功より古い中身」は fakeApi.revengeBody・storiesBody で控える。
// 「順番」の軸（外す・戻すの成功との順番）は、物語のタブには当てはまらない（物語は読むだけの一覧で、外す・戻すがない。設計書 2.3 節は、この軸が物語に効かないとは書いていない＝報告の「設計書の食いちがい」）。
// 実装がまだ無い間は、実行するマスが全部落ちる（落ちるテストを先に）。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { mountAt, settle, click, isDisabled, squash } from './testing/harness'
import { MSG, type Gate } from './testing/fakeApi'
import { sectionOf, matrixAxesAfter } from './testing/tipsDoc'
import { crossProduct, classify, type Cell, type Row } from './testing/matrixRows'
import { runEmptied } from './testing/mineEmptyScenes'
import {
  mineWorld, seedTabList, openMe, mePath, tabBtn, meRows, meNote, needMore, needReload, needRestoreBtn, moreBtn, retryBtns, isTabHeadRead, isTabMoreRead, tabReads, tabHead, tabBody,
  dropRowBehindTheScenes, pressDismissHeld, dismissRow, logoutInPlace, everyMeTrace, strayMeMessages, strayRevengeMessages, meTraceCount, panelHas, restoreBtn, selectedTabs, urlOf, noteText, type MineTab,
} from './testing/mineScenes'
import { MINE_MORE_FAIL, MINE_RECORD_GONE, mineLoadFail } from './mineText'

const doc = readFileSync(`${__dirname}/../../docs/screen-design-stage3.md`, 'utf8')
const sec22 = sectionOf(doc, '## 2.2 ')
const sec23 = sectionOf(doc, '## 2.3 ')

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

// ---------------------------------------------------------------- 軸
const AXES = {
  タブ: ['revenge', 'stories'],
  読み方: ['open', 'more', 'head', 'moreFailHead'],
  結果: ['ok', 'fail', 'expired'],
  状況: ['as_is', 'changed', 'overlap', 'left', 'tabswitch', 'during_head', 'login', 'emptied', 'emptied_left'],
  順番: ['none', 'before', 'after'],
} as const
/** 設計書（2.2 節の表）の値の頭の文字。タブの軸は 2.2 節の値（自分の定番・作りたい）のままなので、ここでは 2.3 節の文で確かめる */
const DOC_HEAD: Record<Exclude<keyof typeof AXES, 'タブ'>, readonly string[]> = {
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
/** 設計書の「順番」の最初の値が「外す・戻すの成功なし」と書かれていたとき、「・」で割れた 2 つを 1 つに戻す（mine-list-matrix.test.ts と同じ部品。すでに割れない書き方なら、そのまま通す） */
function joinSplitFirst(values: string[]): string[] {
  return values[0] === '外す' && values[1] === '戻すの成功なし' ? [`${values[0]}・${values[1]}`, ...values.slice(2)] : values
}

// ---------------------------------------------------------------- 行の表（どのマスも、ちょうど 1 行に当たる）
const ALL_M = ['open', 'more', 'head', 'moreFailHead']
const LISTY = ['more', 'head', 'moreFailHead']
const RES2 = ['ok', 'fail']
const ALL_R = ['ok', 'fail', 'expired']
const BA = ['before', 'after']
const NO_ORDER_FOR_STORIES = '物語は読むだけの一覧で、外す・戻すのボタンがない（設計書 2.3 節「物語の 1 行」。ボタンはない）。外す・戻すの成功が起きないので、成功との順番がない'

/** リベンジ待ちのタブの行（②-1 の mine-list-matrix.test.ts の ROWS と同じ。戻すの一言があるので、順番も、先頭からの読み直しの重なりもある） */
function revengeRows(): Row[] {
  const T = ['revenge']
  const n = (s: string) => `リベンジ待ち：${s}`
  return [
    { name: n('そのまま×全部の読み方×成功・失敗×成功なし'), m: { タブ: T, 状況: ['as_is'], 読み方: ALL_M, 結果: RES2, 順番: ['none'] } },
    { name: n('そのまま×続き・先頭から×成功・失敗×成功との順番'), m: { タブ: T, 状況: ['as_is'], 読み方: LISTY, 結果: RES2, 順番: BA } },
    {
      name: n('ありえない：開く×成功との順番'),
      m: { タブ: T, 状況: ['as_is'], 読み方: ['open'], 結果: RES2, 順番: BA },
      impossible: '最初の読み込みが返るまで、そのタブには行がなく「もう気にしない」「戻す」を押せない。外す・戻すの成功が、最初の読み込みの返事の前後に確定することがない',
    },
    { name: n('そのまま×札切れ×成功なし'), m: { タブ: T, 状況: ['as_is'], 読み方: ALL_M, 結果: ['expired'], 順番: ['none'] } },
    {
      name: n('ありえない：札切れ×成功との順番'),
      m: { タブ: T, 状況: ['as_is'], 読み方: ALL_M, 結果: ['expired'], 順番: BA },
      impossible: '札切れ（取り直しもだめ）は、ログイン画面へ移って部品が外れる。そのあとの外す・戻すの成功の返事は「離れたあとの返事」で、順番は結果に効かない（「離れた」のマスで確かめる）',
    },
    { name: n('人が変わった×全部の読み方×成功・失敗×成功なし'), m: { タブ: T, 状況: ['changed'], 読み方: ALL_M, 結果: RES2, 順番: ['none'] } },
    {
      name: n('ありえない：人が変わった×成功との順番'),
      m: { タブ: T, 状況: ['changed'], 読み方: ALL_M, 結果: ALL_R, 順番: BA },
      impossible: '人が変わったときは、その返事（成功も失敗も）をもとから捨てる。外す・戻すの成功との順番は結果に効かない（順番は「そのまま」のマスで確かめる）',
    },
    {
      name: n('ありえない：人が変わった×札切れ'),
      m: { タブ: T, 状況: ['changed'], 読み方: ALL_M, 結果: ['expired'], 順番: ['none'] },
      impossible: 'ログアウトのあとに届く返事が 401 になるのは当たり前で、「札切れ」と「人が変わった」の区別がつかない。どちらも前の人の行を出さず、出ていくだけ（「人が変わった×失敗」と同じ見え方）',
    },
    { name: n('重なった×続き・先頭から×成功・失敗×成功なし'), m: { タブ: T, 状況: ['overlap'], 読み方: LISTY, 結果: RES2, 順番: ['none'] } },
    {
      name: n('ありえない：重なった×開く'),
      m: { タブ: T, 状況: ['overlap'], 読み方: ['open'] },
      impossible: '最初の読み込みの間は、そのタブに「先頭から読み直す」も「戻す」もなく、2 本目の先頭からの読み直しを始められない',
    },
    {
      name: n('ありえない：重なった×成功との順番'),
      m: { タブ: T, 状況: ['overlap'], 読み方: LISTY, 結果: RES2, 順番: BA },
      impossible: '重なったときは、古いほうの返事をもとから捨てる（あとから始まった読み直しが結果を出す）。外す・戻すの成功との順番は効かない（「そのまま」のマスで確かめる）',
    },
    {
      name: n('ありえない：重なった×札切れ'),
      m: { タブ: T, 状況: ['overlap'], 読み方: LISTY, 結果: ['expired'] },
      impossible: '札切れはログイン画面へ移って部品が外れる。重なっていたもう 1 本の返事は「離れたあとの返事」になり、「離れた」のマスで確かめる',
    },
    { name: n('離れた×全部の読み方×成功・失敗・札切れ×成功なし'), m: { タブ: T, 状況: ['left'], 読み方: ALL_M, 結果: ALL_R, 順番: ['none'] } },
    {
      name: n('ありえない：離れた×成功との順番'),
      m: { タブ: T, 状況: ['left'], 読み方: ALL_M, 結果: ALL_R, 順番: BA },
      impossible: '離れたあとの返事（成功も失敗も）は、もとから捨てる。外す・戻すの成功との順番は効かない（「そのまま」のマスで確かめる）',
    },
    { name: n('タブを替えた×全部の読み方×成功・失敗×成功なし'), m: { タブ: T, 状況: ['tabswitch'], 読み方: ALL_M, 結果: RES2, 順番: ['none'] } },
    { name: n('タブを替えた×続き・先頭から×成功・失敗×成功との順番'), m: { タブ: T, 状況: ['tabswitch'], 読み方: LISTY, 結果: RES2, 順番: BA } },
    {
      name: n('ありえない：タブを替えた×開く×成功との順番'),
      m: { タブ: T, 状況: ['tabswitch'], 読み方: ['open'], 結果: RES2, 順番: BA },
      impossible: '最初の読み込みが返るまで、そのタブには行がなく「もう気にしない」「戻す」を押せない（そのままの「開く×成功との順番」と同じ理由）',
    },
    {
      name: n('ありえない：タブを替えた×札切れ'),
      m: { タブ: T, 状況: ['tabswitch'], 読み方: ALL_M, 結果: ['expired'] },
      impossible: '札切れはログイン画面へ移る（タブを替えても替えなくても同じ。戻る先が、いまの fullPath になるだけ）。「そのまま×札切れ」のマスで確かめる',
    },
    { name: n('読み直し中の続き×続き×成功・失敗×成功なし'), m: { タブ: T, 状況: ['during_head'], 読み方: ['more'], 結果: RES2, 順番: ['none'] } },
    {
      name: n('ありえない：読み直し中の続き×続き×成功との順番・札切れ'),
      m: { タブ: T, 状況: ['during_head'], 読み方: ['more'], 結果: ALL_R, 順番: BA },
      impossible: '読み直している間の「もっと見る」は押せず、続きの要求を送らないので、続きの返事と成功の順番がない。先頭からの読み直しと成功の順番は「そのまま」のマスで確かめる',
    },
    {
      name: n('ありえない：読み直し中の続き×続き×札切れ×成功なし'),
      m: { タブ: T, 状況: ['during_head'], 読み方: ['more'], 結果: ['expired'], 順番: ['none'] },
      impossible: '読み直し中の続きは要求を送らないので、続きの札切れがない（先頭からの札切れは「そのまま×札切れ」で確かめる）',
    },
    {
      name: n('ありえない：読み直し中の続き×続き以外'),
      m: { タブ: T, 状況: ['during_head'], 読み方: ['open', 'head', 'moreFailHead'] },
      impossible: '読み直し中の続きは、読み方が「続き」のときだけ。先頭から読み直している間は「先頭から読み直す」も押せず（2 回押しは 1 回）、重ねて押せない。最初の読み込みの間には「もっと見る」がない',
    },
    {
      name: n('ありえない：同じ画面のまま別の人がログイン'),
      m: { タブ: T, 状況: ['login'] },
      impossible: '同じ画面のままログインする道が製品にない（ログインはログイン画面＝別のルートへ移って行うので部品が外れる＝「離れた」。別のタブとの同期もない）。念のための守りは mine-page.test.ts の手書きの場面で確かめる',
    },
    // 全件外して空・続きあり（指摘 4。設計書 2.2 節「読み進め」の末尾）：続きの自動読み。部品は testing/mineEmptyScenes.ts（定番・作りたいの表と同じ）
    { name: n('全件外して空（続きあり）×開く×成功・失敗・札切れ×成功なし'), m: { タブ: T, 状況: ['emptied', 'emptied_left'], 読み方: ['open'], 結果: ALL_R, 順番: ['none'] } },
    {
      name: n('ありえない：全件外して空×開く×成功との順番'),
      m: { タブ: T, 状況: ['emptied', 'emptied_left'], 読み方: ['open'], 結果: ALL_R, 順番: BA },
      impossible: "続きの自動読みは、外す・戻すの成功が確定した「あと」に要求を出す（全件外して空になった結果、読み始める）ので、返事の前に成功が確定する場面がない。成功のあとに届く返事の扱いは「そのまま」のマスで確かめる",
    },
    {
      name: n('ありえない：全件外して空×開く以外の読み方'),
      m: { タブ: T, 状況: ['emptied', 'emptied_left'], 読み方: LISTY },
      impossible: "全件外して空になる形は、読み方によらず MineTabPanel の同じ 1 つの判定を通る。読み方「開く」（先頭の 20 件を出したあとに全部外す）のマスで確かめる",
    },
  ]
}

/** 物語のタブの行（外す・戻すがないので、順番の軸は none だけ。先頭からの読み直しの重なりは、「先頭から読み直す」を読み込み中に押す形〔続きを待っている間〕だけ） */
function storiesRows(): Row[] {
  const T = ['stories']
  const n = (s: string) => `物語：${s}`
  return [
    { name: n('そのまま×全部の読み方×成功・失敗×成功なし'), m: { タブ: T, 状況: ['as_is'], 読み方: ALL_M, 結果: RES2, 順番: ['none'] } },
    { name: n('ありえない：そのまま×成功との順番'), m: { タブ: T, 状況: ['as_is'], 読み方: ALL_M, 結果: RES2, 順番: BA }, impossible: NO_ORDER_FOR_STORIES },
    { name: n('そのまま×札切れ×成功なし'), m: { タブ: T, 状況: ['as_is'], 読み方: ALL_M, 結果: ['expired'], 順番: ['none'] } },
    { name: n('ありえない：札切れ×成功との順番'), m: { タブ: T, 状況: ['as_is'], 読み方: ALL_M, 結果: ['expired'], 順番: BA }, impossible: NO_ORDER_FOR_STORIES },
    { name: n('人が変わった×全部の読み方×成功・失敗×成功なし'), m: { タブ: T, 状況: ['changed'], 読み方: ALL_M, 結果: RES2, 順番: ['none'] } },
    { name: n('ありえない：人が変わった×成功との順番'), m: { タブ: T, 状況: ['changed'], 読み方: ALL_M, 結果: ALL_R, 順番: BA }, impossible: NO_ORDER_FOR_STORIES },
    {
      name: n('ありえない：人が変わった×札切れ'),
      m: { タブ: T, 状況: ['changed'], 読み方: ALL_M, 結果: ['expired'], 順番: ['none'] },
      impossible: 'ログアウトのあとに届く返事が 401 になるのは当たり前で、「札切れ」と「人が変わった」の区別がつかない（リベンジ待ちの同じ行と同じ理由）',
    },
    { name: n('重なった×続き×成功・失敗×成功なし'), m: { タブ: T, 状況: ['overlap'], 読み方: ['more'], 結果: RES2, 順番: ['none'] } },
    { name: n('ありえない：重なった×続き×成功との順番'), m: { タブ: T, 状況: ['overlap'], 読み方: ['more'], 結果: RES2, 順番: BA }, impossible: NO_ORDER_FOR_STORIES },
    {
      name: n('ありえない：重なった×続き×札切れ'),
      m: { タブ: T, 状況: ['overlap'], 読み方: ['more'], 結果: ['expired'] },
      impossible: '札切れはログイン画面へ移って部品が外れる。重なっていたもう 1 本の返事は「離れたあとの返事」になり、「離れた」のマスで確かめる',
    },
    {
      name: n('ありえない：重なった×続き以外'),
      m: { タブ: T, 状況: ['overlap'], 読み方: ['open', 'head', 'moreFailHead'] },
      impossible:
        '物語には「戻す」がなく、先頭からの読み直しを重ねて始められるのは「続きを待っている間に『先頭から読み直す』を押す」形だけ（先頭から読んでいる間は押せず、最初の読み込みの間にはボタンがない）',
    },
    { name: n('離れた×全部の読み方×成功・失敗・札切れ×成功なし'), m: { タブ: T, 状況: ['left'], 読み方: ALL_M, 結果: ALL_R, 順番: ['none'] } },
    { name: n('ありえない：離れた×成功との順番'), m: { タブ: T, 状況: ['left'], 読み方: ALL_M, 結果: ALL_R, 順番: BA }, impossible: NO_ORDER_FOR_STORIES },
    { name: n('タブを替えた×全部の読み方×成功・失敗×成功なし'), m: { タブ: T, 状況: ['tabswitch'], 読み方: ALL_M, 結果: RES2, 順番: ['none'] } },
    { name: n('ありえない：タブを替えた×成功との順番'), m: { タブ: T, 状況: ['tabswitch'], 読み方: ALL_M, 結果: RES2, 順番: BA }, impossible: NO_ORDER_FOR_STORIES },
    {
      name: n('ありえない：タブを替えた×札切れ'),
      m: { タブ: T, 状況: ['tabswitch'], 読み方: ALL_M, 結果: ['expired'] },
      impossible: '札切れはログイン画面へ移る。「そのまま×札切れ」のマスで確かめる（リベンジ待ちの同じ行と同じ理由）',
    },
    { name: n('読み直し中の続き×続き×成功・失敗×成功なし'), m: { タブ: T, 状況: ['during_head'], 読み方: ['more'], 結果: RES2, 順番: ['none'] } },
    {
      name: n('ありえない：読み直し中の続き×続き×成功との順番・札切れ'),
      m: { タブ: T, 状況: ['during_head'], 読み方: ['more'], 結果: ALL_R, 順番: BA },
      impossible: '読み直している間の「もっと見る」は押せず、続きの要求を送らない。物語には成功の順番もない',
    },
    {
      name: n('ありえない：読み直し中の続き×続き×札切れ×成功なし'),
      m: { タブ: T, 状況: ['during_head'], 読み方: ['more'], 結果: ['expired'], 順番: ['none'] },
      impossible: '読み直し中の続きは要求を送らないので、続きの札切れがない',
    },
    {
      name: n('ありえない：読み直し中の続き×続き以外'),
      m: { タブ: T, 状況: ['during_head'], 読み方: ['open', 'head', 'moreFailHead'] },
      impossible: '読み直し中の続きは、読み方が「続き」のときだけ（リベンジ待ちの同じ行と同じ理由）',
    },
    {
      name: n('ありえない：同じ画面のまま別の人がログイン'),
      m: { タブ: T, 状況: ['login'] },
      impossible: '同じ画面のままログインする道が製品にない（ログインは別のルートへ移って行うので部品が外れる＝「離れた」）',
    },
    { name: n('ありえない：全件外して空（物語は外す道がない）'), m: { タブ: T, 状況: ['emptied', 'emptied_left'] }, impossible: "物語には外す道がない（読むだけの一覧。設計書 2.3 節「物語の 1 行」）ので、利用者の操作で 0 件にならない。サーバーが「0 件・続きあり」を返したときの画面は、mine-empty-more.test.ts が物語でも確かめる" },
  ]
}
const ROWS: Row[] = [...revengeRows(), ...storiesRows()]
const label = (c: Cell) => `${c.タブ}×${c.読み方}×${c.結果}×${c.状況}×${c.順番}`
const cells = crossProduct(AXES as unknown as Record<string, readonly string[]>)
const result = classify(cells, ROWS)
const impossible = new Set(ROWS.filter((r) => r.impossible).flatMap((r) => result.byRow.get(r.name)!.map(label)))
const realCells = cells.filter((c) => !impossible.has(label(c)))

describe('全マスの表：軸と行（検査の部品と表そのものの確かめ）', () => {
  it('設計書の軸の表（2.2 節の「マイ記録の一覧の全マスの表」の 4 つの軸）と、ここの 読み方・結果・状況・順番 が、1 つずつ同じ。タブの軸は 2.3 節の「タブ `リベンジ待ち`・`物語` を足す」', () => {
    const axes = matrixAxesAfter(sec22, 'マイ記録の一覧の全マスの表')
    expect(Object.keys(axes), '2.2 節の軸の名前と並び').toEqual(['タブ', '読み方', '結果', '状況', '順番'])
    const docAxes: Record<string, string[]> = { 読み方: axes.読み方, 結果: axes.結果, 状況: axes.状況, 順番: joinSplitFirst(axes.順番) }
    for (const axis of ['読み方', '結果', '状況', '順番'] as const) {
      expect(docAxes[axis], `軸「${axis}」の値の数`).toHaveLength(AXES[axis].length)
      docAxes[axis].forEach((v, i) => expect(v.startsWith(DOC_HEAD[axis][i]), `設計書の「${axis}」の ${i + 1} つ目「${v}」は「${DOC_HEAD[axis][i]}」で始まる`).toBe(true))
    }
    expect(sec23, '2.3 節の A が、タブの軸に 2 つ足すと書いている').toContain('タブ `リベンジ待ち`・`物語` を足す')
    expect(sec23).toContain('mine-revenge-matrix.test.ts')
    expect(AXES.タブ).toHaveLength(2)
  })

  it('軸の直積は タブ × 読み方 × 結果 × 状況 × 順番 のマス。どのマスも、ちょうど 1 行に当たる。どのマスにも当たらない行はない', () => {
    expect(cells).toHaveLength(2 * 4 * 3 * 9 * 3)
    expect(cells).toHaveLength(648)
    expect(result.unmatched.map(label), '表にないマス').toEqual([])
    expect(result.multi.map((m) => `${label(m.cell)}：${m.rows.join('・')}`), '2 行に当たるマス').toEqual([])
    expect(result.unusedRows, '使われない行').toEqual([])
  })

  it('ありえないマスと実際に確かめるマスの数（ちょうど）。ありえない行には、どれも理由がある（空でない）', () => {
    // リベンジ待ち：そのまま 8＋12＋4・人が変わった 8・重なった 6・離れた 12・タブを替えた 8＋12・読み直し中の続き 2 ＝ 72。
    // 物語：順番が none だけ：そのまま 8＋4・人が変わった 8・重なった（続きだけ）2・離れた 12・タブを替えた 8・読み直し中の続き 2 ＝ 44
    // さらにリベンジ待ちは、全件外して空（続きあり）3＋離れた 3 ＝ 78。物語は、外す道がないのでありえない（mine-empty-more.test.ts が手書きの場面で確かめる）
    expect(realCells.filter((c) => c.タブ === 'revenge')).toHaveLength(78)
    expect(realCells.filter((c) => c.タブ === 'stories')).toHaveLength(44)
    expect(realCells).toHaveLength(122)
    expect(impossible.size).toBe(526)
    for (const r of ROWS.filter((x) => x.impossible)) expect(r.impossible!.trim().length, `${r.name} の理由`).toBeGreaterThan(20)
    expect(ROWS.filter((r) => r.impossible).every((r) => r.name.includes('ありえない'))).toBe(true)
    expect(ROWS.filter((r) => !r.impossible).every((r) => !r.name.includes('ありえない'))).toBe(true)
  })

  it('確かめるマスは、全部の値に当たる（どの値も空振りでない。ただし状況「同じ画面のまま別の人がログイン」はちょうど 0）。物語は順番が none だけ・リベンジ待ちは前・あともある', () => {
    for (const axis of ['タブ', '読み方', '結果', '状況', '順番'] as const)
      for (const v of AXES[axis]) {
        const n = realCells.filter((c) => c[axis] === v).length
        if (v === 'login') expect(n, `${axis}=${v}`).toBe(0)
        else expect(n, `${axis}=${v}`).toBeGreaterThan(0)
      }
    expect(realCells.filter((c) => c.タブ === 'stories' && c.順番 !== 'none'), '物語に成功との順番のマスはない').toEqual([])
    expect(realCells.filter((c) => c.タブ === 'revenge' && c.順番 !== 'none')).toHaveLength(24)
    expect(realCells.filter((c) => c.タブ === 'revenge' && c.読み方 === 'open' && c.順番 !== 'none')).toEqual([])
    expect(realCells.filter((c) => c.タブ === 'stories' && c.状況 === 'overlap').map((c) => c.読み方), '物語の重なりは、続きを待っている間だけ').toEqual(['more', 'more'])
  })
})

// ---------------------------------------------------------------- 1 マスの実行
const unauthorized = { code: 'unauthorized', detail: MSG.unauthorized }

/** del404＝順番「あと」の「もう気にしない」が 204 でなく 404（その記録が削除されていた）で終わる変種。404 も成功に数えるので、結果は 204 のときと同じ（外した行を古い返事で戻さない） */
async function assertRevengeCell(c: Cell, del404 = false) {
  const tab = c.タブ as MineTab
  // 全件外して空・続きあり：20 件を全部外し、続きを自動で 1 回読む（部品は testing/mineEmptyScenes.ts。4 つのタブで同じ）
  if (c.状況 === 'emptied' || c.状況 === 'emptied_left') return runEmptied(tab, c.結果 === 'ok' ? 'ok' : c.結果 === 'fail' ? 'fail' : 'expired', c.状況 === 'emptied_left')
  const otherTab: MineTab = 'staples'
  const [m, r, st, o] = [c.読み方, c.結果, c.状況, c.順番]
  const w = mineWorld()
  const list = seedTabList(w, tab, 45) // 1 ページ目 20・2 ページ目 20・3 ページ目 5
  const newest = list.ids
  const others = seedTabList(w, otherTab, 3) // もう一方のタブ（見えているタブに混ざらないことの確認）
  const target = newest[0] // 1 ページ目のいちばん上の行（外す・戻すの相手。リベンジ待ちだけ）
  const headReads = () => tabReads(w.api, tab).filter((q) => q.query.before === undefined).length
  const stray = (ctx: Awaited<ReturnType<typeof openMe>>) => [...new Set([...strayMeMessages(ctx), ...strayRevengeMessages(ctx)])]

  // ---- 読み直し中の続き（先頭からの読み直しと続きの両方を止める）
  if (st === 'during_head') {
    const ctx = await openMe(w, tab)
    const gHead = w.api.hold(isTabHeadRead(tab))
    const gMore = w.api.hold(isTabMoreRead(tab))
    click(needReload(ctx))
    await settle(6)
    expect(gHead.pending, '読み直しの要求が本当に止まっている').toBe(1)
    expect(isDisabled(needMore(ctx)), '読み直している間は「もっと見る」を押せない').toBe(true)
    click(needMore(ctx))
    await settle(4)
    expect(gMore.pending, '続きの要求は送らない').toBe(0)
    // 別のタブで 1 行が一覧から消えた（リベンジ待ち＝外した・物語＝成功の記録が消えた）：目印（20 番目の行）より上の行が動く
    dropRowBehindTheScenes(w.api, tab, newest[5])
    if (r === 'ok') gHead.releaseAll()
    else gHead.fail()
    await settle(8)
    gMore.remove()
    const withBefore = () => tabReads(w.api, tab).filter((q) => q.query.before !== undefined).length
    if (r === 'ok') {
      expect(meRows(ctx, tab), '先頭からの読み直しの結果だけ（古い目印の続きは混ざらない）').toEqual(tabHead(w.api, tab, w.me, 20))
      expect(meRows(ctx, tab), '消えた行は出ない').not.toContain(newest[5])
      expect(isDisabled(needMore(ctx)), '読み終えたら、また押せる').toBe(false)
      click(needMore(ctx)) // 対：読み終えてから押す続きは、新しい目印で読む（抜けがない）
      await settle(8)
      expect(meRows(ctx, tab), '先頭 40 件の全順番（20 番目の次の行も抜けない）').toEqual(tabHead(w.api, tab, w.me, 40))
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
  const needRestore = tab === 'revenge' && st === 'overlap' && (m === 'head' || m === 'moreFailHead') // 2 本目の先頭からの読み直しは、戻すの成功で始める
  if (m === 'open') {
    ctx = await mountAt('/', { api: w.api, user: w.me })
    gate = w.api.hold(isTabHeadRead(tab))
    await ctx.router.push(mePath(tab))
    await settle(6)
  } else {
    ctx = await openMe(w, tab)
    if (needRestore) await dismissRow(ctx, target) // 戻すの一言を出しておく
    if (m === 'head') {
      click(needMore(ctx))
      await settle(8)
    }
    if (m === 'moreFailHead') {
      const down = w.api.networkDown(isTabMoreRead(tab))
      click(needMore(ctx))
      await settle(8)
      down.remove()
      expect(panelHas(ctx, MINE_MORE_FAIL), '前提：続きが失敗している').toBe(true)
    }
    gate = w.api.hold(m === 'more' ? isTabMoreRead(tab) : isTabHeadRead(tab))
    click(m === 'more' ? needMore(ctx) : needReload(ctx))
    await settle(6)
  }
  expect(gate.pending, '読み込みの要求が本当に止まっている').toBe(1)
  const held = gate.requests[0]
  // 返事（成功）の中身：読み始めた時点の中身（外す・戻すの成功より古い）
  const stale = tabBody(w.api, tab, w.me, held.query.before)
  // 順番の軸：もう気にしない（要求は止めておき、返事の前か・あとかで成功を確定させる）。リベンジ待ちだけ
  const del = o !== 'none' ? await pressDismissHeld(ctx, w.api, target) : null

  // ---- 状況
  if (st === 'changed') await logoutInPlace(ctx)
  else if (st === 'left') {
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
  } else if (st === 'tabswitch') {
    click(tabBtn(ctx, otherTab))
    await settle(8)
    expect(meRows(ctx, otherTab), '替えた先のタブは、自分の一覧').toEqual(others.ids)
    expect(selectedTabs(ctx)).toEqual([otherTab])
  } else if (st === 'overlap') {
    if (m === 'more') click(needReload(ctx)) // 続きを待っている間に、先頭からの読み直し
    else click(needRestoreBtn(ctx, tab, target)) // 先頭から読んでいる間に、戻すの成功で 2 本目の先頭からの読み直し（リベンジ待ちだけ）
    await settle(10)
    expect(meRows(ctx, tab), '前提：あとから始まった先頭からの読み直しの結果').toEqual(tabHead(w.api, tab, w.me, 20))
  }

  // ---- 返事（順番「あと」は、外すの成功を先に確定させる）
  const readsBefore = tabReads(w.api, tab).length
  if (o === 'after') {
    // 外すの 404 も「成功が確定した」に数える（設計書 2.3 節「もう気にしない・戻す」の G2）。記録は、古い返事を控えたあとに消す
    if (del404) {
      w.api.removeCookBehindTheScenes(target)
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
    const settled = tabReads(w.api, tab).length
    await settle(20)
    expect(tabReads(w.api, tab), '読む要求が増え続けない').toHaveLength(settled)
    if (st === 'left') expect(settled, '離れたあとの返事で、読み直さない').toBe(readsBefore)
    else expect(settled - readsBefore, '札切れのあとの読み直しは、多くて 1 回').toBeLessThanOrEqual(1)
    return
  }

  if (st === 'changed') {
    expect(everyMeTrace(ctx), '前の人の行・一言が出ていない').toEqual([])
    expect(stray(ctx)).toEqual([])
    return
  }
  if (st === 'left') {
    expect(ctx.pathname()).toBe(urlOf(w.r2))
    expect(meTraceCount(ctx), '離れた先に /me の部品はない').toBe(0)
    expect(stray(ctx), '離れた先に、読み込みの失敗の言葉を混ぜない').toEqual([])
    expect(tabReads(w.api, tab), '返事のあとに読み直さない').toHaveLength(readsBefore)
    // 対（A→B→A）：戻ると、新しい画面は最初の 20 件。離れたあとに届いた返事は混ざっていない
    await ctx.router.push(mePath(tab))
    await settle(10)
    expect(meRows(ctx, tab)).toEqual(newest.slice(0, 20))
    return
  }
  if (st === 'overlap') {
    expect(meRows(ctx, tab), '古い返事（成功も失敗も）を混ぜない。あとから始まった読み直しの結果のまま').toEqual(tabHead(w.api, tab, w.me, 20))
    expect(panelHas(ctx, MINE_MORE_FAIL)).toBe(false)
    expect(panelHas(ctx, mineLoadFail(tab))).toBe(false)
    expect(retryBtns(ctx)).toHaveLength(0)
    if (needRestore) expect(meNote(ctx, tab, target), '戻した行の一言は消えている').toBeNull()
    expect(meRows(ctx, tab)[0], needRestore ? '戻した行が先頭' : '先頭の行').toBe(needRestore ? target : newest[0])
    return
  }
  if (st === 'tabswitch') {
    expect(meRows(ctx, otherTab)).toEqual(others.ids)
    expect(everyMeTrace(ctx).every((t) => t.startsWith(`mine-row-${otherTab}-`)), '見えているタブに、もとのタブの行・一言が混ざらない').toBe(true)
    expect(stray(ctx)).toEqual([])
    click(tabBtn(ctx, tab))
    await settle(10)
    expect(selectedTabs(ctx)).toEqual([tab])
  }

  // ---- そのまま・タブを替えて戻した（もとのタブの返事は、もとのタブの状態に入っている）
  const base = m === 'more' ? newest.slice(0, 40) : newest.slice(0, 20)
  const rows = meRows(ctx, tab)
  if (o === 'after') {
    expect(rows, '先頭から読み直し直した 1 ページ目（外した行を出さない）').toEqual(tabHead(w.api, tab, w.me, 20))
    expect(rows).not.toContain(target)
    expect(panelHas(ctx, MINE_MORE_FAIL)).toBe(false)
    expect(panelHas(ctx, mineLoadFail(tab))).toBe(false)
    expect(retryBtns(ctx)).toHaveLength(0)
    expect(headsAfterAnswer, '読み直し直すのは 1 回だけ').toBe(1)
    if (del404) expect(noteText(ctx, tab, target), '外すの 404 の一言（「この記録は見つかりませんでした」）は、読み直しで消えない').toContain(squash(MINE_RECORD_GONE))
    else expect(restoreBtn(ctx, tab, target), '外した行の一言（戻す）は、読み直しで消えない').not.toBeNull()
    expect(w.api.isDismissed(target), del404 ? '記録ごと消えた' : 'サーバーでも外れている').toBe(!del404)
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
    expect(w.api.isDismissed(target), 'サーバーでは外れている').toBe(true)
    if (r === 'ok' || m === 'more') expect(restoreBtn(ctx, tab, target)).not.toBeNull()
  } else if (tab === 'revenge') {
    expect(w.api.isDismissed(target), '外していないので、サーバーは変わらない').toBe(false)
  }
  expect(moreBtn(ctx) === null || !isDisabled(moreBtn(ctx)!), '読み終えたあと、「もっと見る」は押せる').toBe(true)
}

// 外すの 404 の変種（順番「あと」。リベンジ待ち×そのまま×成功・失敗×続き・先頭から）：外す・戻すの 204 と同じ結果になる
const del404Cells = realCells.filter((c) => c.タブ === 'revenge' && c.状況 === 'as_is' && c.順番 === 'after' && c.結果 !== 'expired')
describe('全マスの表の「順番：あと」を、もう気にしないの 404 でも確かめる', () => {
  it('変種のマス数（ちょうど）：読み方 3 × 成功・失敗 2 ＝ 6', () => {
    expect(del404Cells).toHaveLength(6)
  })
  it.each(del404Cells.map((c) => [`${label(c)}（もう気にしないが 404）`, c] as const))('%s', async (_name, c) => {
    await assertRevengeCell(c, true)
  })
})

describe('全マスの表：確かめるマスを 1 つずつ画面で実行する', () => {
  it.each(realCells.map((c) => [label(c), c] as const))('%s', async (_name, c) => {
    await assertRevengeCell(c)
  })
})
