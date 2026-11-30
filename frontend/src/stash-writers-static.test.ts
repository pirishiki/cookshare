// 預かりの置き場に書く・外す呼び出しは、受付（stash.ts）の中だけ（決まりの本体は docs/screen-design.md の 2.4 節「預かりの受付（離れた画面の後始末）」と、
// docs/checklist-before-writing.md の C5「預かりを書く所は 1 か所にまとめる」）。
// 2026-12-01、4-1 の C-F6 の再レビュー 1 回目：前は画面の中の書く呼び出しを関数ごとに数えていたが、別名・引数・分割代入・置き場を直接作る形で
// すり抜けた（推奨 R4・再レビュー 1 回目の推奨 1）。ユーザー決定 A で、置き場を CookShare の型から外し、画面には受付の書き手だけを渡した
// （置き場に触る書き方は、型の検査 vue-tsc が止める）。この見張りは、その残りを testing/sourceAst.ts の構文解析で見る：
//  1. 置き場を作る関数（createDraftStore・createPendingPostStore・createPendingEditStore・createCookStore）の名前が出てよいのは、
//     stash.ts と、置き場を定義するファイル（draft.ts・cookStore.ts）だけ（import・別名・呼び出しのどれも。名前が出たら止める）
//  2. stash.ts の中の、置き場（rawDraft・pendingPost・pendingEdit・cooks）に書く呼び出しは、囲む関数ごとの件数が下の一覧とちょうど同じ
//     （増えても減っても落ちる。足すときは、その関数が書き手の守り〔may〕を通るかを見て、一覧と理由を直す）
//  3. stash.ts の中で、置き場そのもの・書く名前を、呼ばずに値として使わない（返す・別名・引数＝守りを通らずに書ける道を外へ出さない）
// sessionStorage・localStorage を本体から直接読む書き方は lint（frontend/eslint.config.js の storageRules）が止める（main.ts だけが、置き場に渡す Storage を選ぶ）。
// 限界（見ない）：Reflect.get・キーを変数で作る形・eval（故意の回避。test-quality-lint.md の「故意の回避は止めない」と同じ考え）。
// 作ってみたの送信中の旗・札・記録が確かになった番号（setSending・setTipSending・keyFor・adoptKey・dropKey・noteMade）は
// sessionStorage でなくメモリの印なので、書く名前に数えない（離れた画面でも必ず戻すので、守りの外。stash.ts の冒頭）
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { parse, templateText, walk } from './testing/sourceAst'

/** stash.ts の中の置き場の変数 → 書く・外す名前（読むだけの名前＝get・peek・find・newestFor・takeBroken・persisted などは見ない） */
const WRITERS: Record<string, readonly string[]> = {
  rawDraft: ['save', 'clear', 'discardIfOtherUser'],
  pendingPost: ['upsert', 'remove', 'discardIfOtherUser'],
  pendingEdit: ['save', 'remove', 'discardIfOtherUser'],
  cooks: ['put', 'dropPendingCook', 'markPendingSent', 'dropPendingTip', 'discardIfOtherUser'],
}
const STORES = Object.keys(WRITERS)
/** 置き場を作る関数の名前 */
const CREATORS = ['createDraftStore', 'createPendingPostStore', 'createPendingEditStore', 'createCookStore']
/** 置き場を作る関数の名前が出てよいファイル（作る所と、定義する所） */
const CREATOR_FILES = ['stash.ts', 'draft.ts', 'cookStore.ts']

/** 囲む関数の名前（関数の宣言・変数に入れた関数・メソッド・オブジェクトの欄の関数。どれでもなければ「（上の段）」） */
function enclosingName(n: ts.Node): string {
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
    if (ts.isFunctionDeclaration(p) && p.name) return p.name.text
    if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && ts.isVariableDeclaration(p.parent) && ts.isIdentifier(p.parent.name)) return p.parent.name.text
    if (ts.isMethodDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text
    // put: (…) => cookWrite(…, () => cooks.put(…)) のような、オブジェクトの欄の関数：欄の名前で数える（内側の矢印は飛ばして外の欄まで上がる）
    if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && ts.isPropertyAssignment(p.parent) && ts.isIdentifier(p.parent.name)) return p.parent.name.text
  }
  return '（上の段）'
}
/** かっこ・型の断言・非 null をはずす */
function bare(e: ts.Expression): ts.Expression {
  let x = e
  while (ts.isParenthesizedExpression(x) || ts.isAsExpression(x) || ts.isNonNullExpression(x) || ts.isSatisfiesExpression(x) || ts.isTypeAssertionExpression(x)) x = x.expression
  return x
}
/** 外側のかっこ・型の断言・非 null を上へたどった先 */
function upward(n: ts.Node): ts.Node {
  let p = n
  while (p.parent && (ts.isParenthesizedExpression(p.parent) || ts.isAsExpression(p.parent) || ts.isNonNullExpression(p.parent) || ts.isSatisfiesExpression(p.parent))) p = p.parent
  return p
}

/** 1 つのファイルの、置き場を作る関数の名前（どの形でも）。stash.ts・draft.ts・cookStore.ts 以外で出たら止める。純粋な関数（下の悪い例で確かめる） */
export function creatorProblems(src: string, file: string): string[] {
  if (CREATOR_FILES.includes(file)) return []
  const sf = parse(src, file)
  const out: string[] = []
  walk(sf, (n) => {
    if (ts.isIdentifier(n) && CREATORS.includes(n.text)) out.push(`${file}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}：置き場を作る ${n.text} は受付（stash.ts）の中だけ`)
  })
  // <template> の中（イベントの式）
  const tpl = templateText(src, file)
  for (const c of CREATORS) if (new RegExp(`\\b${c}\\b`).test(tpl)) out.push(`${file}：<template> の中に ${c}`)
  return out
}

/** stash.ts の、置き場に書く呼び出しを囲む関数ごとに数え、値として外へ出す書き方を problems に集める。純粋な関数（下の悪い例で確かめる） */
export function stashScan(src: string, file: string): { counts: Record<string, number>; problems: string[] } {
  const counts: Record<string, number> = {}
  const problems: string[] = []
  const sf = parse(src, file)
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
  walk(sf, (n) => {
    if (!ts.isIdentifier(n) || !STORES.includes(n.text)) return
    const parent0 = n.parent
    // 名前の側（x.cooks の cooks）・宣言の名前（const cooks = …）・オブジェクトの欄の名前（{ cooks: … }）・分割代入の欄の名前は、置き場の式ではない
    if (ts.isPropertyAccessExpression(parent0) && parent0.name === n) return
    if ((ts.isVariableDeclaration(parent0) || ts.isParameter(parent0) || ts.isBindingElement(parent0)) && parent0.name === n) {
      // ただし、置き場の変数を分割代入で取り出す（const { put } = cooks）のは、呼ばずに取り出すのと同じ
      return
    }
    if ((ts.isPropertyAssignment(parent0) || ts.isPropertySignature(parent0)) && parent0.name === n) return
    if (ts.isShorthandPropertyAssignment(parent0)) {
      problems.push(`${file}:${lineOf(n)}：置き場 ${n.text} をオブジェクトに入れて外へ出している`)
      return
    }
    const top = upward(n)
    const parent = top.parent
    // 置き場の式は、すぐ後ろに .名前 が続く形だけ（値として使う＝別名・引数・return・分割代入の元は止める）
    if (!parent || !ts.isPropertyAccessExpression(parent) || bare(parent.expression) !== n) {
      if (parent && ts.isElementAccessExpression(parent)) problems.push(`${file}:${lineOf(n)}：置き場 ${n.text} を添え字で読んでいる`)
      else problems.push(`${file}:${lineOf(n)}：置き場 ${n.text} を値として使っている（別名・引数・return・分割代入の元）`)
      return
    }
    const method = parent.name.text
    if (!WRITERS[n.text].includes(method)) return
    const call = upward(parent).parent
    if (!call || !ts.isCallExpression(call) || bare(call.expression) !== parent) {
      problems.push(`${file}:${lineOf(n)}：書く名前 ${n.text}.${method} を呼ばずに取り出している（.call・.bind・別名・欄に入れて外へ出す）`)
      return
    }
    const k = `${enclosingName(call)}：${n.text}.${method}`
    counts[k] = (counts[k] ?? 0) + 1
  })
  return { counts, problems }
}

describe('creatorProblems（置き場を作る関数の名前）', () => {
  it.each([
    ['import', "import { createDraftStore } from './draft'"],
    ['別名の import', "import { createCookStore as make } from './cookStore'\nmake(s, r)"],
    ['呼び出し', 'const d = createPendingPostStore(s)'],
    ['値として渡す', 'run(createPendingEditStore)'],
  ])('「%s」は止まる', (_n, code) => {
    expect(creatorProblems(code, 'views/X.vue.ts').length, code).toBeGreaterThan(0)
  })
  it('<template> の中も止まる', () => {
    expect(creatorProblems('<template><p :x="createDraftStore" /></template>\n<script setup lang="ts">\nconst a = 1\n</script>\n', 'x.vue').join('／')).toContain('<template>')
  })
  it('作る所・定義する所は止めない／ほかの名前は止めない', () => {
    expect(creatorProblems("import { createDraftStore } from './draft'", 'stash.ts')).toEqual([])
    expect(creatorProblems('export function createDraftStore() {}', 'draft.ts')).toEqual([])
    expect(creatorProblems("import { createCommentStore } from './commentStore'\ncreateCommentStore(s)", 'createCookShare.ts')).toEqual([])
  })
})

describe('stashScan（stash.ts の書く呼び出し）', () => {
  it('書く名前を、囲む関数ごとに数える', () => {
    const src = [
      'function keepDisplaced() { pendingPost.upsert(x); pendingEdit.save(y) }',
      'const draft = { save(d) { rawDraft.save(d) }, clear() { rawDraft.clear() } }',
      'const cook = { put: (u, r) => cookWrite(u, r, true, () => cooks.put(u, r)) }',
    ].join('\n')
    expect(stashScan(src, 'stash.ts').counts).toEqual({
      'keepDisplaced：pendingPost.upsert': 1,
      'keepDisplaced：pendingEdit.save': 1,
      'save：rawDraft.save': 1,
      'clear：rawDraft.clear': 1,
      'put：cooks.put': 1,
    })
  })
  it('読むだけの名前・メモリの印は数えない', () => {
    expect(stashScan('pendingPost.find(k); rawDraft.peek(); cooks.setSending(1, 2, true); const c = { isSending: cooks.isSending }', 'stash.ts')).toEqual({ counts: {}, problems: [] })
  })
  it.each([
    ['置き場を返す', 'function f() { return pendingPost }'],
    ['置き場の別名', 'const p = pendingEdit\np.save(x)'],
    ['置き場を引数で渡す', 'helper(cooks)'],
    ['置き場を欄に入れる', 'const o = { pendingPost }'],
    ['置き場の分割代入の元', 'const { put } = cooks'],
    ['添え字', "cooks['put'](1, 2)"],
    ['書く名前を欄に入れて外へ出す', 'const o = { put: cooks.put }'],
    ['.call', 'rawDraft.clear.call(null)'],
    ['.bind', 'const f = pendingEdit.remove.bind(pendingEdit)'],
  ])('すり抜ける形「%s」は止まる', (_n, code) => {
    expect(stashScan(code, 'stash.ts').problems.length, code).toBeGreaterThan(0)
  })
  it('型の断言つきでも、呼んでいれば数える（止めずに数える＝見えない所を作らない）', () => {
    expect(stashScan('function f() { (pendingPost as any).remove(k) }', 'stash.ts').counts).toEqual({ 'f：pendingPost.remove': 1 })
  })
})

/** src の下の本体の .ts・.vue（テスト・テストの部品を除く） */
function sourceFiles(): string[] {
  const out: string[] = []
  const visit = (rel: string) => {
    for (const d of readdirSync(rel === '' ? __dirname : `${__dirname}/${rel}`, { withFileTypes: true })) {
      const p = rel === '' ? d.name : `${rel}/${d.name}`
      if (d.isDirectory()) {
        if (d.name !== 'testing') visit(p)
      } else if (/\.(ts|vue)$/.test(d.name) && !/\.(test|spec)\.ts$/.test(d.name) && !d.name.endsWith('.d.ts')) out.push(p)
    }
  }
  visit('')
  return out.sort()
}

/**
 * stash.ts の、囲む関数：置き場.名前 → 件数（ちょうど）。
 * keepDisplaced：ログイン画面へ移るときの預かりの上書きで、前の預かりを一覧の預かりへ移す（draft.save の中から、守りを通ったあとにだけ呼ぶ）。
 * save・clear・upsert・remove・put など：書き手の守り（may）を通ってから書く（作ってみたは cookWrite の中で守りを通る）。
 * discardIfOtherUser：ログインしたとき・投稿画面を開いたときに、別の人の預かりを捨てる（画面にいる間だけ呼ばれる。別の人の枠なので守りの比べはしない）
 */
const EXPECTED: Record<string, number> = {
  'keepDisplaced：pendingPost.upsert': 1,
  'keepDisplaced：pendingEdit.save': 1,
  'save：rawDraft.save': 1,
  'clear：rawDraft.clear': 1,
  'discardIfOtherUser：rawDraft.discardIfOtherUser': 1,
  'upsert：pendingPost.upsert': 1,
  'remove：pendingPost.remove': 1,
  'discardIfOtherUser：pendingPost.discardIfOtherUser': 1,
  'save：pendingEdit.save': 1,
  'remove：pendingEdit.remove': 1,
  'discardIfOtherUser：pendingEdit.discardIfOtherUser': 1,
  'put：cooks.put': 1,
  'dropPendingCook：cooks.dropPendingCook': 1,
  'markPendingSent：cooks.markPendingSent': 1,
  'dropPendingTip：cooks.dropPendingTip': 1,
  'discardIfOtherUser：cooks.discardIfOtherUser': 1,
}

describe('実物：置き場を作る・書くのは、受付の中だけ', () => {
  const STASH = readFileSync(`${__dirname}/stash.ts`, 'utf8')
  it('置き場を作る関数の名前が、受付と定義の外のどこにもない', () => {
    expect(sourceFiles().flatMap((f) => creatorProblems(readFileSync(`${__dirname}/${f}`, 'utf8'), f))).toEqual([])
  })
  it('stash.ts の書く呼び出しは、囲む関数ごとの件数が一覧とちょうど同じ', () => {
    expect(stashScan(STASH, 'stash.ts').counts).toEqual(EXPECTED)
  })
  it('stash.ts で、置き場・書く名前を値として外へ出していない', () => {
    expect(stashScan(STASH, 'stash.ts').problems).toEqual([])
  })
  it('書き手の守り：守りの付いた書く名前は、どれも may を呼んでから書く（keepDisplaced・discardIfOtherUser を除く）', () => {
    // 書く名前を囲む関数（keepDisplaced・discardIfOtherUser 以外）の本文に may( があるか。作ってみたは cookWrite の中の may を通る
    const sf = parse(STASH, 'stash.ts')
    const missing: string[] = []
    walk(sf, (n) => {
      if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression) || !ts.isIdentifier(n.expression.expression)) return
      const store = n.expression.expression.text
      if (!STORES.includes(store) || !WRITERS[store].includes(n.expression.name.text)) return
      const name = enclosingName(n)
      if (name === 'keepDisplaced' || name === 'discardIfOtherUser') return
      // 囲む関数のうち、いちばん外の欄・メソッドの本文
      let p: ts.Node = n
      while (p.parent && !(ts.isMethodDeclaration(p) || (ts.isPropertyAssignment(p.parent) && (ts.isArrowFunction(p) || ts.isFunctionExpression(p))))) p = p.parent
      const text = p.getText(sf)
      if (!/\bmay\(/.test(text) && !/\bcookWrite\(/.test(text)) missing.push(`${name}：${store}.${n.expression.name.text}`)
    })
    expect(missing).toEqual([])
  })
})
