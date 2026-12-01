// 送っている間に離れた先の「結果の一言」（その一言にしか結果が残らない）を、知らせの上限で捨てない（4-1 の画面の小さい C-F9。2026-12-02）。
// 赤（失敗）は flash.ts が上限に数えない（listdetail-review.test.ts が確かめる）。赤でない（注意の黄で出す）結果の一言は、出す所で keep: true を付ける。
// ここでは、その黄の結果の一言（下の WORDS を使う一言）を出す flash.show の全部が、keep: true を付けているかを構文解析で見る。
// 決まりの本体は docs/screen-design.md の 2.2 節（お知らせの帯）
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { parse, scriptOf, walk } from './testing/sourceAst'

/** 黄で出す、離れた先の結果の一言の文言（定数の名前） */
const WORDS = ['DIFFERENT_LEFT', 'DIFFERENT_BLOCKED', 'COOK_DIFFERENT', 'COOK_REPLAYED']
/** その一言を出すファイル */
const FILES = ['views/NewView.vue', 'components/CookSection.vue']

/** flash.show(…) の呼び出しのうち、1 つ目の引数に WORDS の名前が出るもの。keep: true を付けているか（3 つ目の引数の字で見る） */
export function keepProblems(src: string, file: string): string[] {
  const sf = parse(file.endsWith('.vue') ? scriptOf(src, file) : src, file.endsWith('.vue') ? 'x.ts' : file)
  const out: string[] = []
  walk(sf, (n) => {
    if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression) || n.expression.name.text !== 'show') return
    const recv = n.expression.expression
    if (!ts.isPropertyAccessExpression(recv) || recv.name.text !== 'flash') return
    const first = n.arguments[0]
    if (!first) return
    const names = new Set<string>()
    walk(first, (m) => {
      if (ts.isIdentifier(m)) names.add(m.text)
    })
    if (!WORDS.some((w) => names.has(w))) return
    const third = n.arguments[2]
    // keep: true は、そのまま書くか、三項の片側（結果の一言のときだけ）に書く
    const text = third ? third.getText(sf) : ''
    if (!/\bkeep:\s*true\b/.test(text)) out.push(`${file}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}：離れた先の結果の一言に keep: true がない`)
  })
  return out
}

describe('離れた先の黄の結果の一言は keep: true で出す（C-F9）', () => {
  it.each([
    ['keep なし', "cs.flash.show(`「${t}」は、${DIFFERENT_LEFT}`, 'notice')", 1],
    ['3 つ目の引数が別の物', "cs.flash.show(COOK_DIFFERENT, 'notice', { navigating: true })", 1],
    ['keep: true あり', "cs.flash.show(`「${t}」は、${DIFFERENT_BLOCKED}`, 'notice', { keep: true })", 0],
    ['関係のない一言', "cs.flash.show('ほかの一言', 'notice')", 0],
  ] as const)('%s', (_n, code, want) => {
    expect(keepProblems(code, 'x.ts')).toHaveLength(want)
  })
  it('実物：NewView・CookSection の全部が keep: true を付けている（対：その一言を出す所を見つけている）', () => {
    let found = 0
    for (const f of FILES) {
      const src = readFileSync(`${__dirname}/${f}`, 'utf8')
      expect(keepProblems(src, f), f).toEqual([])
      found += WORDS.filter((w) => src.includes(w)).length
    }
    expect(found, '前提：文言の名前を見つけている').toBeGreaterThanOrEqual(3)
  })
})
