// 先頭から読み直す一覧の画面（コツ・マイ記録・人の一覧）の読み込みの作りの見張り（決まりの本体は docs/change-ledger.md の 5.2 節。
// 2026-11-30、再レビュー 2 回目の必須 1・推奨 1：追い越されたあとの読み直し直しの結果を捨てて、静かな読み直しの失敗でやり直さない・
// 静かな読み直しに印の控えを渡さない、が画面ごとにばらついたため。3 回目の R-6 で「許す形だけ」に締めた）。testing/sourceAst.ts の構文解析で読み、次を止める：
//   1. 読み込みの関数 loadHead の中で、自分（loadHead）を呼ぶ形は `return loadHead(…)`（`return await loadHead(…)`）だけ（受けて使わない・捨てるを止める）
//   2. 台帳の読み手を useChangeReread で直接作る（印の控え・やり直しの共通の部品 useListReread を通す）
//   3. useListReread の reload は、loadHead の結果をそのまま返す：`(t) => loadHead(…)` か、ブロックの中で `const r = await loadHead(…)` を受けて、
//      どの return も r を返す形だけ（「ある」の対：reload がない・loadHead を呼ばない・別の値を返す、を止める）
// 見る画面は、src の下で useListReread を呼ぶ全部のファイル（台帳の本体を除く）。一覧を足すと自動で見張りに入る
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { parse, walk } from './testing/sourceAst'

const isLoadHeadCall = (n: ts.Node | undefined): n is ts.CallExpression =>
  !!n && ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'loadHead'
/** かっこと await をはずした中身 */
function unwrap(n: ts.Expression): ts.Expression {
  let e = n
  while (ts.isParenthesizedExpression(e) || ts.isAwaitExpression(e)) e = e.expression
  return e
}

/** reload の関数が、loadHead の結果をそのまま返すか（上の 3） */
function reloadReturnsLoadHead(fn: ts.Node): boolean {
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return false
  if (!ts.isBlock(fn.body)) return isLoadHeadCall(unwrap(fn.body))
  // ブロック：`const r = await loadHead(…)` で受けた名前を集め、どの return もその名前（か loadHead の呼び出しそのもの）を返す
  const bound = new Set<string>()
  const returns: ts.ReturnStatement[] = []
  walk(fn.body, (m) => {
    if (ts.isVariableDeclaration(m) && ts.isIdentifier(m.name) && m.initializer && isLoadHeadCall(unwrap(m.initializer))) bound.add(m.name.text)
    if (ts.isReturnStatement(m)) returns.push(m)
  })
  if (returns.length === 0) return false
  return returns.every((r) => {
    if (!r.expression) return false
    const e = unwrap(r.expression)
    return isLoadHeadCall(e) || (ts.isIdentifier(e) && bound.has(e.text))
  })
}

export function loadHeadProblems(src: string, file: string): string[] {
  const sf = parse(src, file)
  const out: string[] = []
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
  let found = false
  let readers = 0
  walk(sf, (n) => {
    if (ts.isFunctionDeclaration(n) && n.name?.text === 'loadHead' && n.body) {
      found = true
      walk(n.body, (m) => {
        if (!isLoadHeadCall(m)) return
        // 許す形は return だけ（かっこ・await をはさんでよい）
        let p: ts.Node = m.parent
        while (ts.isParenthesizedExpression(p) || ts.isAwaitExpression(p)) p = p.parent
        if (!ts.isReturnStatement(p)) out.push(`${file}:${lineOf(m)}：loadHead の中で、もう一度読む結果をそのまま返していない（return loadHead(…) にする）`)
      })
    }
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'useChangeReread') out.push(`${file}:${lineOf(n)}：一覧の画面は useChangeReread を直接使わず、useListReread を通す`)
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'useListReread') {
      readers++
      const arg = n.arguments[0]
      const reload =
        arg && ts.isObjectLiteralExpression(arg)
          ? arg.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === 'reload')
          : undefined
      if (!reload || !reloadReturnsLoadHead(reload.initializer)) out.push(`${file}:${lineOf(n)}：useListReread の reload が、loadHead の結果をそのまま返していない`)
    }
  })
  if (!found) out.push(`${file}：読み込みの関数 loadHead が見つからない（読み取りの取りちがえ）`)
  if (readers !== 1) out.push(`${file}：useListReread の呼び出しが ${readers} か所（1 か所のはず）`)
  return out
}

describe('loadHeadProblems（悪い例で止まる・良い例は通る）', () => {
  const reader = 'useListReread({ reload: (t) => loadHead(t, true) })'
  const wrap = (body: string, tail = reader) => `async function loadHead(o = {}) {\n${body}\n}\n${tail}`
  it.each([
    ['void で捨てる', wrap('if (redo) void loadHead(o)'), 'そのまま返していない'],
    ['式の文として呼ぶ', wrap('if (redo) loadHead(o)'), 'そのまま返していない'],
    ['await しても使わない', wrap('if (redo) await loadHead(o)'), 'そのまま返していない'],
    ['かっこで包んで捨てる', wrap('if (redo) void (loadHead(o))'), 'そのまま返していない'],
    ['受けても返さない', wrap('if (redo) { const r = await loadHead(o); return result }'), 'そのまま返していない'],
    ['useChangeReread を直接', `${wrap('return "done"')}\nconst r = useChangeReread({})`, 'useListReread を通す'],
    ['loadHead がない', `async function other() {}\n${reader}`, '見つからない'],
    ['reload がない', wrap('return "done"', 'useListReread({ keys: () => [] })'), 'reload が'],
    ['reload が loadHead を呼ばない', wrap('return "done"', "useListReread({ reload: async () => 'done' })"), 'reload が'],
    ['reload が受けた結果と別の値を返す', wrap('return "done"', "useListReread({ reload: async (t) => { const r = await loadHead(t); return 'done' } })"), 'reload が'],
    ['reload が結果を捨てる', wrap('return "done"', "useListReread({ reload: async (t) => { await loadHead(t); return 'done' } })"), 'reload が'],
    ['useListReread がない', wrap('return "done"', ''), '0 か所'],
  ])('%s', (_n, src, want) => {
    expect(loadHeadProblems(src, 'x.ts').join('／')).toContain(want)
  })
  it('良い例：return する・return await・外から void で呼ぶ・reload のブロックで受けて返す', () => {
    expect(loadHeadProblems(wrap('if (redo) return loadHead(o)\nreturn "done"'), 'x.ts')).toEqual([])
    expect(loadHeadProblems(wrap('if (redo) return await loadHead(o)\nreturn "done"'), 'x.ts')).toEqual([])
    expect(loadHeadProblems(`${wrap('return "done"')}\nvoid loadHead()`, 'x.ts')).toEqual([])
    expect(
      loadHeadProblems(wrap('return "done"', 'useListReread({ reload: async (t) => { const r = await loadHead(t); if (x) return r; await y(); return r } })'), 'x.ts'),
    ).toEqual([])
  })
})

/** src の下で useListReread を呼ぶファイル（テスト・テストの部品・台帳の本体を除く） */
function readerFiles(): string[] {
  const out: string[] = []
  const visit = (rel: string) => {
    for (const d of readdirSync(rel === '' ? __dirname : `${__dirname}/${rel}`, { withFileTypes: true })) {
      const p = rel === '' ? d.name : `${rel}/${d.name}`
      if (d.isDirectory()) {
        if (d.name !== 'testing') visit(p)
        continue
      }
      if (!/\.(ts|vue)$/.test(d.name) || /\.(test|spec)\.ts$/.test(d.name) || d.name.endsWith('.d.ts') || p === 'changeLedger.ts') continue
      if (readFileSync(`${__dirname}/${p}`, 'utf8').includes('useListReread(')) out.push(p)
    }
  }
  visit('')
  return out.sort()
}

describe('実物：useListReread を使う一覧の画面', () => {
  const files = readerFiles()
  it('見る画面は、コツ・マイ記録・人の一覧の 3 つ（足したら、ここと change-ledger.md の 6 節の表を直す）', () => {
    expect(files).toEqual(['components/MineTabPanel.vue', 'components/TipsSection.vue', 'views/FollowListView.vue'])
  })
  it.each(files)('%s', (f) => {
    expect(loadHeadProblems(readFileSync(`${__dirname}/${f}`, 'utf8'), f)).toEqual([])
  })
})
