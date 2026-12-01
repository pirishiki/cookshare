// 画面が受付（stash.ts）の書き手で預かりに書く・外す行の、分かれ道の見張り（2026-12-01、4-1 の C-F6 の再レビュー 1 回目のあと、
// ユーザー決定 A′：「画面が計画を書き手で当てはめ、受付は守りだけ持つ」形のまま、画面に新しい分かれ道が黙って増えるのを機械で止める）。
// 決まりの本体は docs/screen-design.md の 2.4 節「預かりの受付（離れた画面の後始末）」と、docs/checklist-before-writing.md の C5
// 「預かりを書く所は 1 か所にまとめる」。どちらを書くかの分かれ道は、計画の関数（postPlan.ts・editPlan.ts・cookPlan.ts など）に置く。
// testing/sourceAst.ts の構文解析で、本体（テストと testing/ と stash.ts を除く .ts・.vue）の全部を見る：
//  1. 書き手（const 名前 = useStash() か const 名前 = ….stash.writer() の結果）で書く・外す呼び出しの、いちばん近い分かれ道
//     （if・三項・&&・||・??・for…of・switch・catch・同じかたまりの前の「if (…) return」）が、計画が「書く」と言ったときだけ通すなら通す。
//     計画＝import した plan…() の呼び出し・その結果を入れた名前・型が …Plan の名前・計画の欄から取った名前（名前の字だけでは決めない）。
//     「計画が書くと言ったときだけ」の決まり（2026-12-01、C-F6 の再レビュー 2 回目の F3・F4）：A && B はどちらかが計画で決まればよい
//     （計画でない条件は書かない側に絞るだけ）。A || B・A ?? B は両方が計画で決まるときだけ。!A・else の側・|| の右は、A が計画だけの式のとき。
//     早期 return は、条件が計画だけの式のときに計画の分かれ道と数える。計画でない条件の早期 return は、書かない側に絞るだけなので見ない
//  2. そうでない呼び出し（分かれ道がない・計画でない条件で分けている）は、ファイルと囲む関数ごとの件数が、下の一覧 UNPLANNED とちょうど同じ
//     （増えても減っても落ちる。増やすときは、計画の関数に移せないかを先に考え、移せなければ理由つきで一覧を直す＝変更がレビューに見える）
//  3. 書き手や、その置き場の部分（st.post など）を、呼ばずに値として使わない（別名・引数・返す＝この見張りの外で書ける道を作らない）。
//     作ってみたの計画を当てはめる applyCookPlan(st.cook, …)（cookExec.ts）だけは許す（中は計画どおりに当てはめるだけ＝cooks-exec-matrix の表）。
//     書き手のもらい方も、上の 2 つの const の形だけ（続けて呼ぶ・分割代入・あとからの代入・let・useStashWriter・useStash や ….stash を値で使う、
//     useStash の import の別名・受付〔stash〕の分割代入と添え字、は止める。useStash を定義する context.ts だけは除く）。
//     applyCookPlan は、第 2 引数が計画で、同じ関数の中の近い分かれ道が計画（かなし）のときだけ通す（呼ぶ側へはたどらない：計画が書き方を決める）
//  4. .vue のテンプレートでは、書き手・useStash・….stash を一切使わない（読むのも script の関数を通す。2026-12-01、C-F6 の再レビュー 3 回目の推奨 2）
// 限界（見ない）：計画の名前を、計画でない値に付ける形（故意の回避）・Reflect.get・キーを変数で作る形・
// 計画でない条件の早期 return（書かない側に絞るだけ。書く道は増えないが、要る後始末を止める形は、全マスの表のテストが見る。
// 計画の if の中の、計画でない if は、いちばん近い分かれ道で見るので止まる）・
// 同じ名前の別の宣言（影）。
// 離れた画面が新しい画面の直しを上書きしないことは、この見張りでなく受付の守り（stash.test.ts・left-hidden-matrix の表 2）が確かめる
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { parse, scriptOf, templateDirectives, templateInterps, templateText, walk } from './testing/sourceAst'

/** 書き手の置き場 → 書く・外す名前（stash-writers-static の WRITERS と同じ分け方。読むだけ・メモリの印は見ない） */
const WRITE_NAMES: Record<string, readonly string[]> = {
  draft: ['save', 'clear', 'discardIfOtherUser'],
  post: ['upsert', 'remove', 'discardIfOtherUser'],
  edit: ['save', 'remove', 'discardIfOtherUser'],
  cook: ['put', 'dropPendingCook', 'markPendingSent', 'dropPendingTip', 'discardIfOtherUser'],
}
const AREAS = Object.keys(WRITE_NAMES)

/** 囲む関数の名前（関数の宣言・変数に入れた関数・メソッド。どれでもなければ「（上の段）」） */
function enclosingName(n: ts.Node): string {
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
    if (ts.isFunctionDeclaration(p) && p.name) return p.name.text
    if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && ts.isVariableDeclaration(p.parent) && ts.isIdentifier(p.parent.name)) return p.parent.name.text
    if (ts.isMethodDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text
    if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && ts.isPropertyAssignment(p.parent) && ts.isIdentifier(p.parent.name)) return p.parent.name.text
  }
  return '（上の段）'
}
const isFunctionLike = (n: ts.Node) => ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isMethodDeclaration(n)

/** 書き手を入れた名前（const st = useStash()・const st = cs.stash.writer()） */
function writerNames(sf: ts.SourceFile): Set<string> {
  const out = new Set<string>()
  walk(sf, (n) => {
    if (!ts.isVariableDeclaration(n) || !n.initializer || !ts.isIdentifier(n.name)) return
    const init = n.initializer
    if (!ts.isCallExpression(init)) return
    const c = init.expression
    if (ts.isIdentifier(c) && c.text === 'useStash') out.add(n.name.text)
    if (ts.isPropertyAccessExpression(c) && c.name.text === 'writer' && ts.isPropertyAccessExpression(c.expression) && c.expression.name.text === 'stash') out.add(n.name.text)
  })
  return out
}

/** ファイルが import した名前（計画の関数は、計画のファイルから import したものだけを数える） */
const importCache = new WeakMap<ts.SourceFile, Set<string>>()
function importedNames(sf: ts.SourceFile): Set<string> {
  let s = importCache.get(sf)
  if (s) return s
  s = new Set<string>()
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !st.importClause?.namedBindings || !ts.isNamedImports(st.importClause.namedBindings)) continue
    for (const el of st.importClause.namedBindings.elements) s.add(el.name.text)
  }
  importCache.set(sf, s)
  return s
}
/**
 * 計画の関数の呼び出し：名前が plan で始まり、import した関数（画面の中で作った plan… は数えない。
 * 2026-12-01、C-F6 の再レビュー 2 回目の F3：画面の中に function planMine() を書くと、計画に見せかけられた）
 */
const isPlanCall = (e: ts.Node): boolean =>
  ts.isCallExpression(e) && ts.isIdentifier(e.expression) && /^plan[A-Z]/.test(e.expression.text) && importedNames(e.getSourceFile()).has(e.expression.text)
/** 名前 x を宣言した所（いちばん内側の関数の引数・変数から外へ。入れ子の関数の中の宣言は見ない） */
function declarationOf(from: ts.Node, name: string): ts.ParameterDeclaration | ts.VariableDeclaration | null {
  for (let p: ts.Node | undefined = from; p; p = p.parent) {
    if (!isFunctionLike(p) && !ts.isSourceFile(p)) continue
    if (isFunctionLike(p)) for (const prm of (p as ts.FunctionLikeDeclaration).parameters) if (ts.isIdentifier(prm.name) && prm.name.text === name) return prm
    let hit: ts.VariableDeclaration | null = null
    const body = ts.isSourceFile(p) ? p : (p as ts.FunctionLikeDeclaration).body
    if (!body) continue
    const look = (n: ts.Node) => {
      if (hit || (n !== body && isFunctionLike(n))) return
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name) hit = n
      ts.forEachChild(n, look)
    }
    look(body)
    if (hit) return hit
  }
  return null
}
/**
 * 名前が計画か：宣言の型が …Plan・plan…() の呼び出しで作った・計画の欄から取った（const saving = plan.save）。
 * 名前（plan・p）だけでは決めない（CookSection の p は、関数によって計画だったり画面のパネルだったりする）
 */
function isPlanName(id: ts.Identifier, depth = 0): boolean {
  if (depth > 5) return false
  const d = declarationOf(id, id.text)
  if (!d) return false
  if (d.type && ts.isTypeReferenceNode(d.type) && /Plan$/.test(d.type.typeName.getText())) return true
  const init = d.initializer
  if (!init) return false
  if (isPlanCall(init)) return true
  let root: ts.Expression = init
  while (ts.isPropertyAccessExpression(root) || ts.isNonNullExpression(root)) root = root.expression
  return root !== init && ts.isIdentifier(root) && isPlanName(root, depth + 1)
}
const unwrap = (e: ts.Expression): ts.Expression => {
  let x = e
  while (ts.isParenthesizedExpression(x) || ts.isAsExpression(x) || ts.isNonNullExpression(x)) x = x.expression
  return x
}
/**
 * 式が「計画だけ」で決まるか：計画が 1 つ以上出て、ほかの名前が出ない（欄の名前・字・数・null・undefined はよい。
 * plan…() の呼び出しは、引数に何があっても計画の 1 つとして数える＝引数は計画への入力）
 */
function pure(e: ts.Node): boolean {
  let plan = false
  let other = false
  const visit = (n: ts.Node) => {
    if (other) return
    if (isPlanCall(n)) {
      plan = true
      return
    }
    if (ts.isPropertyAccessExpression(n)) {
      visit(n.expression)
      return
    }
    if (ts.isIdentifier(n)) {
      if (isPlanName(n)) plan = true
      else if (n.text !== 'undefined') other = true
      return
    }
    ts.forEachChild(n, visit)
  }
  visit(e)
  return plan && !other
}
/**
 * 条件が真のときに書く行が、計画が「書く」と言ったときだけ動くか（2026-12-01、C-F6 の再レビュー 2 回目の F3）：
 * A && B は、どちらかが計画で決まればよい（計画でない条件は、書かない側に絞るだけ）。A || B・A ?? B は、両方が計画で決まるときだけ
 * （計画でない側だけで書けてしまうため）。!A は A が計画だけのとき。それ以外は計画だけの式のとき
 */
function gated(e: ts.Expression): boolean {
  const x = unwrap(e)
  if (ts.isBinaryExpression(x)) {
    const k = x.operatorToken.kind
    if (k === ts.SyntaxKind.AmpersandAmpersandToken) return gated(x.left) || gated(x.right)
    if (k === ts.SyntaxKind.BarBarToken || k === ts.SyntaxKind.QuestionQuestionToken) return gated(x.left) && gated(x.right)
  }
  if (ts.isPrefixUnaryExpression(x) && x.operator === ts.SyntaxKind.ExclamationToken) return pure(x.operand)
  return pure(x)
}

/** 文が「そこで抜ける」だけか（return・throw、またはそれだけのかたまり） */
const isExit = (s: ts.Statement): boolean =>
  ts.isReturnStatement(s) || ts.isThrowStatement(s) || (ts.isBlock(s) && s.statements.length === 1 && isExit(s.statements[0]))

type Branch = { expr: ts.Expression; positive: boolean } | 'catch' | 'planReturn' | null
/**
 * いちばん近い分かれ道（関数の境までになければ null。catch は条件のない分かれ道＝計画でないと数える）。
 * positive：条件が真のときに通る側か（else・|| の右・?? の右・三項の偽の側は false＝条件が偽のときに通る）。
 * 同じかたまりの前にある「if (計画だけの条件) return」は、計画の分かれ道（planReturn）として数える（F4）。
 * 計画でない条件の早期 return は、書かない側に絞るだけなので見ない（決まり。&& と同じ考え）
 */
function nearestBranch(n: ts.Node): Branch {
  for (let c: ts.Node = n, p = n.parent; p; c = p, p = p.parent) {
    if (isFunctionLike(p)) return null
    if ((ts.isBlock(p) || ts.isSourceFile(p) || ts.isCaseClause(p) || ts.isDefaultClause(p)) && ts.isStatement(c as ts.Statement)) {
      const list = p.statements as ts.NodeArray<ts.Statement>
      for (let i = list.indexOf(c as ts.Statement) - 1; i >= 0; i--) {
        const s = list[i]
        if (ts.isIfStatement(s) && !s.elseStatement && isExit(s.thenStatement) && pure(s.expression)) return 'planReturn'
      }
    }
    if (ts.isIfStatement(p) && c !== p.expression) return { expr: p.expression, positive: c === p.thenStatement }
    if (ts.isConditionalExpression(p) && c !== p.condition) return { expr: p.condition, positive: c === p.whenTrue }
    if (ts.isBinaryExpression(p) && c === p.right) {
      const k = p.operatorToken.kind
      if (k === ts.SyntaxKind.AmpersandAmpersandToken) return { expr: p.left, positive: true }
      if (k === ts.SyntaxKind.BarBarToken || k === ts.SyntaxKind.QuestionQuestionToken) return { expr: p.left, positive: false }
    }
    if ((ts.isForOfStatement(p) || ts.isForInStatement(p)) && c === p.statement) return { expr: p.expression, positive: true }
    if (ts.isCaseClause(p) && ts.isSwitchStatement(p.parent.parent)) return { expr: p.parent.parent.expression, positive: true }
    if (ts.isCatchClause(p)) return 'catch'
  }
  return null
}
/** その分かれ道は、計画が「書く」と言ったときだけ通すか */
function planBranch(b: Branch): boolean {
  if (b === 'planReturn') return true
  if (b === null || b === 'catch') return false
  return b.positive ? gated(b.expr) : pure(b.expr)
}

/** 書き手をもらってよい形は const 名前 = useStash() と const 名前 = ….stash.writer() だけ。context.ts は useStash を定義する所 */
const ACQUIRE_EXEMPT = ['context.ts']
const isAcquireCall = (n: ts.Node): boolean =>
  ts.isCallExpression(n) &&
  ((ts.isIdentifier(n.expression) && (n.expression.text === 'useStash' || n.expression.text === 'useStashWriter')) ||
    (ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'writer' && ts.isPropertyAccessExpression(n.expression.expression) && n.expression.expression.name.text === 'stash'))
/**
 * テンプレートの中で、書き手・受付を使う所（2026-12-01、C-F6 の再レビュー 3 回目の推奨 2 の ①：@click="st.post.remove('k')" は
 * script だけを読む見張りの外で書けた）。テンプレートでは、書き手・useStash・….stash を一切使わない（読むのも、script の関数を通す）
 */
function templateProblems(src: string, file: string, writers: Set<string>): string[] {
  if (!file.endsWith('.vue')) return []
  const exps = [
    ...templateDirectives(src, file).map((d) => ({ line: d.line, exp: d.name === 'for' ? d.exp.replace(/^[\s\S]*?\s(?:in|of)\s/, '') : d.exp })),
    ...templateInterps(src, file).map((i) => ({ line: i.line, exp: i.expr })),
  ].filter((x) => x.exp.trim() !== '')
  const out: string[] = []
  for (const { line, exp } of exps) {
    let sf: ts.SourceFile
    try {
      sf = parse(`void (${exp})`, 'tpl.ts')
    } catch {
      sf = parse(`function __t() { ${exp} }`, 'tpl.ts') // @click="a(); b()" のような文の並び
    }
    let bad = false
    walk(sf, (n) => {
      if (ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) && (writers.has(n.text) || n.text === 'useStash' || n.text === 'useStashWriter')) bad = true
      if (ts.isPropertyAccessExpression(n) && n.name.text === 'stash') bad = true
    })
    if (bad) out.push(`${file}:${line}：テンプレートの中で書き手・受付を使っている（${exp.slice(0, 60)}）。script の関数を通す`)
  }
  return out
}

/** 書き手のもらい方の問題（続けて呼ぶ・分割代入・あとからの代入・let・useStashWriter・useStash や .stash を値で使う） */
function acquireProblems(sf: ts.SourceFile, file: string, lineOf: (n: ts.Node) => number): string[] {
  if (ACQUIRE_EXEMPT.includes(file)) return []
  const out: string[] = []
  walk(sf, (n) => {
    // ② useStash・useStashWriter の import の別名（import { useStash as useS }。2026-12-01、再レビュー 3 回目の推奨 2 の ②）
    if (ts.isImportSpecifier(n) && n.propertyName && ['useStash', 'useStashWriter'].includes(n.propertyName.text) && n.name.text !== n.propertyName.text) {
      out.push(`${file}:${lineOf(n)}：${n.propertyName.text} を別の名前（${n.name.text}）で import している`)
      return
    }
    // ③ 受付（stash）を分割代入・添え字で取り出す（const { stash } = cs・cs['stash']。2026-12-01、再レビュー 3 回目の推奨 2 の ③）
    if (ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent) && ((n.propertyName && ts.isIdentifier(n.propertyName) && n.propertyName.text === 'stash') || (!n.propertyName && ts.isIdentifier(n.name) && n.name.text === 'stash'))) {
      out.push(`${file}:${lineOf(n)}：受付（stash）を分割代入で取り出している`)
      return
    }
    if (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression) && n.argumentExpression.text === 'stash') {
      out.push(`${file}:${lineOf(n)}：受付（stash）を添え字で取り出している`)
      return
    }
    if (isAcquireCall(n)) {
      const call = n as ts.CallExpression
      const d = call.parent
      const ok =
        ts.isVariableDeclaration(d) &&
        d.initializer === call &&
        ts.isIdentifier(d.name) &&
        ts.isVariableDeclarationList(d.parent) &&
        (d.parent.flags & ts.NodeFlags.Const) !== 0 &&
        !(ts.isIdentifier(call.expression) && call.expression.text === 'useStashWriter')
      if (!ok) out.push(`${file}:${lineOf(n)}：書き手は「const 名前 = useStash()」か「const 名前 = ….stash.writer()」でもらう（${call.getText(sf).slice(0, 60)}）`)
      return
    }
    // useStash・useStashWriter を呼ばずに値で使う（別名にして呼ぶ）
    if (ts.isIdentifier(n) && (n.text === 'useStash' || n.text === 'useStashWriter') && !ts.isImportSpecifier(n.parent) && !(ts.isCallExpression(n.parent) && n.parent.expression === n)) {
      out.push(`${file}:${lineOf(n)}：${n.text} を呼ばずに値として使っている`)
      return
    }
    // ….stash を、.writer() を呼ぶ以外に使う（受付を渡す・別名にする）
    if (ts.isPropertyAccessExpression(n) && n.name.text === 'stash') {
      const q = n.parent
      if (!(ts.isPropertyAccessExpression(q) && q.expression === n && q.name.text === 'writer' && ts.isCallExpression(q.parent) && q.parent.expression === q)) {
        out.push(`${file}:${lineOf(n)}：受付（….stash）を、.writer() を呼ぶ以外に使っている（${q.getText(sf).slice(0, 60)}）`)
      }
    }
  })
  return out
}

export type Unplanned = { fn: string; line: number; call: string }
/** 1 つのファイルの、計画で分けていない書く・外す呼び出しと、書き手を値として使う所。純粋な関数（下の悪い例で確かめる） */
export function stashBranchScan(src: string, file: string): { unplanned: Unplanned[]; valueUses: string[] } {
  const code = file.endsWith('.vue') ? scriptOf(src, file) : src
  const sf = parse(code, file.endsWith('.vue') ? 'x.ts' : file)
  const writers = writerNames(sf)
  const unplanned: Unplanned[] = []
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
  const valueUses: string[] = [...acquireProblems(sf, file, lineOf), ...templateProblems(src, file, writers)]
  walk(sf, (n) => {
    if (!ts.isIdentifier(n) || !writers.has(n.text)) return
    const p = n.parent
    // 宣言そのもの（const st = …）は見ない
    if (ts.isVariableDeclaration(p) && p.name === n) return
    // st.<置き場> 以外の使い方（st を渡す・返す・st[x]・st.leave 以外の名前を値で）
    if (!(ts.isPropertyAccessExpression(p) && p.expression === n)) {
      valueUses.push(`${file}:${lineOf(n)}：書き手 ${n.text} を値として使っている（${p.getText(sf).slice(0, 60)}）`)
      return
    }
    const area = p.name.text
    if (!AREAS.includes(area)) return
    const q = p.parent
    // st.cook を applyCookPlan の 1 つ目の引数に渡すのだけ許す。その呼び出しも書く行として数える（計画でない条件で、当てはめごと止める・
    // 動かすを見る。2026-12-01、C-F6 の再レビュー 3 回目の推奨 2 の ④）
    // 計画の当てはめは、第 2 引数の計画が書き方を全部決める（中は cooks-exec-matrix の表）。分かれ道なしで呼ぶのは正しい形なので、
    // 呼ぶ側へはたどらず、同じ関数の中の近い分かれ道が計画でない・第 2 引数が計画でない、の 2 つだけを止める
    if (ts.isCallExpression(q) && q.arguments[0] === p && ts.isIdentifier(q.expression) && q.expression.text === 'applyCookPlan') {
      const planArg = q.arguments[1]
      const branch = nearestBranch(q)
      const argOk = !!planArg && (isPlanCall(planArg) || (ts.isIdentifier(planArg) && isPlanName(planArg)))
      if (!argOk || (branch !== null && !planBranch(branch))) unplanned.push({ fn: enclosingName(q), line: lineOf(q), call: `applyCookPlan(${n.text}.cook)` })
      return
    }
    if (!(ts.isPropertyAccessExpression(q) && q.expression === p)) {
      valueUses.push(`${file}:${lineOf(n)}：${n.text}.${area} を値として使っている（${q.getText(sf).slice(0, 60)}）`)
      return
    }
    if (ts.isPropertyAccessExpression(q.name)) return
    const name = q.name.text
    const call = q.parent
    // 名前を呼ばずに値で使う（const f = st.post.remove など）
    if (!(ts.isCallExpression(call) && call.expression === q)) {
      if (WRITE_NAMES[area].includes(name)) valueUses.push(`${file}:${lineOf(n)}：${n.text}.${area}.${name} を呼ばずに値として使っている`)
      return
    }
    if (!WRITE_NAMES[area].includes(name)) return
    judge(call, `${n.text}.${area}.${name}`, new Set())
  })
  /**
   * 1 か所を判定する。いちばん近い分かれ道が計画なら通す。分かれ道がない所が名前のある関数の中なら、決めているのは「その関数を呼ぶ所」なので、
   * 同じファイルでその名前を使う所（呼ぶ・値で渡す）を全部、同じように判定する（小さな関数を通して計画でない条件で分ける抜け道をふさぐ）。
   * 名前を使う所がない（テンプレートからだけ・外へ出す・名前のない関数）ときは、その関数で数える
   */
  function judge(site: ts.Node, call: string, seen: Set<string>) {
    const branch = nearestBranch(site)
    if (planBranch(branch)) return
    const fn = enclosingName(site)
    const decl = branch === null ? namedFunctionOf(site) : null
    if (decl && !seen.has(decl.text)) {
      const refs = referencesOf(sf, decl)
      const inTemplate = file.endsWith('.vue') && new RegExp(`\\b${decl.text}\\b`).test(templateText(src, file))
      if (refs.length > 0 && !inTemplate) {
        const next = new Set(seen).add(decl.text)
        for (const r of refs) judge(r, `${decl.text}() → ${call}`, next)
        return
      }
    }
    unplanned.push({ fn, line: lineOf(site), call })
  }
  return { unplanned, valueUses }
}

/** 囲む関数のうち、名前で呼べるもの（関数の宣言・変数に入れた関数）の名前。いちばん内側の関数に名前がなければ null */
function namedFunctionOf(n: ts.Node): ts.Identifier | null {
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
    if (!isFunctionLike(p)) continue
    if (ts.isFunctionDeclaration(p) && p.name) return p.name
    if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && ts.isVariableDeclaration(p.parent) && ts.isIdentifier(p.parent.name)) return p.parent.name
    return null
  }
  return null
}
/** 同じファイルの中で、名前を使う所（宣言の名前そのものを除く）。同じ名前の別の宣言（影）は区別しない＝多めに拾う側 */
function referencesOf(sf: ts.SourceFile, decl: ts.Identifier): ts.Identifier[] {
  const out: ts.Identifier[] = []
  walk(sf, (n) => {
    if (!ts.isIdentifier(n) || n === decl || n.text !== decl.text) return
    if (ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) return
    out.push(n)
  })
  return out
}

/** 一覧の形に数える（ファイル → 関数 → 件数） */
function countByFn(file: string, u: Unplanned[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const x of u) out[`${file}／${x.fn}`] = (out[`${file}／${x.fn}`] ?? 0) + 1
  return out
}

describe('stashBranchScan（悪い例で止まる・良い例は通る）', () => {
  const ts_ = (body: string) =>
    `import { useStash } from './context'\nimport { planX, planEditRepost, planEditPending } from './postPlan'\nconst st = useStash()\n${body}\n`
  it.each([
    ['分かれ道なし', 'function a() { st.post.remove("k") }'],
    ['計画でない条件の if', 'function a(ok: boolean) { if (ok) st.draft.clear() }'],
    ['計画でない条件の三項', 'function a(ok: boolean) { ok ? st.edit.remove(1) : undefined }'],
    ['計画でない &&', 'function a(ok: boolean) { ok && st.post.upsert(x) }'],
    ['計画でない ||', 'function a(ok: boolean) { ok || st.post.upsert(x) }'],
    ['計画でない ??', 'function a(v: number | null) { v ?? st.edit.remove(1) }'],
    ['計画でない for…of', 'function a(ks: string[]) { for (const k of ks) st.post.remove(k) }'],
    ['計画でない switch', 'function a(k: string) { switch (k) { case "x": st.draft.clear() } }'],
    ['catch の中', 'async function a() { try { await f() } catch { st.draft.clear() } }'],
    ['計画の if の中の、計画でない if（近いほうで見る）', 'function a(ok: boolean) { const plan = planX(); if (plan.clear) { if (ok) st.draft.clear() } }'],
    ['plan の欄の名前だけ（x.plan）は計画と数えない', 'function a() { if (x.plan) st.draft.clear() }'],
    ['作ってみたの置き場', 'function a() { st.cook.put(1, 2, {}, 3) }'],
    ['書き手を引数でもらった名前（cs.stash.writer()）', 'function a(cs: any) { const w = cs.stash.writer(); w.draft.discardIfOtherUser(1) }'],
    ['矢印関数', 'const a = () => st.edit.save(x)'],
    ['plan という名前でも、計画で作っていない', 'function a() { const plan = 1; if (plan) st.draft.clear() }'],
    ['p が計画でない（画面のパネル）', 'function a() { const p = panel.value; if (p) st.draft.clear() }'],
    ['小さな関数を、計画でない条件で呼ぶ', 'function drop(k: string) { st.post.remove(k) }\nfunction a(ok: boolean) { if (ok) drop("k") }'],
    ['小さな関数を、名前のない関数から分かれ道なしで呼ぶ', 'function drop(k: string) { st.post.remove(k) }\nonMounted(() => drop("k"))'],
    ['小さな関数の小さな関数（2 段）', 'function drop(k: string) { st.post.remove(k) }\nfunction drop2() { drop("k") }\nfunction a(ok: boolean) { if (ok) drop2() }'],
    ['小さな関数を値で渡す（呼ぶ所が見えない）', 'function drop() { st.draft.clear() }\nwatch(x, drop)'],
    // 2026-12-01、C-F6 の再レビュー 2 回目の F3：前は条件のどこかに計画が出れば通していた
    ['計画と計画でない条件の ||', "function a(ok: boolean) { const plan = planX(); if (plan.x || ok) st.draft.clear() }"],
    ['計画でない条件と計画の ??', 'function a(v: number | null) { const plan = planX(); if (v ?? plan.x) st.draft.clear() }'],
    ['!(計画 && 計画でない)', 'function a(ok: boolean) { const plan = planX(); if (!(plan.a && ok)) st.draft.clear() }'],
    ['計画と計画でない条件の else 側', 'function a(ok: boolean) { const plan = planX(); if (plan.a && ok) {} else st.draft.clear() }'],
    ['|| の右（計画の偽の側でなく、計画でない条件の偽の側）', 'function a(ok: boolean) { ok || st.draft.clear() }'],
    ['画面の中で作った plan… の関数', "function planMine() { return true }\nfunction a() { if (planMine()) st.draft.clear() }"],
    ['import していない plan… の呼び出しで作った名前', "function a() { const plan = planLocal(); if (plan === 'x') st.draft.clear() }"],
    ['計画でない条件の早期 return だけ（書く行は計画で分けていない）', 'function a(ok: boolean) { if (ok) return; st.draft.clear() }'],
    ['計画と計画でない条件を混ぜた早期 return', "function a(ok: boolean) { const plan = planX(); if (plan === 'none' || ok) return; st.draft.clear() }"],
    ['早期 return でも else がある（抜けない側がある）', "function a() { const plan = planX(); if (plan === 'none') return; else {} st.draft.clear() }"],
    // 2026-12-01、C-F6 の再レビュー 3 回目の推奨 2 の ④：計画の当てはめも書く行として数える
    ['計画でない条件で applyCookPlan', 'function a(ok: boolean, p: CookPlan) { if (ok) applyCookPlan(st.cook, p, 1, 2) }'],
    ['applyCookPlan の第 2 引数が計画でない', 'function a(p: any) { applyCookPlan(st.cook, p, 1, 2) }'],
  ])('止まる：%s', (_n, body) => {
    expect(stashBranchScan(ts_(body), 'x.ts').unplanned).toHaveLength(1)
  })
  it.each([
    ['plan の if', "function a() { const plan = planX(); if (plan === 'remove') st.post.remove('k') }"],
    ['plan の欄の if', 'function a() { const plan = planX(); if (plan.clear) st.draft.clear() }'],
    ['plan で始まる関数を条件で呼ぶ', 'function a() { if (planEditRepost({})) st.draft.clear() }'],
    ['else if の続き', "function a() { const plan = planX(); if (plan === 'a') {} else if (plan === 'remove') st.edit.remove(1) }"],
    ['plan の三項', "function a() { const plan = planX(); plan === 'x' ? st.post.remove('k') : null }"],
    ['plan の for…of', 'function a() { const plan = planX(); for (const id of plan.dropTips) st.cook.dropPendingTip(1, 2, id, 3) }'],
    ['plan の switch', "function a() { const plan = planX(); switch (plan) { case 'remove': st.post.remove('k') } }"],
    ['plan の && で別の条件も', "function a(ok: boolean) { const plan = planX(); if (ok && plan === 'remove') st.post.remove('k') }"],
    ['読むだけ（find・get・peek）', "function a() { st.post.find('k'); st.edit.get(1); st.draft.peek() }"],
    ['メモリの印（setSending・adoptKey）', "function a() { st.cook.setSending(1, 2, true); st.cook.adoptKey(1, 2, 'k') }"],
    ['書く呼び出しが if の条件の中（その if の外の分かれ道で見る）', 'function a() { const plan = planX(); if (plan.save) { if (!st.draft.save(x)) f() } }'],
    ['applyCookPlan に st.cook を渡す（計画で分けて呼ぶ）', 'function a(p: CookPlan) { if (p.run) applyCookPlan(st.cook, p, 1, 2) }'],
    ['applyCookPlan を分かれ道なしで呼ぶ（計画が書き方を決める）', 'function a(p: CookPlan) { applyCookPlan(st.cook, p, 1, 2) }'],
    ['型が …Plan の引数', 'function a(p: TipPlan) { if (p.drop) st.cook.dropPendingTip(1, 2, 3, 4) }'],
    ['計画の欄から取った名前', 'function a() { const plan = planX(); const saving = plan.save; if (saving) st.draft.save(x) }'],
    ['名前のちがう計画（pendingPlan）', "function a() { const pendingPlan = planEditPending({}); if (pendingPlan === 'drop') st.edit.remove(1) }"],
    ['小さな関数を、計画の条件で呼ぶ', "function drop(k: string) { st.post.remove(k) }\nfunction a() { const plan = planX(); if (plan === 'remove') drop('k') }"],
    ['計画 && 計画でない条件（型の確かめ）', 'function a(o: number | null) { const plan = planX(); if (plan.write && o !== null) st.draft.clear() }'],
    ['計画 || 計画', 'function a() { const plan = planX(); if (plan.a || plan.b) st.draft.clear() }'],
    ['!計画', 'function a() { const plan = planX(); if (!plan.keep) st.draft.clear() }'],
    ['計画の else 側', "function a() { const plan = planX(); if (plan === 'keep') {} else st.draft.clear() }"],
    ['計画の呼び出しの欄と、計画でない条件の &&', 'function a(o: number | null) { if (planEditRepost({ owned: o !== null }).save && o !== null) st.draft.clear() }'],
    // F4：計画の早期 return（NewView の stashOnHide の if (plan === "none") return）
    ['計画の早期 return のあと', "function a() { const plan = planX(); if (plan === 'none') return; st.post.remove('k') }"],
    ['計画の早期 return（かたまり）のあと', "function a() { const plan = planX(); if (plan === 'none') { return } st.post.remove('k') }"],
    ['計画の早期 return と、計画でない早期 return（絞るだけ）', "function a(ok: boolean) { const plan = planX(); if (plan === 'none') return; if (ok) return; st.post.remove('k') }"],
  ])('通る：%s', (_n, body) => {
    const r = stashBranchScan(ts_(body), 'x.ts')
    expect(r.unplanned).toEqual([])
    expect(r.valueUses).toEqual([])
  })
  it.each([
    ['書き手を渡す', 'function a() { f(st) }'],
    ['書き手を返す', 'function a() { return st }'],
    ['置き場の別名', 'function a() { const p = st.post; p.remove("k") }'],
    ['置き場を渡す（applyCookPlan 以外）', 'function a() { other(st.cook) }'],
    ['書く名前を値で', 'function a() { const r = st.post.remove; r("k") }'],
    ['添え字', 'function a() { st["post"].remove("k") }'],
    ['分割代入', 'function a() { const { post } = st; post.remove("k") }'],
    // F3：書き手のもらい方（前は const 名前 = … の形だけを書き手と数え、ほかの形は見張りの外で書けた）
    ['useStash() に続けて呼ぶ', 'function a() { useStash().post.remove("k") }'],
    ['useStash() の分割代入', 'function a() { const { post } = useStash(); post.remove("k") }'],
    ['あとからの代入', 'let w: any\nfunction a() { w = useStash(); w.post.remove("k") }'],
    ['let でもらう', 'function a() { let w = useStash(); w.post.remove("k") }'],
    ['.stash.writer() に続けて呼ぶ', 'function a(cs: any) { cs.stash.writer().post.remove("k") }'],
    ['useStashWriter を使う', 'function a(cs: any) { const w = useStashWriter(cs.stash); w.post.remove("k") }'],
    ['受付を別名にする', 'function a(cs: any) { const s = cs.stash; const w = s.writer(); w.post.remove("k") }'],
    ['useStash を別名にする', 'const u = useStash\nfunction a() { const w = u(); w.post.remove("k") }'],
    // 2026-12-01、C-F6 の再レビュー 3 回目の推奨 2 の ②・③
    ['import の別名', 'import { useStash as useS } from "./context"\nfunction a() { const w = useS(); w.post.remove("k") }'],
    ['受付の分割代入', 'function a(cs: any) { const { stash } = cs; const w = stash.writer(); w.post.remove("k") }'],
    ['受付の分割代入で名前を変える', 'function a(cs: any) { const { stash: s } = cs; const w = s.writer(); w.post.remove("k") }'],
    ['受付の添え字', 'function a(cs: any) { const w = cs["stash"].writer(); w.post.remove("k") }'],
  ])('値として使うと止まる：%s', (_n, body) => {
    expect(stashBranchScan(ts_(body), 'x.ts').valueUses.length).toBeGreaterThan(0)
  })
  // ① テンプレートの中で書き手・受付を使う（2026-12-01、C-F6 の再レビュー 3 回目の推奨 2 の ①）
  const vueOf = (tpl: string) => `<template>${tpl}</template>\n<script setup lang="ts">\nimport { useStash } from '../context'\nconst st = useStash()\n</script>\n`
  it.each([
    ['@click で直接書く', `<button @click="st.post.remove('k')">x</button>`],
    ['@click で文を並べる', `<button @click="a(); st.draft.clear()">x</button>`],
    ['{{ }} で読む', '<p>{{ st.draft.peek() }}</p>'],
    [':属性で渡す', '<Child :w="st" />'],
    ['v-if で読む', '<p v-if="st.post.has(\'k\')">x</p>'],
    ['v-for の元', '<li v-for="(t, i) in st.cook.get(1, 2)?.tips" :key="i">x</li>'],
    ['受付を直接', '<p>{{ cs.stash }}</p>'],
  ])('テンプレートで使うと止まる：%s', (_n, tpl) => {
    expect(stashBranchScan(vueOf(tpl), 'x.vue').valueUses.join('／')).toContain('テンプレートの中で書き手・受付を使っている')
  })
  it('通る：テンプレートは script の関数を呼ぶだけ', () => {
    expect(stashBranchScan(vueOf('<button @click="drop()">x</button><p v-if="held">{{ title }}</p><li v-for="x in xs" :key="x">{{ x }}</li>'), 'x.vue').valueUses).toEqual([])
  })
  it('通る：書き手のもらい方の 2 つの形（useStash・….stash.writer()）', () => {
    expect(stashBranchScan(ts_('function a(cs: any) { const w = cs.stash.writer(); return w.draft.peek() }'), 'x.ts').valueUses).toEqual([])
  })
  it('.vue の script を読む（0 件で緑にしない）', () => {
    const vue = `<template><p /></template>\n<script setup lang="ts">\nimport { useStash } from '../context'\nconst st = useStash()\nfunction a() { st.post.remove('k') }\n</script>\n`
    expect(stashBranchScan(vue, 'x.vue').unplanned).toEqual([{ fn: 'a', line: 5, call: 'st.post.remove' }])
  })
  it('.vue：テンプレートから呼ぶ小さな関数は、その関数で数える（テンプレートの分かれ道は見えない）', () => {
    const vue = `<template><button @click="drop">x</button></template>\n<script setup lang="ts">\nimport { useStash } from '../context'\nconst st = useStash()\nfunction drop() { st.draft.clear() }\nfunction b() { const plan = planX(); if (plan.ok) drop() }\n</script>\n`
    expect(stashBranchScan(vue, 'x.vue').unplanned.map((u) => u.fn)).toEqual(['drop'])
  })
})

/**
 * 計画で分けていない書く・外す呼び出しの、ファイルと囲む関数ごとのちょうどの件数（2026-12-01 の実物から作った。理由は 1 行ずつ）。
 * 足すときは、先に計画の関数へ移せないかを考える。
 */
const UNPLANNED: Record<string, { count: number; why: string }> = {
  // 人で必ずすること（分かれ道ではない。決まりの本体は screen-design.md の 2.4 節）
  'afterLogin.ts／finishLogin': { count: 4, why: 'ログインのあと、4 つの置き場の別の人の預かりを必ず捨てる（settleDraftsAfterLogin を通る）' },
  // NewView の上の段：開いたときに別の人の投稿の預かりを捨てる（隠れるときの stashOnHide は、計画 planPostHide の早期 return で分けるので一覧の外。F4）
  'views/NewView.vue／（上の段）': { count: 1, why: '開いたときに、別の人の投稿の預かりを必ず捨てる（ログインのときにも捨てているが、すり抜けた場合のため）' },
  // 押したボタンの意味そのもの
  'views/EditView.vue／discardPending': { count: 1, why: '「預かりを捨てる」を押した：このレシピの預かりを外す' },
  'views/EditView.vue／useTheirs': { count: 1, why: '「先に保存された内容を使う」を押した：自分の入力は捨てると選んだので預かりも外す' },
  'views/EditView.vue／repost': { count: 1, why: '「新しいレシピとして投稿し直す」を押した：入力を投稿画面への預かりに書く（移れなかったときの後始末は planEditRepost）' },
  // 画面の状態で分けている（計画の関数に移せる候補。2026-12-01 は条件が 1 つなので一覧に残した）
  'views/EditView.vue／load': {
    count: 2,
    why:
      '① の続き（restoredDraft かつ heldSince あり）のとき、預かりの中身を ① の入力に合わせる（writePendingEdit）・' +
      '「pendingPlan === unreadable || !pe」の !pe（pe が null なのは計画の readable が偽のときだけ＝計画の unreadable と同じ。後ろの枝で pe を使うための型の確かめ）',
  },
  'views/EditView.vue／（上の段）': { count: 1, why: '削除の合図を受けたとき、入力を直していれば（dirty）削除の状態にする（markDeleted が預かりを外す）' },
  'views/EditView.vue／save': { count: 1, why: '送っている間に削除の合図が来ていた（goneDuringSend）：送り終えたあとに削除の状態にする（markDeleted が預かりを外す）' },
  'views/NewView.vue／postAsNew': { count: 1, why: '前の番号札が 400・404 で断られた：その札の預かりがある（heldSince あり）ときだけ外す' },
  'views/NewView.vue／submit': { count: 1, why: 'リベンジの帯を外して送る：前の番号札の預かりがある（heldSince あり）ときだけ外す' },
}

/** src の下の本体の .ts・.vue を全部（テスト・testing/・型の宣言・stash.ts を除く） */
function bodyFiles(): string[] {
  const out: string[] = []
  const visit = (rel: string) => {
    for (const d of readdirSync(rel === '' ? __dirname : `${__dirname}/${rel}`, { withFileTypes: true })) {
      const p = rel === '' ? d.name : `${rel}/${d.name}`
      if (d.isDirectory()) {
        if (d.name !== 'testing') visit(p)
      } else if (/\.(ts|vue)$/.test(d.name) && !/\.test\.ts$/.test(d.name) && !/\.d\.ts$/.test(d.name) && p !== 'stash.ts') out.push(p)
    }
  }
  visit('')
  return out.sort()
}

describe('実物：本体の .ts・.vue の全部', () => {
  const files = bodyFiles()
  const scans = files.map((f) => ({ f, r: stashBranchScan(readFileSync(`${__dirname}/${f}`, 'utf8'), f) }))
  it('ファイルを読めている（0 件で緑にしない）', () => expect(files.length).toBeGreaterThan(40))
  it('書き手を使うファイルを見つけている（0 件で緑にしない）', () => {
    const users = scans.filter((s) => writerNames(parse(s.f.endsWith('.vue') ? scriptOf(readFileSync(`${__dirname}/${s.f}`, 'utf8'), s.f) : readFileSync(`${__dirname}/${s.f}`, 'utf8'), 'x.ts')).size > 0).map((s) => s.f)
    expect(users).toEqual(expect.arrayContaining(['afterLogin.ts', 'components/CookSection.vue', 'views/EditView.vue', 'views/NewView.vue']))
  })
  it('書き手・置き場を値として使わない（applyCookPlan だけ許す）', () => {
    expect(scans.flatMap((s) => s.r.valueUses)).toEqual([])
  })
  it('計画で分けていない書く・外す呼び出しは、一覧とちょうど同じ', () => {
    const got: Record<string, number> = {}
    for (const s of scans) Object.assign(got, countByFn(s.f, s.r.unplanned))
    const want = Object.fromEntries(Object.entries(UNPLANNED).map(([k, v]) => [k, v.count]))
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      const lines = scans.flatMap((s) => s.r.unplanned.map((u) => `${s.f}:${u.line} ${u.fn} ${u.call}`))
      expect(got, lines.join('\n')).toEqual(want)
    }
  })
  it('一覧の理由は空でない', () => {
    for (const [k, v] of Object.entries(UNPLANNED)) expect(v.why.length, k).toBeGreaterThan(10)
  })
})
