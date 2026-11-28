// 3-2 の画面のテストの検査の部品（src/testing/tipsDoc.ts・matrixRows.ts。純粋な関数）の確かめ。
// 実物の設計書にだけ当てると、部品が壊れても緑になる（#46 まで 3 回続いた）。ここでは、わざと壊した入力（悪い例の表）で「止まる」ことを確かめ、
// 「ある」の対として、良い入力では止まらないことも確かめる。docs/checklist-before-writing.md の共通の手順 3。
import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { sectionOf, quotedTokens, scRows, splitTopLevel, matrixAxes, matrixAxesAfter } from './testing/tipsDoc'
import { crossProduct, classify, rowMatches, type Row } from './testing/matrixRows'

const MD = ['# 題', '## 1. 色', 'a', '## 2.1 みんなのコツ', '本文「一つ目」と「二つ目」', '| SC1 | 場面 | 期待 |', '## 3. 次', '| SC2 | 別 | 別の期待 |'].join('\n')

describe('sectionOf', () => {
  it('見出しから次の「## 」の手前まで（次の節の中身は入らない）', () => {
    const s = sectionOf(MD, '## 2.1 ')
    expect(s).toContain('本文「一つ目」')
    expect(s).toContain('| SC1 |')
    expect(s).not.toContain('SC2')
    expect(s).not.toContain('## 3.')
  })
  it('見出しがなければ例外（空の文で黙って通さない）', () => {
    expect(() => sectionOf(MD, '## 9. ')).toThrow('見出し')
  })
})

describe('quotedTokens', () => {
  it('「…」の中を全部取り出す。重複は 1 つ', () => {
    expect(quotedTokens('「あ」と「い」と「あ」')).toEqual(['あ', 'い'])
  })
  it('入れ子の「」は、いちばん内側だけ（外側の長い文は取れない＝呼ぶ側が別に確かめる）', () => {
    expect(quotedTokens('「外（中の「内」だけ）」')).toEqual(['内'])
  })
  it('「」がなければ空', () => {
    expect(quotedTokens('ない')).toEqual([])
  })
  it('実物の設計書の 2.1 節から、文が読める（空の入力で通らない）', () => {
    const doc = readFileSync(`${__dirname}/../../docs/screen-design-stage3.md`, 'utf8')
    // 実数で縛る（設計書の 2.1 節の「…」が増減したら数え直し、tipText.test.ts の同じ数と一緒に直す）
    expect(quotedTokens(sectionOf(doc, '## 2.1 ')).length).toBe(45)
  })
})

describe('scRows', () => {
  it('表の行を番号で引ける。表でない行・見出し行は無視する', () => {
    const rows = scRows('| 番号 | 場面 | 期待 |\n| --- | --- | --- |\n| SC1 | あ | い |\n| SC22 | う | え |\nただの文')
    expect([...rows.keys()]).toEqual(['SC1', 'SC22'])
    expect(rows.get('SC22')).toEqual({ scene: 'う', expect: 'え' })
  })
  it('同じ番号が 2 回あれば例外', () => {
    expect(() => scRows('| SC1 | a | b |\n| SC1 | c | d |')).toThrow('2 回')
  })
  it('実物：SC82〜SC93 が 12 行ある', () => {
    const doc = readFileSync(`${__dirname}/../../docs/screen-design-stage3.md`, 'utf8')
    const rows = scRows(doc)
    for (let n = 82; n <= 93; n++) expect(rows.has(`SC${n}`), `SC${n}`).toBe(true)
    // 対：SC94 以降は 3-3 の範囲（2026-11-25 に設計書へ足した。mine-toggle.test.ts が見る）。3-2 の範囲は、ちょうど 12 行
    const in32 = [...rows.keys()].filter((k) => Number(k.slice(2)) >= 82 && Number(k.slice(2)) <= 93)
    expect(in32, 'SC82〜SC93 の行は、ちょうど 12 行').toHaveLength(12)
    expect(rows.has('SC94'), '対：SC94 は 3-3 の範囲として、別にある').toBe(true)
  })
})

describe('splitTopLevel・matrixAxes', () => {
  it('「・」で分ける。ただし（）の中の「・」では分けない', () => {
    expect(splitTopLevel('a・b（c・d）・e')).toEqual(['a', 'b（c・d）', 'e'])
    expect(splitTopLevel('単独')).toEqual(['単独'])
  })
  it('軸の表を読む。同じ軸が 2 回あれば例外', () => {
    const t = '| 出来事 | 付ける・外す |\n| 結果 | 204・404 |'
    expect(matrixAxes(t)).toEqual({ 出来事: ['付ける', '外す'], 結果: ['204', '404'] })
    expect(() => matrixAxes(t + '\n| 結果 | x |')).toThrow('2 回')
  })
  it('実物の設計書：2.1 節には表が 3 つあり、軸の名前が重なるので、節全体を 1 つの表としては読めない（題で選ぶ＝matrixAxesAfter）', () => {
    const doc = readFileSync(`${__dirname}/../../docs/screen-design-stage3.md`, 'utf8')
    expect(() => matrixAxes(sectionOf(doc, '## 2.1 '))).toThrow('2 回')
  })
})

describe('matrixAxesAfter（題のあとの表だけを読む。2026-11-23）', () => {
  const md = [
    '**A の表**（説明）：',
    '',
    '| 軸 | 値 |',
    '| --- | --- |',
    '| 結果 | 204・404（コツ・レシピ） |',
    '| 状況 | ここ・離れた |',
    '',
    '期待の文',
    '',
    '**B の表**：',
    '',
    '| 軸 | 値 |',
    '| --- | --- |',
    '| 結果 | 成功・失敗 |',
  ].join('\n')
  it('題ごとに、その表だけを読む（同じ軸の名前があっても混ざらない）', () => {
    expect(matrixAxesAfter(md, 'A の表')).toEqual({ 結果: ['204', '404（コツ・レシピ）'], 状況: ['ここ', '離れた'] })
    expect(matrixAxesAfter(md, 'B の表')).toEqual({ 結果: ['成功', '失敗'] })
  })
  it('悪い例：題がない・題が 2 回・題のあとに表がない（次の題が先）・表の頭がちがう・軸が 2 回は例外', () => {
    expect(() => matrixAxesAfter(md, 'C の表')).toThrow('ない')
    expect(() => matrixAxesAfter(md + '\n**A の表**\n| 軸 | 値 |\n| 結果 | x |', 'A の表')).toThrow('2 回')
    expect(() => matrixAxesAfter('**A の表**\n文\n**B の表**\n| 軸 | 値 |\n| 結果 | x |', 'A の表')).toThrow('表がない')
    expect(() => matrixAxesAfter('**A の表**\n| 番号 | 場面 |\n| 結果 | x |', 'A の表')).toThrow('表がない')
    expect(() => matrixAxesAfter('**A の表**\n| 軸 | 値 |\n| 結果 | x |\n| 結果 | y |', 'A の表')).toThrow('2 回')
  })
  it('実物の設計書：3 つの表の軸の名前と値の数（なるほど・消す・読み進め）', () => {
    const sec = sectionOf(readFileSync(`${__dirname}/../../docs/screen-design-stage3.md`, 'utf8'), '## 2.1 ')
    const shape = (t: string) => Object.entries(matrixAxesAfter(sec, t)).map(([k, v]) => `${k}:${v.length}`)
    expect(shape('「なるほど」の全マスの表')).toEqual(['出来事:2', '結果:7', '状況:6', '対象:3', '順番:3'])
    expect(shape('「消す」の全マスの表')).toEqual(['結果:5', '状況:6', '順番:3'])
    expect(shape('読み進めの全マスの表')).toEqual(['読み方:3', '結果:3', '状況:6', '順番:3'])
  })
})

describe('crossProduct・classify（全マスの表の部品）', () => {
  const axes = { x: ['a', 'b'], y: ['1', '2', '3'] }
  const good: Row[] = [
    { name: 'a の行', m: { x: ['a'] } },
    { name: 'b の 1', m: { x: ['b'], y: ['1'] } },
    { name: 'b の残り（ありえない）', m: { x: ['b'], y: ['2', '3'] }, impossible: '定義上ない：b のときは y が 1 だけ（テスト用の理由の文）' },
  ]
  it('直積は軸の値の組み合わせを全部作る（2 × 3 = 6）。重複はない', () => {
    const cells = crossProduct(axes)
    expect(cells).toHaveLength(6)
    expect(new Set(cells.map((c) => `${c.x}${c.y}`)).size).toBe(6)
  })
  it('良い表：どのマスも、ちょうど 1 行に当たり、使われない行もない', () => {
    const r = classify(crossProduct(axes), good, { timed: [], untimed: ['x', 'y'] })
    expect(r.unmatched).toEqual([])
    expect(r.multi).toEqual([])
    expect(r.unusedRows).toEqual([])
    expect(r.byRow.get('a の行')).toHaveLength(3)
    expect(r.byRow.get('b の 1')).toHaveLength(1)
  })
  it('悪い例：どの行にも当たらないマスを見つける（行を 1 つ減らす）', () => {
    const r = classify(crossProduct(axes), good.slice(0, 2), { timed: [], untimed: ['x', 'y'] })
    expect(r.unmatched.map((c) => `${c.x}${c.y}`).sort()).toEqual(['b2', 'b3'])
  })
  it('悪い例：2 行に当たるマスを見つける（重なる行を足す）', () => {
    const r = classify(crossProduct(axes), [...good, { name: '重なり', m: { y: ['1'] } }], { timed: [], untimed: ['x', 'y'] })
    expect(r.multi.map((m) => `${m.cell.x}${m.cell.y}`).sort()).toEqual(['a1', 'b1'])
  })
  it('悪い例：どのマスにも当たらない行を見つける（軸にない値の行）', () => {
    const r = classify(crossProduct(axes), [...good, { name: '幽霊', m: { x: ['zzz'] } }], { timed: [], untimed: ['x', 'y'] })
    expect(r.unusedRows).toEqual(['幽霊'])
  })
  it('悪い例：行の名前の重複・軸にない軸名・空の軸は例外', () => {
    expect(() => classify(crossProduct(axes), [good[0], good[0], good[1], good[2]], { timed: [], untimed: ['x', 'y'] })).toThrow('重複')
    expect(() => rowMatches({ name: 'q', m: { nai: ['a'] } }, { x: 'a' })).toThrow('軸にない')
    expect(() => crossProduct({ x: [] })).toThrow('空')
  })
})
