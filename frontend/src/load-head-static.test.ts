// 先頭から読み直す一覧の画面（コツ・マイ記録・人の一覧）の読み込みの作りの見張り（決まりの本体は docs/change-ledger.md の 5.2 節。
// 2026-11-30、再レビュー 2 回目の必須 1・推奨 1：追い越されたあとの読み直し直しの結果を捨てて、静かな読み直しの失敗でやり直さない・
// 静かな読み直しに印の控えを渡さない、が画面ごとにばらついたため）。testing/sourceAst.ts の構文解析で読み、次を止める：
//   1. 読み込みの関数 loadHead の中で、自分（loadHead）を呼んで結果を使わない（void loadHead(…)・式の文として呼ぶ）。返す（return）か待って使う
//   2. 台帳の読み手を useChangeReread で直接作る（印の控え・やり直しの共通の部品 useListReread を通す）
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { parse, walk } from './testing/sourceAst'

export function loadHeadProblems(src: string, file: string): string[] {
  const sf = parse(src, file)
  const out: string[] = []
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
  let found = false
  walk(sf, (n) => {
    if (ts.isFunctionDeclaration(n) && n.name?.text === 'loadHead' && n.body) {
      found = true
      walk(n.body, (m) => {
        if (!ts.isCallExpression(m) || !ts.isIdentifier(m.expression) || m.expression.text !== 'loadHead') return
        let p: ts.Node = m.parent
        while (ts.isParenthesizedExpression(p) || ts.isAwaitExpression(p)) p = p.parent
        if (ts.isVoidExpression(p) || ts.isExpressionStatement(p)) out.push(`${file}:${lineOf(m)}：loadHead の中で、もう一度読む結果を捨てている（return するか、待って使う）`)
      })
    }
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'useChangeReread') out.push(`${file}:${lineOf(n)}：一覧の画面は useChangeReread を直接使わず、useListReread を通す`)
  })
  if (!found) out.push(`${file}：読み込みの関数 loadHead が見つからない（読み取りの取りちがえ）`)
  return out
}

describe('loadHeadProblems（悪い例で止まる・良い例は通る）', () => {
  const wrap = (body: string) => `async function loadHead(o = {}) {\n${body}\n}`
  it.each([
    ['void で捨てる', wrap('if (redo) void loadHead(o)'), '結果を捨てて'],
    ['式の文として呼ぶ', wrap('if (redo) loadHead(o)'), '結果を捨てて'],
    ['await しても使わない', wrap('if (redo) await loadHead(o)'), '結果を捨てて'],
    ['かっこで包んで捨てる', wrap('if (redo) void (loadHead(o))'), '結果を捨てて'],
    ['useChangeReread を直接', `${wrap('return "done"')}\nconst r = useChangeReread({})`, 'useListReread を通す'],
    ['loadHead がない', 'async function other() {}', '見つからない'],
  ])('%s', (_n, src, want) => {
    expect(loadHeadProblems(src, 'x.ts').join('／')).toContain(want)
  })
  it('良い例：return する・待って結果を使う・外から void で呼ぶ', () => {
    expect(loadHeadProblems(wrap('if (redo) return loadHead(o)\nreturn "done"'), 'x.ts')).toEqual([])
    expect(loadHeadProblems(wrap('const r = await loadHead(o)\nreturn r'), 'x.ts')).toEqual([])
    expect(loadHeadProblems(`${wrap('return "done"')}\nvoid loadHead()`, 'x.ts')).toEqual([])
  })
})

describe('実物：コツ・マイ記録・人の一覧', () => {
  it.each(['components/TipsSection.vue', 'components/MineTabPanel.vue', 'views/FollowListView.vue'])('%s', (f) => {
    expect(loadHeadProblems(readFileSync(`${__dirname}/${f}`, 'utf8'), f)).toEqual([])
  })
})
