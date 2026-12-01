// 受付（stash.ts）と依頼書（stashOps.ts）を、本体のどこから何を import してよいかの見張り。綴りでなく、import の行き先のファイルで比べる
// （2026-12-01、4-1 の C-F6 の再レビュー 5 回目の必須＝検査の網のすり抜けの 10 回目・ユーザー決定「行き先のファイルで比べる」：
// lint の `**/stash` と見張りの名前の比べは綴りを見ていて、`./stash.js`・`./stashOps.js`・`../context.js` で抜けた）。
// 決まりの本体は docs/screen-design.md の 2.4 節「預かりの受付（離れた画面の後始末）」。
// testing/sourceAst.ts の構文解析で、本体（テストと testing/ を除く .ts・.vue）の import・export … from・動的な import を全部集め、
// TypeScript の解決（ts.resolveModuleName。vue-tsc と同じ moduleResolution: Bundler）で、行き先のファイルを決めてから判定する：
//  1. 相対の import は、行き先への正しい綴り（拡張子なし。.vue だけは .vue つき。? なし）で書く。綴りがそろうので、名前で比べる見張り
//     （screen-stash-branches-static.test.ts の importSpecs）も抜けない。パッケージの名前で src の中を指す import（別名）は書かない
//  2. stash.ts から値を import してよいのは、決めたファイルの決めた名前だけ（ALLOWED）。型だけの import はどこでもよい
//  3. stashOps.ts から値を import してよいのは op だけ（applyOp は stash.ts だけ）。名前空間の import・書き出しの中継・動的な import は止める
// 限界：import の外から部品を引く形（グローバルに置く・window に付ける）は、受付が中身を外に出さない（frontOf の WeakMap）ので起きない
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { parse, scriptOf, walk } from './testing/sourceAst'

type Imp = { spec: string; line: number; kind: 'import' | 'export' | 'dynamic'; names: { imported: string; typeOnly: boolean }[]; namespace: boolean }

/** 1 つのファイルの import・export … from・動的な import を全部（純粋な関数） */
export function importsOf(src: string, file: string): Imp[] {
  const sf = parse(file.endsWith('.vue') ? scriptOf(src, file) : src, file.endsWith('.vue') ? 'x.ts' : file)
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
  const out: Imp[] = []
  walk(sf, (n) => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const c = n.importClause
      const names: Imp['names'] = []
      let namespace = false
      if (c?.name) names.push({ imported: 'default', typeOnly: c.isTypeOnly })
      if (c?.namedBindings && ts.isNamespaceImport(c.namedBindings)) namespace = !c.isTypeOnly
      if (c?.namedBindings && ts.isNamedImports(c.namedBindings))
        for (const el of c.namedBindings.elements) names.push({ imported: (el.propertyName ?? el.name).text, typeOnly: c.isTypeOnly || el.isTypeOnly })
      out.push({ spec: n.moduleSpecifier.text, line: lineOf(n), kind: 'import', names, namespace })
    } else if (ts.isExportDeclaration(n) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
      const names: Imp['names'] = []
      if (n.exportClause && ts.isNamedExports(n.exportClause)) for (const el of n.exportClause.elements) names.push({ imported: (el.propertyName ?? el.name).text, typeOnly: n.isTypeOnly || el.isTypeOnly })
      out.push({ spec: n.moduleSpecifier.text, line: lineOf(n), kind: 'export', names, namespace: !n.exportClause || ts.isNamespaceExport(n.exportClause) })
    } else if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference) && ts.isStringLiteral(n.moduleReference.expression)) {
      // import s = require('./stash')：ファイルの中身を丸ごと受け取る（名前空間と同じ。2026-12-02、再レビュー 7 回目の推奨 2）
      out.push({ spec: n.moduleReference.expression.text, line: lineOf(n), kind: 'import', names: [], namespace: !n.isTypeOnly })
    } else if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const a = n.arguments[0]
      out.push({ spec: a && ts.isStringLiteralLike(a) ? a.text : '（式）', line: lineOf(n), kind: 'dynamic', names: [], namespace: true })
    }
  })
  return out
}

const OPTIONS: ts.CompilerOptions = { module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, allowJs: false }
/** import の行き先のファイル（src の中なら src からの相対の名前。src の外・解決できないなら null）。.vue・.css は TypeScript が解決しないので、ファイルがあるかで見る */
export function targetOf(spec: string, fromAbs: string, srcAbs: string): string | null {
  const bare = spec.replace(/[?#].*$/, '')
  let abs: string | null = null
  const r = ts.resolveModuleName(bare, fromAbs, OPTIONS, ts.sys).resolvedModule
  if (r && !r.isExternalLibraryImport) abs = resolve(r.resolvedFileName)
  // .vue・.css など TypeScript の外のファイル：その名前のファイルがあれば、それが行き先（.ts は上の解決だけで決める＝拡張子つきの .js も .ts に直る）
  else if (bare.startsWith('.') && !/\.[cm]?[jt]s$/.test(bare) && /\.[a-z]+$/.test(bare) && existsSync(resolve(dirname(fromAbs), bare))) abs = resolve(dirname(fromAbs), bare)
  if (!abs) return null
  const rel = relative(srcAbs, abs).replace(/\\/g, '/')
  return rel.startsWith('..') ? null : trueCase(srcAbs, rel)
}
/**
 * 行き先の名前を、ディスクの上の本当の大文字小文字に直す（2026-12-02、再レビュー 6 回目の推奨 R1：Windows は ../Stash でも stash.ts に解決し、
 * 解決の結果も書いた綴りの大文字小文字のままなので、「stash.ts か」の判定が飛んだ）。見つからない段は、そのまま
 */
function trueCase(srcAbs: string, rel: string): string {
  let dir = srcAbs
  const out: string[] = []
  for (const seg of rel.split('/')) {
    const hit = readdirSync(dir, { withFileTypes: true }).find((d) => d.name.toLowerCase() === seg.toLowerCase())
    const name = hit ? hit.name : seg
    out.push(name)
    dir = `${dir}/${name}`
  }
  return out.join('/')
}

/** パッケージの名前（vue・vue-router・@scope/name・その下の道）。ルートからの / ・別名の記号（~ # @/）で始まる綴りは当たらない */
const PACKAGE_NAME = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(\/[^?#]*)?$/

/** stash.ts から値で import してよい名前（ファイル → 名前）。型だけの import はどこでもよい */
const ALLOWED_FROM_STASH: Record<string, string[]> = {
  'context.ts': ['useScreenStash'],
  'createCookShare.ts': ['createStash', 'frontOf'],
}

/** 1 つのファイルの問題（純粋な関数。行き先は resolveTarget で決める） */
export function importProblems(imps: Imp[], file: string, resolveTarget: (spec: string) => string | null): string[] {
  const out: string[] = []
  const fileDir = dirname(file).replace(/\\/g, '/')
  for (const m of imps) {
    const where = `${file}:${m.line}`
    if (m.kind === 'dynamic') {
      out.push(`${where}：本体で動的な import を使わない（${m.spec}）`)
      continue
    }
    const target = resolveTarget(m.spec)
    if (target === null) {
      if (m.spec.startsWith('.')) out.push(`${where}：相対の import の行き先が src の中に見つからない（${m.spec}）`)
      // パッケージの名前でない綴り（ルートから・別名の記号つき）は、TypeScript が解決できなくても Vite が解決することがある。行き先が決まらないので書かない
      // （2026-12-02、再レビュー 6 回目の推奨 R2：/src/stash が黙って飛ばされ、outsideScreen を引けた）
      else if (!PACKAGE_NAME.test(m.spec)) out.push(`${where}：パッケージの名前でない綴りで import しない（行き先が決まらない。${m.spec}）`)
      continue
    }
    // 1. 正しい綴り（拡張子なし・.vue だけつき・? なし）
    const want = (() => {
      let r = relative(fileDir === '.' ? '' : fileDir, target.replace(/\.ts$/, '')).replace(/\\/g, '/')
      if (!r.startsWith('.')) r = `./${r}`
      return r
    })()
    if (!m.spec.startsWith('.')) out.push(`${where}：src の中のファイルは相対の綴りで import する（${m.spec} → ${want}）`)
    else if (m.spec !== want) out.push(`${where}：import の綴りは「${want}」と書く（${m.spec}。拡張子・? をつけない）`)
    // 2・3. 受付と依頼書
    if (target === 'stash.ts' || target === 'stashOps.ts') {
      if (m.namespace) out.push(`${where}：${target} を名前空間・まとめて書き出す形で import しない`)
      if (m.kind === 'export' && m.names.some((x) => !x.typeOnly)) out.push(`${where}：${target} の値を書き出しで中継しない`)
      for (const x of m.names) {
        if (x.typeOnly) continue
        const ok = target === 'stash.ts' ? (ALLOWED_FROM_STASH[file] ?? []).includes(x.imported) : x.imported === 'op' || (x.imported === 'applyOp' && file === 'stash.ts')
        if (!ok) out.push(`${where}：${target} の ${x.imported} を、このファイルから import しない`)
      }
    }
  }
  return out
}

describe('importProblems（悪い例で止まる・良い例は通る）', () => {
  // 行き先は名前で決める小さな表（実物の解決は下の「実物」で）
  const T: Record<string, string> = {
    './stash': 'stash.ts', './stash.js': 'stash.ts', './stash.ts': 'stash.ts', './stash?raw': 'stash.ts', '../stash': 'stash.ts',
    './stashOps': 'stashOps.ts', './stashOps.js': 'stashOps.ts', '../stashOps': 'stashOps.ts', '../stashOps.js': 'stashOps.ts', '../stash.js': 'stash.ts', '../context': 'context.ts', '../context.js': 'context.ts',
    './Child.vue': 'views/Child.vue', '../StashOps': 'stashOps.ts',
  }
  const run = (code: string, file = 'views/X.vue') => {
    const src = file.endsWith('.vue') ? `<script setup lang="ts">\n${code}\n</script>\n<template><p /></template>\n` : code
    return importProblems(importsOf(src, file), file, (s) => T[s] ?? null)
  }
  // 3 つ目は、止めるはずの決まりの文の一部（2026-12-02、再レビュー 6 回目の小さい S3：前は件数だけを見ていて、ある決まりを消しても、
  // 別の決まりが代わりに止めて緑になりえた）
  it.each([
    ['拡張子つきの .js（createStash）', "import { createStash } from '../stash.js'", 'views/X.vue', '綴りは'],
    ['拡張子つきの .ts', "import { createStash } from './stash.ts'", 'x.ts', '綴りは'],
    ['? つき', "import s from './stash?raw'", 'x.ts', '綴りは'],
    ['拡張子つきの context（見張りの名前の比べを抜ける）', "import { useStash } from '../context.js'", 'views/X.vue', '綴りは'],
    ['拡張子つきの stashOps', "import { op } from '../stashOps.js'", 'views/X.vue', '綴りは'],
    ['大文字小文字のちがう綴り（Windows で同じファイル）', "import { op } from '../StashOps'", 'views/X.vue', '綴りは'],
    ['ルートからの綴り', "import { useScreenStash } from '/src/stash'", 'views/X.vue', 'パッケージの名前でない'],
    ['別名の記号の綴り', "import { op } from '@/stashOps'", 'views/X.vue', 'パッケージの名前でない'],
    ['frontOf（綴りは正しい）', "import { frontOf } from '../stash'", 'views/X.vue', 'import しない'],
    ['createStash を部品から', "import { createStash } from '../stash'", 'views/X.vue', 'import しない'],
    ['useScreenStash を部品から（離れる印を自分で付けない）', "import { useScreenStash } from '../stash'", 'views/X.vue', 'import しない'],
    ['import x = require（丸ごと受け取る）', "import s = require('../stash')", 'views/X.vue', '名前空間'],
    ['import x = require（依頼書）', "import o = require('./stashOps')", 'x.ts', '名前空間'],
    ['applyOp', "import { applyOp } from '../stashOps'", 'views/X.vue', 'import しない'],
    ['名前空間', "import * as s from './stash'", 'x.ts', '名前空間'],
    ['依頼書の名前空間', "import * as o from './stashOps'", 'x.ts', '名前空間'],
    ['書き出しの中継', "export { op } from './stashOps'", 'x.ts', '中継しない'],
    ['まとめて書き出す', "export * from './stash'", 'x.ts', '名前空間'],
    ['動的な import', "void import('./stash')", 'x.ts', '動的な import'],
    ['動的な import（式）', 'void import(p)', 'x.ts', '動的な import'],
  ])('止まる：%s', (_n, code, file, why) => {
    expect(run(code, file).join('／')).toContain(why)
  })
  it.each([
    ['画面の形', "import { useStash } from '../context'\nimport { op } from '../stashOps'\nimport type { ScreenStash } from '../stash'", 'views/X.vue'],
    ['型だけ', "import type { Stash, StashFront } from './stash'", 'x.ts'],
    ['名前ごとの型だけ', "import { type ScreenStash } from './stash'", 'x.ts'],
    ['.vue は .vue つき', "import Child from './Child.vue'", 'views/X.vue'],
    ['パッケージ（src の外）', "import { ref } from 'vue'", 'x.ts'],
  ])('通る：%s', (_n, code, file) => {
    expect(run(code, file)).toEqual([])
  })
  it('通る：決めたファイルの決めた名前（組み立て・useStash を作る所）', () => {
    expect(run("import { createStash, frontOf } from './stash'", 'createCookShare.ts')).toEqual([])
    expect(run("import { useScreenStash } from './stash'", 'context.ts')).toEqual([])
  })
  it('止まる：前に許していた afterLogin.ts も、もう受付から値を import しない（ログインの片づけは受付の中に移した）', () => {
    expect(run("import { createStash } from './stash'", 'afterLogin.ts').join('／')).toContain('import しない')
  })
})

/**
 * 本体のファイルか（src からの相対の名前。純粋な関数）。除くのは、テスト・型の宣言・src のすぐ下の testing/ だけ
 * （2026-12-02、再レビュー 7 回目の推奨 2：前は、どの深さでも名前が testing のフォルダを飛ばし、src/views/testing/ に置くだけで検査を抜けた。
 * lint が除くのも src/testing/** だけ）
 */
export function isBodyFile(rel: string): boolean {
  const p = rel.replace(/\\/g, '/')
  if (p.startsWith('testing/')) return false
  return /\.(ts|vue)$/.test(p) && !/\.test\.ts$/.test(p) && !/\.d\.ts$/.test(p)
}
/** src の下の本体の .ts・.vue を全部 */
function bodyFiles(): string[] {
  const out: string[] = []
  const visit = (rel: string) => {
    for (const d of readdirSync(rel === '' ? __dirname : `${__dirname}/${rel}`, { withFileTypes: true })) {
      const p = rel === '' ? d.name : `${rel}/${d.name}`
      if (d.isDirectory()) visit(p)
      else if (isBodyFile(p)) out.push(p)
    }
  }
  visit('')
  return out.sort()
}
describe('本体のファイルの見分け（どの深さでも testing を飛ばさない）', () => {
  it.each([
    ['views/testing/X.ts', true],
    ['views/testing/X.vue', true],
    ['a/b/testing/c/X.ts', true],
    ['testing/harness.ts', false],
    ['views/X.test.ts', false],
    ['x.d.ts', false],
  ] as const)('%s → %s', (p, want) => expect(isBodyFile(p)).toBe(want))
})

/**
 * deps という名前が、関数の引数としてだけ宣言されているか（純粋な関数）。lint は、決めたファイル（eslint.config.js の DEPS_FILES）の deps の欄の
 * sessionStorage・localStorage を許すので、そのファイルで deps を別の物（window など）に付けると抜ける（2026-12-02、再レビュー 6 回目の推奨 R4）
 */
export function depsProblems(src: string, file: string): string[] {
  const sf = parse(src, file)
  const out: string[] = []
  walk(sf, (n) => {
    if (!ts.isIdentifier(n) || n.text !== 'deps') return
    const p = n.parent
    const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
    if ((ts.isVariableDeclaration(p) || ts.isBindingElement(p)) && p.name === n) out.push(`${file}:${line}：deps を変数として宣言しない（関数の引数だけ）`)
    if (ts.isBinaryExpression(p) && p.left === n && p.operatorToken.kind === ts.SyntaxKind.EqualsToken) out.push(`${file}:${line}：deps に代入しない`)
    if ((ts.isImportSpecifier(p) || ts.isImportClause(p) || ts.isNamespaceImport(p)) && p.name === n) out.push(`${file}:${line}：deps という名前で import しない`)
  })
  return out
}
describe('depsProblems（悪い例で止まる・良い例は通る）', () => {
  it.each([
    ['変数', 'const deps: any = window\nvoid deps.sessionStorage'],
    ['let', 'let deps = window.top\nvoid deps'],
    ['分割代入', 'const { deps } = x\nvoid deps'],
    ['代入', 'function f(deps: any) { deps = window; return deps.localStorage }'],
    ['import の名前', "import deps from './x'\nvoid deps"],
  ])('止まる：%s', (_n, code) => expect(depsProblems(code, 'x.ts').length).toBeGreaterThan(0))
  it('通る：関数の引数（createStash・createSession の形）', () => {
    expect(depsProblems('export function f(deps: { sessionStorage: Storage }) { return deps.sessionStorage }', 'x.ts')).toEqual([])
  })
})

describe('実物：本体の .ts・.vue の全部', () => {
  it('deps の欄を許すファイル（stash.ts・createCookShare.ts・session.ts）の deps は、関数の引数だけ', () => {
    for (const f of ['stash.ts', 'createCookShare.ts', 'session.ts']) {
      const src = readFileSync(`${__dirname}/${f}`, 'utf8')
      expect(src.length, `前提：${f} を読めた`).toBeGreaterThan(100)
      expect(depsProblems(src, f), f).toEqual([])
    }
  })
  const files = bodyFiles()
  const srcAbs = resolve(__dirname)
  const all = files.map((f) => ({ f, imps: importsOf(readFileSync(`${__dirname}/${f}`, 'utf8'), f) }))
  const targetFor = (f: string) => (spec: string) => targetOf(spec, resolve(srcAbs, f), srcAbs)
  it('ファイルを読めている（0 件で緑にしない）', () => expect(files.length).toBeGreaterThan(40))
  it('行き先を解決できている（対：stash.ts・stashOps.ts・context.ts を指す import を見つける）', () => {
    const targets = new Set(all.flatMap(({ f, imps }) => imps.map((m) => targetFor(f)(m.spec))))
    for (const t of ['stash.ts', 'stashOps.ts', 'context.ts', 'views/EditView.vue']) expect(targets.has(t), t).toBe(true)
  })
  it('本物の解決：綴りがちがっても、同じファイルを指す（拡張子つき・? つき・遠回りの相対）', () => {
    const from = resolve(srcAbs, 'views/X.vue')
    for (const s of ['../stash', '../stash.js', '../stash.ts', '../stash?raw', '../views/../stash'])
      expect(targetOf(s, from, srcAbs), s).toBe('stash.ts')
    expect(targetOf('../stashOps.js', from, srcAbs)).toBe('stashOps.ts')
    expect(targetOf('../context.js', from, srcAbs)).toBe('context.ts')
    expect(targetOf('vue', from, srcAbs), 'パッケージは src の外').toBeNull()
    // 大文字小文字のちがう綴りも、ディスクの上の本当の名前に直す（R1。Windows の解決は書いた綴りのまま返す）。
    // 大文字小文字を区別するディスク（CI の Linux）では、その綴りはどのファイルも指さない（null）。ビルドも通らず、下の import の検査が
    // 「行き先が見つからない」で止めるので、守りに穴はない（2026-12-02、PR #49 の CI で見つかった：前は Windows の動きだけを期待していた）
    const insensitive = existsSync(resolve(srcAbs, 'STASH.ts'))
    expect(targetOf('../Stash', from, srcAbs)).toBe(insensitive ? 'stash.ts' : null)
    expect(targetOf('../STASHOPS.ts', from, srcAbs)).toBe(insensitive ? 'stashOps.ts' : null)
    // どちらのディスクでも、その綴りは止まる
    const stop = (spec: string) => importProblems(importsOf(`import { op } from '${spec}'`, 'views/X.ts'), 'views/X.ts', (s) => targetOf(s, from, srcAbs))
    expect(stop('../StashOps'), '大文字小文字のちがう綴りは止まる').not.toEqual([])
    expect(stop('../stashOps'), '対：正しい綴りは止まらない').toEqual([])
  })
  // R3（2026-12-02、再レビュー 6 回目）：この見張りと lint が見るのは .ts・.vue だけ。src の中に、ほかの書き方のスクリプト（.tsx・.jsx・.mts・.cts・.js・.mjs・.cjs）を置かない
  it('src の中のスクリプトは .ts・.vue だけ（ほかの拡張子は見張りの外になる）', () => {
    const others: string[] = []
    const visit = (rel: string) => {
      for (const d of readdirSync(rel === '' ? __dirname : `${__dirname}/${rel}`, { withFileTypes: true })) {
        const p = rel === '' ? d.name : `${rel}/${d.name}`
        if (d.isDirectory()) visit(p)
        else if (/\.(tsx|jsx|mts|cts|js|mjs|cjs)$/.test(d.name)) others.push(p)
      }
    }
    visit('')
    expect(others).toEqual([])
  })
  it('import の綴り・受付と依頼書の import の決まりを破る所がない', () => {
    expect(all.flatMap(({ f, imps }) => importProblems(imps, f, targetFor(f)))).toEqual([])
  })
  // 2026-12-02、再レビュー 7 回目の小さい 5：中の受付（書き手）を受け取る口 onStash は、テストだけが渡す。本体で onStash の名前（字もふくむ）が
  // 出てよいのは、受け口を定義して呼ぶ createCookShare.ts だけ（main.ts も渡さない＝本番には書き手を受け取る所がない）
  it('onStash の名前が出るのは createCookShare.ts だけ（main.ts は渡さない）', () => {
    const where = new Set<string>()
    for (const f of files) {
      const src = readFileSync(`${__dirname}/${f}`, 'utf8')
      const sf = parse(f.endsWith('.vue') ? scriptOf(src, f) : src, f.endsWith('.vue') ? 'x.ts' : f)
      walk(sf, (n) => {
        if ((ts.isIdentifier(n) || ts.isStringLiteralLike(n)) && n.text === 'onStash') where.add(f)
      })
      if (f.endsWith('.vue') && /onStash/.test(src)) where.add(f)
    }
    expect([...where]).toEqual(['createCookShare.ts'])
    expect(files, '前提：main.ts を見ている').toContain('main.ts')
  })
  // 2026-12-02、再レビュー 8 回目の小さい 4：ログインの片づけの結果を受け取る口（受け取ると空に戻る）は、ログイン画面の後始末（afterLogin.ts）だけが呼ぶ。
  // ほかの画面が呼ぶと、ログイン画面に出るはずの「戻しませんでした」を横取りして、だれにも出さずに終わる
  it('takeLoginSettle の名前が出るのは、定義（context.ts）・作る所（createCookShare.ts）・受け取る所（afterLogin.ts）だけ', () => {
    const where = new Set<string>()
    for (const f of files) {
      const src = readFileSync(`${__dirname}/${f}`, 'utf8')
      const sf = parse(f.endsWith('.vue') ? scriptOf(src, f) : src, f.endsWith('.vue') ? 'x.ts' : f)
      walk(sf, (n) => {
        if ((ts.isIdentifier(n) || ts.isStringLiteralLike(n)) && n.text === 'takeLoginSettle') where.add(f)
      })
      // .vue のテンプレートの中も見る（字で）
      if (f.endsWith('.vue') && /takeLoginSettle/.test(src)) where.add(f)
    }
    expect([...where].sort()).toEqual(['afterLogin.ts', 'context.ts', 'createCookShare.ts'])
  })
})
