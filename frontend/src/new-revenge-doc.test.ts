// リベンジ版を作る入口（3-3 ②-2）の文言と設計書の突き合わせ（testing/revengeEntryScenes.ts の REV_DOC_PHRASES）。
// 実物の設計書にだけ当てると、部品が壊れても緑になる（docs/checklist-before-writing.md の共通の手順 3）ので、悪い例の表で「止まる」ことも確かめる。
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { sectionOf } from './testing/tipsDoc'
import { phrasesMissingFrom, REV_DOC_PHRASES, REV } from './testing/revengeEntryScenes'

describe('文言を設計書の文と突き合わせる部品（phrasesMissingFrom）', () => {
  it('良い例：全部あれば空', () => {
    expect(phrasesMissingFrom('あ「い」う', ['い', 'う'])).toEqual([])
  })
  it('悪い例：ない文言は、そのまま出る（件数ちょうど）', () => {
    expect(phrasesMissingFrom('あ「い」う', ['い', 'え'])).toEqual(['え'])
    expect(phrasesMissingFrom('あ', ['い', 'え'])).toHaveLength(2)
  })
  it('悪い例：1 字ちがう文言（句点・全角半角）は、ないものとして出る', () => {
    expect(phrasesMissingFrom('リベンジ版としては開けませんでした', ['リベンジ版としては開けませんでした。'])).toHaveLength(1)
  })
  it.each([
    ['設計書が空', () => phrasesMissingFrom('  ', ['あ'])],
    ['文言の一覧が空', () => phrasesMissingFrom('あ', [])],
    ['空の文言', () => phrasesMissingFrom('あ', [''])],
  ])('悪い例（%s）は例外で止まる（黙って通さない）', (_name, fn) => {
    expect(fn).toThrow()
  })
})

describe('リベンジ版の入口の文言は、設計書（screen-design-stage3.md の 2.3 節）の文と 1 字もちがわない', () => {
  const doc = readFileSync(`${__dirname}/../../docs/screen-design-stage3.md`, 'utf8')
  it('REV_DOC_PHRASES は全部、2.3 節にそのまま書いてある', () => {
    expect(phrasesMissingFrom(sectionOf(doc, '## 2.3 '), REV_DOC_PHRASES)).toEqual([])
  })
  it('文言の一覧は 5 つ（足し忘れ・消し忘れがない）。青紫の印は「🔁 リベンジ版」', () => {
    expect(REV_DOC_PHRASES).toHaveLength(5)
    expect(REV.MARK).toBe('🔁 リベンジ版')
  })
  it('橙の印の文言は、アレンジの設計書の色の決まり（screen-design-arrange.md）に「🌱 アレンジ」としてある', () => {
    const arr = readFileSync(`${__dirname}/../../docs/screen-design-arrange.md`, 'utf8')
    expect(arr).toContain('「🌱 アレンジ」')
  })
})
