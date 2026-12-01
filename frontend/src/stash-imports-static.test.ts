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
  return rel.startsWith('..') ? null : rel
}

/** stash.ts から値で import してよい名前（ファイル → 名前）。型だけの import はどこでもよい */
const ALLOWED_FROM_STASH: Record<string, string[]> = {
  'context.ts': ['useScreenStash'],
  'createCookShare.ts': ['createStash', 'frontOf'],
  'afterLogin.ts': ['outsideScreen'],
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
    './Child.vue': 'views/Child.vue',
  }
  const run = (code: string, file = 'views/X.vue') => {
    const src = file.endsWith('.vue') ? `<script setup lang="ts">\n${code}\n</script>\n<template><p /></template>\n` : code
    return importProblems(importsOf(src, file), file, (s) => T[s] ?? null)
  }
  it.each([
    ['拡張子つきの .js（stashInternals）', "import { stashInternals } from '../stash.js'", 'views/X.vue'],
    ['拡張子つきの .ts', "import { stashInternals } from './stash.ts'", 'x.ts'],
    ['? つき', "import s from './stash?raw'", 'x.ts'],
    ['拡張子つきの context（見張りの名前の比べを抜ける）', "import { useStash } from '../context.js'", 'views/X.vue'],
    ['拡張子つきの stashOps', "import { op } from '../stashOps.js'", 'views/X.vue'],
    ['stashInternals（綴りは正しい）', "import { stashInternals } from '../stash'", 'views/X.vue'],
    ['createStash を部品から', "import { createStash } from '../stash'", 'views/X.vue'],
    ['useScreenStash を部品から（離れる印を自分で付けない）', "import { useScreenStash } from '../stash'", 'views/X.vue'],
    ['outsideScreen を部品から（離れる印がない）', "import { outsideScreen } from '../stash'", 'views/X.vue'],
    ['applyOp', "import { applyOp } from '../stashOps'", 'views/X.vue'],
    ['名前空間', "import * as s from './stash'", 'x.ts'],
    ['依頼書の名前空間', "import * as o from './stashOps'", 'x.ts'],
    ['書き出しの中継', "export { op } from './stashOps'", 'x.ts'],
    ['まとめて書き出す', "export * from './stash'", 'x.ts'],
    ['動的な import', "void import('./stash')", 'x.ts'],
    ['動的な import（式）', 'void import(p)', 'x.ts'],
  ])('止まる：%s', (_n, code, file) => {
    expect(run(code, file).length).toBeGreaterThan(0)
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
  it('通る：決めたファイルの決めた名前（組み立て・useStash を作る所・ログイン後の片づけ）', () => {
    expect(run("import { createStash, frontOf } from './stash'", 'createCookShare.ts')).toEqual([])
    expect(run("import { useScreenStash } from './stash'", 'context.ts')).toEqual([])
    expect(run("import { outsideScreen } from './stash'", 'afterLogin.ts')).toEqual([])
  })
})

/** src の下の本体の .ts・.vue を全部（テスト・testing/・型の宣言を除く） */
function bodyFiles(): string[] {
  const out: string[] = []
  const visit = (rel: string) => {
    for (const d of readdirSync(rel === '' ? __dirname : `${__dirname}/${rel}`, { withFileTypes: true })) {
      const p = rel === '' ? d.name : `${rel}/${d.name}`
      if (d.isDirectory()) {
        if (d.name !== 'testing') visit(p)
      } else if (/\.(ts|vue)$/.test(d.name) && !/\.test\.ts$/.test(d.name) && !/\.d\.ts$/.test(d.name)) out.push(p)
    }
  }
  visit('')
  return out.sort()
}

describe('実物：本体の .ts・.vue の全部', () => {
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
  })
  it('import の綴り・受付と依頼書の import の決まりを破る所がない', () => {
    expect(all.flatMap(({ f, imps }) => importProblems(imps, f, targetFor(f)))).toEqual([])
  })
})
