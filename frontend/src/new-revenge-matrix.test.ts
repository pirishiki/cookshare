// 第 3 段階 3-3 の ②-2（画面）：リベンジ版を作る入口（`/recipes/new?parent=<番号>&revenge=<記録の番号>`。NewView.vue）の全マスの表 C（SC111・SC112）。
// 決まりの本体は docs/screen-design-stage3.md の 2.3 節「リベンジ版を作る入口」と、その「全マスの表」の C。
// CLAUDE.md の 4 節の 8（状態を持つ作りは、最初に全マスの表を作り、設計書と 1 マスずつ突き合わせ、表にないマスが落ちるテストにする）。
// 作り（マスの数は describe の toBe がちょうどで縛る。ここには書かない）：
//  1. 軸の直積を自動で作り、設計書の表（題で matrixAxesAfter が読む）の軸と、1 つずつ突き合わせる。
//  2. 各マスを、行の表のちょうど 1 行に当てる（どの行にも当たらない・2 行に当たる・どのマスにも当たらない行があれば落ちる）。
//  3. 「ありえない」の行は理由つき（黙って除かない）。ありえないマスは実行しない。
//  4. 「ある」マスを、1 つずつ画面で実行して確かめる（assertCell）。待つのは合図（gate）で。
// 設計書の表にない値（テストが足したもの）：
//  - 投稿の結果の「none」＝投稿しない（開いただけ・親が読めない画面）。設計書の「投稿の結果」には「投稿しない」がなく、親が読めないマスを置けないため足した。
//  - 預かり（人が変わった・預かりから戻した）の行の「投稿の結果」は、預かりを作った最初の投稿の結果（結果が分からない・401（取り直せない））。
// 実装がまだ無い間は、revenge を使うマスが落ちる（落ちるテストを先に）。revenge を使わない開き方のマスの一部は、いまの実装でも通る（新しい一言を除く）。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { settle, isDisabled } from './testing/harness'
import type { Ctx } from './testing/harness'
import { isCreateCall, isDetailGet, MSG, type FakeApi } from './testing/fakeApi'
import { sectionOf, matrixAxesAfter } from './testing/tipsDoc'
import { crossProduct, classify, type Cell, type Row } from './testing/matrixRows'
import { describeNeverProofs } from './testing/neverProofs'
import {
  ARR, REV, SERVER, REVENGE_ID, REVENGE_ID_2, UNREADABLE_VALUES, EDITED, world, urlFor, openAt, posts, bodies, hasMark, noteCount, draftOtherCount, draftRestoredCount, bandOf, alertText, goTo, storedRaw, orangeBand,
  isActive, hasParentQ, type Q, type P, type World,
} from './testing/revengeEntryScenes'
import { holdCreate, replyRevenge400, replyRevenge404, revenge400Body } from './testing/revengeEntryFake'

const doc = readFileSync(`${__dirname}/../../docs/screen-design-stage3.md`, 'utf8')
const sec23 = sectionOf(doc, '## 2.3 ')

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

// ---------------------------------------------------------------- 軸
const AXES = {
  クエリ: ['ok', 'double', 'revOnly', 'unreadable', 'parentOnly'],
  親: ['ok', 'notfound', 'failed'],
  結果: ['none', '201', '200', '400rev', '400parent', '404', '429', 'unsure', '401n'],
  状況: ['plain', 'left', 'changed', 'restored', 'asNew', 'asArrange', 'mismatch', 'asArrangeShort', 'asArrange2'],
} as const
/** 設計書の値の頭の文字（設計書の値は、この文字で始まる）。結果の none ＝設計書の「投稿しない」 */
const DOC_HEAD: Record<keyof typeof AXES, readonly string[]> = {
  クエリ: ['parent と revenge が正しい', 'revenge だけ', 'revenge が読めない', 'revenge が 2 つ', 'parent だけ'],
  親: ['成功', '404', '失敗'],
  結果: ['投稿しない', '201', '200', '400／404 fields.revengeOf', '400 fields.parentRecipeId', '404', '429', '結果が分からない', '401（取り直せない）'],
  状況: [
    'そのまま',
    '送っている間に離れた',
    '人が変わった',
    '預かりから戻した',
    '「新しいレシピとして投稿する」を選んだ',
    '「アレンジ版として投稿する」を選んだ',
    '預かりの番号と URL の番号がちがう',
    '「アレンジ版として投稿する」を押したが、入力が足りなくて送れなかった',
    '「アレンジ版として投稿する」を押したあとの 2 回目の投稿',
  ],
}
const R_ALL = [...AXES.結果]
const R_POST = R_ALL.filter((r) => r !== 'none') // 投稿するもの
// 預かりができる結果。200 は、1 回目の返事が消えて（結果が分からない＝預かりができる）、同じ札の送り直しが 200 になる道（arm の '200'）
const PEND = ['unsure', '401n', '200']
const NON_PEND = R_ALL.filter((r) => !PEND.includes(r))

// ---------------------------------------------------------------- 行の表（どのマスも、ちょうど 1 行に当たる）
// 2026-11-27：「同じ動き（実行しない）」の印（same）で除いていた 50 マス（revenge が 2 つ・「アレンジ版として」のあとのふつうの結果）と、
// 「預かりのない結果」で除いていた「人が変わった」・200 のマスは、どれも起きるので確かめる行に移した（除くのは impossible だけ。testing/matrixRows.ts）
const ACT1 = ['ok']
const DBL = ['double']
/** revenge を使う開き方（2 つ付いたときは最初の値を使う） */
const P2 = [...ACT1, ...DBL]
const IGN = ['unreadable', 'parentOnly']
const NOP = ['revOnly']
const PARQ = [...P2, ...IGN]
const BAD = ['notfound', 'failed']
const OK = ['ok']
const ALL_P = ['ok', 'notfound', 'failed']
const NEW2 = ['asArrangeShort', 'asArrange2']
const ROAD = 'POST /api/recipes'
const row = (name: string, クエリ: string[], 親: string[], 状況: string[], 結果: string[], extra: Partial<Row> = {}): Row => ({
  name,
  m: { クエリ, 親, 状況, 結果 },
  ...extra,
})
const without = (xs: string[], ...ys: string[]) => xs.filter((x) => !ys.includes(x))
const NO_FORM = '押せない：親が読めない画面には入力欄がなく、投稿・離れる・「新しいレシピとして投稿する」などの操作がない（時点：親は、画面を開いたときに読んだ結果。読めなかった画面は、そのあともずっと入力欄がない）（確かめ：「FA3: ?parent= が読めない・親が見つからない・読み込みに失敗」）'
const NOT_RESTORED =
  '定義上ない：状況「預かりから戻した」「預かりの番号と URL の番号がちがう」は、預かりを戻すときの状況。預かりができるのは、結果が分からない失敗（200 の送り直しの道もふくむ）と札切れ（401）だけ（時点：結果は、預かりができた前の送信の結果。戻すのは、その結果のあとに開き直したとき）'
const NO_BAND_FOR_REVENGE_OFF = '押せない：`revenge` を使わない開き方（読めない・parent だけ）は revengeOf を持たないので、「アレンジ版として投稿する」の帯もボタンもない（時点：開き方は URL で決まり、開いてから変わらない。帯は返事のあとに出るが、この開き方では、どの返事のあとにも出ない）（確かめ：「帯のボタンは、決まった結果のあとにだけ出る」）'
const NO_REVENGE_FIELD = '返らない：`revenge` を無視する開き方は `revengeOf` を送らないので、`fields.revengeOf` の 400・404 が返らず、その帯も出ない（表の下の注のとおり）（時点：開き方は開いてから変わらないので、どの時点に送っても revengeOf を持たない）'
const IGN_REV: Partial<Row> = { impossible: NO_REVENGE_FIELD, never: { road: ROAD, status: [400, 404], field: 'revengeOf', when: 'revengeOf を送らない' } }
const ROWS: Row[] = [
  // ---- ありえない（理由つき。ありえないマスは実行しない）
  row('ありえない：parent なし×親の読み込み', NOP, BAD, AXES.状況 as unknown as string[], R_ALL, { impossible: '定義上ない：`parent` がないときは親を読まない（ふつうの投稿画面が開く）。親の 404・失敗がない（時点：親は開いたときにだけ読む。parent がない画面は、どの時点にも親を読まない）' }),
  row('ありえない：親が読めない×投稿', PARQ, BAD, ['plain'], R_POST, { impossible: NO_FORM }),
  row('ありえない：親が読めない×離れる・帯のボタン', PARQ, BAD, ['left', 'asNew', 'asArrange'], R_ALL, { impossible: NO_FORM }),
  row('ありえない：親が読めない×「アレンジ版として」', PARQ, BAD, NEW2, R_ALL, { impossible: NO_FORM }),
  row('ありえない：親が読めない×預かりから戻した×預かりのない結果', PARQ, BAD, ['restored'], NON_PEND, { impossible: NOT_RESTORED }),
  row('ありえない：親あり×親が読める×離れる×投稿しない', PARQ, OK, ['left'], ['none'], { impossible: '定義上ない：離れるのは「送っている間」の状況なので、投稿しない結果では起きない（時点：状況「離れた」は、送ってから返事が届くまでに離れたこと。送っていなければ、その間がない）' }),
  row('ありえない：親あり×親が読める×預かりから戻した×預かりのない結果', PARQ, OK, ['restored'], NON_PEND, { impossible: NOT_RESTORED }),
  row('ありえない：親あり×親が読める×「新しいレシピとして」の帯が出ない結果', PARQ, OK, ['asNew'], without(R_ALL, '404', '400parent'), {
    impossible: '押せない：「新しいレシピとして投稿する」が出るのは、親の 404 の帯・親の欄の 400 の帯・世代の上限のとき（screen-design-arrange.md の 3 節）。ほかの結果には、押す所がない（時点：帯のボタンは、その返事が届いたあとにだけ出る。状況「押した」は、その返事のあと）（確かめ：「帯のボタンは、決まった結果のあとにだけ出る」）',
  }),
  row('ありえない：親あり×親が読める×「アレンジ版として」の帯が出ない結果', PARQ, OK, ['asArrange'], without(R_ALL, '400rev'), {
    impossible: '押せない：「アレンジ版として投稿する」が出るのは 400 `fields.revengeOf` の帯だけ（G5）。ほかの結果には、押す所がない（時点：帯のボタンは、その返事が届いたあとにだけ出る。状況「押した」は、その返事のあと）（確かめ：「帯のボタンは、決まった結果のあとにだけ出る」）',
  }),
  row('ありえない：revenge を送らない開き方×400 revengeOf', IGN, OK, ['plain', 'left', 'asArrange', 'changed'], ['400rev'], IGN_REV),
  row('ありえない：revenge を送らない開き方×親が読めない×人が変わった×400 revengeOf', IGN, BAD, ['changed'], ['400rev'], IGN_REV),
  row('ありえない：revenge を使わない×「アレンジ版として」', IGN, OK, NEW2, R_ALL, { impossible: NO_BAND_FOR_REVENGE_OFF }),
  row('ありえない：parent なし×revengeOf の 400・404', NOP, OK, ['plain', 'left', 'changed'], ['400rev'], {
    impossible: '返らない：`parent` がない投稿は `revengeOf` を送らないので、`fields.revengeOf` の 400・404 が返らない（時点：parent がない画面は開いてから変わらず、どの時点に送っても、その欄を持たない）',
    never: { road: ROAD, status: [400, 404], field: 'revengeOf', when: 'parent も revengeOf も送らない' },
  }),
  row('ありえない：parent なし×親の欄の 400・親の 404', NOP, OK, ['plain', 'left', 'changed'], ['400parent', '404'], {
    impossible: '返らない：`parent` がない投稿は親の欄を送らないので、`fields.parentRecipeId` の 400・404 が返らない（時点：parent がない画面は開いてから変わらず、どの時点に送っても、その欄を持たない）',
    never: { road: ROAD, status: [400, 404], field: 'parentRecipeId', when: 'parent も revengeOf も送らない' },
  }),
  row('ありえない：parent なし×離れる×投稿しない', NOP, OK, ['left'], ['none'], { impossible: '定義上ない：離れるのは「送っている間」の状況なので、投稿しない結果では起きない（時点：状況「離れた」は、送ってから返事が届くまでに離れたこと。送っていなければ、その間がない）' }),
  row('ありえない：parent なし×預かりから戻した×預かりのない結果', NOP, OK, ['restored'], NON_PEND, { impossible: NOT_RESTORED }),
  row('ありえない：parent なし×帯のボタン', NOP, OK, ['asNew', 'asArrange'], R_ALL, { impossible: '押せない：`parent` がない画面は、親の欄がなく、親の帯もない（「新しいレシピとして」「アレンジ版として」のボタンがない）（時点：parent がない画面は開いてから変わらず、どの返事のあとにも親の帯が出ない）（確かめ：「対照：parent なしの /recipes/new は今までの投稿画面（帯なし・空の入力欄）」・「帯のボタンは、決まった結果のあとにだけ出る」）' }),
  row('ありえない：parent なし×預かりの番号がちがう', NOP, OK, ['mismatch'], R_ALL, {
    impossible:
      '定義上ない：`parent` がない画面は、親のある預かり（revengeOf を持つもの）を戻さない（views/NewView.vue の isMine：URL の parent が同じ画面の預かりだけ。決めたこと 9）ので、番号を比べる預かりがない（時点：預かりを戻すのは開いたとき。parent がない画面は、その時点で親のある預かりを選ばない）',
  }),
  row('ありえない：parent なし×「アレンジ版として」のあと', NOP, OK, NEW2, R_ALL, { impossible: '押せない：`parent` がない画面には「アレンジ版として投稿する」の帯がない（時点：parent がない画面は開いてから変わらず、どの返事のあとにも、この帯が出ない）（確かめ：「対照：parent なしの /recipes/new は今までの投稿画面（帯なし・空の入力欄）」・「帯のボタンは、決まった結果のあとにだけ出る」）' }),
  row('ありえない：預かりのない結果×番号がちがう', P2, ALL_P, ['mismatch'], NON_PEND, { impossible: NOT_RESTORED }),
  row('ありえない：revenge を使わない×預かりのない結果×番号がちがう', IGN, ALL_P, ['mismatch'], NON_PEND, { impossible: NOT_RESTORED }),
  row('ありえない：入力が足りなくて送れなかった×投稿しない以外', P2, OK, ['asArrangeShort'], without(R_ALL, 'none'), {
    impossible: '定義上ない：「入力が足りなくて送れなかった」は何も送らない状況（結果は「投稿しない」だけ）（時点：状況は、押したあとに何も送っていないこと）',
  }),
  row('ありえない：「アレンジ版として」のあと×投稿しない', P2, OK, ['asArrange2'], ['none'], { impossible: '定義上ない：「アレンジ版として投稿する」を押したあとの 2 回目の投稿の状況なので、投稿がある（時点：状況は、「アレンジ版として投稿する」を押したあとの 2 回目の送信）' }),
  row('ありえない：「アレンジ版として」のあと×revengeOf の 400', P2, OK, ['asArrange2'], ['400rev'], {
    impossible: '返らない：押したあとの 2 回目は revengeOf を外して送るので、`fields.revengeOf` の 400・404 は返らない（時点：押したあとの 2 回目の送信のとき）',
    never: { road: ROAD, status: [400, 404], field: 'revengeOf', when: '「アレンジ版として」のあと（revengeOf を外して送る）' },
  }),
  // ---- ある（1 マスずつ画面で実行する）
  row('預かりの番号と URL の番号がちがう×預かり', P2, ALL_P, ['mismatch'], PEND),
  // 再レビュー 1 回目の推奨 2（決め＝A）：URL に revenge がない・読めないときも、預かりに revengeOf があれば、番号がちがうとして、「別の」と言わない一言（「リベンジ版として戻しました」。再レビュー 2 回目の推奨 3 で文言を分けた）を出す（G4 の一言は出さない）
  row('預かりの番号と URL の番号がちがう（URL に revenge がない・読めない）×預かり', IGN, ALL_P, ['mismatch'], PEND),
  row('入力が足りなくて送れなかった', P2, OK, ['asArrangeShort'], ['none']),
  row('「アレンジ版として」のあと×2 回目の結果', P2, OK, ['asArrange2'], ['201', '200', '404', '400parent', '429', 'unsure', '401n']),
  row('開いただけ・親が読めない', PARQ, BAD, ['plain'], ['none']),
  row('親が読めない×人が変わった（revenge を使う）', P2, BAD, ['changed'], R_ALL),
  row('親が読めない×人が変わった（revenge を使わない）', IGN, BAD, ['changed'], without(R_ALL, '400rev')),
  row('親が読めない×預かりから戻した', PARQ, BAD, ['restored'], PEND),
  row('revenge が正しい・2 つ×そのまま', P2, OK, ['plain'], R_ALL),
  row('revenge を使わない×そのまま', IGN, OK, ['plain'], without(R_ALL, '400rev')),
  row('revenge が正しい・2 つ×離れた', P2, OK, ['left'], R_POST),
  row('revenge を使わない×離れた', IGN, OK, ['left'], without(R_POST, '400rev')),
  row('親あり×人が変わった（revenge を使う）', P2, OK, ['changed'], R_ALL),
  row('親あり×人が変わった（revenge を使わない）', IGN, OK, ['changed'], without(R_ALL, '400rev')),
  row('親あり×預かりから戻した', PARQ, OK, ['restored'], PEND),
  row('親あり×「新しいレシピとして」', PARQ, OK, ['asNew'], ['404', '400parent']),
  row('revenge が正しい・2 つ×「アレンジ版として」', P2, OK, ['asArrange'], ['400rev']),
  row('parent なし×そのまま', NOP, OK, ['plain'], ['none', '201', '200', '429', 'unsure', '401n']),
  row('parent なし×離れた', NOP, OK, ['left'], ['201', '200', '429', 'unsure', '401n']),
  row('parent なし×人が変わった', NOP, OK, ['changed'], ['none', '201', '200', '429', 'unsure', '401n']),
  row('parent なし×預かりから戻した', NOP, OK, ['restored'], PEND),
]
const label = (c: Cell) => `${c.クエリ}×親${c.親}×${c.結果}×${c.状況}`
const cells = crossProduct(AXES as unknown as Record<string, readonly string[]>)
const result = classify(cells, ROWS, { timed: ['状況'], untimed: ['クエリ', '親', '結果'] }) // 状況＝送っている間に起きたこと（離れた・人が変わった）と、返事のあとの操作（帯のボタン・預かりから戻した）
const rowByName = new Map(ROWS.map((r) => [r.name, r]))
const cellsOf = (kind: 'impossible' | 'real') => ROWS.filter((r) => (kind === 'impossible' ? !!r.impossible : !r.impossible)).flatMap((r) => result.byRow.get(r.name)!)
const realCells = cellsOf('real')
// 「返らない」の主張（欄つき）：偽のサーバーの createRecipe は revengeOf・親の一致を確かめない（返事はテストが仕込む）ので、本物のサーバーの Go のテストで確かめる
describeNeverProofs('リベンジ版の入口の全マスの表', ROWS, {
  'ありえない：revenge を送らない開き方×400 revengeOf': { goTest: 'TestNever_RecipePostWithoutRevengeOf' },
  'ありえない：revenge を送らない開き方×親が読めない×人が変わった×400 revengeOf': { goTest: 'TestNever_RecipePostWithoutRevengeOf' },
  'ありえない：「アレンジ版として」のあと×revengeOf の 400': { goTest: 'TestNever_RecipePostWithoutRevengeOf' },
  'ありえない：parent なし×revengeOf の 400・404': { goTest: 'TestNever_RecipePostWithoutParent' },
  'ありえない：parent なし×親の欄の 400・親の 404': { goTest: 'TestNever_RecipePostWithoutParent' },
})

describe('全マスの表：軸と行（検査の部品と表そのものの確かめ）', () => {
  it('設計書の軸の表（4 つの軸）と、ここの軸の値が、1 つずつ同じ（値が増える・減る・並びがちがうと落ちる）。none ＝設計書の「投稿しない」', () => {
    const docAxes = matrixAxesAfter(sec23, 'C. リベンジ版の入口')
    // 設計書の軸の名前（ここの短い名前との対応）
    const DOC_NAME: Record<keyof typeof AXES, string> = { クエリ: 'クエリ', 親: '親の読み込み', 結果: '投稿の結果', 状況: '状況' }
    expect(Object.keys(docAxes), '軸の名前と並び').toEqual(Object.keys(AXES).map((a) => DOC_NAME[a as keyof typeof AXES]))
    for (const axis of Object.keys(AXES) as (keyof typeof AXES)[]) {
      const mine = AXES[axis]
      const theirs = docAxes[DOC_NAME[axis]]
      expect(theirs, `軸「${axis}」の値の数`).toHaveLength(mine.length)
      expect(DOC_HEAD[axis], `軸「${axis}」の頭の文字の数`).toHaveLength(mine.length)
      theirs.forEach((v, i) => expect(v.startsWith(DOC_HEAD[axis][i]), `設計書の「${axis}」の ${i + 1} つ目「${v}」は「${DOC_HEAD[axis][i]}」で始まる`).toBe(true))
    }
  })
  it('全マスの数は 5×3×9×9＝1215', () => {
    expect(cells).toHaveLength(1215)
  })
  it('どのマスも、行のちょうど 1 行に当たる（当たらない・2 行に当たる・どのマスにも当たらない行は、1 つでもあれば落ちる）', () => {
    expect(result.unmatched.map(label)).toEqual([])
    expect(result.multi.map((m) => `${label(m.cell)}：${m.rows.join(' / ')}`)).toEqual([])
    expect(result.unusedRows).toEqual([])
  })
  it('「ありえない」の行は、どれも理由つき（空でない）', () => {
    const imp = ROWS.filter((r) => r.impossible !== undefined)
    expect(imp.length).toBeGreaterThan(0)
    for (const r of imp) expect(r.impossible!.trim(), r.name).not.toBe('')
  })
  it('数：ありえない 923・実行する 292（合わせて 1215）', () => {
    expect(cellsOf('impossible')).toHaveLength(923)
    expect(realCells).toHaveLength(292)
    expect(cellsOf('impossible').length + realCells.length).toBe(cells.length)
  })
  it('実行するマスの数を、軸ごとに分けても合う（クエリ別：ok・double 75・revOnly 20・unreadable・parentOnly 61）', () => {
    // revenge を使う 75 ＝ 番号がちがう 9・送れなかった 1・アレンジ版としてのあと 7・親が読めない（開いただけ 2・人が変わった 18・戻した 6）・
    //   そのまま 9・離れた 8・人が変わった 9・戻した 3・新しいレシピとして 2・アレンジ版として 1
    // revenge を使わない 61 ＝ 番号がちがう 9・親が読めない（開いただけ 2・人が変わった 16・戻した 6）・そのまま 8・離れた 7・人が変わった 8・戻した 3・新しいレシピとして 2
    // parent なし 20 ＝ そのまま 6・離れた 5・人が変わった 6・戻した 3
    const n = (q: string) => realCells.filter((c) => c.クエリ === q).length
    expect([n('ok'), n('double'), n('revOnly'), n('unreadable'), n('parentOnly')]).toEqual([75, 75, 20, 61, 61])
  })
  it('行の名前から行が引ける（rowByName の確かめ。名前の重複は classify が例外にする）', () => {
    expect(rowByName.size).toBe(ROWS.length)
  })
})

// ---------------------------------------------------------------- 実行：部品
type Variant = 'p400' | 'p404' | 'badinfo' | 'genLimit' | undefined
const PARENT_FIELD_KEYS = ['parentRecipeId', 'parentVersion', 'parentCopy']

/** 次の投稿の返事を仕込む */
function arm(api: FakeApi, r: string, v: Variant) {
  switch (r) {
    case '200':
      return api.lostReply(isCreateCall) // 保存は済み、返事だけが消える（2 回目の同じ札が 200）
    case '400rev':
      return v === 'p404' ? replyRevenge404(api) : replyRevenge400(api)
    case '400parent':
      return api.replyCreate(400, 'invalid', MSG.invalid, { parentRecipeId: v === 'genLimit' ? ARR.GEN_LIMIT : SERVER.badParent })
    case '404':
      return api.replyCreate(404, 'not_found', MSG.notFound, { parentRecipeId: ARR.NOT_FOUND })
    case '429':
      return api.replyError(isCreateCall, 429, 'recipe_limit', SERVER.limit)
    case 'unsure':
      return api.networkDown(isCreateCall)
    case '401n':
      return api.revokeAllSessions()
    default:
      return undefined // 201
  }
}

/** 送った本文が、開き方どおりか：revenge を使うなら revengeOf つき、使わないなら revengeOf の欄そのものがない。parent なしなら親の欄もない */
function assertBody(body: Record<string, unknown>, q: Q, w: World) {
  if (isActive(q)) expect(body.revengeOf, '送った revengeOf').toBe(REVENGE_ID)
  else expect('revengeOf' in body, 'revenge を使わない開き方は revengeOf を送らない').toBe(false)
  if (hasParentQ(q)) expect(body.parentRecipeId, '送った親の番号').toBe(w.parent.id)
  else for (const k of PARENT_FIELD_KEYS) expect(k in body, `parent なしの投稿に ${k} がない`).toBe(false)
}
function assertAllBodies(w: World, q: Q) {
  for (const b of bodies(w.api)) assertBody(b, q, w)
}

/** 開いた直後（親が読めたあと）の印・一言（note＝「リベンジ版としては開いていません」を見るか） */
function assertOpened(ctx: Ctx, q: Q, w: World, opts: { note?: boolean } = {}) {
  const note = opts.note ?? true
  if (isActive(q)) {
    expect(hasMark(ctx), '青紫の「🔁 リベンジ版」の印').toBe(true)
    expect(ctx.has(REV.ORANGE_MARK), '橙の「🌱 アレンジ版」は出ない').toBe(false)
    expect(ctx.has(orangeBand(w.parent.title)), '橙のアレンジの帯は出ない').toBe(false)
    if (note) expect(noteCount(ctx), 'revenge を使うときは無視の一言を出さない').toBe(0)
    expect(ctx.read().title, '親のまま入る').toBe(w.parent.title)
  } else {
    expect(hasMark(ctx), 'revenge を使わないので印は出ない').toBe(false)
    if (q === 'revOnly') expect(ctx.has(orangeBand(w.parent.title))).toBe(false)
    else expect(bandOf(ctx, 'status', orangeBand(w.parent.title)), 'ふつうのアレンジの橙の帯').toBeTruthy()
    if (note) expect(noteCount(ctx), 'revenge が読めない・parent なしのときだけ、無視の一言を 1 つ').toBe(q === 'parentOnly' ? 0 : 1)
  }
}

const newRecipeId = (w: World) => w.api.recipes[w.api.recipes.length - 1].id
const mineCount = (w: World) => w.api.recipes.filter((r) => r.authorId === w.me.id).length

/** 親が読めない画面（親の読み込みが 404・失敗） */
async function assertParentGone(ctx: Ctx, w: World, q: Q, p: P) {
  expect(ctx.find('投稿する'), '親が読めない画面に入力欄・投稿ボタンはない').toBeNull()
  expect(posts(w.api), '何も送らない').toHaveLength(0)
  if (p === 'notfound') {
    expect(ctx.has(ARR.NOT_FOUND)).toBe(true)
    expect(ctx.find(ARR.NEW_LINK)).not.toBeNull()
    await ctx.press(ARR.NEW_LINK)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.query().parent, '新しいレシピを書く：親を外す').toBeUndefined()
    expect(ctx.query().revenge, '新しいレシピを書く：revenge も外す').toBeUndefined()
    expect(hasMark(ctx)).toBe(false)
    await ctx.fill(EDITED)
    await ctx.press('投稿する')
    await settle(4)
    const b = bodies(w.api)[0]
    expect('revengeOf' in b, 'revengeOf が残らない').toBe(false)
    for (const k of PARENT_FIELD_KEYS) expect(k in b, k).toBe(false)
  } else {
    expect(ctx.has(ARR.LOAD_FAIL)).toBe(true)
    expect(ctx.find(ARR.RETRY)).not.toBeNull()
    await ctx.press(ARR.RETRY)
    await settle(4)
    // 読み込めたあと：revenge は付いたまま（アレンジと同じ）
    assertOpened(ctx, q, w, { note: false })
    await ctx.press('投稿する')
    await settle(4)
    assertAllBodies(w, q)
    expect(posts(w.api)).toHaveLength(1)
  }
}

// ---------------------------------------------------------------- 実行：そのまま
async function assertPlainOnce(c: Cell, v: Variant) {
  const q = c.クエリ as Q
  const p = c.親 as P
  const r = c.結果
  const act = isActive(q)
  const w = world()
  const ctx = await openAt(w, urlFor(q, w.parent.id), p)
  if (p !== 'ok') return assertParentGone(ctx, w, q, p)
  assertOpened(ctx, q, w)
  if (r === 'none') {
    expect(posts(w.api), '開いただけでは送らない').toHaveLength(0)
    return
  }
  await ctx.fill(EDITED)
  arm(w.api, r, v)
  await ctx.press('投稿する')
  await settle(4)
  // 帯のボタンが出るのは決まった結果だけ（表の「押せない」の行の確かめ。2026-11-28 の R3）：
  // 「アレンジ版として投稿する」は 400 fields.revengeOf だけ、「新しいレシピとして投稿する」は親の 404・親の欄の 400・世代の上限だけ
  expect(ctx.find(REV.AS_ARRANGE) !== null, `「アレンジ版として投稿する」が出るか（結果 ${r}）`).toBe(r === '400rev')
  expect(ctx.find(REV.AS_NEW) !== null, `「新しいレシピとして投稿する」が出るか（結果 ${r}）`).toBe(r === '400parent' || r === '404')
  if (r === '201') {
    expect(ctx.pathname()).toBe(`/recipes/${newRecipeId(w)}`)
    expect(posts(w.api)).toHaveLength(1)
  } else if (r === '200') {
    expect(alertText(ctx)).toContain(ARR.UNSURE)
    await ctx.press('投稿する')
    await settle(4)
    expect(posts(w.api)).toHaveLength(2)
    expect(posts(w.api)[1].headers['idempotency-key'], '同じ番号札').toBe(posts(w.api)[0].headers['idempotency-key'])
    expect(mineCount(w), '2 回目は 200 で、2 件にならない').toBe(1)
    expect(ctx.pathname()).toBe(`/recipes/${newRecipeId(w)}`)
  } else if (r === '400rev') {
    expect(bandOf(ctx, 'alert', REV.BAND), '赤の帯').toBeTruthy()
    expect(ctx.has(v === 'p404' ? SERVER.revNotMine : SERVER.revOtherRecipe), 'サーバーの文言をそのまま出す').toBe(true)
    expect(ctx.find(REV.AS_ARRANGE), 'アレンジ版として投稿する').not.toBeNull()
    expect(ctx.has(ARR.NOT_FOUND), '親が見つからない帯と取りちがえない').toBe(false)
    expect(ctx.has('前の投稿は削除されたので'), '番号札のレシピが消えた一言と取りちがえない').toBe(false)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.read().title, '入力は残る').toBe(EDITED.title)
    expect(hasMark(ctx), 'ボタンを押すまで、リベンジ版のまま').toBe(true)
    expect(posts(w.api)).toHaveLength(1)
  } else if (r === '400parent') {
    if (v === 'genLimit') {
      expect(ctx.has(ARR.GEN_LIMIT)).toBe(true)
      expect(ctx.find(REV.AS_NEW)).not.toBeNull()
    } else {
      expect(bandOf(ctx, 'alert', ARR.BAD_INFO)).toBeTruthy()
      expect(ctx.find(ARR.RELOAD_PARENT)).not.toBeNull()
      expect(ctx.find(REV.AS_NEW)).not.toBeNull()
    }
    expect(ctx.read().title).toBe(EDITED.title)
    if (act) expect(hasMark(ctx), 'revengeOf は付いたまま').toBe(true)
    if (v !== 'genLimit') {
      await ctx.press(ARR.RELOAD_PARENT)
      await settle(4)
      expect(ctx.has(ARR.BAD_INFO)).toBe(false)
      expect(ctx.read().title, '読み直しても入力は書き換えない').toBe(EDITED.title)
      await ctx.press('投稿する')
      await settle(4)
      expect(posts(w.api)).toHaveLength(2)
      expect(ctx.pathname()).toBe(`/recipes/${newRecipeId(w)}`)
    }
  } else if (r === '404') {
    expect(bandOf(ctx, 'alert', ARR.NOT_FOUND)).toBeTruthy()
    expect(ctx.find(REV.AS_NEW)).not.toBeNull()
    expect(ctx.read().title).toBe(EDITED.title)
    if (act) expect(hasMark(ctx), 'revengeOf は付いたまま').toBe(true)
  } else if (r === '429') {
    expect(alertText(ctx)).toContain(SERVER.limit.replace(/\s+/g, ''))
    expect(ctx.read().title).toBe(EDITED.title)
    expect(isDisabled(ctx.get('投稿する')), '押せる形に戻る').toBe(false)
    await ctx.press('投稿する')
    await settle(4)
    expect(posts(w.api)).toHaveLength(2)
    expect(ctx.pathname()).toBe(`/recipes/${newRecipeId(w)}`)
  } else if (r === 'unsure') {
    expect(alertText(ctx)).toContain(ARR.UNSURE)
    const raw = storedRaw(ctx)
    if (act) expect(raw, '預かりに revengeOf が親の欄と組で入る').toContain(`"revengeOf":${REVENGE_ID}`)
    else expect(raw, 'revenge を使わないので預かりに revengeOf はない').not.toContain('"revengeOf"')
    await ctx.press('投稿する')
    await settle(4)
    expect(posts(w.api)).toHaveLength(2)
    expect(posts(w.api)[1].headers['idempotency-key']).toBe(posts(w.api)[0].headers['idempotency-key'])
    expect(posts(w.api)[1].body, '同じ番号札には同じ本文').toEqual(posts(w.api)[0].body)
    expect(mineCount(w)).toBe(1)
  } else if (r === '401n') {
    expect(ctx.pathname()).toBe('/login')
    const raw = storedRaw(ctx)
    if (act) expect(raw).toContain(`"revengeOf":${REVENGE_ID}`)
    else expect(raw).not.toContain('"revengeOf"')
    await ctx.logIn(w.me)
    expect(ctx.pathname()).toBe('/recipes/new')
    if (hasParentQ(q)) expect(ctx.query().parent).toBe(String(w.parent.id))
    if (act) expect([ctx.query().revenge].flat().map(String)[0], '戻り先に revenge が残る').toBe(String(REVENGE_ID))
    expect(hasMark(ctx)).toBe(act)
    expect(ctx.read().title, '入力が戻る').toBe(EDITED.title)
    await ctx.press('投稿する')
    await settle(4)
    expect(posts(w.api)[posts(w.api).length - 1].headers['idempotency-key'], '同じ番号札').toBe(ctx.randomIds[0])
    expect(ctx.pathname()).toBe(`/recipes/${newRecipeId(w)}`)
  }
  assertAllBodies(w, q)
}
async function assertPlain(c: Cell) {
  const q = c.クエリ as Q
  if (q === 'unreadable' && c.親 === 'ok' && c.結果 === 'none') {
    // 読めない値を全部（文字・小数・0・負・空・桁あふれ）：どれも無視して、一言を 1 つ。本物の一覧の最初は下の assertPlainOnce でも流れる
    for (const bad of UNREADABLE_VALUES) {
      const w = world()
      const ctx = await openAt(w, urlFor('unreadable', w.parent.id, bad), 'ok')
      expect(hasMark(ctx), `revenge=${JSON.stringify(bad)} は無視`).toBe(false)
      expect(noteCount(ctx), `revenge=${JSON.stringify(bad)} の一言は 1 つ`).toBe(1)
      expect(bandOf(ctx, 'status', orangeBand(w.parent.title)), 'ふつうのアレンジとして開く').toBeTruthy()
    }
  }
  if (q === 'double' && c.親 === 'ok' && c.結果 === 'none') {
    // 2 つの最初の値を使う：投稿の revengeOf は最初の値（7）。2 つ目（8）ではない
    const w = world()
    const ctx = await openAt(w, urlFor('double', w.parent.id), 'ok')
    await ctx.press('投稿する')
    await settle(4)
    expect(bodies(w.api)[0].revengeOf).toBe(REVENGE_ID)
  }
  const variants: Variant[] = c.結果 === '400rev' ? ['p400', 'p404'] : c.結果 === '400parent' ? ['badinfo', 'genLimit'] : [undefined]
  for (const v of variants) {
    await assertPlainOnce(c, v)
    // 前の variant の画面を document から外す：画面が 2 つあると、ラベルから入力欄を探す部品（harness の fieldByLabel は document.getElementById を使う）が、
    // 前の画面の入力欄（書いた入力のまま残っている）を返してしまい、次の variant の「親のまま入る」が前の入力で見えてしまう。外した画面は afterEach の dispose が片づける
    for (const el of Array.from(document.body.children)) el.remove()
  }
}

// ---------------------------------------------------------------- 実行：送っている間に離れた
async function assertLeft(c: Cell) {
  const q = c.クエリ as Q
  const r = c.結果
  const act = isActive(q)
  const w = world()
  const url = urlFor(q, w.parent.id)
  const ctx = await openAt(w, url, 'ok')
  await ctx.fill(EDITED)
  const gate = holdCreate(w.api, { status: r === '200' ? 200 : 201 })
  void ctx.press('投稿する')
  await settle()
  expect(gate.pending, '送った要求が本当に止まっている').toBe(1)
  if (r === '401n') w.api.revokeAllSessions()
  await goTo(ctx, '/')
  expect(ctx.pathname()).toBe('/')
  if (r === '201' || r === '200') gate.release()
  else if (r === '400rev') gate.respond(400, revenge400Body())
  else if (r === '400parent') gate.respond(400, { code: 'invalid', detail: MSG.invalid, fields: { parentRecipeId: SERVER.badParent } })
  else if (r === '404') gate.respond(404, { code: 'not_found', detail: MSG.notFound, fields: { parentRecipeId: ARR.NOT_FOUND } })
  else if (r === '429') gate.respond(429, { code: 'recipe_limit', detail: SERVER.limit })
  else if (r === 'unsure') gate.fail()
  else gate.respond(401, { code: 'unauthorized', detail: MSG.unauthorized })
  await settle(8)
  expect(ctx.pathname(), '離れた画面は動かさない').toBe('/')
  expect(ctx.has(REV.BAND), '離れた別の画面に、リベンジ版の帯を出さない').toBe(false)
  expect(ctx.find(REV.AS_ARRANGE)).toBeNull()
  expect(ctx.find(REV.AS_NEW)).toBeNull()
  if (r === '201' || r === '200') {
    expect(ctx.has(`「${EDITED.title}」を投稿しました`)).toBe(true)
    expect(ctx.sessionStorage.holds('カレー粉'), '預かりは空になる').toBe(false)
    expect(mineCount(w)).toBe(1)
  } else if (r === 'unsure') {
    const first = posts(w.api)[0]
    const raw = storedRaw(ctx)
    if (act) expect(raw, '離れたあとの後始末でも、送った中身（revengeOf つき）で預ける').toContain(`"revengeOf":${REVENGE_ID}`)
    else expect(raw).not.toContain('"revengeOf"')
    w.api.clearCalls()
    await ctx.router.push(url)
    await settle(6)
    if (hasParentQ(q)) expect(w.api.detailGets(w.parent.id), '親を読まず、預かりの値で開く').toHaveLength(0)
    expect(ctx.read().title).toBe(EDITED.title)
    expect(ctx.has(ARR.RESTORED)).toBe(true)
    expect(hasMark(ctx)).toBe(act)
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(w.api)[0].headers['idempotency-key'], '同じ番号札').toBe(first.headers['idempotency-key'])
    expect(posts(w.api)[0].body).toEqual(first.body)
    expect(mineCount(w), '1 件').toBe(1)
  } else {
    expect(alertText(ctx)).toContain(`「${EDITED.title}」は保存できませんでした`)
    expect(ctx.sessionStorage.holds('カレー粉'), '確かな失敗は預かりに入れない').toBe(false)
    expect(mineCount(w)).toBe(0)
  }
  assertAllBodies(w, q)
}

// ---------------------------------------------------------------- 実行：預かりを作る（結果が分からない失敗・札切れ）
async function makePending(w: World, q: Q, r: string, url: string) {
  const ctx = await openAt(w, url, 'ok')
  await ctx.fill(EDITED)
  arm(w.api, r, undefined)
  await ctx.press('投稿する')
  await settle(6)
  expect(posts(w.api), '最初の 1 回は送った').toHaveLength(1)
  assertBody(bodies(w.api)[0], q, w)
  if (r === '401n') expect(ctx.pathname()).toBe('/login')
  return ctx
}
/** 結果が分からない預かり（開き直して戻す）か。200 は、1 回目の返事が消えた（結果が分からない）あとの送り直しの道なので同じ */
const viaReload = (r: string) => r === 'unsure' || r === '200'

/**
 * 人が変わった × 預かりのない結果（201・400・404・429・投稿しない）：別の人が使う端末になった（ログインの札を消して開き直し、別の人がログイン）。
 * 前の人の入力・番号札・revengeOf が残らず、捨てる預かりがないので一言も出さない（まちがって預かりを作っていれば、ここで見える）
 */
async function assertChangedNoPending(c: Cell) {
  const q = c.クエリ as Q
  const p = c.親 as P
  const r = c.結果
  const w = world()
  const url = urlFor(q, w.parent.id)
  const ctx = await openAt(w, url, 'ok')
  await ctx.fill(EDITED)
  if (r !== 'none') {
    arm(w.api, r, r === '400rev' ? 'p400' : r === '400parent' ? 'badinfo' : undefined)
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(w.api), '1 回送った').toHaveLength(1)
    assertBody(bodies(w.api)[0], q, w)
  }
  const keys = posts(w.api).map((x) => x.headers['idempotency-key'])
  changeParent(w, p)
  ctx.localStorage.clear() // 別の人が使う端末になった
  await ctx.reload(url)
  expect(ctx.pathname()).toBe('/login')
  await ctx.logIn(w.taro)
  expect(ctx.pathname()).toBe('/recipes/new')
  expect(ctx.has(ARR.MISMATCH), '捨てる預かりがないので、一言も出さない').toBe(false)
  expect(ctx.sessionStorage.holds('カレー粉'), '前の人の入力が残らない').toBe(false)
  for (const k of keys) expect(ctx.sessionStorage.holds(k), '前の人の番号札が残らない').toBe(false)
  expect(storedRaw(ctx), '前の人の revengeOf が残らない').not.toContain('"revengeOf"')
  if (p === 'ok') {
    assertOpened(ctx, q, w, { note: false })
    expect(ctx.read().title, '前の人の入力を出さない').not.toBe(EDITED.title)
  } else if (p === 'notfound') {
    expect(ctx.has(ARR.NOT_FOUND)).toBe(true)
    expect(ctx.find('投稿する')).toBeNull()
  } else {
    expect(ctx.has(ARR.LOAD_FAIL)).toBe(true)
    expect(ctx.find('投稿する')).toBeNull()
  }
}

/** 預かりを作ったあと、親の状態を変える（親の読み込みの軸） */
function changeParent(w: World, p: string) {
  if (p === 'notfound') w.api.removeBehindTheScenes(w.parent.id)
  if (p === 'failed') w.api.replyError(isDetailGet(w.parent.id), 500, 'internal', MSG.server, undefined, { times: 1 })
}

async function assertChanged(c: Cell) {
  const q = c.クエリ as Q
  const p = c.親 as P
  const r = c.結果
  if (!PEND.includes(r)) return assertChangedNoPending(c) // 預かりのない結果（NON_PEND）
  const w = world()
  const url = urlFor(q, w.parent.id)
  const ctx = await makePending(w, q, r, url)
  const oldKey = ctx.randomIds[0]
  changeParent(w, p)
  if (viaReload(r)) {
    ctx.localStorage.clear() // 別の人が使う端末になった
    await ctx.reload(url)
    expect(ctx.pathname()).toBe('/login')
  }
  await ctx.logIn(w.taro)
  expect(ctx.pathname()).toBe('/recipes/new')
  expect(ctx.has(ARR.MISMATCH), '捨てたことを一言で伝える').toBe(true)
  expect(ctx.sessionStorage.holds('カレー粉'), '前の人の入力が残らない').toBe(false)
  expect(ctx.sessionStorage.holds(oldKey), '前の人の番号札が残らない').toBe(false)
  expect(storedRaw(ctx), '前の人の預かりの revengeOf が残らない').not.toContain('"revengeOf"')
  if (p === 'ok') {
    assertOpened(ctx, q, w, { note: false })
    // parent なしの画面は空のフォーム（親の中身が入らない）。送れるよう入力する
    if (!hasParentQ(q)) await ctx.fill(EDITED)
    await ctx.press('投稿する')
    await settle(6)
    const last = posts(w.api)[posts(w.api).length - 1]
    assertBody(last.body, q, w)
    expect(last.headers['idempotency-key'], '前の人の番号札は使わない').not.toBe(oldKey)
  } else if (p === 'notfound') {
    expect(ctx.has(ARR.NOT_FOUND)).toBe(true)
    expect(ctx.find('投稿する')).toBeNull()
    expect(posts(w.api), '前の人の入力を、別の人が送る道がない').toHaveLength(1)
  } else {
    expect(ctx.has(ARR.LOAD_FAIL)).toBe(true)
    expect(ctx.find('投稿する')).toBeNull()
    expect(posts(w.api)).toHaveLength(1)
  }
}

async function assertRestored(c: Cell) {
  const q = c.クエリ as Q
  const p = c.親 as P
  const r = c.結果
  const act = isActive(q)
  const w = world()
  const url = urlFor(q, w.parent.id)
  const ctx = await makePending(w, q, r, url)
  const first = posts(w.api)[0]
  changeParent(w, p)
  w.api.clearCalls()
  if (viaReload(r)) await ctx.reload(url)
  else await ctx.logIn(w.me)
  await settle(6)
  expect(ctx.pathname()).toBe('/recipes/new')
  if (hasParentQ(q)) expect(w.api.detailGets(w.parent.id), '親を読まず、預かりの値で開く（親が消えていても・読み込みが失敗しても開ける）').toHaveLength(0)
  expect(ctx.read().title, '入力が戻る').toBe(EDITED.title)
  if (viaReload(r)) expect(ctx.has(ARR.RESTORED)).toBe(true)
  expect(hasMark(ctx), '親の欄と revengeOf が組で戻る').toBe(act)
  expect(draftOtherCount(ctx), '同じ番号（URL の revenge と預かりの revengeOf が同じ）・預かりに revengeOf がないときは、「別の失敗の記録のリベンジ版として戻しました」を出さない').toBe(0)
  expect(draftRestoredCount(ctx), '同じ番号・預かりに revengeOf がないときは、「…リベンジ版として戻しました」も出さない').toBe(0)
  expect(ctx.has(REV.ORANGE_MARK)).toBe(false)
  await ctx.press('投稿する')
  await settle(6)
  const last = posts(w.api)[posts(w.api).length - 1]
  expect(last.headers['idempotency-key'], '同じ番号札').toBe(first.headers['idempotency-key'])
  expect(last.body, '同じ本文（revengeOf も同じ）').toEqual(first.body)
  expect(mineCount(w), '1 件').toBe(1)
  expect(storedRaw(ctx), '成功したら預かりは空').not.toContain('カレー粉')
}

// ---------------------------------------------------------------- 実行：帯のボタン
async function assertAsNewOnce(c: Cell, v: Variant) {
  const q = c.クエリ as Q
  const w = world()
  const url = urlFor(q, w.parent.id)
  const ctx = await openAt(w, url, 'ok')
  await ctx.fill(EDITED)
  arm(w.api, c.結果, v)
  await ctx.press('投稿する')
  await settle(4)
  const firstKey = posts(w.api)[0].headers['idempotency-key']
  await ctx.press(ctx.get(REV.AS_NEW))
  // 開いたときに決めた一言のまま：押したあとの操作で、事実でない「リベンジ版としては開いていません」を足さない（revenge が読めない開き方だけ、開いたときの 1 つが残る）
  expect(noteCount(ctx), '押したあとに、無視の一言を増やさない（開いたときの数のまま）').toBe(q === 'unreadable' ? 1 : 0)
  expect(hasMark(ctx), '親を外すので revengeOf も外れる（印が消える）').toBe(false)
  expect(ctx.has(REV.ORANGE_MARK)).toBe(false)
  expect(ctx.has(orangeBand(w.parent.title))).toBe(false)
  expect(ctx.read().title, '入力は残る').toBe(EDITED.title)
  await ctx.press('投稿する')
  await settle(4)
  expect(posts(w.api)).toHaveLength(2)
  const b = bodies(w.api)[1]
  for (const k of [...PARENT_FIELD_KEYS, 'revengeOf']) expect(k in b, `ふつうの投稿に ${k} が残らない`).toBe(false)
  expect(posts(w.api)[1].headers['idempotency-key'], '本文がちがうので番号札は新しい').not.toBe(firstKey)
  expect(ctx.pathname()).toBe(`/recipes/${newRecipeId(w)}`)

  // 外したあとの預かり：親の欄も revengeOf も入らず、開き直すとふつうの投稿として戻る
  const w2 = world()
  const ctx2 = await openAt(w2, url, 'ok')
  await ctx2.fill(EDITED)
  arm(w2.api, c.結果, v)
  await ctx2.press('投稿する')
  await settle(4)
  await ctx2.press(ctx2.get(REV.AS_NEW))
  expect(noteCount(ctx2), '押したあとの無視の一言（2 つ目の画面）').toBe(q === 'unreadable' ? 1 : 0)
  w2.api.networkDown(isCreateCall)
  await ctx2.press('投稿する')
  await settle(6)
  const raw = storedRaw(ctx2)
  expect(raw, '外したあとの預かりに revengeOf が残らない').not.toContain('"revengeOf"')
  expect(raw).not.toContain('"parentRecipeId"')
  await ctx2.reload(url)
  await settle(6)
  expect(hasMark(ctx2), '開き直しても、リベンジ版に戻らない').toBe(false)
  // 結果が分からない預かり（pending）で戻る：自分で外した記録の番号（revengeDropped）は使わない（表 C-2。再レビュー 2 回目の推奨 1・決め＝A）。
  // URL に revenge があれば（正しい・読めない）G4 を 1 つ出す（日をあけた新しい入口に、押した「リベンジ版」が使われなかったことを伝える）。URL に revenge がなければ 0
  expect(noteCount(ctx2), '開き直した画面（pending）：URL に revenge があれば G4 を 1 つ出す（自分で外した番号は使わない）').toBe(q === 'parentOnly' ? 0 : 1)
  expect(ctx2.read().title).toBe(EDITED.title)
  await ctx2.press('投稿する')
  await settle(6)
  const last = bodies(w2.api)[bodies(w2.api).length - 1]
  for (const k of [...PARENT_FIELD_KEYS, 'revengeOf']) expect(k in last, k).toBe(false)
}
async function assertAsNew(c: Cell) {
  for (const v of c.結果 === '400parent' ? (['badinfo', 'genLimit'] as Variant[]) : [undefined]) await assertAsNewOnce(c, v)
}

async function assertAsArrange(c: Cell) {
  const q = c.クエリ as Q
  for (const v of ['p400', 'p404'] as Variant[]) {
    const w = world()
    const ctx = await openAt(w, urlFor(q, w.parent.id), 'ok')
    await ctx.fill(EDITED)
    arm(w.api, '400rev', v)
    await ctx.press('投稿する')
    await settle(4)
    const first = bodies(w.api)[0]
    const firstKey = posts(w.api)[0].headers['idempotency-key']
    // 押したあとの 2 回目を止めておき、送っている間（まだこの画面にいる）に一言を数える
    const gate = holdCreate(w.api)
    await ctx.press(ctx.get(REV.AS_ARRANGE))
    await settle(4)
    expect(gate.pending, '2 回目の要求が本当に止まっている').toBe(1)
    expect(noteCount(ctx), '押したあとに、事実でない「リベンジ版としては開いていません」を出さない').toBe(0)
    gate.release()
    await settle(6)
    expect(posts(w.api), '「アレンジ版として投稿する」は revengeOf を外して送る').toHaveLength(2)
    expect(posts(w.api)[1].headers['idempotency-key'], 'revengeOf を外した本文は中身がちがうので、番号札は新しい').not.toBe(firstKey)
    const second = bodies(w.api)[1]
    expect('revengeOf' in second, 'revengeOf だけ外れる').toBe(false)
    expect(second.parentRecipeId, 'parentRecipeId は残る').toBe(w.parent.id)
    expect(second.parentVersion).toBe(first.parentVersion)
    expect(second.parentCopy).toEqual(first.parentCopy)
    expect(second.title, '入力は消えない').toBe(first.title)
    expect(second.ingredients).toEqual(first.ingredients)
    expect(second.steps).toEqual(first.steps)
    expect(ctx.pathname()).toBe(`/recipes/${newRecipeId(w)}`)
    expect(mineCount(w)).toBe(1)
  }
}

/** 預かりの番号と URL の番号がちがう（指摘 2・決め＝A）：預かりのまま戻し、画面の上に一言を 1 つ出す */
async function assertMismatch(c: Cell) {
  const p = c.親 as P
  const r = c.結果
  const w = world()
  const urlOld = `/recipes/new?parent=${w.parent.id}&revenge=${REVENGE_ID_2}` // 預かりを作ったときの URL（記録 8）
  const urlNow = urlFor(c.クエリ as Q, w.parent.id) // 開き直すときの URL（記録 7）
  const ctx = await openAt(w, urlOld, 'ok')
  await ctx.fill(EDITED)
  arm(w.api, r, undefined)
  await ctx.press('投稿する')
  await settle(6)
  expect(posts(w.api), '最初の 1 回は送った').toHaveLength(1)
  const first = posts(w.api)[0]
  expect(first.body.revengeOf, '預かりに入る revengeOf は、そのときの URL の 8').toBe(REVENGE_ID_2)
  if (r === '401n') expect(ctx.pathname()).toBe('/login')
  changeParent(w, p)
  w.api.clearCalls()
  if (viaReload(r)) await ctx.reload(urlNow)
  else {
    // ログイン画面にいる間に、別の記録（7）の URL を開く：ログインのあと、その URL で戻る
    await ctx.router.push(urlNow)
    await settle(4)
    await ctx.logIn(w.me)
  }
  await settle(6)
  expect(ctx.pathname()).toBe('/recipes/new')
  // URL の revenge：正しい（7）・読めない・ない。どれも預かりの番号（8）とちがう
  if (c.クエリ === 'ok') expect(String(ctx.query().revenge), '開いた URL は 7').toBe(String(REVENGE_ID))
  else if (c.クエリ === 'double') expect([ctx.query().revenge].flat().map(String), '開いた URL は 7 と 8（最初の 7 を使う）').toEqual([String(REVENGE_ID), String(REVENGE_ID_2)])
  else if (c.クエリ === 'parentOnly') expect(ctx.query().revenge, '開いた URL に revenge はない').toBeUndefined()
  else expect(String(ctx.query().revenge), '開いた URL の revenge は読めない値').toBe('abc')
  expect(w.api.detailGets(w.parent.id), '親を読まず、預かりの値で開く').toHaveLength(0)
  expect(ctx.read().title, '入力が戻る').toBe(EDITED.title)
  expect(hasMark(ctx), '預かりのまま、リベンジ版で戻る').toBe(true)
  // URL に別の番号の revenge がある：「別の失敗の記録の…」。URL に revenge がない・読めない：「別の」と言わず「リベンジ版として戻しました」（推奨 3・決め＝A）
  const otherNum = c.クエリ === 'ok' || c.クエリ === 'double' // 2 つのときは最初の値（7）を使うので、預かりの 8 とちがう番号がある
  expect(draftOtherCount(ctx), '「…別の失敗の記録のリベンジ版として戻しました」は、URL に別の番号の revenge があるときだけ 1 つ').toBe(otherNum ? 1 : 0)
  expect(draftRestoredCount(ctx), '「…リベンジ版として戻しました」は、URL に revenge がない・読めないときだけ 1 つ').toBe(otherNum ? 0 : 1)
  expect(noteCount(ctx), '「リベンジ版としては開いていません」は出さない（事実でない）').toBe(0)
  expect(ctx.has(REV.ORANGE_MARK)).toBe(false)
  await ctx.press('投稿する')
  await settle(6)
  const last = posts(w.api)[posts(w.api).length - 1]
  expect(last.headers['idempotency-key'], '同じ番号札').toBe(first.headers['idempotency-key'])
  expect((last.body as Record<string, unknown>).revengeOf, '押した記録（URL の 7）ではなく、預かりの 8 のまま送る').toBe(REVENGE_ID_2)
  expect(last.body, '同じ本文').toEqual(first.body)
  expect(mineCount(w), '1 件').toBe(1)
}

/** 「アレンジ版として投稿する」を押したが入力が足りなくて送れなかった（指摘 5）：何も送らず、revengeOf も帯も番号札も変えない */
async function assertAsArrangeShort(c: Cell) {
  const q = c.クエリ as Q
  for (const v of ['p400', 'p404'] as Variant[]) {
    const w = world()
    const ctx = await openAt(w, urlFor(q, w.parent.id), 'ok')
    await ctx.fill(EDITED)
    arm(w.api, '400rev', v)
    await ctx.press('投稿する')
    await settle(4)
    expect(posts(w.api)).toHaveLength(1)
    const firstKey = posts(w.api)[0].headers['idempotency-key']
    await ctx.type('タイトル', '') // 帯が出たあとに、タイトルを消した
    await ctx.press(ctx.get(REV.AS_ARRANGE))
    await settle(4)
    expect(posts(w.api), '入力が足りないので、何も送らない').toHaveLength(1)
    expect(hasMark(ctx), '送らなかったので、revengeOf は付いたまま（印が残る）').toBe(true)
    expect(bandOf(ctx, 'alert', REV.BAND), '赤の帯も残る').toBeTruthy()
    expect(ctx.find(REV.AS_ARRANGE), 'ボタンも残る（直して、もう一度押せる）').not.toBeNull()
    expect(noteCount(ctx)).toBe(0)
    expect(ctx.read().title, '入力は消えない').toBe('')
    // 直してからもう一度押すと、そのとき初めて revengeOf を外して、新しい番号札で送る
    await ctx.type('タイトル', EDITED.title as string)
    await ctx.press(ctx.get(REV.AS_ARRANGE))
    await settle(6)
    expect(posts(w.api)).toHaveLength(2)
    expect('revengeOf' in bodies(w.api)[1], 'revengeOf を外して送る').toBe(false)
    expect(posts(w.api)[1].headers['idempotency-key']).not.toBe(firstKey)
    expect(mineCount(w)).toBe(1)
  }
}

/** 「アレンジ版として投稿する」を押したあとの 2 回目の投稿の結果（指摘 5）：429・結果が分からない・401（取り直せない） */
async function assertAsArrange2(c: Cell) {
  const q = c.クエリ as Q
  const res = c.結果
  const w = world()
  const u = urlFor(q, w.parent.id)
  const ctx = await openAt(w, u, 'ok')
  await ctx.fill(EDITED)
  arm(w.api, '400rev', 'p400')
  await ctx.press('投稿する')
  await settle(4)
  const firstKey = posts(w.api)[0].headers['idempotency-key']
  arm(w.api, res, undefined)
  await ctx.press(ctx.get(REV.AS_ARRANGE))
  await settle(6)
  expect(posts(w.api), '押したあと、2 回目を送った').toHaveLength(2)
  const second = posts(w.api)[1]
  expect('revengeOf' in (second.body as Record<string, unknown>), 'revengeOf を外して送る').toBe(false)
  expect(second.headers['idempotency-key'], '番号札は新しい').not.toBe(firstKey)
  // 201・200・404・400（親の欄）：ふつうのアレンジの投稿と同じ動き。revengeOf は外れたまま（印・リベンジの帯に戻らない）
  if (res === '201') {
    expect(ctx.pathname(), '作ったレシピへ').toBe(`/recipes/${newRecipeId(w)}`)
    expect(mineCount(w), '1 件').toBe(1)
    return
  }
  if (res === '200') {
    // 2 回目の返事が消えた（結果が分からない）→ 同じ札で送り直すと 200（2 件にならない）
    expect(alertText(ctx)).toContain(ARR.UNSURE)
    expect(hasMark(ctx), 'revengeOf は外れたまま').toBe(false)
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(w.api)).toHaveLength(3)
    expect(posts(w.api)[2].headers['idempotency-key'], '同じ番号札').toBe(second.headers['idempotency-key'])
    expect('revengeOf' in (posts(w.api)[2].body as Record<string, unknown>)).toBe(false)
    expect(mineCount(w), '2 回目は 200 で、2 件にならない').toBe(1)
    expect(ctx.pathname()).toBe(`/recipes/${newRecipeId(w)}`)
    return
  }
  if (res === '404' || res === '400parent') {
    expect(bandOf(ctx, 'alert', res === '404' ? ARR.NOT_FOUND : ARR.BAD_INFO), 'ふつうのアレンジの帯').toBeTruthy()
    expect(ctx.find(REV.AS_NEW), '「新しいレシピとして投稿する」').not.toBeNull()
    expect(bandOf(ctx, 'alert', REV.BAND), 'リベンジの帯は出し直さない').toBeFalsy()
    expect(hasMark(ctx), 'revengeOf は外れたまま').toBe(false)
    expect(ctx.read().title, '入力は消えない').toBe(EDITED.title)
    expect(mineCount(w)).toBe(0)
    return
  }
  if (res === '429') {
    expect(noteCount(ctx), '事実でない一言を出さない').toBe(0)
    expect(alertText(ctx)).toContain(SERVER.limit.replace(/\s+/g, ''))
    expect(hasMark(ctx), 'revengeOf は外れたまま').toBe(false)
    expect(bandOf(ctx, 'alert', REV.BAND), '帯は出し直さない').toBeFalsy()
    expect(ctx.read().title, '入力は消えない').toBe(EDITED.title)
    await ctx.press('投稿する')
    await settle(6)
    expect(posts(w.api)).toHaveLength(3)
    expect(posts(w.api)[2].headers['idempotency-key'], '429 は札を使い切らないので、同じ番号札').toBe(second.headers['idempotency-key'])
    expect('revengeOf' in (posts(w.api)[2].body as Record<string, unknown>)).toBe(false)
    expect(ctx.pathname()).toBe(`/recipes/${newRecipeId(w)}`)
  } else if (res === 'unsure') {
    expect(noteCount(ctx), '事実でない一言を出さない').toBe(0)
    expect(alertText(ctx)).toContain(ARR.UNSURE)
    expect(storedRaw(ctx), '預かりに revengeOf を入れない（外したあとの本文のまま）').not.toContain('"revengeOf"')
    expect(storedRaw(ctx)).toContain('カレー粉')
    await ctx.reload(u)
    await settle(6)
    expect(ctx.read().title, '入力が戻る').toBe(EDITED.title)
    expect(hasMark(ctx), '外したあとの本文のまま。リベンジ版に戻らない').toBe(false)
    // 結果が分からない預かり（pending）：自分で外した番号は使わない（表 C-2）。URL の revenge（7）は使われなかったので、G4 を 1 つ出す
    expect(noteCount(ctx), '結果が分からない預かりで戻ったので、URL の revenge が使われなかったことを G4 で伝える（自分で外した番号は使わない）').toBe(1)
    await ctx.press('投稿する')
    await settle(6)
    const last = posts(w.api)[posts(w.api).length - 1]
    expect(last.headers['idempotency-key'], '同じ番号札').toBe(second.headers['idempotency-key'])
    expect(last.body, '同じ本文').toEqual(second.body)
    expect(mineCount(w), '1 件').toBe(1)
  } else {
    expect(ctx.pathname()).toBe('/login')
    expect(storedRaw(ctx), 'ログイン画面へ移る預かりに revengeOf を入れない').not.toContain('"revengeOf"')
    expect(storedRaw(ctx)).toContain('カレー粉')
    await ctx.logIn(w.me)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.read().title, '入力が戻る').toBe(EDITED.title)
    expect(hasMark(ctx), '外したあとの本文のまま。リベンジ版に戻らない').toBe(false)
    expect(noteCount(ctx), '自分で外したので、事実でない「リベンジ版としては開いていません」を出さない（ログインのあと戻った URL にはまだ revenge がある）').toBe(0)
    await ctx.press('投稿する')
    await settle(6)
    const last = posts(w.api)[posts(w.api).length - 1]
    expect(last.headers['idempotency-key'], '同じ番号札').toBe(second.headers['idempotency-key'])
    expect('revengeOf' in (last.body as Record<string, unknown>)).toBe(false)
    expect(ctx.pathname()).toBe(`/recipes/${newRecipeId(w)}`)
  }
}

async function assertCell(c: Cell) {
  switch (c.状況) {
    case 'plain':
      return assertPlain(c)
    case 'left':
      return assertLeft(c)
    case 'changed':
      return assertChanged(c)
    case 'restored':
      return assertRestored(c)
    case 'asNew':
      return assertAsNew(c)
    case 'asArrange':
      return assertAsArrange(c)
    case 'mismatch':
      return assertMismatch(c)
    case 'asArrangeShort':
      return assertAsArrangeShort(c)
    case 'asArrange2':
      return assertAsArrange2(c)
    default:
      throw new Error(`知らない状況：${c.状況}`)
  }
}

/** 実行の単位：1 マスが 1 回の実行 */
const runs = realCells
describe('全マスの表：実行するマスを 1 つずつ画面で確かめる（帯のボタンが出るのは決まった結果だけ。実装がまだ無い間は revenge を使うマスが落ちる）', () => {
  it('実行するマスの数と、ここで回す数が同じ（回し忘れ・余計に回すがない）', () => {
    expect(runs).toHaveLength(292)
    expect(new Set(runs.map(label)).size).toBe(292)
  })
  it.each(runs.map((c) => [label(c), c] as const))('%s', async (_name, c) => {
    await assertCell(c)
  })
})

// 表の「押せない：帯のボタンは決まった結果だけに出る」の行の確かめを、表の外に独立して置く（2026-11-28、再レビュー 1 回目の F6：
// 前は表自身の題を指していた。表は除いたマスを流さないので、除いた理由の確かめにならない）。
// 軸：開き方 5 × 投稿の結果 8（投稿しないを除く）。サーバーが返さない組（revenge を使わない開き方の 400 revengeOf・parent なしの親の 400／404 と
// 400 revengeOf）は、表の「返らない」の行が本物のサーバーで確かめるので、ここでは送らない（理由は下の reachable）
describe('帯のボタンは、決まった結果のあとにだけ出る（押せないの確かめ）', () => {
  const reachable = (q: string, r: string) => {
    if (r === '400rev' && !isActive(q as Q)) return false // revengeOf を送らない開き方は、その 400 が返らない
    if (NOP.includes(q) && (r === '400parent' || r === '404')) return false // parent がない投稿は、親の欄の 400・親の 404 が返らない
    return true
  }
  const cells = AXES.クエリ.flatMap((q) => R_POST.filter((r) => reachable(q, r)).map((r) => ({ q, r })))
  it('流す組は 35（ちょうど。5 × 8 から、返らない 5 組＝revenge を使わない 3 つの開き方 × 400 revengeOf と、parent なし × 親の欄の 400・親の 404 を除く）', () => expect(cells).toHaveLength(35))
  it.each(cells.map((c) => [`${c.q}×${c.r}`, c] as const))('%s', async (_n, c) => {
    const w = world()
    const ctx = await openAt(w, urlFor(c.q as Q, w.parent.id), 'ok')
    await ctx.fill(EDITED)
    arm(w.api, c.r, undefined)
    await ctx.press('投稿する')
    await settle(4)
    expect(ctx.find(REV.AS_ARRANGE) !== null, '「アレンジ版として投稿する」は 400 fields.revengeOf のあとだけ').toBe(c.r === '400rev')
    expect(ctx.find(REV.AS_NEW) !== null, '「新しいレシピとして投稿する」は親の 404・親の欄の 400 のあとだけ').toBe(c.r === '400parent' || c.r === '404')
  })
})
