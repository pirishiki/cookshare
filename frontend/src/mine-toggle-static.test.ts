// mineToggle.ts で、♡ の数を読み直すか・読み直しの返事を入れるかを、countStep 1 か所で決めていることを、ソースで確かめる
// （2026-11-28、再レビュー 3 回目の小さい指摘：作り直した部品の待つ道だけ alive を直接見ていて、countStep を変えても表に響かなかった）。
// 決まりの本体は mineToggle.ts の countStep の説明。部品は純粋な関数にして、悪い例の表で止まることを確かめる（チェックリスト共通 3）。
// 2026-11-28、再レビュー 4 回目の推奨 3：前は行ごとの字で読んでいて、.then(reread)・reread?.(…)・行の途中の // の入った文字・
// 結果を使わない countStep でもすり抜けた。いまは TypeScript の構文解析（testing/sourceAst.ts）で、呼び出しの形と守りの形を読む
import ts from 'typescript'
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { parse, valueUsesOf, walk } from './testing/sourceAst'

/** e が、ちょうど countStep('204', alive) === want の形か */
function isGuard(e: ts.Expression, want: 'send' | 'drop'): boolean {
  if (!ts.isBinaryExpression(e) || e.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken) return false
  const call = e.left
  return (
    ts.isCallExpression(call) &&
    ts.isIdentifier(call.expression) &&
    call.expression.text === 'countStep' &&
    call.arguments.length === 2 &&
    ts.isStringLiteral(call.arguments[0]) &&
    call.arguments[0].text === '204' &&
    ts.isIdentifier(call.arguments[1]) &&
    call.arguments[1].text === 'alive' &&
    ts.isStringLiteral(e.right) &&
    e.right.text === want
  )
}

/** 読み直しの呼び出し（の文）が守られているか：if (countStep(…) === 'send') の中か、同じかたまりの前に if (countStep(…) === 'drop') return があるか */
function guarded(call: ts.Node): boolean {
  for (let n: ts.Node = call; n.parent; n = n.parent) {
    const p = n.parent
    if (ts.isIfStatement(p) && p.thenStatement === n && isGuard(p.expression, 'send')) return true
    if (ts.isBlock(p) || ts.isSourceFile(p)) {
      const i = p.statements.indexOf(n as ts.Statement)
      const earlier = p.statements.slice(0, i)
      if (earlier.some((s) => ts.isIfStatement(s) && isGuard(s.expression, 'drop') && onlyReturn(s.thenStatement))) return true
    }
    if (ts.isFunctionLike(p)) return false // 関数の外の守りは、この呼び出しを守らない
  }
  return false
}

/** alive を見てよい所か（countStep の外で見るのは、帯とログイン画面へだけ。数の読み直しには使わない） */
function aliveOk(id: ts.Identifier): boolean {
  const p = id.parent
  if (ts.isVariableDeclaration(p) && p.name === id) return true // let alive = true
  if (ts.isParameter(p) && p.name === id) return true // countStep の引数
  if (ts.isBinaryExpression(p) && p.left === id && p.operatorToken.kind === ts.SyntaxKind.EqualsToken && p.right.kind === ts.SyntaxKind.FalseKeyword) return true // alive = false
  if (ts.isCallExpression(p) && ts.isIdentifier(p.expression) && p.expression.text === 'countStep') return true // countStep(…, alive)
  // countStep の中の if (!alive) return 'drop'
  if (ts.isPrefixUnaryExpression(p) && ts.isIfStatement(p.parent) && ts.isReturnStatement(p.parent.thenStatement)) {
    for (let n: ts.Node = p; n; n = n.parent) if (ts.isFunctionDeclaration(n)) return n.name?.text === 'countStep'
  }
  // if (alive) bandNow.value = { … }・if (alive) void cs.goLogin()。文の形で見る（2026-11-28、再レビュー 5 回目の小さい指摘：前は字の頭だけを見ていて、
  // bandNow.value = (ledger.learn(seq, n), null) のように、帯の代入の中に数の入れ分けを隠せた）
  // else は、離れた先の一言（cs.flash.show(…)。数に触れない）だけを許す
  const elseOk = (s: ts.Statement | undefined) =>
    s === undefined || (ts.isExpressionStatement(s) && ts.isCallExpression(s.expression) && s.expression.expression.getText() === 'cs.flash.show' && s.expression.arguments.every((a) => ts.isIdentifier(a) || ts.isStringLiteral(a)))
  // 台帳の当てた読み手（docs/change-ledger.md の 5.1 節）：ちょうど alive ? (o.readerToken ?? null) : null の形だけ（数・読み直しに触れない。
  // 2026-11-30 に足した。ほかの値を選ぶ形・呼び出しを入れた形は止める）
  if (ts.isConditionalExpression(p) && p.condition === id) {
    const t = ts.isParenthesizedExpression(p.whenTrue) ? p.whenTrue.expression : p.whenTrue
    const token =
      ts.isBinaryExpression(t) &&
      t.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
      t.left.getText() === 'o.readerToken' &&
      t.right.kind === ts.SyntaxKind.NullKeyword
    return token && p.whenFalse.kind === ts.SyntaxKind.NullKeyword
  }
  if (ts.isIfStatement(p) && p.expression === id && elseOk(p.elseStatement) && ts.isExpressionStatement(p.thenStatement)) {
    const e = p.thenStatement.expression
    const band =
      ts.isBinaryExpression(e) &&
      e.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      e.left.getText() === 'bandNow.value' &&
      ts.isObjectLiteralExpression(e.right) &&
      e.right.properties.every((q) => (ts.isPropertyAssignment(q) && (ts.isIdentifier(q.initializer) || ts.isPropertyAccessExpression(q.initializer))) || ts.isShorthandPropertyAssignment(q))
    const login = ts.isVoidExpression(e) && ts.isCallExpression(e.expression) && e.expression.expression.getText() === 'cs.goLogin' && e.expression.arguments.length === 0
    return band || login
  }
  return false
}
/** then が return だけか（return・{ return }） */
const onlyReturn = (s: ts.Statement): boolean => ts.isReturnStatement(s) || (ts.isBlock(s) && s.statements.length === 1 && ts.isReturnStatement(s.statements[0]))

export function countGuardProblems(src: string): { problems: string[]; rereads: number; aliveUses: number } {
  const sf = parse(src)
  const problems: string[] = []
  let rereads = 0
  let aliveUses = 0
  const at = (n: ts.Node) => `${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1} 行`
  walk(sf, (n) => {
    // 読み直しの呼び出し（reread(…)・reread?.(…)）
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'reread') {
      rereads++
      if (!guarded(n)) problems.push(`${at(n)}：読み直しの前に countStep('204', alive) の守りがない：${n.getText(sf)}`)
    }
    if (ts.isIdentifier(n) && n.text === 'alive' && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) {
      aliveUses++
      if (!aliveOk(n)) problems.push(`${at(n)}：alive を countStep の外で見ている：${n.parent.getText(sf)}`)
    }
  })
  // 呼ばずに渡す（.then(reread)・const f = reread）と、守りを確かめられない
  for (const u of valueUsesOf(src, 'reread')) problems.push(`${u.line} 行：reread を関数として渡している（守りを確かめられない）：${u.lineText}`)
  return { problems, rereads, aliveUses }
}

describe('countGuardProblems（悪い例で止まる）', () => {
  const ok = ['let alive = true', "if (countStep('204', alive) === 'send') void reread(user)", 'alive = false'].join('\n')
  it('良い例は止めない', () => {
    expect(countGuardProblems(ok)).toEqual({ problems: [], rereads: 1, aliveUses: 3 })
    // 同じかたまりの前の drop の守り
    const ok2 = "function f(on: boolean) {\n  if (countStep('204', alive) === 'drop') return\n  void reread(u)\n}"
    expect(countGuardProblems(ok2).problems).toEqual([])
    // 波かっこつきの { return } も同じ守り（2026-11-28、再レビュー 5 回目の小さい指摘：前は止めていた）
    expect(countGuardProblems(ok2.replace("=== 'drop') return", "=== 'drop') {\n    return\n  }")).problems).toEqual([])
    expect(countGuardProblems('if (alive) bandNow.value = { user, text: texts.gone }\nif (alive) void cs.goLogin()').problems).toEqual([])
    // 台帳の当てた読み手（2026-11-30）
    expect(countGuardProblems('const f = () => (alive ? (o.readerToken ?? null) : null)').problems).toEqual([])
  })
  it.each([
    ['守りなしの読み直し', 'void reread(before.user)', '守りがない'],
    ['alive を直接見る読み直し', 'function f(on: boolean | null) {\n  if (!alive || on === null) return\n  void reread(before.user)\n}', 'countStep の外'],
    ['alive で返事を捨てる', 'function f() {\n  if (!alive) return\n  ledger.learn(seq, n)\n}', 'countStep の外'],
    ['コメントの中の守りは数えない', "// if (countStep('204', alive) === 'send')\nvoid reread(u)", '守りがない'],
    // 2026-11-28、再レビュー 4 回目の推奨 3：行ごとの字で読む形ではすり抜けた書き方
    ['関数として渡す', 'void p.then(reread)', '関数として渡して'],
    ['別の名前に入れる', 'const f = reread\nf(1)', '関数として渡して'],
    ['?. で呼ぶ', 'reread?.(1)', '守りがない'],
    ['行の途中の // の入った文字', "const u = 'a//b'; void reread(1)", '守りがない'],
    ['結果を使わない countStep', "const g = countStep('204', alive); void reread(1)", '守りがない'],
    ['learn と比べる', "if (countStep('204', alive) === 'learn') void reread(1)", '守りがない'],
    ['別の関数の中の守り', "if (countStep('204', alive) === 'drop') return\nfunction g() { void reread(1) }", '守りがない'],
    ['ブロックコメントの終わりの行の呼び出し', '/* x */ void reread(1)', '守りがない'],
    // 2026-11-28、再レビュー 5 回目の小さい指摘：帯の代入の中に、数の入れ分けを隠す
    ['帯の代入の中に隠した数の入れ分け', 'if (alive) bandNow.value = (ledger.learn(seq, n), null)', 'countStep の外'],
    ['帯の代入の値に呼び出し', 'if (alive) bandNow.value = { user, text: f(ledger.learn(seq, n)) }', 'countStep の外'],
    ['else つき', 'if (alive) void cs.goLogin()\nelse ledger.learn(seq, n)', 'countStep の外'],
    // 2026-11-30：台帳の当てた読み手の形に似せて、数の入れ分け・読み直しを隠す
    ['当てた読み手の形に呼び出しを隠す', 'const f = () => (alive ? (ledger.learn(seq, n), o.readerToken ?? null) : null)', 'countStep の外'],
    ['当てた読み手の形でほかの値を選ぶ', 'const f = () => (alive ? (o.readerToken ?? fallback()) : null)', 'countStep の外'],
    ['偽のときに呼び出し', 'const f = () => (alive ? (o.readerToken ?? null) : ledger.learn(seq, n))', 'countStep の外'],
  ])('%s', (_n, src, want) => {
    expect(countGuardProblems(src).problems.join('／')).toContain(want)
  })
})

describe('実物：mineToggle.ts', () => {
  const src = readFileSync(`${__dirname}/mineToggle.ts`, 'utf8')
  it('読み直しは、どれも countStep を通る。alive を countStep の外で見るのは、帯とログイン画面へだけ（数はちょうど）', () => {
    const r = countGuardProblems(src)
    expect(r.problems).toEqual([])
    // 読み直し 3（press の 204・start が ended・待っていた before.done）。alive 12＝宣言 1・書きかえ 1・countStep の定義 2（引数・if）・
    // countStep を呼ぶ 5（reread の返事 2・204 の 3）・帯とログイン画面へ 2・台帳の当てた読み手 1（2026-11-30）。足し引きしたら、守りを確かめて数を直す
    expect(r.rereads).toBe(3)
    expect(r.aliveUses).toBe(12)
  })
})
