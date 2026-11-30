// ユーザーが書いた複数行の文は、改行と長い字の折り返しをそろえる共通の部品（UserText）か、同じ class（user-text）の中で出す
// （決まりの本体は docs/checklist-before-writing.md の C7。2026-11-30、4-1 の C-F5：DiffView の新しい手順の文が UserText を通らず、
// 改行がつぶれた＝review-findings の「pre-wrap の漏れ」の 4 回目。文章を足すだけでなく、機械で止める）。
// .vue の <template> を testing/sourceAst.ts の templateInterps（Vue の公式の読み取り）で読み、次の {{ 式 }} が user-text の要素の中にないと止める：
//   1. 説明・作ってみたのメモ・コツやコメントや手順の本文：式の最後の名前が description・note・body（errors. などの「画面の文」は除く＝下の SCREEN_TEXT）
//   2. 手順：v-for で steps（とその added）を回した別名そのもの・別名の .text・.body
// 限界（見ない）：:class の式で付けた user-text・v-text・v-html・テンプレートの外（render 関数）・名前を変えた欄。見たら人が直す
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { templateInterps, type TemplateInterp } from './testing/sourceAst'

/** 画面の文（ユーザーが書いた文ではない）。式の頭がこの名前なら、最後の名前が description などでも見ない */
const SCREEN_TEXT = /^(errors|L|LIMITS|M|T)\./

function isUserMultiline(i: TemplateInterp): boolean {
  if (/(^|\.)(description|note|body)$/.test(i.expr) && !SCREEN_TEXT.test(i.expr)) return true
  for (const o of i.outer) {
    if (!o.vFor || !/(^|\.)steps(\.added)?$/.test(o.vFor.source)) continue
    const item = o.vFor.aliases[0]
    if (item && (i.expr === item || i.expr === `${item}.text` || i.expr === `${item}.body`)) return true
  }
  return false
}

export function userTextProblems(src: string, file: string): string[] {
  return templateInterps(src, file)
    .filter((i) => isUserMultiline(i) && !i.outer.some((o) => o.classes.includes('user-text')))
    .map((i) => `${file}:${i.line}：ユーザーが書いた文 {{ ${i.expr} }} を、UserText か class="user-text" の中で出していない（改行がつぶれる・長い字がはみ出す）`)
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
  ])('良い例：%s は止まらない', (_n, t) => {
    expect(userTextProblems(vue(t), 'x.vue')).toEqual([])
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
