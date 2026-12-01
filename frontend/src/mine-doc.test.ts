// 設計書（2.2 節）を読む部品（src/testing/mineDoc.ts）の確かめ：悪い例の表で「止まる」・良い例の表では止まらない（「ある」の対）。
// 実物の設計書にだけ当てると、部品が壊れても緑になる（#46 まで 3 回続いた。docs/checklist-before-writing.md の共通の手順 3）。
// この部品を使うのは src/mineText.test.ts（文言の突き合わせ）と src/mine-toggle-matrix.test.ts（全マスの表の軸）。画面の実装がなくても通る。
import { describe, it, expect } from 'vitest'
import { subsectionOf, phraseTable, diffPhrases, tokenAccountingProblems } from './testing/mineDoc'

describe('一言の表を読む部品（phraseTable）', () => {
  const GOOD = ['| 出来事 | 一言 |', '| --- | --- |', '| A | あ |', '| B | `detail` をそのまま |'].join('\n')

  it('良い例：読める。バッククォートは取る。区切りの行は行に数えない。前後の文は読まない', () => {
    const t = phraseTable(`前置き\n\n${GOOD}\n\n後ろの文`)
    expect([...t.entries()]).toEqual([['A', 'あ'], ['B', 'detail をそのまま']])
  })
  it.each([
    ['表の見出しがない', '| A | あ |'],
    ['表の見出しが 2 つ', `${GOOD}\n\n${GOOD}`],
    ['同じ出来事が 2 回', `${GOOD}\n| A | い |`],
    ['空の欄', '| 出来事 | 一言 |\n| --- | --- |\n| A |  |'],
    ['行がない', '| 出来事 | 一言 |\n| --- | --- |'],
    ['形のおかしい行', '| 出来事 | 一言 |\n| --- | --- |\n| A |'],
  ])('悪い例（%s）は例外で止まる', (_name, md) => {
    expect(() => phraseTable(md)).toThrow()
  })
})

describe('文言の突き合わせ（diffPhrases）', () => {
  const doc = new Map([['A', 'あ'], ['B', 'い']])
  it('同じなら空', () => {
    expect(diffPhrases(doc, new Map([['A', 'あ'], ['B', 'い']]))).toEqual([])
  })
  it.each([
    ['句点 1 字のちがい', new Map([['A', 'あ'], ['B', 'い。']]), 1],
    ['画面にない行', new Map([['A', 'あ']]), 1],
    ['設計書にない行', new Map([['A', 'あ'], ['B', 'い'], ['C', 'う']]), 1],
    ['取りちがえ（入れかえ）', new Map([['A', 'い'], ['B', 'あ']]), 2],
  ])('悪い例（%s）は、ちがいとして出る（件数ちょうど）', (_name, expected, n) => {
    expect(diffPhrases(doc, expected)).toHaveLength(n)
  })
  it('ちがいの中身は、どの行かが分かる文で出る', () => {
    expect(diffPhrases(doc, new Map([['A', 'あ']]))).toEqual(['設計書にあって画面にない：B'])
    expect(diffPhrases(doc, new Map([['A', 'あ'], ['B', 'い'], ['C', 'う']]))).toEqual(['画面にあって設計書にない：C'])
  })
})

describe('節の切り出し（subsectionOf）', () => {
  const md = ['### あ', 'x', '### い', 'y', '## う', 'z'].join('\n')
  it('次の見出し（### でも ## でも）の手前で止まる', () => {
    expect(subsectionOf(md, '### あ')).toBe('### あ\nx')
    expect(subsectionOf(md, '### い')).toBe('### い\ny')
  })
  it('見出しがない・2 回あるは例外（空で黙って通さない）', () => {
    expect(() => subsectionOf(md, '### え')).toThrow()
    expect(() => subsectionOf(`${md}\n### あ`, '### あ')).toThrow()
  })
})

// 設計書の「…」の文の数え方（tokenAccountingProblems。mineText-revenge.test.ts の expectTokensAccounted が使う）の悪い例の表。
// 実物の設計書にだけ当てると、部品が壊れても緑になる（共通の手順 3）。良い例（空）の対と、悪い例のちがいの件数をちょうどで縛る。
describe('「…」の文の突き合わせ（tokenAccountingProblems）', () => {
  const REASON = 'これは九文字より長い理由です'
  const TOKENS = ['A', 'B', 'C']
  const EXACT: [string, string][] = [['A', 'A'], ['B', 'B']]
  const NOT = { C: REASON }

  it('良い例：全部の文が、画面の文か文言ではないもののどちらかにちょうど 1 つずつあり、数も合うなら空', () => {
    expect(tokenAccountingProblems(TOKENS, EXACT, NOT, 3)).toEqual([])
    expect(tokenAccountingProblems([], [], {}, 0), '空と 0 件は合う（対）').toEqual([])
  })

  it.each([
    // [名前, 設計書の文, 画面の文, 文言ではないもの, 合計, ちがいの件数, ちがいに含まれる言葉]
    ['対応のない文（設計書に D が増えた）', ['A', 'B', 'C', 'D'], EXACT, NOT, 4, 2, 'D'],
    ['どちらにも入っている文（B）', TOKENS, EXACT, { C: REASON, B: REASON }, 3, 2, 'B'],
    ['設計書の「…」の数が合計と合わない（文が 1 つ減った）', ['A', 'B'], EXACT, {}, 3, 2, '設計書の「…」の文の数'],
    ['画面の文 + 文言ではないものが合計と合わない（理由つきの一覧から C が抜けた）', TOKENS, EXACT, {}, 3, 2, '画面の文 + 文言ではないもの'],
    ['画面の文の設計書の文字（Z）が、設計書にない', TOKENS, [['A', 'A'], ['Z', 'Z']], NOT, 3, 2, '設計書に「Z」がない'],
    ['画面の文言が 1 字ちがう（句点）', TOKENS, [['A', 'A'], ['B', 'B。']], NOT, 3, 1, '画面の文言が設計書とちがう：B'],
    ['文言ではないものの文が、設計書にない', ['A', 'B'], EXACT, { Y: REASON }, 2, 2, '設計書に「Y」がない'],
    ['理由が短い（8 字以下）', TOKENS, EXACT, { C: '短い理由です' }, 3, 1, '理由が短すぎる'],
    ['理由が空', TOKENS, EXACT, { C: '' }, 3, 1, '理由が短すぎる'],
  ] as const)('悪い例（%s）は、ちがいとして出る（件数ちょうど）', (_name, tokens, exact, notMessage, total, n, word) => {
    const got = tokenAccountingProblems(tokens, exact as unknown as [string, string][], notMessage, total)
    expect(got).toHaveLength(n)
    expect(got.some((p) => p.includes(word)), `ちがいの中に「${word}」がある：${got.join(' / ')}`).toBe(true)
  })

  it('理由の長さの境目：8 字は出る・9 字は出ない（対）', () => {
    expect(tokenAccountingProblems(['C'], [], { C: '12345678' }, 1)).toHaveLength(1)
    expect(tokenAccountingProblems(['C'], [], { C: '123456789' }, 1)).toEqual([])
  })
})
