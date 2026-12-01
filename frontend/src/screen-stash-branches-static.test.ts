// 画面が預かりに書く・外す行（st.run(op.〇〇(…))）の、分かれ道の見張り（2026-12-01、4-1 の C-F6 の再レビュー 1 回目のあと、
// ユーザー決定 A′：画面に新しい分かれ道が黙って増えるのを機械で止める）。決まりの本体は docs/screen-design.md の 2.4 節
// 「預かりの受付（離れた画面の後始末）」と、docs/checklist-before-writing.md の C5「預かりを書く所は 1 か所にまとめる」。
// どちらを書くかの分かれ道は、計画の関数（postPlan.ts・editPlan.ts・cookPlan.ts など）に置く。
// 2026-12-01、C-F6 の再レビュー 4 回目・ユーザー決定「鍵を渡さない形にする」＋「小さな見張りを残す」：画面は書き手を持たず、画面の口
// （useStash の結果。書く口が実物ごとない）の run に、依頼書（stashOps.ts の op。封のない物は run が受け付けない）を渡すときだけ書ける。
// 書き手のもらい方・別名・分割代入・テンプレートで書き手を渡す形を、1 つずつ止める見張りはやめた（書く口がないので、型も実物も書けない。
// 受付の中身を引く import は eslint.config.js の stashImports が止める）。ここで見るのは、依頼書を出す所の形と分かれ道だけ。
// testing/sourceAst.ts の構文解析で、本体（テストと testing/ と stash.ts を除く .ts・.vue）の全部を見る：
//  0. 依頼書の op（stashOps.ts から import した名前）は、「画面の口.run(op.〇〇(…))」の形でだけ使う（許す形の一覧。ほかの形は全部止める）。
//     画面の口＝const 名前 = useStash() の名前（部品の外の SCREEN_OUTSIDE のファイルだけ、const 名前 = outsideScreen(…) も）。
//     op を別名で import する・名前空間で import する・値として渡す・先に作って入れておく・別の名前の run に渡す、は止まる。
//     applyCookPlan（cookExec.ts）は、1 つ目の引数が画面の口の名前のときだけ呼べる（ほかの物を渡すと、中の run が見張りの外になる）
//  1. 依頼書を出す呼び出し（画面の口.run(…)）の、いちばん近い分かれ道
//     （if・三項・&&・||・??・for…of・switch・catch・同じかたまりの前の「if (…) return」）が、計画が「書く」と言ったときだけ通すなら通す。
//     計画＝import した plan…() の呼び出し・その結果を入れた名前・型が …Plan の名前・計画の欄から取った名前（名前の字だけでは決めない）。
//     「計画が書くと言ったときだけ」の決まり（2026-12-01、C-F6 の再レビュー 2 回目の F3・F4）：A && B はどちらかが計画で決まればよい
//     （計画でない条件は書かない側に絞るだけ）。A || B・A ?? B は両方が計画で決まるときだけ。!A・else の側・|| の右は、A が計画だけの式のとき。
//     早期 return は、条件が計画だけの式のときに計画の分かれ道と数える。計画でない条件の早期 return は、書かない側に絞るだけなので見ない
//  2. そうでない呼び出し（分かれ道がない・計画でない条件で分けている）は、ファイルと囲む関数ごとの件数が、下の一覧 UNPLANNED とちょうど同じ
//     （増えても減っても落ちる。増やすときは、計画の関数に移せないかを先に考え、移せなければ理由つきで一覧を直す＝変更がレビューに見える）
//  3. applyCookPlan は、第 2 引数が計画で、同じ関数の中の近い分かれ道が計画（かなし）のときだけ通す（呼ぶ側へはたどらない：計画が書き方を決める。
//     中は計画どおりに当てはめるだけ＝cooks-exec-matrix の表。cookExec.ts そのものは、この見張りの外＝EXEMPT）
//  4. .vue のテンプレートでは、画面の口・op・useStash・….stash を一切使わない。Vue の書き方で式が入る所（指令の値・名前の側の :[式]・
//     同名の省略 :st・{{ }}）を全部見る（2026-12-01、C-F6 の再レビュー 3 回目の推奨 2・4 回目の推奨 1）
// 限界（見ない）：計画の名前を、計画でない値に付ける形（故意の回避）・
// 計画でない条件の早期 return（書かない側に絞るだけ。書く道は増えないが、要る後始末を止める形は、全マスの表のテストが見る。
// 計画の if の中の、計画でない if は、いちばん近い分かれ道で見るので止まる）・
// 同じ名前の別の宣言（影。op・画面の口の名前の影は、0 の形に合わないので止まる側）。
// 離れた画面が新しい画面の直しを上書きしないことは、この見張りでなく受付の守り（stash.test.ts・left-hidden-matrix の表 2）が確かめる
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { parse, scriptOf, templateDirectives, templateInterps, templateText, walk } from './testing/sourceAst'

/** 見張りの外のファイル（理由つき） */
const EXEMPT: Record<string, string> = {
  'context.ts': 'useStash を定義する所（画面の口を作って渡すだけ。書かない）',
  'cookExec.ts': '作ってみたの計画を当てはめる所（計画 p の欄どおりに run を呼ぶだけ。計画 × 預かりの状態の全マスは cooks-exec-matrix.test.ts）',
  'stashOps.ts': '依頼書の op を定義する所',
}
/** 画面の部品の外で、画面の口を outsideScreen(…) でもらってよいファイル（部品が外れることがないので、離れる印もない） */
const SCREEN_OUTSIDE = ['afterLogin.ts']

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

/**
 * 画面の口を入れた名前：const 名前 = useStash()（useStash は context から同じ名前で import したもの）と、
 * SCREEN_OUTSIDE のファイルだけ const 名前 = outsideScreen(…)（stash から同じ名前で import したもの）。let・あとからの代入・別名は数えない（その名前の run は 0 の形に合わず止まる）。
 * import の綴りは stash-imports-static.test.ts が「拡張子なしの正しい綴り」にそろえるので、ここは部品の名前（context・stash・stashOps）で比べてよい
 * （2026-12-01、再レビュー 5 回目の必須：前は ../context.js と書くと、ここが 0 件になった）
 */
/**
 * 画面の口：名前（テンプレートの見張り用）と、ある名前の使う所が画面の口か（宣言した所で決める）。
 * 名前だけで決めると、内側の段で同じ名前を別の物に付けた影（function a(cs) { const st = cs.stash.screen(); st.run(…) }・引数の st）が通った
 * （2026-12-01、再レビュー 5 回目の推奨 2）。使う所からいちばん近い宣言（declarationOf）が、数えた宣言そのものかで見る
 */
type Screens = { names: Set<string>; has: (id: ts.Expression) => boolean }
function screenNames(sf: ts.SourceFile, file: string): Screens {
  const decls = new Set<ts.Node>()
  const out = new Set<string>()
  const useStashImported = [...importSpecs(sf)].some((s) => s.module === 'context' && s.imported === 'useStash' && s.local === 'useStash')
  const outsideImported = SCREEN_OUTSIDE.includes(file) && [...importSpecs(sf)].some((s) => s.module === 'stash' && s.imported === 'outsideScreen' && s.local === 'outsideScreen')
  walk(sf, (n) => {
    if (!ts.isVariableDeclaration(n) || !n.initializer || !ts.isIdentifier(n.name)) return
    if (!ts.isVariableDeclarationList(n.parent) || (n.parent.flags & ts.NodeFlags.Const) === 0) return
    const init = n.initializer
    if (!ts.isCallExpression(init) || !ts.isIdentifier(init.expression)) return
    const c = init.expression
    if ((useStashImported && c.text === 'useStash' && init.arguments.length === 0) || (outsideImported && c.text === 'outsideScreen' && init.arguments.length === 1)) {
      out.add(n.name.text)
      decls.add(n)
    }
  })
  return { names: out, has: (id) => ts.isIdentifier(id) && out.has(id.text) && decls.has(declarationOf(id, id.text) as ts.Node) }
}
/** import の 1 つずつ（どの部品から・元の名前・この中での名前。名前空間・既定の import は imported が '*'・'default'） */
function* importSpecs(sf: ts.SourceFile): Generator<{ module: string; imported: string; local: string; node: ts.Node }> {
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || !st.importClause) continue
    const module = st.moduleSpecifier.text.replace(/^.*\//, '')
    if (st.importClause.isTypeOnly) continue
    if (st.importClause.name) yield { module, imported: 'default', local: st.importClause.name.text, node: st.importClause }
    const nb = st.importClause.namedBindings
    if (nb && ts.isNamespaceImport(nb)) yield { module, imported: '*', local: nb.name.text, node: nb }
    if (nb && ts.isNamedImports(nb)) for (const el of nb.elements) if (!el.isTypeOnly) yield { module, imported: (el.propertyName ?? el.name).text, local: el.name.text, node: el }
  }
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

/** op（依頼書）を入れた名前：stashOps から import した op（別名もふくむ。別名・名前空間・既定の import は、形の問題として別に止める） */
function opNames(sf: ts.SourceFile): Set<string> {
  const out = new Set<string>()
  for (const s of importSpecs(sf)) if (s.module === 'stashOps' && s.imported === 'op') out.add(s.local)
  return out
}

/**
 * 0 の形の問題（依頼書の op を「画面の口.run(op.〇〇(…))」の形以外で使う・stashOps を別の形で import する・applyCookPlan に画面の口以外を渡す）。
 * 許す形の一覧で見る（止める形を並べない。2026-12-01、C-F6 の再レビュー 4 回目＝検査の網のすり抜けの 9 回目のあと）
 */
function shapeProblems(sf: ts.SourceFile, file: string, screens: Screens, ops: Set<string>, lineOf: (n: ts.Node) => number): string[] {
  const out: string[] = []
  for (const s of importSpecs(sf)) {
    if (s.module !== 'stashOps') continue
    if (s.imported !== 'op' || s.local !== 'op') out.push(`${file}:${lineOf(s.node)}：stashOps は「import { op } from …/stashOps」の形でだけ import する（${s.imported} as ${s.local}）`)
  }
  // export { op } from './stashOps'・export * from './stashOps'（ほかのファイルへ中継する）
  for (const st of sf.statements)
    if (ts.isExportDeclaration(st) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier) && /(^|\/)stashOps$/.test(st.moduleSpecifier.text))
      out.push(`${file}:${lineOf(st)}：stashOps を書き出しで中継しない`)
  walk(sf, (n) => {
    if (!ts.isIdentifier(n)) return
    const p = n.parent
    if (ts.isImportSpecifier(p) || (ts.isPropertyAccessExpression(p) && p.name === n)) return
    if (ops.has(n.text)) {
      // 許す形：<画面の口>.run(op.<名前>(…))（run の引数は、その 1 つだけ）
      const call = p.parent
      const run = call?.parent
      const ok =
        ts.isPropertyAccessExpression(p) &&
        p.expression === n &&
        ts.isCallExpression(call) &&
        call.expression === p &&
        !!run &&
        ts.isCallExpression(run) &&
        run.arguments.length === 1 &&
        run.arguments[0] === call &&
        ts.isPropertyAccessExpression(run.expression) &&
        run.expression.name.text === 'run' &&
        ts.isIdentifier(run.expression.expression) &&
        screens.has(run.expression.expression)
      if (!ok) out.push(`${file}:${lineOf(n)}：依頼書は「画面の口.run(op.〇〇(…))」の形でだけ作る（${p.getText(sf).slice(0, 60)}）`)
      return
    }
    // applyCookPlan：呼ぶ形で、1 つ目の引数が画面の口の名前のときだけ
    if (n.text === 'applyCookPlan') {
      const ok = ts.isCallExpression(p) && p.expression === n && p.arguments.length > 0 && ts.isIdentifier(p.arguments[0]) && screens.has(p.arguments[0])
      if (!ok) out.push(`${file}:${lineOf(n)}：applyCookPlan は、1 つ目の引数に画面の口（const 名前 = useStash()）を渡して呼ぶ（${p.getText(sf).slice(0, 60)}）`)
    }
  })
  return out
}

/**
 * テンプレートの中で、画面の口・op・useStash・受付を使う所。Vue の書き方で式が入る所を全部見る：指令の値（@click="…"・v-if・v-for の元）・
 * 名前の側の式（:[式]="…"・@[式]）・同名の省略（:st は :st="st"）・{{ }}（2026-12-01、C-F6 の再レビュー 3 回目の推奨 2・4 回目の推奨 1）
 */
function templateProblems(src: string, file: string, names: Set<string>): string[] {
  if (!file.endsWith('.vue')) return []
  const exps: { line: number; exp: string }[] = []
  for (const d of templateDirectives(src, file)) {
    if (d.exp.trim() !== '') exps.push({ line: d.line, exp: d.name === 'for' ? d.exp.replace(/^[\s\S]*?\s(?:in|of)\s/, '') : d.exp })
    if (d.arg !== '' && !d.argStatic) exps.push({ line: d.line, exp: d.arg })
    // 同名の省略（Vue 3.4 から）：中身のない v-bind の名前は、同じ名前の式（:st は :st="st"。名前の - は小文字の続きに）
    if (d.name === 'bind' && d.exp.trim() === '' && d.arg !== '' && d.argStatic) exps.push({ line: d.line, exp: d.arg.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase()) })
  }
  for (const i of templateInterps(src, file)) exps.push({ line: i.line, exp: i.expr })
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
      if (ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) && (names.has(n.text) || n.text === 'useStash')) bad = true
      if (ts.isPropertyAccessExpression(n) && n.name.text === 'stash') bad = true
    })
    if (bad) out.push(`${file}:${line}：テンプレートの中で画面の口・依頼書・受付を使っている（${exp.slice(0, 60)}）。script の関数を通す`)
  }
  return out
}

export type Unplanned = { fn: string; line: number; call: string }
/** 1 つのファイルの、計画で分けていない依頼書の呼び出しと、形の問題。純粋な関数（下の悪い例で確かめる） */
export function stashBranchScan(src: string, file: string): { unplanned: Unplanned[]; valueUses: string[] } {
  const code = file.endsWith('.vue') ? scriptOf(src, file) : src
  const sf = parse(code, file.endsWith('.vue') ? 'x.ts' : file)
  const unplanned: Unplanned[] = []
  if (file in EXEMPT) return { unplanned, valueUses: [] }
  const screens = screenNames(sf, file)
  const ops = opNames(sf)
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
  const valueUses: string[] = [...shapeProblems(sf, file, screens, ops, lineOf), ...templateProblems(src, file, new Set([...screens.names, ...ops]))]
  walk(sf, (n) => {
    if (!ts.isCallExpression(n)) return
    const c = n.expression
    // 依頼書を出す：<画面の口>.run(op.<名前>(…))（形は shapeProblems が見る。ここは分かれ道だけ）
    if (ts.isPropertyAccessExpression(c) && c.name.text === 'run' && ts.isIdentifier(c.expression) && screens.has(c.expression)) {
      const a = n.arguments[0]
      const what = a && ts.isCallExpression(a) && ts.isPropertyAccessExpression(a.expression) ? a.expression.name.text : '?'
      judge(n, `${c.expression.text}.run(op.${what})`, new Set())
      return
    }
    // 作ってみたの計画の当てはめ。第 2 引数の計画が書き方を全部決める（中は cooks-exec-matrix の表）。分かれ道なしで呼ぶのは正しい形なので、
    // 呼ぶ側へはたどらず、同じ関数の中の近い分かれ道が計画でない・第 2 引数が計画でない、の 2 つだけを止める（2026-12-01、C-F6 の再レビュー 3 回目の推奨 2 の ④）
    if (ts.isIdentifier(c) && c.text === 'applyCookPlan' && n.arguments[0] && ts.isIdentifier(n.arguments[0]) && screens.has(n.arguments[0])) {
      const planArg = n.arguments[1]
      const branch = nearestBranch(n)
      const argOk = !!planArg && (isPlanCall(planArg) || (ts.isIdentifier(planArg) && isPlanName(planArg)))
      if (!argOk || (branch !== null && !planBranch(branch))) unplanned.push({ fn: enclosingName(n), line: lineOf(n), call: `applyCookPlan(${n.arguments[0].text})` })
    }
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
    `import { useStash } from './context'\nimport { op } from './stashOps'\nimport { planX, planEditRepost, planEditPending } from './postPlan'\nconst st = useStash()\n${body}\n`
  it.each([
    ['分かれ道なし', 'function a() { st.run(op.postRemove("k")) }'],
    ['計画でない条件の if', 'function a(ok: boolean) { if (ok) st.run(op.draftClear()) }'],
    ['計画でない条件の三項', 'function a(ok: boolean) { ok ? st.run(op.editRemove(1)) : undefined }'],
    ['計画でない &&', 'function a(ok: boolean) { ok && st.run(op.postUpsert(x)) }'],
    ['計画でない ||', 'function a(ok: boolean) { ok || st.run(op.postUpsert(x)) }'],
    ['計画でない ??', 'function a(v: number | null) { v ?? st.run(op.editRemove(1)) }'],
    ['計画でない for…of', 'function a(ks: string[]) { for (const k of ks) st.run(op.postRemove(k)) }'],
    ['計画でない switch', 'function a(k: string) { switch (k) { case "x": st.run(op.draftClear()) } }'],
    ['catch の中', 'async function a() { try { await f() } catch { st.run(op.draftClear()) } }'],
    ['計画の if の中の、計画でない if（近いほうで見る）', 'function a(ok: boolean) { const plan = planX(); if (plan.clear) { if (ok) st.run(op.draftClear()) } }'],
    ['plan の欄の名前だけ（x.plan）は計画と数えない', 'function a() { if (x.plan) st.run(op.draftClear()) }'],
    ['作ってみたの置き場', 'function a() { st.run(op.cookPut(1, 2, {}, 3)) }'],
    ['人ごとに捨てる（分かれ道なし）', 'function a() { st.run(op.draftDiscardIfOtherUser(1)) }'],
    ['矢印関数', 'const a = () => st.run(op.editSave(x))'],
    ['plan という名前でも、計画で作っていない', 'function a() { const plan = 1; if (plan) st.run(op.draftClear()) }'],
    ['p が計画でない（画面のパネル）', 'function a() { const p = panel.value; if (p) st.run(op.draftClear()) }'],
    ['小さな関数を、計画でない条件で呼ぶ', 'function drop(k: string) { st.run(op.postRemove(k)) }\nfunction a(ok: boolean) { if (ok) drop("k") }'],
    ['小さな関数を、名前のない関数から分かれ道なしで呼ぶ', 'function drop(k: string) { st.run(op.postRemove(k)) }\nonMounted(() => drop("k"))'],
    ['小さな関数の小さな関数（2 段）', 'function drop(k: string) { st.run(op.postRemove(k)) }\nfunction drop2() { drop("k") }\nfunction a(ok: boolean) { if (ok) drop2() }'],
    ['小さな関数を値で渡す（呼ぶ所が見えない）', 'function drop() { st.run(op.draftClear()) }\nwatch(x, drop)'],
    // 2026-12-01、C-F6 の再レビュー 2 回目の F3：前は条件のどこかに計画が出れば通していた
    ['計画と計画でない条件の ||', "function a(ok: boolean) { const plan = planX(); if (plan.x || ok) st.run(op.draftClear()) }"],
    ['計画でない条件と計画の ??', 'function a(v: number | null) { const plan = planX(); if (v ?? plan.x) st.run(op.draftClear()) }'],
    ['!(計画 && 計画でない)', 'function a(ok: boolean) { const plan = planX(); if (!(plan.a && ok)) st.run(op.draftClear()) }'],
    ['計画と計画でない条件の else 側', 'function a(ok: boolean) { const plan = planX(); if (plan.a && ok) {} else st.run(op.draftClear()) }'],
    ['|| の右（計画の偽の側でなく、計画でない条件の偽の側）', 'function a(ok: boolean) { ok || st.run(op.draftClear()) }'],
    ['画面の中で作った plan… の関数', "function planMine() { return true }\nfunction a() { if (planMine()) st.run(op.draftClear()) }"],
    ['import していない plan… の呼び出しで作った名前', "function a() { const plan = planLocal(); if (plan === 'x') st.run(op.draftClear()) }"],
    ['計画でない条件の早期 return だけ（書く行は計画で分けていない）', 'function a(ok: boolean) { if (ok) return; st.run(op.draftClear()) }'],
    ['計画と計画でない条件を混ぜた早期 return', "function a(ok: boolean) { const plan = planX(); if (plan === 'none' || ok) return; st.run(op.draftClear()) }"],
    ['早期 return でも else がある（抜けない側がある）', "function a() { const plan = planX(); if (plan === 'none') return; else {} st.run(op.draftClear()) }"],
    // 2026-12-01、C-F6 の再レビュー 3 回目の推奨 2 の ④：計画の当てはめも書く行として数える
    ['計画でない条件で applyCookPlan', 'function a(ok: boolean, p: CookPlan) { if (ok) applyCookPlan(st, p, 1, 2) }'],
    ['applyCookPlan の第 2 引数が計画でない', 'function a(p: any) { applyCookPlan(st, p, 1, 2) }'],
  ])('止まる：%s', (_n, body) => {
    expect(stashBranchScan(ts_(body), 'x.ts').unplanned).toHaveLength(1)
  })
  it.each([
    ['plan の if', "function a() { const plan = planX(); if (plan === 'remove') st.run(op.postRemove('k')) }"],
    ['plan の欄の if', 'function a() { const plan = planX(); if (plan.clear) st.run(op.draftClear()) }'],
    ['plan で始まる関数を条件で呼ぶ', 'function a() { if (planEditRepost({})) st.run(op.draftClear()) }'],
    ['else if の続き', "function a() { const plan = planX(); if (plan === 'a') {} else if (plan === 'remove') st.run(op.editRemove(1)) }"],
    ['plan の三項', "function a() { const plan = planX(); plan === 'x' ? st.run(op.postRemove('k')) : null }"],
    ['plan の for…of', 'function a() { const plan = planX(); for (const id of plan.dropTips) st.run(op.cookDropTip(1, 2, id, 3)) }'],
    ['plan の switch', "function a() { const plan = planX(); switch (plan) { case 'remove': st.run(op.postRemove('k')) } }"],
    ['plan の && で別の条件も', "function a(ok: boolean) { const plan = planX(); if (ok && plan === 'remove') st.run(op.postRemove('k')) }"],
    ['読むだけ（find・get・peek）', "function a() { st.post.find('k'); st.edit.get(1); st.draft.peek() }"],
    ['メモリの印（setSending・adoptKey）', "function a() { st.cook.setSending(1, 2, true); st.cook.adoptKey(1, 2, 'k') }"],
    ['書く呼び出しが if の条件の中（その if の外の分かれ道で見る）', 'function a() { const plan = planX(); if (plan.save) { if (!st.run(op.draftSave(x))) f() } }'],
    ['applyCookPlan に st.cook を渡す（計画で分けて呼ぶ）', 'function a(p: CookPlan) { if (p.run) applyCookPlan(st, p, 1, 2) }'],
    ['applyCookPlan を分かれ道なしで呼ぶ（計画が書き方を決める）', 'function a(p: CookPlan) { applyCookPlan(st, p, 1, 2) }'],
    ['型が …Plan の引数', 'function a(p: TipPlan) { if (p.drop) st.run(op.cookDropTip(1, 2, 3, 4)) }'],
    ['計画の欄から取った名前', 'function a() { const plan = planX(); const saving = plan.save; if (saving) st.run(op.draftSave(x)) }'],
    ['名前のちがう計画（pendingPlan）', "function a() { const pendingPlan = planEditPending({}); if (pendingPlan === 'drop') st.run(op.editRemove(1)) }"],
    ['小さな関数を、計画の条件で呼ぶ', "function drop(k: string) { st.run(op.postRemove(k)) }\nfunction a() { const plan = planX(); if (plan === 'remove') drop('k') }"],
    ['計画 && 計画でない条件（型の確かめ）', 'function a(o: number | null) { const plan = planX(); if (plan.write && o !== null) st.run(op.draftClear()) }'],
    ['計画 || 計画', 'function a() { const plan = planX(); if (plan.a || plan.b) st.run(op.draftClear()) }'],
    ['!計画', 'function a() { const plan = planX(); if (!plan.keep) st.run(op.draftClear()) }'],
    ['計画の else 側', "function a() { const plan = planX(); if (plan === 'keep') {} else st.run(op.draftClear()) }"],
    ['計画の呼び出しの欄と、計画でない条件の &&', 'function a(o: number | null) { if (planEditRepost({ owned: o !== null }).save && o !== null) st.run(op.draftClear()) }'],
    // F4：計画の早期 return（NewView の stashOnHide の if (plan === "none") return）
    ['計画の早期 return のあと', "function a() { const plan = planX(); if (plan === 'none') return; st.run(op.postRemove('k')) }"],
    ['計画の早期 return（かたまり）のあと', "function a() { const plan = planX(); if (plan === 'none') { return } st.run(op.postRemove('k')) }"],
    ['計画の早期 return と、計画でない早期 return（絞るだけ）', "function a(ok: boolean) { const plan = planX(); if (plan === 'none') return; if (ok) return; st.run(op.postRemove('k')) }"],
  ])('通る：%s', (_n, body) => {
    const r = stashBranchScan(ts_(body), 'x.ts')
    expect(r.unplanned).toEqual([])
    expect(r.valueUses).toEqual([])
  })
  // 0 の形（2026-12-01、C-F6 の再レビュー 4 回目・鍵を渡さない形）：依頼書は「画面の口.run(op.〇〇(…))」でだけ作る
  it.each([
    ['依頼書を先に作って入れておく', 'function a() { const o = op.postRemove("k"); st.run(o) }'],
    ['依頼書を引数で渡す', 'function a() { f(op.postRemove("k")) }'],
    ['依頼書を返す', 'function a() { return op.postRemove("k") }'],
    ['op を値で渡す', 'function a() { f(op) }'],
    ['op の口を値で取り出す', 'function a() { const r = op.postRemove; st.run(r("k")) }'],
    ['op の添え字', 'function a() { st.run(op["postRemove"]("k")) }'],
    ['op の分割代入', 'function a() { const { postRemove } = op; st.run(postRemove("k")) }'],
    ['run を別名にする', 'function a() { const r = st.run; r(op.postRemove("k")) }'],
    ['run を call で呼ぶ', 'function a() { st.run.call(st, op.postRemove("k")) }'],
    ['画面の口を別名にする', 'function a() { const s = st; s.run(op.postRemove("k")) }'],
    ['引数でもらった画面の口', 'function a(s: any) { s.run(op.postRemove("k")) }'],
    ['useStash() に続けて呼ぶ', 'function a() { useStash().run(op.postRemove("k")) }'],
    ['let でもらう', 'function a() { let w = useStash(); w.run(op.postRemove("k")) }'],
    ['あとからの代入', 'let w: any\nfunction a() { w = useStash(); w.run(op.postRemove("k")) }'],
    ['useStash を別名にする', 'const u = useStash\nfunction a() { const w = u(); w.run(op.postRemove("k")) }'],
    ['部品の中で outsideScreen（離れる印がない）', 'import { outsideScreen } from "./stash"\nfunction a(cs: any) { const w = outsideScreen(cs.stash); w.run(op.postRemove("k")) }'],
    // 2026-12-01、再レビュー 5 回目の推奨 2：前は名前の集合だけで見ていて、外の段の st と同じ名前なら通った
    ['同じ名前の影（内側の st は useStash でない）', 'function a(cs: any) { const st = cs.stash.screen(); st.run(op.postRemove("k")) }'],
    ['同じ名前の影（引数の st）', 'function a(st: any) { st.run(op.postRemove("k")) }'],
    ['受付の分割代入（代入の形）', 'let s: any\nfunction a(cs: any) { ({ stash: s } = cs); const w = s.screen(); w.run(op.postRemove("k")) }'],
    ['受付の計算キーの分割代入', 'function a(cs: any) { const { ["stash"]: s } = cs; const w = s.screen(); w.run(op.postRemove("k")) }'],
    ['run に 2 つ渡す', 'function a() { st.run(op.postRemove("k"), 1 as never) }'],
    ['applyCookPlan に画面の口でない物を渡す', 'function a(p: CookPlan) { applyCookPlan({ run: st.run, cook: st.cook }, p, 1, 2) }'],
    ['applyCookPlan を値で渡す', 'function a() { f(applyCookPlan) }'],
  ])('形が許す一覧にないと止まる：%s', (_n, body) => {
    expect(stashBranchScan(ts_(body), 'x.ts').valueUses.join('／')).toMatch(/の形でだけ作る|applyCookPlan は/)
  })
  it.each([
    ['op を別名で import する', 'import { op as o } from "./stashOps"\nfunction a() { st.run(o.postRemove("k")) }'],
    ['名前空間で import する', 'import * as so from "./stashOps"\nfunction a() { st.run(so.op.postRemove("k")) }'],
    ['書き出しで中継する', 'export { op } from "./stashOps"'],
  ])('stashOps の import の形が違うと止まる：%s', (_n, body) => {
    // ts_ は op を import するので、ここは op を import しない形で組む
    const src = `import { useStash } from './context'\nconst st = useStash()\n${body}\n`
    expect(stashBranchScan(src, 'x.ts').valueUses.length).toBeGreaterThan(0)
  })
  it('通る：部品の外（SCREEN_OUTSIDE）の outsideScreen(…)', () => {
    const src = `import { op } from './stashOps'\nimport { outsideScreen } from './stash'\nexport function f(cs: any) { const st = outsideScreen(cs.stash); st.run(op.postDiscardIfOtherUser(1)) }\n`
    expect(stashBranchScan(src, 'afterLogin.ts').valueUses).toEqual([])
  })
  it('通る：画面の口を読む・渡す（書く口がないので、渡しても書けない）', () => {
    expect(stashBranchScan(ts_('function a() { f(st); st.post.find("k"); return st.draft.peek() }'), 'x.ts').valueUses).toEqual([])
  })
  // 4 テンプレートの中で画面の口・依頼書・受付を使う（2026-12-01、C-F6 の再レビュー 3 回目の推奨 2 の ①・4 回目の推奨 1）
  const vueOf = (tpl: string) =>
    `<template>${tpl}</template>\n<script setup lang="ts">\nimport { useStash } from '../context'\nimport { op } from '../stashOps'\nconst st = useStash()\n</script>\n`
  it.each([
    ['@click で直接書く', `<button @click="st.run(op.postRemove('k'))">x</button>`],
    ['@click で文を並べる', `<button @click="a(); st.run(op.draftClear())">x</button>`],
    ['{{ }} で読む', '<p>{{ st.draft.peek() }}</p>'],
    [':属性で渡す', '<Child :w="st" />'],
    ['同名の省略で渡す（:st）', '<Child :st />'],
    ['同名の省略で op を渡す（:op）', '<Child :op />'],
    ['動的な名前の側で書く（:[…]）', `<p :[st.run(op.postRemove('k'))]="1">x</p>`],
    ['動的な名前の側で書く（@[…]）', `<p @[st.run(op.draftClear())]="x">x</p>`],
    ['v-if で読む', '<p v-if="st.post.has(\'k\')">x</p>'],
    ['v-for の元', '<li v-for="(t, i) in st.cook.get(1, 2)?.tips" :key="i">x</li>'],
    ['受付を直接', '<p>{{ cs.stash }}</p>'],
    ['op を直接', '<p>{{ op }}</p>'],
  ])('テンプレートで使うと止まる：%s', (_n, tpl) => {
    expect(stashBranchScan(vueOf(tpl), 'x.vue').valueUses.join('／')).toContain('テンプレートの中で画面の口・依頼書・受付を使っている')
  })
  it('通る：テンプレートは script の関数を呼ぶだけ（同名の省略・動的な名前の側も、関係のない名前なら通る）', () => {
    expect(
      stashBranchScan(vueOf('<button @click="drop()">x</button><p v-if="held">{{ title }}</p><li v-for="x in xs" :key="x">{{ x }}</li><Child :title /><p :[attr]="1">y</p>'), 'x.vue').valueUses,
    ).toEqual([])
  })
  it('.vue の script を読む（0 件で緑にしない）', () => {
    const vue = `<template><p /></template>\n<script setup lang="ts">\nimport { useStash } from '../context'\nimport { op } from '../stashOps'\nconst st = useStash()\nfunction a() { st.run(op.postRemove('k')) }\n</script>\n`
    expect(stashBranchScan(vue, 'x.vue').unplanned).toEqual([{ fn: 'a', line: 6, call: 'st.run(op.postRemove)' }])
  })
  it('.vue：テンプレートから呼ぶ小さな関数は、その関数で数える（テンプレートの分かれ道は見えない）', () => {
    const vue = `<template><button @click="drop">x</button></template>\n<script setup lang="ts">\nimport { useStash } from '../context'\nimport { op } from '../stashOps'\nconst st = useStash()\nfunction drop() { st.run(op.draftClear()) }\nfunction b() { const plan = planX(); if (plan.ok) drop() }\n</script>\n`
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
  it('依頼書を出すファイルを見つけている（0 件で緑にしない）', () => {
    const users = files.filter((f) => {
      const src = readFileSync(`${__dirname}/${f}`, 'utf8')
      const sf = parse(f.endsWith('.vue') ? scriptOf(src, f) : src, 'x.ts')
      return screenNames(sf, f).names.size > 0 && opNames(sf).size > 0
    })
    expect(users).toEqual(['afterLogin.ts', 'components/CookSection.vue', 'views/EditView.vue', 'views/NewView.vue'])
  })
  it('依頼書の形・テンプレートの決まりを破る所がない', () => {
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
