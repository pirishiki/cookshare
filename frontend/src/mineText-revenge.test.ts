// 画面の一言（src/mineText.ts）の ②-2 の分の確かめ：マイ記録の「リベンジ待ち」「物語」・もう気にしない・戻す。第 3 段階 3-3 の ②-2（SC106〜SC110 の文言）。
// 決まりの本体は docs/screen-design-stage3.md の 2.3 節（「タブ」「リベンジ待ちの 1 行」「もう気にしない・戻す」「物語の 1 行」）。「リベンジ版を作る入口」の文言は、別の担当の投稿の画面のテスト（new-revenge-*.test.ts）が確かめる。
// 名前と型の一覧（実装が守る）は src/testing/mineScenes.ts の「②-2」の節。設計書の「…」の文は、全部ここで 1 文字ずつ画面の文言に突き合わせるか、理由つきの「文言ではないもの」に入れる（黙って除かない）。
// 実装がまだない間は、mineText.ts に名前がなく（undefined）、このファイルの確かめは落ちる（落ちるテストを先に）。
import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { sectionOf, quotedTokens, scRows } from './testing/tipsDoc'
import { subsectionOf } from './testing/mineDoc'
import { ALL_ME_TABS } from './testing/mineScenes'
import { lastLine } from './cookText'
import {
  MINE_TABS, MINE_DEFAULT_TAB, MINE_RELOAD, MINE_RESTORE, MINE_DISMISS, MINE_REVENGE, MINE_REVENGE_DISABLED_WHY, MINE_DELETED_RECIPE, MINE_DISMISS_UNSURE, MINE_RECORD_GONE, MINE_STORY_DIFF,
  MINE_STORY_DIFF_GONE, mineTabName, mineTabOf, mineEmpty, mineLoadFail, mineRevengeDate, mineRevengeNote, mineDismissed, mineLeftMessage, mineStoryFail, mineStorySuccess,
} from './mineText'

const doc = readFileSync(`${__dirname}/../../docs/screen-design-stage3.md`, 'utf8')
const sec23 = sectionOf(doc, '## 2.3 ')
const tabsSec = subsectionOf(sec23, '### タブ')
const rowSec = subsectionOf(sec23, '### リベンジ待ちの 1 行')
const dismissSec = subsectionOf(sec23, '### もう気にしない・戻す')
const storySec = subsectionOf(sec23, '### 物語の 1 行')

/** 1 つの小節の「…」の文を、画面の文言（設計書の文字 → 画面の文）と「文言ではないもの」に分けて、全部を 1 つずつ突き合わせる。実数（合計・画面の文・そうでないもの）で縛る */
function expectTokensAccounted(sec: string, exact: [string, string][], notMessage: Record<string, string>, total: number) {
  const tokens = quotedTokens(sec)
  const exactKeys = new Set(exact.map(([d]) => d))
  expect(tokens.filter((t) => !exactKeys.has(t) && !(t in notMessage)), '対応のない文（mineText に足すか、NOT_A_MESSAGE に理由つきで書く）').toEqual([])
  expect(tokens.filter((t) => exactKeys.has(t) && t in notMessage), 'どちらにも入っているもの').toEqual([])
  expect(tokens, '設計書の「…」の文の数').toHaveLength(total)
  expect(exact.length + Object.keys(notMessage).length, '画面の文 + 文言ではないもの').toBe(total)
  for (const [d, shown] of exact) {
    expect(tokens, `設計書に「${d}」がある`).toContain(d)
    expect(shown, `画面の文言が設計書と 1 文字も違わない：${d}`).toBe(d)
  }
  for (const [k, why] of Object.entries(notMessage)) {
    expect(tokens, `設計書に「${k}」がある`).toContain(k)
    expect(why.length, `理由：${k}`).toBeGreaterThan(8)
  }
}

describe('タブ（2.3 節「タブ（4 つにする）」）：4 つ・左から リベンジ待ち・自分の定番・作りたい・物語。既定はリベンジ待ち', () => {
  it('「…」の文 9 つ：画面の文 7・文言ではないもの 2。画面の文言は設計書と 1 文字ずつ同じ', () => {
    expectTokensAccounted(
      tabsSec,
      [
        ['リベンジ待ち', mineTabName('revenge')],
        ['自分の定番', mineTabName('staples')],
        ['物語', mineTabName('stories')],
        ['リベンジ待ちを読み込めませんでした', mineLoadFail('revenge')],
        ['物語を読み込めませんでした', mineLoadFail('stories')],
        ['リベンジ待ちはありません', mineEmpty('revenge')],
        ['まだ物語はありません（リベンジ版で成功すると、ここに残ります）', mineEmpty('stories')],
      ],
      {
        既定は自分の定番: '②-1 の既存テストが前提にしている名前の引用（直す対象の指し示し。画面の文言ではない）',
        タブ: '一覧の全マスの表の軸の名前の指し示し（画面の文言ではない）',
      },
      9,
    )
  })

  it('タブの並びは revenge・staples・wants・stories（左から）。既定は revenge。テストの部品の ALL_ME_TABS と同じ。名前は 4 つとも別', () => {
    expect([...MINE_TABS]).toEqual(['revenge', 'staples', 'wants', 'stories'])
    expect([...MINE_TABS]).toEqual([...ALL_ME_TABS])
    expect(MINE_DEFAULT_TAB).toBe('revenge')
    expect(tabsSec).toContain('`リベンジ待ち`（`revenge`）・`自分の定番`（`staples`）・`作りたい`（`wants`）・`物語`（`stories`）の順')
    expect(MINE_TABS.map((t) => mineTabName(t))).toEqual(['リベンジ待ち', '自分の定番', '作りたい', '物語'])
    expect(new Set(MINE_TABS.map((t) => mineEmpty(t))).size).toBe(4)
    expect(new Set(MINE_TABS.map((t) => mineLoadFail(t))).size).toBe(4)
    expect(mineLoadFail('revenge')).toBe('リベンジ待ちを読み込めませんでした')
    expect(mineLoadFail('stories')).toBe('物語を読み込めませんでした')
  })

  it('mineTabOf：ちょうど 4 つの値だけ通す。ない・空・配列・大文字・前後の空白・知らない値・文字でないものは revenge（対：4 つはそのまま通る）', () => {
    for (const t of ['revenge', 'staples', 'wants', 'stories']) expect(mineTabOf(t), t).toBe(t)
    for (const bad of [undefined, null, '', 'Revenge', 'STORIES', ' stories', 'stories ', 'story', 'want', 'foo', ['stories'], ['wants', 'staples'], [], 1, {}, true]) {
      expect(mineTabOf(bad), JSON.stringify(bad)).toBe('revenge')
    }
    expect(tabsSec).toContain('`?tab=` がない・知らない値は**「リベンジ待ち」で開く**')
  })
})

describe('リベンジ待ちの 1 行（2.3 節）', () => {
  it('「…」の文 10 個：画面の文 8・文言ではないもの 2。画面の文言は設計書と 1 文字ずつ同じ', () => {
    expectTokensAccounted(
      rowSec,
      [
        ['先頭から読み直す', MINE_RELOAD],
        ['{YYYY-MM-DD} の記録', mineRevengeDate('{YYYY-MM-DD}')],
        ['前回は水分・火加減が気になりました', lastLine(['水分', '火加減'])],
        ['前回のメモ：…', mineRevengeNote('…')],
        ['🔁 リベンジ版を作る', MINE_REVENGE],
        ['もう気にしない', MINE_DISMISS],
        ['削除されたレシピ', MINE_DELETED_RECIPE],
        ['元のレシピが削除されたため、リベンジ版は作れません', MINE_REVENGE_DISABLED_WHY],
      ],
      {
        いまの題: '「一覧の題が「いまの題」でないため」の引用（写しの題を出さない理由の説明。画面の文言ではない）',
        リベンジ版を作る: '「「リベンジ版を作る」は disabled にして」の、ボタンの名前を絵文字なしで指し示した言い方（画面の文は MINE_REVENGE）',
      },
      10,
    )
  })

  it('日付・メモの文：日付はそのまま入る（日付のあとに「 の記録」）。メモはそのまま入る（加工しない）。リベンジ待ちの名前の 2 つのボタンは別の文', () => {
    expect(mineRevengeDate('2026-11-03')).toBe('2026-11-03 の記録')
    expect(mineRevengeNote('水っぽかった')).toBe('前回のメモ：水っぽかった')
    expect(mineRevengeNote('「あ」\nい')).toBe('前回のメモ：「あ」\nい')
    expect(MINE_REVENGE).toBe('🔁 リベンジ版を作る')
    expect(MINE_DISMISS).toBe('もう気にしない')
    expect(MINE_DELETED_RECIPE).toBe('削除されたレシピ')
    expect(lastLine(['水分', '火加減']), '前回の一言は SC25 と同じ関数').toBe('前回は水分・火加減が気になりました')
  })
})

describe('もう気にしない・戻す（2.3 節）', () => {
  it('「…」の文 10 個：画面の文 5・文言ではないもの 5。画面の文言は設計書と 1 文字ずつ同じ', () => {
    expectTokensAccounted(
      dismissSec,
      [
        ['もう気にしない', MINE_DISMISS],
        ['戻す', MINE_RESTORE],
        ['削除されたレシピ', MINE_DELETED_RECIPE],
        ['外せたか分かりません（もう一度押せます）', MINE_DISMISS_UNSURE],
        ['この記録は見つかりませんでした', MINE_RECORD_GONE],
      ],
      {
        外す: '2.2 節の「外す」「戻す」を指し示した言い方（画面の文は MINE_REMOVE。リベンジ待ちの行のボタンは MINE_DISMISS）',
        '{題}': '入れ子の「「{題}」のリベンジ待ちから外しました」のいちばん内側（埋め込む題の印。外側の文は mineDismissed が持つ）',
        成功が確定した: '「外すの 404 も「成功が確定した」と数える」の、数え方の名前（画面の文言ではない）',
        '人が変わった・離れた': '2.2 節の箇条の題の指し示し（画面の文言ではない）',
        リベンジ待ち: '「mineLeftMessage を「リベンジ待ち」の種類に広げる」の、種類の名前の指し示し（画面の文は mineLeftMessage の revenge）',
      },
      10,
    )
  })

  it('外したあとの一言：「「{題}」のリベンジ待ちから外しました」（外側の「」ごと設計書にある）。題が消えているときは「削除されたレシピ」を題に入れる。題は加工しない', () => {
    expect(dismissSec).toContain(`「${mineDismissed('{題}')}」`)
    expect(mineDismissed('肉じゃが')).toBe('「肉じゃが」のリベンジ待ちから外しました')
    expect(mineDismissed(MINE_DELETED_RECIPE)).toBe('「削除されたレシピ」のリベンジ待ちから外しました')
    expect(mineDismissed('「あ」\nい')).toBe('「「あ」\nい」のリベンジ待ちから外しました')
    expect(mineDismissed('A')).not.toBe(mineDismissed('B'))
  })

  it('外すの結果が分からない一言は、戻すの MINE_RESTORE_UNSURE と対（「外せたか…」と「戻せたか…」で別の文。どちらも「（もう一度押せます）」で終わる）。404 は 2.2 節の「このレシピは削除されました」と別の文', () => {
    expect(MINE_DISMISS_UNSURE).toBe('外せたか分かりません（もう一度押せます）')
    expect(MINE_DISMISS_UNSURE.endsWith('（もう一度押せます）')).toBe(true)
    expect(MINE_DISMISS_UNSURE).not.toContain('できませんでした')
    expect(MINE_RECORD_GONE).toBe('この記録は見つかりませんでした')
    expect(MINE_RECORD_GONE).not.toBe('このレシピは削除されました')
  })

  it('離れた先の一言（G3）：mineLeftMessage の kind に revenge を足す。分からない＝設計書の「「{題}」を外せたか確かめられませんでした」。404 は別の文。作りたい・定番の文は変えない', () => {
    expect(dismissSec).toContain('「{題}」を外せたか確かめられませんでした')
    expect(mineLeftMessage('unsure', 'revenge', '肉じゃが')).toBe('「肉じゃが」を外せたか確かめられませんでした')
    expect(mineLeftMessage('unsure', 'revenge', MINE_DELETED_RECIPE)).toBe('「削除されたレシピ」を外せたか確かめられませんでした')
    expect(mineLeftMessage('gone', 'revenge', '肉じゃが')).toBe('「肉じゃが」の記録は見つからなかったため、リベンジ待ちを変えられませんでした')
    expect(mineLeftMessage('gone', 'revenge', 'A')).not.toBe(mineLeftMessage('unsure', 'revenge', 'A'))
    // ②-1 の文は、そのまま（対：広げただけで、既存の文を壊していない）
    expect(mineLeftMessage('unsure', 'want', '肉じゃが')).toBe('「肉じゃが」の作りたいは、できたか確かめられませんでした')
    expect(mineLeftMessage('gone', 'staple', '肉じゃが')).toBe('「肉じゃが」は削除されたため、作りたい・定番を変えられませんでした')
  })
})

describe('物語の 1 行（2.3 節）', () => {
  it('「…」の文 6 個：画面の文 5・文言ではないもの 1。画面の文言は設計書と 1 文字ずつ同じ', () => {
    expectTokensAccounted(
      storySec,
      [
        ['削除されたレシピ', MINE_DELETED_RECIPE],
        ['失敗 {failCook.createdAt の日付}（水分・火加減）', mineStoryFail('{failCook.createdAt の日付}', ['水分', '火加減'])],
        ['成功 {goodCook.createdAt の日付}', mineStorySuccess('{goodCook.createdAt の日付}')],
        ['差分を見る', MINE_STORY_DIFF],
        ['リベンジ版は削除されました', MINE_STORY_DIFF_GONE],
      ],
      { '失敗 → 直した点 → 成功': '「失敗 → 直した点 → 成功」を 1 つにまとめる、という行の中身の説明（画面の文言ではない）' },
      6,
    )
  })

  it('失敗・成功の行の文：日付のあとに理由の名前を「・」でつなぎ（）に入れる。理由が 0 件なら（）を付けない（決め）。成功は日付だけ', () => {
    expect(mineStoryFail('2026-11-03', ['水分'])).toBe('失敗 2026-11-03（水分）')
    expect(mineStoryFail('2026-11-03', ['味', '水分', '火加減', 'その他'])).toBe('失敗 2026-11-03（味・水分・火加減・その他）')
    expect(mineStoryFail('2026-11-03', []), '理由がなければ（）を付けない').toBe('失敗 2026-11-03')
    expect(mineStorySuccess('2026-11-05')).toBe('成功 2026-11-05')
    expect(MINE_STORY_DIFF).toBe('差分を見る')
    expect(MINE_STORY_DIFF_GONE).toBe('リベンジ版は削除されました')
  })
})

describe('SC106〜SC110 の行（場面の表）', () => {
  it('SC106〜SC110 が設計書の表にちょうど 5 行あり、「…」の文は画面の文言か文言ではないもののどちらか（実数 11）', () => {
    const sc = scRows(doc)
    const nums = [...sc.keys()].map((k) => Number(k.slice(2))).filter((n) => n >= 106 && n <= 110)
    expect(nums.sort((a, b) => a - b)).toEqual([106, 107, 108, 109, 110])
    const tokens = quotedTokens([106, 107, 108, 109, 110].map((n) => `${sc.get(`SC${n}`)!.scene}\n${sc.get(`SC${n}`)!.expect}`).join('\n'))
    const shown = new Set([
      mineTabName('revenge'), mineTabName('staples'), MINE_REVENGE, MINE_DISMISS, MINE_DELETED_RECIPE, MINE_RESTORE, MINE_RECORD_GONE, MINE_STORY_DIFF_GONE,
    ])
    const notMessage = new Set(['前回は…が気になりました', '🔁', '失敗 → 成功'])
    expect(tokens.filter((t) => !shown.has(t) && !notMessage.has(t)), '対応のない文').toEqual([])
    expect(tokens, '設計書の SC106〜SC110 の「…」の数').toHaveLength(11)
    expect(shown.size).toBe(8)
  })
})
