// 設計書（2.2 節）を読む部品（src/testing/mineDoc.ts）の確かめ：悪い例の表で「止まる」・良い例の表では止まらない（「ある」の対）。
// 実物の設計書にだけ当てると、部品が壊れても緑になる（#46 まで 3 回続いた。docs/checklist-before-writing.md の共通の手順 3）。
// この部品を使うのは src/mineText.test.ts（文言の突き合わせ）と src/mine-toggle-matrix.test.ts（全マスの表の軸）。画面の実装がなくても通る。
import { describe, it, expect } from 'vitest'
import { subsectionOf, phraseTable, diffPhrases } from './testing/mineDoc'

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
