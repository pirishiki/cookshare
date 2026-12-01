// ソースを字で読む検査の共通の部品（2026-11-28、再レビュー 3 回目の推奨 2・ユーザー決定 B）。
// 前は検査ごとに、コメント・文字・かっこを自分で読む小さな読み取りを書いていて、書き方を 1 つふさぐと別の書き方
// （正規表現の字面の中の引用符・クラスのメソッド・オブジェクトのプロパティ・as なしの import・コメントの中のかっこ）ですり抜けた
// （review-findings の「検査の網のすり抜け」の型・2 回）。ここでは TypeScript の本物の構文解析（typescript パッケージ。vue-tsc と同じ）で読む。
// .vue は <script> の中だけを、位置を変えずに取り出して読む（テンプレートの中は TypeScript ではない）。取り出すのは Vue の公式の読み取り
// （vue/compiler-sfc の parse。2026-11-28、再レビュー 4 回目の推奨 5：前は行ごとの字で <script> を探していて、同じ行の閉じタグ・属性の中の > ・
// 字下げ・大文字のタグで、黙って 0 件になった）。
// ソースを読む検査は、必ずこのファイルを通す（自分で字を読まない）。src/source-readers.test.ts が、ソースを読むテストのファイルを全部見張る
import ts from 'typescript'
import { parse as parseSfc } from 'vue/compiler-sfc'

/** .vue なら <script> と <script setup> の中だけを残し、ほかの字は空白にする（改行と位置は元のまま）。.ts はそのまま */
export function scriptOf(src: string, fileName: string): string {
  const text = src.replace(/\r\n/g, '\n')
  if (!fileName.endsWith('.vue')) return text
  const { descriptor, errors } = parseSfc(text, { filename: fileName })
  if (errors.length > 0) throw new Error(`.vue を読めない（${fileName}）：${String(errors[0])}`)
  const blocks = [descriptor.script, descriptor.scriptSetup].filter((b) => b !== null)
  // <script の字があるのに 1 つも取れないときは、読み取りの取りちがえ（黙って 0 件にしない）
  if (blocks.length === 0 && /<script\b/i.test(text)) throw new Error(`.vue の <script> を取り出せない（${fileName}）`)
  const out = text.replace(/[^\n]/g, ' ').split('')
  for (const b of blocks) for (let i = b.loc.start.offset; i < b.loc.end.offset; i++) out[i] = text[i]
  return out.join('')
}

/** テンプレートの中の {{ 式 }} 1 つ（式の字・行・外側の要素の並び。外側は近い順） */
export type TemplateInterp = { expr: string; line: number; outer: { tag: string; classes: string[]; vFor: { aliases: string[]; source: string } | null }[] }

/**
 * .vue の <template> を Vue の公式の読み取り（vue/compiler-sfc）で読み、{{ 式 }} を全部返す（2026-11-30、4-1 の C-F5：
 * ユーザーが書いた文を UserText 以外で出す所を見る＝src/user-text-static.test.ts）。外側の要素の、文字で書いた class と v-for も返す
 * （:class の式・v-text・v-html は見ない＝限界。その検査のファイルの冒頭に書く）
 */
export function templateInterps(src: string, fileName: string): TemplateInterp[] {
  const text = src.replace(/\r\n/g, '\n')
  const { descriptor, errors } = parseSfc(text, { filename: fileName })
  if (errors.length > 0) throw new Error(`.vue を読めない（${fileName}）：${String(errors[0])}`)
  const ast = descriptor.template?.ast
  if (!ast) {
    if (/<template\b/i.test(text)) throw new Error(`.vue の <template> を取り出せない（${fileName}）`)
    return []
  }
  // compiler-core の節の型の番号：1 要素・5 {{ }}・6 文字の属性・7 指令（v-for など）
  type N = { type: number; tag?: string; props?: N[]; children?: N[]; name?: string; value?: { content: string }; exp?: { content: string }; content?: { content: string }; loc: { start: { line: number } }; forParseResult?: unknown }
  const out: TemplateInterp[] = []
  const visit = (n: N, outer: TemplateInterp['outer']) => {
    if (n.type === 5 && n.content) out.push({ expr: n.content.content.trim(), line: n.loc.start.line, outer })
    let next = outer
    if (n.type === 1) {
      const classes = (n.props ?? []).filter((p) => p.type === 6 && p.name === 'class').flatMap((p) => (p.value?.content ?? '').split(/\s+/).filter(Boolean))
      const forProp = (n.props ?? []).find((p) => p.type === 7 && p.name === 'for')
      let vFor: TemplateInterp['outer'][number]['vFor'] = null
      if (forProp?.exp) {
        // 「(s, i) in list」「s of list」の形：別名と元の式
        const m = /^\s*\(?([^)]*?)\)?\s+(?:in|of)\s+([\s\S]+)$/.exec(forProp.exp.content)
        if (!m) throw new Error(`v-for を読めない（${fileName}:${n.loc.start.line}）：${forProp.exp.content}`)
        vFor = { aliases: m[1].split(',').map((a) => a.trim()).filter(Boolean), source: m[2].trim() }
      }
      next = [{ tag: n.tag ?? '', classes, vFor }, ...outer]
    }
    for (const c of n.children ?? []) visit(c, next)
  }
  visit(ast as unknown as N, [])
  return out
}

/**
 * .vue の <template> の指令（v-text・v-html・v-for など。名前は v- を外したもの）と行。.ts は空
 * （2026-12-01、user-text の見張りが v-text・v-html を止めるため。Vue の公式の読み取りで、どの深さの要素の指令も拾う）
 */
export type TemplateDirective = { name: string; line: number; exp: string; arg: string; argStatic: boolean }
export function templateDirectives(src: string, fileName: string): TemplateDirective[] {
  if (!fileName.endsWith('.vue')) return []
  const { descriptor, errors } = parseSfc(src.replace(/\r\n/g, '\n'), { filename: fileName })
  if (errors.length > 0) throw new Error(`.vue を読めない（${fileName}）：${String(errors[0])}`)
  type N = { type: number; props?: N[]; children?: N[]; name?: string; exp?: { content?: string }; arg?: { content?: string; isStatic?: boolean }; loc: { start: { line: number } } }
  // exp：指令の中身の字（@click="…" の …。中身のない指令は空。2026-12-01、預かりの見張りがテンプレートの中の書き手を止めるため）。
  // arg：指令の名前の側（:title の title・動的な :[式] の式）と、それが字の名前か（argStatic）。中身のない :st は、同名の省略（:st="st"）
  // （2026-12-01、C-F6 の再レビュー 4 回目の推奨 1：exp だけを返していて、:[st.post.remove('k')]="1" と :st が見張りの外だった）
  const out: TemplateDirective[] = []
  const visit = (n: N) => {
    if (n.type === 1)
      for (const p of n.props ?? [])
        if (p.type === 7 && p.name)
          out.push({ name: p.name, line: p.loc.start.line, exp: p.exp?.content ?? '', arg: p.arg?.content ?? '', argStatic: p.arg?.isStatic ?? true })
    for (const c of n.children ?? []) visit(c)
  }
  const ast = descriptor.template?.ast
  if (ast) visit(ast as unknown as N)
  return out
}

/** .vue の <template> の中身（字のまま。なければ空）。.ts は空（2026-12-01、預かりの見張りがテンプレートの中の置き場の名前を止めるため） */
export function templateText(src: string, fileName: string): string {
  if (!fileName.endsWith('.vue')) return ''
  const { descriptor, errors } = parseSfc(src.replace(/\r\n/g, '\n'), { filename: fileName })
  if (errors.length > 0) throw new Error(`.vue を読めない（${fileName}）：${String(errors[0])}`)
  return descriptor.template?.content ?? ''
}

/** 構文解析する。字の形が壊れていれば（解析の失敗）止める：読めないまま緑にしない */
export function parse(src: string, fileName = 'x.ts'): ts.SourceFile {
  const sf = ts.createSourceFile(fileName.replace(/\.vue$/, '.ts'), scriptOf(src, fileName), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  // 構文の失敗は、TypeScript の内側の欄 parseDiagnostics にしか出ない。版が上がって欄がなくなったら、黙って通さずに止める
  const diags = (sf as unknown as { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics
  if (!Array.isArray(diags)) throw new Error('TypeScript の parseDiagnostics が読めない（版が変わった。構文の失敗を見る方法を直す）')
  if (diags.length > 0) throw new Error(`構文解析に失敗した（${fileName}）：${ts.flattenDiagnosticMessageText(diags[0].messageText, ' ')}`)
  return sf
}

/** 木の全部の節を、深さ優先でたどる */
export function walk(node: ts.Node, visit: (n: ts.Node) => void): void {
  visit(node)
  node.forEachChild((c) => walk(c, visit))
}

const nameText = (n: ts.Node | undefined): string | null => {
  if (!n) return null
  if (ts.isIdentifier(n) || ts.isPrivateIdentifier(n)) return n.text
  if (ts.isStringLiteralLike(n) || ts.isNumericLiteral(n)) return n.text
  if (ts.isComputedPropertyName(n) && ts.isStringLiteralLike(n.expression)) return n.expression.text
  // 計算されたキーのテンプレート（[`impossible${k}`]）は、頭の字で見る。o[`impossible${k}`] の代入も同じ
  if (ts.isComputedPropertyName(n) && ts.isTemplateExpression(n.expression)) return n.expression.head.text
  if (ts.isTemplateExpression(n)) return n.head.text
  return null
}

/** Object.defineProperty(o, 'x', …)・Reflect.set(o, 'x', …)・Reflect.defineProperty(o, 'x', …) の呼び出しか */
function isDefineCall(n: ts.CallExpression): boolean {
  const c = n.expression
  if (!ts.isPropertyAccessExpression(c) || !ts.isIdentifier(c.expression)) return false
  const k = `${c.expression.text}.${c.name.text}`
  return k === 'Object.defineProperty' || k === 'Reflect.set' || k === 'Reflect.defineProperty'
}
/** キーの字（文字・テンプレートの頭。`impossible${k}` なら impossible） */
const keyText = (e: ts.Expression): string | null =>
  ts.isStringLiteralLike(e) ? e.text : ts.isTemplateExpression(e) ? e.head.text : null

/** 分割代入（{ a, b: c }・[x, y]）の中の、名前になる所（{ b: c } なら c）を全部 */
function bindingNames(n: ts.BindingName): string[] {
  if (ts.isIdentifier(n)) return [n.text]
  return n.elements.flatMap((e) => (ts.isOmittedExpression(e) ? [] : bindingNames(e.name)))
}

/**
 * 分割代入の代入先（[o.impossible] = …・({ x: o.impossible } = y)・[a, b] = …）の、名前になる所を全部
 * （2026-11-28、再レビュー 4 回目の小さい指摘：前は代入の左辺が名前 1 つか o.x のときだけ見ていた）
 */
function assignTargets(e: ts.Expression): ts.Node[] {
  if (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) return [e]
  if (ts.isArrayLiteralExpression(e)) return e.elements.flatMap((x) => (ts.isSpreadElement(x) ? assignTargets(x.expression) : ts.isOmittedExpression(x) ? [] : assignTargets(x)))
  if (ts.isObjectLiteralExpression(e))
    return e.properties.flatMap((p) =>
      ts.isPropertyAssignment(p) ? assignTargets(p.initializer) : ts.isShorthandPropertyAssignment(p) ? [p.name] : ts.isSpreadAssignment(p) ? assignTargets(p.expression) : [],
    )
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken) return assignTargets(e.left) // 既定値つき（[a = 1] = …）
  return []
}
const targetName = (t: ts.Node): string | null =>
  ts.isIdentifier(t) ? t.text : ts.isPropertyAccessExpression(t) ? t.name.text : ts.isElementAccessExpression(t) ? nameText(t.argumentExpression) : null

/** 名前を作る所の種類 */
export type DeclKind = '変数' | '関数' | 'クラス' | 'メソッド' | 'プロパティ' | 'import' | 'export' | '代入' | '型の値' | 'ラベル'
export type Decl = { name: string; kind: DeclKind; line: number; init: ts.Expression | undefined; node: ts.Node; sf: ts.SourceFile }

/**
 * ファイルの中で、名前を作る所を全部返す（どの深さでも：関数の中・クラスの中・オブジェクトの中）。
 * 型（interface・type・型の欄）と関数の引数は数えない（それだけではマスを除く手段にならない）。
 * 見えない限界（名前を手がかりにする網なので、ふさげない）：名前のない export default の式・キーを変数で作る（[k]: …・o[k] = …）・
 * 位置で並べる値（[[c, true]] のような配列の組）。これらは、表の作りを人が見る（チェックリスト共通 2）
 */
export function declaredNames(src: string, fileName = 'x.ts'): Decl[] {
  const sf = parse(src, fileName)
  const out: Decl[] = []
  const add = (name: string | null, kind: DeclKind, node: ts.Node, init?: ts.Expression) => {
    if (name) out.push({ name, kind, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, init, node, sf })
  }
  walk(sf, (n) => {
    if (ts.isVariableDeclaration(n)) for (const name of bindingNames(n.name)) add(name, '変数', n, n.initializer)
    else if (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n)) add(nameText(n.name), '関数', n)
    else if (ts.isClassDeclaration(n) || ts.isClassExpression(n)) add(nameText(n.name), 'クラス', n)
    else if (ts.isMethodDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n)) add(nameText(n.name), 'メソッド', n)
    else if (ts.isPropertyDeclaration(n)) add(nameText(n.name), 'プロパティ', n, n.initializer)
    else if (ts.isPropertyAssignment(n)) add(nameText(n.name), 'プロパティ', n, n.initializer)
    else if (ts.isShorthandPropertyAssignment(n)) add(n.name.text, 'プロパティ', n, n.name)
    else if (ts.isImportClause(n)) add(nameText(n.name), 'import', n)
    else if (ts.isNamespaceImport(n)) add(n.name.text, 'import', n)
    else if (ts.isImportSpecifier(n)) add(n.name.text, 'import', n)
    else if (ts.isExportSpecifier(n)) add(n.name.text, 'export', n)
    else if (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      // 代入：x = …・obj.x = …・obj['x'] = …・分割代入の代入先
      for (const t of assignTargets(n.left)) add(targetName(t), '代入', n, n.right)
    }
    // 2026-11-28、再レビュー 4 回目の小さい指摘で足した書き方
    else if (ts.isEnumDeclaration(n) || ts.isModuleDeclaration(n)) add(nameText(n.name), '型の値', n)
    else if (ts.isEnumMember(n)) add(nameText(n.name), '型の値', n, n.initializer)
    else if (ts.isLabeledStatement(n)) add(n.label.text, 'ラベル', n)
    else if (ts.isParameter(n) && ts.getModifiers(n)?.length) add(nameText(n.name), 'プロパティ', n, n.initializer) // constructor(public impossible = …)
    else if (ts.isCallExpression(n) && isDefineCall(n) && n.arguments.length >= 2) add(keyText(n.arguments[1]), '代入', n, n.arguments[2])
    // 2026-11-28、再レビュー 5 回目の推奨 3 で足した書き方：for (o.impossible of …)・for (o['x'] in …) の代入先・export * as 名前・import 名前 = require(…)
    else if ((ts.isForOfStatement(n) || ts.isForInStatement(n)) && !ts.isVariableDeclarationList(n.initializer)) for (const t of assignTargets(n.initializer)) add(targetName(t), '代入', n)
    else if (ts.isNamespaceExport(n)) add(n.name.text, 'export', n)
    else if (ts.isImportEqualsDeclaration(n)) add(n.name.text, 'import', n)
  })
  return out
}

/** 名前が name の関数の呼び出しを全部（name(…) だけ。obj.name(…) は数えない）。引数は、空白を詰めた元の字 */
export function callsOf(src: string, name: string, fileName = 'x.ts'): { args: string[]; line: number; lineText: string }[] {
  const sf = parse(src, fileName)
  const lines = sf.text.split('\n')
  const out: { args: string[]; line: number; lineText: string }[] = []
  walk(sf, (n) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === name) {
      const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line
      out.push({ args: n.arguments.map((a) => a.getText(sf).replace(/\s+/g, ' ').trim()), line: line + 1, lineText: lines[line].trim() })
    }
  })
  return out
}

/**
 * 名前が name の値を、呼ばずに使っている所（関数として渡す・別の名前に入れる など）を全部。
 * 数えないのは：name(…) の呼び出し・宣言の名前そのもの・obj.name のプロパティ名・オブジェクトのキー
 */
export function valueUsesOf(src: string, name: string, fileName = 'x.ts'): { line: number; lineText: string }[] {
  const sf = parse(src, fileName)
  const lines = sf.text.split('\n')
  const out: { line: number; lineText: string }[] = []
  walk(sf, (n) => {
    if (!ts.isIdentifier(n) || n.text !== name) return
    const p = n.parent
    if (ts.isCallExpression(p) && p.expression === n) return
    if ((ts.isFunctionDeclaration(p) || ts.isVariableDeclaration(p) || ts.isParameter(p)) && p.name === n) return
    if (ts.isPropertyAccessExpression(p) && p.name === n) return
    if ((ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p)) && p.name === n) return
    const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line
    out.push({ line: line + 1, lineText: lines[line].trim() })
  })
  return out
}
