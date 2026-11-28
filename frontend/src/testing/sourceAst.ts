// ソースを字で読む検査の共通の部品（2026-11-28、再レビュー 3 回目の推奨 2・ユーザー決定 B）。
// 前は検査ごとに、コメント・文字・かっこを自分で読む小さな読み取りを書いていて、書き方を 1 つふさぐと別の書き方
// （正規表現の字面の中の引用符・クラスのメソッド・オブジェクトのプロパティ・as なしの import・コメントの中のかっこ）ですり抜けた
// （review-findings の「検査の網のすり抜け」の型・2 回）。ここでは TypeScript の本物の構文解析（typescript パッケージ。vue-tsc と同じ）で読む。
// .vue は <script> の中だけを、行の位置を変えずに取り出して読む（テンプレートの中は TypeScript ではない）。
import ts from 'typescript'

/** .vue なら <script …> の中だけを残し、ほかの行は空にする（行番号は元のまま）。.ts はそのまま */
export function scriptOf(src: string, fileName: string): string {
  const text = src.replace(/\r\n/g, '\n')
  if (!fileName.endsWith('.vue')) return text
  const lines = text.split('\n')
  let inScript = false
  return lines
    .map((line) => {
      if (!inScript && /^<script\b[^>]*>\s*$/.test(line)) {
        inScript = true
        return ''
      }
      if (inScript && /^<\/script>\s*$/.test(line)) {
        inScript = false
        return ''
      }
      return inScript ? line : ''
    })
    .join('\n')
}

/** 構文解析する。字の形が壊れていれば（解析の失敗）止める：読めないまま緑にしない */
export function parse(src: string, fileName = 'x.ts'): ts.SourceFile {
  const sf = ts.createSourceFile(fileName.replace(/\.vue$/, '.ts'), scriptOf(src, fileName), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const diags = (sf as unknown as { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics ?? []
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
  return null
}

/** 分割代入（{ a, b: c }・[x, y]）の中の、名前になる所（{ b: c } なら c）を全部 */
function bindingNames(n: ts.BindingName): string[] {
  if (ts.isIdentifier(n)) return [n.text]
  return n.elements.flatMap((e) => (ts.isOmittedExpression(e) ? [] : bindingNames(e.name)))
}

/** 名前を作る所の種類 */
export type DeclKind = '変数' | '関数' | 'クラス' | 'メソッド' | 'プロパティ' | 'import' | 'export' | '代入'
export type Decl = { name: string; kind: DeclKind; line: number; init: ts.Expression | undefined; node: ts.Node; sf: ts.SourceFile }

/**
 * ファイルの中で、名前を作る所を全部返す（どの深さでも：関数の中・クラスの中・オブジェクトの中）。
 * 型（interface・type・型の欄）と関数の引数は数えない（それだけではマスを除く手段にならない）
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
      // 代入：x = …・obj.x = …・obj['x'] = …
      const l = n.left
      if (ts.isIdentifier(l)) add(l.text, '代入', n, n.right)
      else if (ts.isPropertyAccessExpression(l)) add(l.name.text, '代入', n, n.right)
      else if (ts.isElementAccessExpression(l)) add(nameText(l.argumentExpression), '代入', n, n.right)
    }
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
