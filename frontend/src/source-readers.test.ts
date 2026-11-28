// ソースのファイル（.ts・.vue・.go）を読むテストは、testing/sourceAst.ts の構文解析を通す（自分で字を読まない）ことの見張り
// （2026-11-28、再レビュー 4 回目＝検査の網のすり抜けの 3 回目・ユーザー決定 A：字で読む検査は、書き方を 1 つふさぐと別の書き方が出た）。
// readFileSync の読む先を構文解析で見て、ソースか、読む先が式で決まらない（どのファイルか分からない）ものを読むファイルは、
// sourceAst を import するか、下の LEGACY に理由つきで載っていなければ落ちる。文書（.md）・データ（.json など）を読むだけのファイルは見ない
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import ts from 'typescript'
import { parse, walk } from './testing/sourceAst'

/** 読む先の字（文字・テンプレートの固定の部分を並べたもの）。式だけで決まるものは null */
function pathText(e: ts.Expression): string | null {
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text
  if (ts.isTemplateExpression(e)) return e.head.text + e.templateSpans.map((s) => '${}' + s.literal.text).join('')
  return null
}
const DATA = /\.(md|json|ya?ml|html|css|sh|mjs|txt|csv)$/

/**
 * ソース（か、読む先が分からないもの）を readFileSync で読むか。純粋な関数。
 * 読む形は lint（eslint.config.js の sourceReadSelectors）が readFileSync を名前のまま import する形に限るが、ここでも
 * fs.readFileSync(…)・別名の import（readFileSync as rf）を数える（lint を外されても見張りが抜けないように。2026-11-28、再レビュー 5 回目の推奨 1）。
 * sourceAst を「使う」とは、sourceAst から import した名前を、import の外で 1 回以上使うこと（import だけして字で読む形を通さない）
 */
export function readsSource(src: string): { reads: string[]; usesSourceAst: boolean } {
  const sf = parse(src)
  const reads: string[] = []
  const readerNames = new Set(['readFileSync'])
  const astNames = new Set<string>()
  walk(sf, (n) => {
    if (!ts.isImportDeclaration(n) || !ts.isStringLiteral(n.moduleSpecifier) || !n.importClause?.namedBindings || !ts.isNamedImports(n.importClause.namedBindings)) return
    for (const s of n.importClause.namedBindings.elements) {
      if (/(^|\/)sourceAst$/.test(n.moduleSpecifier.text)) astNames.add(s.name.text)
      if ((s.propertyName ?? s.name).text === 'readFileSync') readerNames.add(s.name.text) // 別名もふくむ
    }
  })
  let usesSourceAst = false
  walk(sf, (n) => {
    // sourceAst から import した名前を、import の外で使っているか
    if (ts.isIdentifier(n) && astNames.has(n.text) && !ts.isImportSpecifier(n.parent)) usesSourceAst = true
    if (!ts.isCallExpression(n) || n.arguments.length === 0) return
    const c = n.expression
    const isRead = (ts.isIdentifier(c) && readerNames.has(c.text)) || (ts.isPropertyAccessExpression(c) && c.name.text === 'readFileSync')
    if (!isRead) return
    const p = pathText(n.arguments[0])
    if (p !== null && DATA.test(p)) return // 文書・データ
    reads.push(p ?? n.arguments[0].getText(sf))
  })
  return { reads, usesSourceAst }
}

/**
 * 前からある、自分で字を読む検査（2026-11-28 より前。sourceAst に移すかはユーザーに聞く）。足さない：新しい検査は sourceAst を通す。
 * 理由は、何を読んで何を確かめているか
 */
const LEGACY: Record<string, string> = {
  'arrange-form-msg.test.ts': 'Go のソース（arrange.go）の文言を読む。Go は TypeScript の構文解析で読めない',
  'form-review.test.ts': 'Go のソース（recipes.go）の文言を読む。Go は TypeScript の構文解析で読めない',
  'limits.test.ts': 'Go のソース（limits.go）の上限の数と、画面のソースの数を読む',
  'session-expired-sites.test.ts': '画面のソース全部の instanceof SessionExpiredError の数と、判定の部品を通っているかを読む',
  'testing/lint-rules.test.ts': 'ソースの eslint-disable の注釈（コメント）を読む。コメントは構文の木に入らない',
  'testing/neverProofs.ts': 'Go のテストのファイルの TestNever_* の名前を読む。Go は TypeScript の構文解析で読めない',
  'mine-page.test.ts': '確かめのファイルが実在して空でないかだけを見る（中身は読まない）',
  'mine-toggle.test.ts': '確かめのファイルが実在して空でないかだけを見る（中身は読まない）',
  'browser-check.test.ts': 'frontend 直下の index.html と public の中のファイルを読む（読む先が引数で決まる。ソースは読まない）',
  'matrix-impossible.test.ts': 'テストのファイル全部を読み、sweepImpossibleSource・testTitles（どちらも sourceAst で読む）に渡す',
  'validate-codepoints.test.ts': '共通の正解表（GOLDEN の名前のデータ）を読む',
}

/** src の下の *.test.ts と testing/*.ts を全部（このファイル自身もふくむ） */
function files(): string[] {
  const out: string[] = []
  const walkDir = (dir: string, rel: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walkDir(`${dir}/${e.name}`, rel === '' ? e.name : `${rel}/${e.name}`)
      else if (e.name.endsWith('.test.ts') || (rel === 'testing' && e.name.endsWith('.ts') && !e.name.endsWith('.d.ts'))) out.push(rel === '' ? e.name : `${rel}/${e.name}`)
    }
  }
  walkDir(__dirname, '')
  return out
}

describe('readsSource（悪い例で止まる）', () => {
  it('ソース（.ts・.vue・.go）と、読む先が式で決まるものは数える。文書・データは数えない', () => {
    const src = [
      "readFileSync(`${__dirname}/components/X.vue`, 'utf8')",
      "readFileSync('a.ts', 'utf8')",
      "readFileSync(`${dir}/x.go`, 'utf8')",
      "readFileSync(path, 'utf8')",
      "readFileSync(`${__dirname}/../../docs/a.md`, 'utf8')",
      "readFileSync('road.json', 'utf8')",
      "// readFileSync('c.ts', 'utf8')",
    ].join('\n')
    expect(readsSource(src)).toEqual({ reads: ['${}/components/X.vue', 'a.ts', '${}/x.go', 'path'], usesSourceAst: false })
    expect(readsSource("import { callsOf } from './testing/sourceAst'\nreadFileSync('a.ts', 'utf8')\ncallsOf(s, 'x')").usesSourceAst).toBe(true)
  })
  // 2026-11-28、再レビュー 5 回目の推奨 1：見落としていた読み方と、import だけして使わない形
  it('fs.readFileSync・別名の readFileSync も数える。sourceAst を import しただけで使わなければ、通さない', () => {
    expect(readsSource("void fs.readFileSync('a.ts', 'utf8')").reads).toEqual(['a.ts'])
    expect(readsSource("import { readFileSync as rf } from 'node:fs'\nvoid rf('b.vue', 'utf8')").reads).toEqual(['b.vue'])
    expect(readsSource("import { callsOf } from './testing/sourceAst'\nreadFileSync('a.ts', 'utf8')").usesSourceAst, 'import だけ').toBe(false)
  })
})

describe('実物：ソースを読むテストは、sourceAst を通すか、前からある一覧に載っている', () => {
  const all = files()
  const bad: string[] = []
  const legacySeen = new Set<string>()
  for (const f of all) {
    const r = readsSource(readFileSync(`${__dirname}/${f}`, 'utf8'))
    if (r.reads.length === 0 || r.usesSourceAst) continue
    if (f in LEGACY) legacySeen.add(f)
    else bad.push(`${f}：${r.reads.join('・')} を読むのに、testing/sourceAst.ts を通していない（自分で字を読まない。構文解析で読む）`)
  }
  it('sourceAst を通さずにソースを読む、新しいテストのファイルがない', () => {
    expect(bad).toEqual([])
  })
  it('前からある一覧は、どれもまだソースを読んでいる（移したら、一覧から外す）', () => {
    expect(Object.keys(LEGACY).filter((f) => !legacySeen.has(f))).toEqual([])
  })
})
