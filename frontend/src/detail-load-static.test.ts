// 作りたい・定番の全マスの表（mine-toggle-matrix.test.ts）が「製品にない道」で除いた「同じ画面のまま詳細を読み直す道」の確かめ
// （2026-11-28、再レビュー 1 回目の F6：前は「削除の合図で読み直す」テストだけを指し、「それだけ」を確かめていなかった）。
// 主張：DetailView の load() を呼ぶのは ①レシピの番号が変わった（別の画面になる＝離れた）②「もう一度読み込む」（読み込みの失敗の画面にだけ出る＝部品がない）
// ③このレシピの削除の合図（「見つかりませんでした」になる）の 3 か所だけ。部品は純粋な関数で、悪い例でも止まる
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { callsOf, valueUsesOf } from './testing/sourceAst'

const SRC = readFileSync(`${__dirname}/views/DetailView.vue`, 'utf8').replace(/\r\n/g, '\n')

export function detailLoadProblems(src: string): string[] {
  const p: string[] = []
  // <script> の中を TypeScript の構文解析で読む（testing/sourceAst.ts。2026-11-28、再レビュー 3 回目の小さい指摘：前は行の字で読んでいて、
  // load (…) の空白・引数つきの load(x) を呼び出しに数えなかった）。コメント・文字の中の load は数えない
  const calls = callsOf(src, 'load', 'DetailView.vue').map((c) => ({ l: c.lineText, args: c.args }))
  const want = [/^void load\(\)$/, /^await load\(\)$/, /^if \(fresh\.some\(\(id\) => String\(id\) === idParam\.value\)\) void load\(\)$/]
  if (calls.length !== want.length) p.push(`load() を呼ぶ所が ${calls.length} か所（3 か所のはず：${calls.map((c) => c.l).join(' ／ ')}）`)
  for (const c of calls) if (c.args.length > 0) p.push(`load に引数を渡している（決まった呼び出しは引数なし）：${c.l}`)
  // load を関数として渡す（watch(x, load)・onX(load) など）と、上の「load() の呼び出し」に数えずに読み直す道ができる（2026-11-28、再レビュー 2 回目の S1）
  for (const u of valueUsesOf(src, 'load', 'DetailView.vue')) p.push(`load を関数として渡している（呼び出しに数えない読み直しの道）：${u.lineText}`)
  for (const w of want) if (!calls.some((c) => w.test(c.l))) p.push(`決まった呼び出し ${w} がない`)
  // ② の「もう一度読み込む」は、読み込みの失敗の画面（phase === 'error'）の中にだけある
  const retryBtn = src.indexOf('@click="retry"')
  const errBox = src.lastIndexOf(`v-else-if="phase === 'error'"`, retryBtn)
  if (retryBtn < 0 || errBox < 0 || src.slice(errBox, retryBtn).includes('</div>')) p.push('「もう一度読み込む」が、読み込みの失敗の画面の中にない')
  return p
}

describe('詳細を同じ画面のまま読み直すのは、決まった 3 か所だけ（mine-toggle-matrix の「製品にない道」の確かめ）', () => {
  it('詳細を同じ画面のまま読み直すのは、番号が変わった・失敗の画面の「もう一度読み込む」・削除の合図だけ', () => {
    expect(detailLoadProblems(SRC)).toEqual([])
  })
  it('悪い例：load() を呼ぶ所を足す・「もう一度読み込む」を失敗の画面の外に出す、を止める', () => {
    expect(detailLoadProblems(SRC.replace('async function retry() {', 'function extra() {\n  void load()\n}\nasync function retry() {')).join('／')).toContain('か所')
    expect(detailLoadProblems(SRC.replace(`v-else-if="phase === 'error'"`, `v-else-if="phase === 'other'"`)).join('／')).toContain('失敗の画面')
    // 2026-11-28 の S1：呼び出しの形でなく、関数として渡す道
    expect(detailLoadProblems(SRC.replace('async function retry() {', 'watch(idParam, load)\nasync function retry() {')).join('／')).toContain('関数として渡して')
    expect(detailLoadProblems(SRC.replace('async function retry() {', 'onMounted(() => setTimeout(load, 0))\nasync function retry() {')).join('／')).toContain('関数として渡して')
    // 2026-11-28、再レビュー 3 回目：空白を入れた呼び出し・引数つきの呼び出しも数える。コメント・文字の中の load() は数えない
    expect(detailLoadProblems(SRC.replace('async function retry() {', 'function extra() {\n  void load ()\n}\nasync function retry() {')).join('／')).toContain('か所')
    expect(detailLoadProblems(SRC.replace('async function retry() {', 'function extra() {\n  void load(1)\n}\nasync function retry() {')).join('／')).toContain('引数')
    expect(detailLoadProblems(SRC.replace('async function retry() {', "// void load()\nconst s = 'load()'\nasync function retry() {"))).toEqual([])
  })
})
