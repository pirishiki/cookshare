// ユーザーが書いた複数行の文は、改行と長い字の折り返しをそろえる共通の部品（UserText）か、同じ class（user-text）の中で出す
// （決まりの本体は docs/checklist-before-writing.md の C7。2026-11-30、4-1 の C-F5：DiffView の新しい手順の文が UserText を通らず、
// 改行がつぶれた＝review-findings の「pre-wrap の漏れ」の 4 回目。文章を足すだけでなく、機械で止める）。
// .vue の <template> を testing/sourceAst.ts の templateInterps（Vue の公式の読み取り）で読み、次の {{ 式 }} が user-text の要素の中にないと止める：
//   1. 説明・作ってみたのメモ・コツやコメントや手順の本文：式の中のどこかに .description・.note・.body・.memo がある
//      （式の途中＝shorten(x.description)・x.body.trim()・x.note || '…' も。2026-12-01、C-F6 のレビューの推奨 R5：前は式の最後の名前だけを見ていた）。
//      ただし、字の数を数える・比べるだけ（count(…)・over(…)・.length）と、画面の文（errors. などで始まる＝下の SCREEN_ROOTS）は除く
//   2. 手順：v-for で手順（元の式の最後の名前が step・steps・…Steps・added）を回した別名（分割代入の名前もふくむ）と、その .text・.body
// 式は TypeScript の構文解析で読む（testing/sourceAst.ts の parse）。
// v-text・v-html は、使うこと自体を止める（中身を {{ }} の網で見られないため。2026-12-01）。
// 限界（見ない）：:class の式で付けた user-text（止まる側に倒れる）・テンプレートの外（render 関数）・上の名前でない欄・
// computed や関数で別の名前に移した文（const d = computed(() => recipe.description) のあとの {{ d }}。名前の網では、移した先の名前が何の文かを見分けられない。
// 2026-12-01、C-F6 の再レビュー 1 回目の推奨 1。おすすめで決めた分：限界に書いて人が見る）。見たら人が直す
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { parse, templateDirectives, templateInterps, walk, type TemplateInterp } from './testing/sourceAst'

/** 画面の文（ユーザーが書いた文ではない）の頭の名前 */
const SCREEN_ROOTS = new Set(['errors', 'L', 'LIMITS', 'M', 'T'])
/** ユーザーが書いた複数行の文の欄の名前 */
const USER_FIELDS = new Set(['description', 'note', 'body', 'memo'])
/** 字の数を数える・比べるだけの関数（中の文は画面に出ない） */
const COUNTERS = new Set(['count', 'over'])

/** 式の一番左の名前（a.b.c なら a） */
function rootName(e: ts.Expression): string | null {
  let x: ts.Expression = e
  while (ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x) || ts.isCallExpression(x) || ts.isNonNullExpression(x)) x = x.expression
  return ts.isIdentifier(x) ? x.text : null
}
/** 字の数を数えるだけの所の中か（count(…)・over(…) の引数・.length の手前） */
function onlyCounted(n: ts.Node): boolean {
  for (let p: ts.Node = n; p.parent; p = p.parent) {
    const q = p.parent
    if (ts.isPropertyAccessExpression(q) && q.expression === p && q.name.text === 'length') return true
    if (ts.isCallExpression(q) && q.arguments.includes(p as ts.Expression) && ts.isIdentifier(q.expression) && COUNTERS.has(q.expression.text)) return true
  }
  return false
}
/** v-for の別名の字（「s」「{ text }」「{ body: b }」）から、ローカルの名前を全部取り出す */
function aliasNames(alias: string): string[] {
  const t = alias.trim()
  if (!t.startsWith('{')) return [t]
  return t
    .replace(/[{}]/g, '')
    .split(',')
    .map((part) => (part.includes(':') ? part.split(':')[1] : part).trim())
    .filter(Boolean)
}

function isUserMultiline(i: TemplateInterp): boolean {
  const stepAliases = new Set<string>()
  for (const o of i.outer) {
    if (!o.vFor || !o.vFor.aliases[0]) continue
    const last = o.vFor.source.split('.').pop() ?? ''
    if (/^(steps?|added)$/.test(last) || /Steps?$/.test(last)) for (const a of aliasNames(o.vFor.aliases[0])) stepAliases.add(a)
  }
  let found = false
  walk(parse(`void (${i.expr})`, 'expr.ts'), (n) => {
    if (found) return
    if (ts.isPropertyAccessExpression(n) && USER_FIELDS.has(n.name.text)) {
      const root = rootName(n)
      if (root !== null && SCREEN_ROOTS.has(root)) return
      if (!onlyCounted(n)) found = true
      return
    }
    // 手順の別名そのもの（a.b の b の側の名前は除く）と、その .text・.body
    if (ts.isIdentifier(n) && stepAliases.has(n.text) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) {
      const p = n.parent
      const usedAs = ts.isPropertyAccessExpression(p) && p.expression === n ? p.name.text : null
      if ((usedAs === null || usedAs === 'text' || usedAs === 'body') && !onlyCounted(n)) found = true
    }
  })
  return found
}

export function userTextProblems(src: string, file: string): string[] {
  const interp = templateInterps(src, file)
    .filter((i) => isUserMultiline(i) && !i.outer.some((o) => o.classes.includes('user-text')))
    .map((i) => `${file}:${i.line}：ユーザーが書いた文 {{ ${i.expr} }} を、UserText か class="user-text" の中で出していない（改行がつぶれる・長い字がはみ出す）`)
  // v-text・v-html は、何を出しているかを {{ }} の網で見られないので、使うこと自体を止める（2026-12-01、C-F6 の再レビュー 1 回目の推奨 1。
  // いまは本体のどこにも使っていない。v-html は、ユーザーの文を HTML として読むと危ないので、どのみち使わない）
  const directives = templateDirectives(src, file)
    .filter((d) => d.name === 'text' || d.name === 'html')
    .map((d) => `${file}:${d.line}：v-${d.name} は使わない（ユーザーの文は {{ }} か UserText で出す。見張りが中身を見られない）`)
  return [...interp, ...directives]
}

describe('userTextProblems（悪い例で止まる・良い例は通る）', () => {
  const vue = (t: string) => `<template>${t}</template>\n<script setup lang="ts">\nconst x = 1\n</script>\n`
  it.each([
    ['説明をそのまま', '<p>{{ recipe.description }}</p>'],
    ['メモ', '<p>{{ c.note }}</p>'],
    ['本文', '<li>{{ tip.body }}</li>'],
    ['文の途中の本文（DiffView の形）', '<ul><li v-for="(s, i) in diff.steps.added" :key="i">{{ s.number }} 番「{{ s.body }}」</li></ul>'],
    ['手順の別名そのもの', '<ol><li v-for="(s, j) in p.steps" :key="j">{{ s }}</li></ol>'],
    ['手順の別名の text', '<ol><li v-for="row in f.steps" :key="row.key">{{ row.text }}</li></ol>'],
    ['ほかの class だけ', '<p class="arrange-prev">{{ p.description }}</p>'],
    // 2026-12-01、C-F6 のレビューの推奨 R5：前は式の最後の名前だけを見ていて、次がすり抜けた
    ['関数に通す', '<p>{{ shorten(recipe.description) }}</p>'],
    ['なければ別の字', "<p>{{ recipe.description || '（なし）' }}</p>"],
    ['途中で整える', '<p>{{ c.body.trim() }}</p>'],
    ['memo の欄', '<p>{{ r.memo }}</p>'],
    ['v-for の分割代入', '<ol><li v-for="{ text } in f.steps" :key="text">{{ text }}</li></ol>'],
    ['v-for の分割代入で名前を変える', '<ol><li v-for="{ body: b } in diff.steps.added" :key="b">{{ b }}</li></ol>'],
    ['手順の計算結果の名前', '<ol><li v-for="s in shownSteps" :key="s">{{ s }}</li></ol>'],
  ])('%s', (_n, t) => {
    expect(userTextProblems(vue(t), 'x.vue').join('／')).toContain('UserText か class="user-text"')
  })
  it.each([
    ['user-text の中', '<div class="user-text"><p>{{ p.description }}</p></div>'],
    ['ほかの class とならべた user-text', '<li class="a user-text b">{{ tip.body }}</li>'],
    ['UserText の部品で出す', '<UserText :text="recipe.description" />'],
    ['入力の誤りの文（画面の文）', '<p>{{ errors.description }}</p>'],
    ['数えた字の数', '<p>{{ count(f.description) }} / {{ L.description }}</p>'],
    ['手順の番号', '<ol><li v-for="(s, i) in diff.steps.added" :key="i" class="user-text">{{ s.number }}</li></ol>'],
    ['steps でない v-for の別名', '<li v-for="r in p.ingredients" :key="r.name">{{ r }}</li>'],
    ['字の数だけ（.length）', '<p>{{ f.description.length }} 字</p>'],
    ['手順の数だけ', '<ol><li v-for="s in p.steps" :key="s">{{ s.length }}</li></ol>'],
    ['画面の文の頭（M.）', '<p>{{ M.body }}</p>'],
  ])('良い例：%s は止まらない', (_n, t) => {
    expect(userTextProblems(vue(t), 'x.vue')).toEqual([])
  })
  it.each([
    ['v-text', '<p v-text="recipe.description" />'],
    ['v-html', '<div v-html="tip.body" />'],
    ['深い所の v-text', '<section><ul><li v-for="s in p.steps" :key="s"><span v-text="s" /></li></ul></section>'],
    ['user-text の中でも v-text', '<p class="user-text" v-text="recipe.description" />'],
  ])('%s は止まる', (_n, t) => {
    expect(userTextProblems(vue(t), 'x.vue').join('／')).toContain('は使わない')
  })
  it('良い例：ほかの指令（v-if・v-for・v-model）は止めない', () => {
    expect(userTextProblems(vue('<input v-model="f.title" /><p v-if="ok">a</p><li v-for="x in xs" :key="x">b</li>'), 'x.vue')).toEqual([])
  })
  it('悪い例の対：読み取りが 0 件で緑にならない（{{ }} を数える）', () => {
    expect(templateInterps(vue('<p>{{ a }}</p><p>{{ b.c }}</p>'), 'x.vue').map((i) => i.expr)).toEqual(['a', 'b.c'])
  })
})

/** src の下の .vue を全部（テストの部品の testing/ を除く） */
function vueFiles(): string[] {
  const out: string[] = []
  const visit = (rel: string) => {
    for (const d of readdirSync(rel === '' ? __dirname : `${__dirname}/${rel}`, { withFileTypes: true })) {
      const p = rel === '' ? d.name : `${rel}/${d.name}`
      if (d.isDirectory()) {
        if (d.name !== 'testing') visit(p)
      } else if (d.name.endsWith('.vue')) out.push(p)
    }
  }
  visit('')
  return out.sort()
}

describe('実物：本体の .vue の全部', () => {
  const files = vueFiles()
  it('.vue を読めている（0 件で緑にしない）', () => expect(files.length).toBeGreaterThan(20))
  it.each(files)('%s', (f) => {
    expect(userTextProblems(readFileSync(`${__dirname}/${f}`, 'utf8'), f)).toEqual([])
  })
})
