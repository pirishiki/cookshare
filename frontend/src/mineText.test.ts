// 画面の一言（src/mineText.ts。tipText.ts・cookText.ts と同じ作りの純粋な関数・定数。実装担当が最初に作る）の確かめ。
// 第 3 段階 3-3 の ②-1・作りたい／定番の付ける・外す（SC94〜SC97 の文言）。決まりの本体は docs/screen-design-stage3.md の 2.2 節の表「一言の文言」。
// 画面のテスト（mine-*.test.ts）は、ここで決めた文言を mineText.ts から import して使う（文言を画面のテストにも書き写さない）。
// この 1 本が、設計書の文言と 1 文字ずつ突き合わせる（設計書の表の全行が画面に対応するか・画面の文が設計書にあるか）。
// 確かめる部品は src/mineText.ts。突き合わせの部品（src/testing/mineDoc.ts）が壊れても緑にならないことは、src/mine-doc.test.ts が悪い例の表で確かめる。
// 名前と型の一覧（実装担当が守る）は src/testing/mineScenes.ts の先頭のコメント。
import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { sectionOf, quotedTokens, scRows } from './testing/tipsDoc'
import { subsectionOf, phraseTable, diffPhrases } from './testing/mineDoc'
// 注意：実装がまだない間は、下の import が解決できず、このファイルは全部落ちる（落ちるテストを先に。mine-doc.test.ts は別なので緑のまま）
import { MINE_WANT, MINE_STAPLE, MINE_WANT_ON, MINE_STAPLE_ON, MINE_RECIPE_GONE, mineButtonName, mineUnsure, mineLeftMessage } from './mineText'
import { FAVORITE_BUTTON_ON } from './socialText'
import { FOLLOW_PRESSED_MARK } from './followText'

const doc = readFileSync(`${__dirname}/../../docs/screen-design-stage3.md`, 'utf8')
const sec22 = sectionOf(doc, '## 2.2 ')
const toggleSec = subsectionOf(sec22, '### 付ける・外す')

/** 設計書の表の出来事（行の名前）と、画面の文言の対応（題は設計書の書き方の文字そのもの「{題}」で突き合わせる） */
const EXPECTED = new Map<string, string>([
  ['作りたいを付けて、結果が分からない', mineUnsure('want', true)],
  ['作りたいを外して、結果が分からない', mineUnsure('want', false)],
  ['定番にして、結果が分からない', mineUnsure('staple', true)],
  ['定番を外して、結果が分からない', mineUnsure('staple', false)],
  ['404（付ける・外す・戻す）', MINE_RECIPE_GONE],
  ['離れた先：作りたい・結果が分からない', mineLeftMessage('unsure', 'want', '{題}')],
  ['離れた先：定番・結果が分からない', mineLeftMessage('unsure', 'staple', '{題}')],
  ['離れた先：404', mineLeftMessage('gone', 'want', '{題}')],
  // 429 は文言を持たない（サーバーの detail をそのまま出す）。画面の関数にしないことを、設計書の文字で固定する
  ['離れた先：429', 'detail をそのまま'],
])

describe('設計書の文言どおり（2.2 節の表「一言の文言」）', () => {
  it('表は 9 行ちょうど。全行が画面の文言に対応し、画面の文言に設計書にないものがない（1 文字ずつ同じ）', () => {
    const rows = phraseTable(sec22)
    expect(rows.size, '設計書の表の行数（増減したら数え直してここを直す）').toBe(9)
    expect(EXPECTED.size).toBe(9)
    expect(diffPhrases(rows, EXPECTED)).toEqual([])
  })

  it('結果が分からないときの一言：4 つとも別の文。「（もう一度押せます）」で終わる。「できませんでした」と言い切らない', () => {
    const four = [mineUnsure('want', true), mineUnsure('want', false), mineUnsure('staple', true), mineUnsure('staple', false)]
    expect(new Set(four).size).toBe(4)
    for (const t of four) {
      expect(t.endsWith('（もう一度押せます）'), t).toBe(true)
      expect(t).not.toContain('できませんでした')
      expect(t).toContain('分かりません')
    }
    expect(mineUnsure('want', true)).toBe('作りたいに入れられたか分かりません（もう一度押せます）')
    expect(mineUnsure('staple', false)).toBe('定番から外せたか分かりません（もう一度押せます）')
  })

  it('離れた先の一言：題が入る。作りたい・定番・削除済みで別の文。削除済みは種類によらず同じ文', () => {
    expect(mineLeftMessage('unsure', 'want', '肉じゃが')).toBe('「肉じゃが」の作りたいは、できたか確かめられませんでした')
    expect(mineLeftMessage('unsure', 'staple', '肉じゃが')).toBe('「肉じゃが」の定番は、できたか確かめられませんでした')
    expect(mineLeftMessage('gone', 'want', '肉じゃが')).toBe('「肉じゃが」は削除されたため、作りたい・定番を変えられませんでした')
    expect(mineLeftMessage('gone', 'staple', '肉じゃが'), '削除済みは「作りたい・定番」と両方を言う文で、種類によらない').toBe(mineLeftMessage('gone', 'want', '肉じゃが'))
    expect(mineLeftMessage('unsure', 'want', 'A')).not.toBe(mineLeftMessage('unsure', 'staple', 'A'))
    expect(mineLeftMessage('unsure', 'want', 'A')).not.toBe(mineLeftMessage('gone', 'want', 'A'))
    // 題はそのまま入る（「」・改行・長い字でも文を壊さない。題を加工しない）
    expect(mineLeftMessage('unsure', 'want', '「あ」\nい')).toBe('「「あ」\nい」の作りたいは、できたか確かめられませんでした')
  })

  it('ボタンの名前：「📌 作りたい」「⭐ 定番にする」。設計書の 2.2 節にもその文字がある。mineButtonName は種類で引く', () => {
    expect(MINE_WANT).toBe('📌 作りたい')
    expect(MINE_STAPLE).toBe('⭐ 定番にする')
    expect(toggleSec).toContain(`「${MINE_WANT}」`)
    expect(toggleSec).toContain(`「${MINE_STAPLE}」`)
    expect(mineButtonName('want')).toBe(MINE_WANT)
    expect(mineButtonName('staple')).toBe(MINE_STAPLE)
    expect(MINE_WANT).not.toBe(MINE_STAPLE)
  })

  it('付いているときの見える文字：「✓ 作りたい」「✓ 定番」。設計書の 2.2 節の項目「押したときの見た目」にその文字がある（♡・フォロー・なるほども同じ項目に並ぶ）', () => {
    const look = toggleSec.split('\n').find((l) => l.startsWith('- **押したときの見た目**')) ?? ''
    expect(look, '項目「押したときの見た目」が 2.2 節「付ける・外す」にある').not.toBe('')
    for (const s of [MINE_WANT_ON, MINE_STAPLE_ON, FAVORITE_BUTTON_ON, FOLLOW_PRESSED_MARK, '✓ なるほど']) expect(look, s).toContain(`「${s}」`)
  })

  it('404 の一言は、2.1 節（なるほど）・3-1 の「このレシピか、前の記録は…」とは別の文として、設計書の表のとおり', () => {
    expect(MINE_RECIPE_GONE).toBe('このレシピは削除されました')
    expect(toggleSec).toContain(`「${MINE_RECIPE_GONE}」`)
  })
})

describe('設計書の「…」の文は、全部ここに対応する（設計書にあって画面にない文言・取りちがえを落とす）', () => {
  // ここに入れるのは、画面に出す文言ではないもの（言葉の指し示し・節の名前・埋め込みの印）と、その理由
  const NOT_A_MESSAGE: Record<string, string> = {
    '{題}': '入れ子の「「{題}」の…」のいちばん内側（埋め込む題の印。外側の文は mineLeftMessage が持つ）',
    作ってみた: '詳細の「作ってみた」の箇所の名前（3-1 の画面。⭐ を置く場所の指し示し）',
    結果のあと: '要件定義書 3.5 のボタン一覧の列の名前の指し示し',
    失敗の記録のあと: '設計書 3 節の箇条の題の指し示し（リベンジへの誘導を出さない決めと同じ考え方）',
    押していない: '最初の状態の名前（全マスの表の軸の値。画面の文言ではない）',
    分かりません: '「「分かりません」を付けない」の、付けない言葉の指し示し（429 は detail をそのまま出す）',
    付いていない: '404 のあとの状態の名前（aria-pressed が偽になること。画面の文言ではない）',
    保存しました: '「「保存しました」と出て反映されない形を作らない」の、作らない形の指し示し（離れた画面の 204 は一言を出さない）',
    離れた: '全マスの表の状況の名前',
    失敗の扱い: '設計書の箇条の題の指し示し',
    送っている間に離れた: '設計書の箇条の題の指し示し',
    '✓ なるほど': '項目「押したときの見た目」の、なるほどの見える文字（✓ は CSS の ::before、名前は tipText の「なるほど」。1 つの定数ではない。本物の Chrome で e2e の SC93 が確かめる）',
  }
  // 付いているときの見える文字（2026-12-04）：作りたい・定番は mineText、♡ は socialText、フォローは followText の定数
  const OUTPUTS = [MINE_WANT, MINE_STAPLE, MINE_RECIPE_GONE, MINE_WANT_ON, MINE_STAPLE_ON, FAVORITE_BUTTON_ON, FOLLOW_PRESSED_MARK]
  it('2.2 節の「付ける・外す」で「…」に入った文は、どれも mineText の文か、理由つきの「文言ではないもの」のどちらか（ちょうど 1 つ）', () => {
    const tokens = quotedTokens(toggleSec)
    const unknown = tokens.filter((t) => !OUTPUTS.includes(t) && !(t in NOT_A_MESSAGE))
    expect(unknown, '対応のない文（mineText に足すか、NOT_A_MESSAGE に理由つきで書く）').toEqual([])
    expect(tokens.filter((t) => OUTPUTS.includes(t) && t in NOT_A_MESSAGE), 'どちらにも入っているもの').toEqual([])
    // 実数で縛る（設計書の「…」が増減したら、数え直してここを直す）。内訳：画面の文 7（ボタンの名前 2・404 の一言 1・付いているときの見える文字 4）＋文言ではないもの 12
    expect(tokens.length).toBe(19)
    expect(tokens.filter((t) => OUTPUTS.includes(t))).toHaveLength(7)
    expect(Object.keys(NOT_A_MESSAGE)).toHaveLength(12)
  })

  it('SC94〜SC97 の行が設計書の表にちょうど 4 つあり、「…」の文は文言か「文言ではないもの」のどちらか', () => {
    const sc = scRows(doc)
    const rows = [94, 95, 96, 97].map((n) => [`SC${n}`, sc.get(`SC${n}`)] as const)
    for (const [k, r] of rows) expect(r, `${k} が表にある`).toBeDefined()
    const tokens = quotedTokens(rows.map(([, r]) => `${r!.scene}\n${r!.expect}`).join('\n'))
    const unknown = tokens.filter((t) => !OUTPUTS.includes(t) && !(t in NOT_A_MESSAGE))
    expect(unknown).toEqual([])
    expect(tokens.length, '設計書の SC94〜SC97 の「…」の数').toBe(4)
  })
})

// ====================================================================== `/me` 側（マイ記録の「自分の定番」「作りたい」。SC98〜SC105）
// 決まりの本体は docs/screen-design-stage3.md の 2.2 節「マイ記録の『自分の定番』『作りたい』（`/me`）」。上の「付ける・外す」側の確かめには手を入れず、ここに足した（足すだけ）。
// 実装がまだない間は、下の import が解決できず、このファイルは全部落ちる（落ちるテストを先に。mine-doc.test.ts は別なので緑のまま）。
import {
  MINE_TABS, MINE_DEFAULT_TAB, MINE_HEADER_LINK, MINE_LOADING, MINE_MORE, MINE_MORE_FAIL, MINE_NOTE_MS, MINE_RELOAD, MINE_REMOVE, MINE_RESTORE, MINE_RESTORE_UNSURE, MINE_RETRY,
  kindOfTab, mineAddedOn, mineEmpty, mineLoadFail, mineRemoved, mineTabName, mineTabOf, tabOfKind,
} from './mineText'
import { NOTE_MS } from './testing/mineScenes'

const meSec = subsectionOf(sec22, '### マイ記録の')

/** 設計書の「…」の文のうち、画面に出す文言：設計書の文字 → 画面の文言（1 文字ずつ同じでなければ落ちる） */
const ME_EXACT: [string, string][] = [
  ['自分の定番', mineTabName('staples')],
  ['作りたい', mineTabName('wants')],
  ['マイ記録', MINE_HEADER_LINK],
  ['{YYYY-MM-DD} に入れました', mineAddedOn('{YYYY-MM-DD}')],
  ['外す', MINE_REMOVE],
  ['まだ定番はありません', mineEmpty('staples')],
  ['まだ作りたいレシピはありません', mineEmpty('wants')],
  ['定番を読み込めませんでした', mineLoadFail('staples')],
  ['作りたいを読み込めませんでした', mineLoadFail('wants')],
  ['もう一度読む', MINE_RETRY],
  ['もっと見る', MINE_MORE],
  ['つづきを読み込めませんでした', MINE_MORE_FAIL],
  ['読み込んでいます…', MINE_LOADING],
  ['先頭から読み直す', MINE_RELOAD],
  ['戻す', MINE_RESTORE],
  ['戻せたか分かりません（もう一度押せます）', MINE_RESTORE_UNSURE],
  ['このレシピは削除されました', MINE_RECIPE_GONE],
]
/** 「外せたか分かりません（もう一度押せます）」は、2.2 節の表の「外して、結果が分からない」の文（作りたいから／定番から …）の後ろ半分。画面の文は mineUnsure の 2 つ */
const ME_SUFFIX = '外せたか分かりません（もう一度押せます）'
/** 画面に出す文言ではないもの（設計書が名前・状況・節・②-2 の指し示しに使っている）と、その理由 */
const ME_NOT_A_MESSAGE: Record<string, string> = {
  リベンジ待ち: '②-2 で足したタブの名前の指し示し（2.3 節。4 節の「既定を「リベンジ待ち」にする」。画面の文は mineTabName(\'revenge\') で mineText-revenge.test.ts が確かめる）',
  '{題}': '入れ子の「「{題}」を…から外しました」のいちばん内側（埋め込む題の印。外側の文は mineRemoved が持つ）',
  数秒: '「数秒」を 8 秒と選んだ、という設計書の経緯の引用（元の言い方）',
  '外して、結果が分からない': '2 節の表の出来事の名前（mineUnsure の出どころの指し示し）',
  人が変わった直後の窓: '標準の場面の名前の指し示し',
  そのまま: '全マスの表の状況の名前',
  読み進め: '設計書の箇条の題の指し示し',
  '…を読み込めませんでした': '「定番を…」「作りたいを…」の両方を指す言い方（画面の文は mineLoadFail の 2 つ）',
  成功のあと: '全マスの表の順番の名前',
  外すの失敗: '設計書の箇条の題の指し示し',
  成功が確定した: '「外すの 404 も「成功が確定した」と数える」の、数え方の名前（2.1 節の「成功の通し番号」と同じ考え方）。画面の文言ではない',
  離れた先: '2.2 節の表の行の名前（「離れた先：作りたい・結果が分からない」など。画面の文は mineLeftMessage）',
  読み直した: '全マスの表の状況の名前',
}

describe('`/me` 側の文言（設計書 2.2 節の「マイ記録」の箇所）と 1 文字ずつ同じ', () => {
  it('設計書の「…」の文は、画面の文言か、理由つきの「文言ではないもの」のどちらか（ちょうど 1 つ）。実数：合計 31・画面の文 18・そうでないもの 13', () => {
    const tokens = quotedTokens(meSec)
    const exact = new Map(ME_EXACT)
    const isOutput = (t: string) => exact.has(t) || t === ME_SUFFIX
    expect(tokens.filter((t) => !isOutput(t) && !(t in ME_NOT_A_MESSAGE)), '対応のない文（mineText に足すか、ME_NOT_A_MESSAGE に理由つきで書く）').toEqual([])
    expect(tokens.filter((t) => isOutput(t) && t in ME_NOT_A_MESSAGE), 'どちらにも入っているもの').toEqual([])
    expect(tokens, '設計書の「…」の文の数').toHaveLength(31)
    expect(tokens.filter(isOutput)).toHaveLength(18)
    expect(ME_EXACT).toHaveLength(17)
    expect(Object.keys(ME_NOT_A_MESSAGE)).toHaveLength(13)
    for (const [doc, shown] of ME_EXACT) {
      expect(tokens, `設計書に「${doc}」がある`).toContain(doc)
      expect(shown, `画面の文言が設計書と 1 文字も違わない：${doc}`).toBe(doc)
    }
    expect(tokens, `設計書に「${ME_SUFFIX}」がある`).toContain(ME_SUFFIX)
    for (const k of ['want', 'staple'] as const) expect(mineUnsure(k, false).endsWith(ME_SUFFIX), `${k} の外すの失敗の文は「${ME_SUFFIX}」で終わる`).toBe(true)
    expect(mineUnsure('want', false), '作りたいと定番で別の文').not.toBe(mineUnsure('staple', false))
  })

  it('外したあとの一言：「「{題}」を作りたいから外しました」「「{題}」を定番から外しました」（外側の「」ごと設計書にある）。題はそのまま入る', () => {
    expect(meSec).toContain(`「${mineRemoved('want', '{題}')}」`)
    expect(meSec).toContain(`「${mineRemoved('staple', '{題}')}」`)
    expect(mineRemoved('want', '肉じゃが')).toBe('「肉じゃが」を作りたいから外しました')
    expect(mineRemoved('staple', '肉じゃが')).toBe('「肉じゃが」を定番から外しました')
    expect(mineRemoved('want', 'A')).not.toBe(mineRemoved('staple', 'A'))
    // 題を加工しない（「」・改行・長い字・空でも文を壊さない）
    expect(mineRemoved('want', '「あ」\nい')).toBe('「「あ」\nい」を作りたいから外しました')
    expect(mineRemoved('staple', 'a'.repeat(300))).toBe(`「${'a'.repeat(300)}」を定番から外しました`)
  })

  it('「{YYYY-MM-DD} に入れました」：日付のあとに空白 1 つ。日付はそのまま入る', () => {
    expect(mineAddedOn('2026-11-03')).toBe('2026-11-03 に入れました')
    expect(mineAddedOn('{YYYY-MM-DD}')).toBe('{YYYY-MM-DD} に入れました')
    expect(meSec).toContain('「{YYYY-MM-DD} に入れました」')
  })

  // ②-2（2026-11-25）で直した：タブは 4 つ（revenge・staples・wants・stories）になり、既定は「リベンジ待ち」（設計書 2.3 節「タブ（4 つにする）」）。4 つ目までの文言・順番は mineText-revenge.test.ts が確かめる
  it('タブ：URL の値は revenge・staples・wants・stories（左から）。名前は「リベンジ待ち」「自分の定番」「作りたい」「物語」。既定は「リベンジ待ち」。種類（want・staple）との対応は、定番・作りたいのタブだけ逆にもどる', () => {
    expect([...MINE_TABS]).toEqual(['revenge', 'staples', 'wants', 'stories'])
    expect(MINE_DEFAULT_TAB).toBe('revenge')
    expect(mineTabName('staples')).toBe('自分の定番')
    expect(mineTabName('wants')).toBe('作りたい')
    expect(meSec).toContain('`/me?tab=staples|wants`')
    expect(meSec).toContain('「自分の定番」（`staples`）')
    expect(meSec).toContain('「作りたい」（`wants`）')
    expect(tabOfKind('want')).toBe('wants')
    expect(tabOfKind('staple')).toBe('staples')
    expect(kindOfTab('wants')).toBe('want')
    expect(kindOfTab('staples')).toBe('staple')
    for (const t of ['staples', 'wants'] as const) expect(tabOfKind(kindOfTab(t))).toBe(t) // 種類を持つのは、定番・作りたいの 2 つだけ（リベンジ待ち・物語には種類がない）
    expect(mineEmpty('staples')).not.toBe(mineEmpty('wants'))
    expect(mineLoadFail('staples')).not.toBe(mineLoadFail('wants'))
  })

  it('mineTabOf（?tab= の値の読み方）：ちょうど 4 つの値だけ通す。空・配列・大文字・前後の空白・知らない値・文字でないものは「リベンジ待ち」（②-2 で既定が変わった）', () => {
    expect(mineTabOf('staples')).toBe('staples')
    expect(mineTabOf('wants')).toBe('wants') // 対：既定以外もそのまま通る（常に既定を返す実装を落とす）
    for (const bad of [undefined, null, '', 'Wants', 'WANTS', 'Staples', ' wants', 'wants ', 'want', 'staple', 'foo', ['wants'], ['wants', 'staples'], [], 1, {}, true]) {
      expect(mineTabOf(bad), JSON.stringify(bad)).toBe('revenge')
    }
    expect(meSec).toContain('空・配列・大文字を含む')
  })

  it('一言を出す長さ：設計書の「8 秒」。mineText の定数もテストの数字も 8000 ミリ秒', () => {
    expect(meSec).toContain('「戻す」の一言を 8 秒出す')
    expect(MINE_NOTE_MS).toBe(8000)
    expect(NOTE_MS).toBe(8000)
  })

  it('SC98〜SC105 が設計書の表にちょうど 8 行あり、「…」の文は画面の文言か「文言ではないもの」のどちらか（実数 14）', () => {
    const sc = scRows(doc)
    const rows = [98, 99, 100, 101, 102, 103, 104, 105].map((n) => [`SC${n}`, sc.get(`SC${n}`)] as const)
    for (const [k, r] of rows) expect(r, `${k} が表にある`).toBeDefined()
    const exact = new Set(ME_EXACT.map(([d]) => d))
    const tokens = quotedTokens(rows.map(([, r]) => `${r!.scene}\n${r!.expect}`).join('\n'))
    expect(tokens.filter((t) => !exact.has(t) && t !== ME_SUFFIX && !(t in ME_NOT_A_MESSAGE)), '対応のない文').toEqual([])
    expect(tokens, '設計書の SC98〜SC105 の「…」の数').toHaveLength(14)
    expect(sc.get('SC102')!.expect).toContain('mine-remove-matrix.test.ts')
    expect(sc.get('SC100')!.expect).toContain('tipsLoadGuard.ts')
  })
})

