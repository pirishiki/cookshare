// testing/sourceAst.ts（ソースを構文解析で読む共通の部品）が、悪い例で止まり、良い例を取りちがえないことの確かめ（チェックリスト共通 3）
import { describe, it, expect } from 'vitest'
import { callsOf, declaredNames, parse, scriptOf, valueUsesOf } from './sourceAst'

describe('sourceAst（構文解析で読む部品）', () => {
  it('scriptOf：.vue は <script> の中だけを残し、行の位置は変えない。.ts はそのまま', () => {
    const vue = ['<script setup lang="ts">', 'const a = 1', '</script>', '<template>', '  <p>{{ load() }}</p>', '</template>'].join('\n')
    expect(scriptOf(vue, 'X.vue').split('\n').map((l) => l.trim())).toEqual(['', 'const a = 1', '', '', '', ''])
    expect(scriptOf(vue, 'X.vue')).toHaveLength(vue.length) // 位置（字の数）は元のまま
    // 2026-11-28、再レビュー 4 回目の推奨 5：前は行ごとの字で <script> を探していて、次の形で黙って 0 件になった
    const forms = [
      '<script setup lang="ts">load()</script>', // 同じ行に閉じタグ
      '<script setup lang="ts" generic="T extends Record<string, any>">\nload()\n</script>', // 属性の中の >
      '  <script setup lang="ts">\n  load()\n  </script>', // 字下げ
      '<script lang="ts">\nexport default {}\n</script>\n<script setup lang="ts">\nload()\n</script>', // 2 つの script
    ]
    for (const f of forms) expect(callsOf(f, 'load', 'X.vue'), f).toHaveLength(1)
    expect(() => scriptOf('<SCRIPT>load()</SCRIPT>', 'X.vue'), '取り出せない形は止める（黙って 0 件にしない）').toThrow()
    expect(scriptOf('const b = 2', 'x.ts')).toBe('const b = 2')
    // テンプレートの中の load() は数えない（TypeScript ではない）
    expect(callsOf(vue, 'load', 'X.vue')).toEqual([])
  })
  it('parse：構文が壊れたソースは止まる（読めないまま緑にしない）', () => {
    expect(() => parse('const a = (')).toThrow('構文解析に失敗した')
    expect(() => parse('const a = 1')).not.toThrow()
  })
  it('declaredNames：どの深さの、どの種類の名前も拾う。型・引数は拾わない', () => {
    const src = [
      'import d, { a, b as c } from "x"',
      'import * as ns from "y"',
      'export { e as f }',
      'const { g, h: i, j: [k] } = o',
      'function fn(param: number) { const inner = 1 }',
      'class K { m() {} get gt() { return 1 } p = 1 }',
      'const obj = { q: 1, r() {}, s }',
      'obj.t = 1; u = 2; obj["v"] = 3',
      'type T = { w: string }',
      'interface I { x: number }',
    ].join('\n')
    const names = declaredNames(src).map((d) => `${d.kind}:${d.name}`)
    expect(names).toEqual(
      expect.arrayContaining(['import:d', 'import:a', 'import:c', 'import:ns', 'export:f', '変数:g', '変数:i', '変数:k', '関数:fn', '変数:inner', 'クラス:K', 'メソッド:m', 'メソッド:gt', 'プロパティ:p', 'プロパティ:q', 'メソッド:r', 'プロパティ:s', '代入:t', '代入:u', '代入:v']),
    )
    for (const n of ['param', 'w', 'x', 'T', 'I', 'b', 'e', 'h', 'j']) expect(names.some((x) => x.endsWith(`:${n}`)), n).toBe(false)
  })
  it('callsOf：name(…) だけを数え、obj.name(…)・文字・コメント・定義は数えない。引数は空白を詰めた元の字', () => {
    const src = ["function load(x?: number) {}", 'load()', 'load (1,\n  2)', 'obj.load()', "const s = 'load()'", '// load()', '/* load() */'].join('\n')
    expect(callsOf(src, 'load').map((c) => c.args)).toEqual([[], ['1', '2']])
  })
  it('valueUsesOf：呼ばずに使う所（渡す・入れる）だけ。呼び出し・定義・プロパティ名・キーは数えない', () => {
    const src = ['function load() {}', 'load()', 'watch(x, load)', 'const f = load', 'obj.load()', 'const o = { load: 1 }', "const s = 'load'"].join('\n')
    expect(valueUsesOf(src, 'load').map((u) => u.lineText)).toEqual(['watch(x, load)', 'const f = load'])
  })
})
