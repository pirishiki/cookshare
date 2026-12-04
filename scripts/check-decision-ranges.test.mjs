// check-decision-ranges.mjs の部品を、わざと壊した例で確かめる（実物にだけ当てると、部品が壊れても通るため）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findStaleRanges, itemsOf } from './check-decision-ranges.mjs'

const doc = (head, items) => [head, '## 5. A/B で決めた分', ...items.map((n) => `- **S${n}**：決めたこと`)].join('\n')
const OK_HEAD = '状態：A/B で決めた分（S1〜S3。S2〜S3 はあとで足した）を PR で確かめる。'

// [名前, 設計書, ほかの文書, 問題の件数]
const CASES = [
  ['正しい範囲', doc(OK_HEAD, [1, 2, 3]), [], 0],
  ['範囲が古い（足した箇条が漏れる）', doc('状態：S1〜S2 を PR で確かめる。', [1, 2, 3]), [], 1],
  ['範囲が箇条を超える', doc('状態：S1〜S4 を PR で確かめる。', [1, 2, 3]), [], 1],
  ['一部の範囲が箇条を超える', doc('状態：S1〜S3。S2〜S9 はあとで足した。', [1, 2, 3]), [], 1],
  ['一部の範囲は古くてもよい', doc('状態：S1〜S3。S2〜S2 はあとで足した。', [1, 2, 3]), [], 0],
  ['箇条の番号が抜けている', doc(OK_HEAD.replace('S1〜S3', 'S1〜S4').replace('S2〜S3', 'S2〜S4'), [1, 2, 4]), [], 1],
  ['ほかの頭（SC）は見ない', doc(OK_HEAD + '場面は SC1〜SC99。', [1, 2, 3]), [], 0],
  ['コードの枠の中は見ない', doc(OK_HEAD + '\n```\nS1〜S1\n```', [1, 2, 3]), [], 0],
  ['README の行が古い', doc(OK_HEAD, [1, 2, 3]), [{ name: 'README.md', text: '| [x](docs/a.md) | A/B で決めた分 S1〜S2 |' }], 1],
  ['設計書の名前のない行は見ない（別の S の場面）', doc(OK_HEAD, [1, 2, 3]), [{ name: 'README.md', text: '並びかえの場面 S1〜S7' }], 0],
  ['箇条が 1 つもない（書き方が変わった）', '状態：S1〜S3', [], 1],
]

for (const [name, text, others, want] of CASES) {
  test(name, () => {
    const got = findStaleRanges('docs/a.md', text, 'S', others)
    assert.equal(got.length, want, got.join('\n'))
  })
}

test('箇条の最大は 2 桁も読む（「S12」を「S1」と読まない）', () => {
  assert.deepEqual(itemsOf(['- **S1**：a', '- **S12**：b'].join('\n'), 'S').max, 12)
})
