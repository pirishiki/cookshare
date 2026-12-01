// 読んでいる間に押せなくする（aria-disabled）ボタンは、同じ条件で文言も「読み込んでいます…」などに変える（4-1 の画面の小さい C-F7。2026-12-02）。
// 送るボタンの「送っています…」と同じ考え：押しても何も起きない間、見た目が薄くなるだけでは、なぜ押せないのか分からない。
// 前は「先頭から読み直す」4 か所・「もっと見る」4 か所・コメントの「もう一度読む」・アレンジの「元のレシピを読み直す」が変わらなかった
// （一覧の「もう一度読み込む」「さらに読み込む」だけが変わっていた）。
// 見るのは、読む系の旗（名前に loading・Loading・reloading・busy・Busy をふくむ）で aria-disabled を付けるボタンだけ。
// 決まりの本体は docs/screen-design.md の 2.2 節（2 回押しを防ぐ）
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { templateText } from './testing/sourceAst'

const READ_FLAG = /loading|Loading|reloading|busy|Busy/

/** テンプレートの字から、読む系の旗で押せなくするのに文言を同じ条件で変えないボタン（純粋な関数） */
export function labelProblems(tpl: string, file: string): string[] {
  const out: string[] = []
  const re = /<button\b([^>]*?):aria-disabled="([^"]*)"([^>]*)>([\s\S]*?)<\/button>/g
  for (const m of tpl.matchAll(re)) {
    const expr = m[2]
    const cond = expr.replace(/\s*\?\s*'true'\s*:\s*undefined\s*$/, '').trim()
    if (!READ_FLAG.test(cond)) continue
    const inner = m[4]
    if (!inner.replace(/\s+/g, ' ').includes(`${cond} ?`)) out.push(`${file}：aria-disabled="${expr}" のボタンの文言が、同じ条件（${cond} ?）で変わらない`)
  }
  return out
}

function vueFiles(): string[] {
  const out: string[] = []
  const visit = (rel: string) => {
    for (const d of readdirSync(rel === '' ? __dirname : `${__dirname}/${rel}`, { withFileTypes: true })) {
      const p = rel === '' ? d.name : `${rel}/${d.name}`
      if (d.isDirectory()) {
        if (p !== 'testing') visit(p)
      } else if (p.endsWith('.vue')) out.push(p)
    }
  }
  visit('')
  return out
}

describe('読んでいる間に押せなくするボタンは、文言も変える（C-F7）', () => {
  it.each([
    ['文言が変わらない', `<button :aria-disabled="headLoading ? 'true' : undefined" @click="r">{{ MINE_RELOAD }}</button>`, 1],
    ['別の条件で変える', `<button :aria-disabled="moreLoading || headLoading ? 'true' : undefined">{{ moreLoading ? A : B }}</button>`, 1],
    ['同じ条件で変える', `<button :aria-disabled="moreLoading || headLoading ? 'true' : undefined">\n  {{ moreLoading || headLoading ? A : B }}\n</button>`, 0],
    ['送る系の旗は見ない（別の決まり）', `<button :aria-disabled="sending ? 'true' : undefined">{{ X }}</button>`, 0],
  ] as const)('%s', (_n, tpl, want) => {
    expect(labelProblems(tpl, 'x.vue')).toHaveLength(want)
  })
  it('実物：src の全部の .vue（対：読む系のボタンを見つけている）', () => {
    const files = vueFiles()
    expect(files.length, '前提：.vue を読めた').toBeGreaterThan(20)
    let seen = 0
    const problems: string[] = []
    for (const f of files) {
      const tpl = templateText(readFileSync(`${__dirname}/${f}`, 'utf8'), f)
      seen += [...tpl.matchAll(/:aria-disabled="[^"]*(loading|Loading|busy|Busy)[^"]*"/g)].length
      problems.push(...labelProblems(tpl, f))
    }
    expect(problems).toEqual([])
    expect(seen, '前提：読む系の旗のボタンを見つけている').toBeGreaterThanOrEqual(10)
  })
})
