// check-ci-fonts.mjs の部品を、わざと壊した例で確かめる（実物にだけ当てると、部品が壊れても通るため）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { judgeFonts, familiesOf } from './check-ci-fonts.mjs'

// fontconfig の出力の形（1 行に 1 つのフォント。名前はカンマ区切りで、別の言語の名前が並ぶことがある）
const JA = 'Noto Sans CJK JP,Noto Sans CJK JP Regular\nNoto Serif CJK JP\n'
const EMOJI = 'Noto Color Emoji\n'
const ok = { ja: { status: 0, out: JA }, emoji: { status: 0, out: EMOJI }, sansJa: { status: 0, out: 'Noto Sans CJK JP' } }
const but = (over) => ({ ...ok, ...over })

// [名前, 入力, 問題の件数]
const CASES = [
  ['全部そろっている', ok, 0],
  ['選ばれるフォントの名前が、カンマ区切りの 2 つ目と合う', but({ sansJa: { status: 0, out: 'ノト,Noto Sans CJK JP Regular' } }), 0],
  ['行末が CRLF でも読む', but({ ja: { status: 0, out: 'Noto Sans CJK JP\r\n' } }), 0],
  ['日本語の字を持つフォントが 0 件（入れていない機械）', but({ ja: { status: 0, out: '' } }), 2], // 0 件＋選ばれるフォントも一覧にない
  ['日本語の字を持つフォントが空白の行だけ', but({ ja: { status: 0, out: ' \n\n' } }), 2],
  ['絵文字のフォントが 0 件', but({ emoji: { status: 0, out: '' } }), 1],
  ['日本語のフォントはあるが、sans-serif で選ばれるのは別のフォント（□ になる）', but({ sansJa: { status: 0, out: 'DejaVu Sans' } }), 1],
  ['選ばれるフォントの名前が空', but({ sansJa: { status: 0, out: '' } }), 1],
  ['名前の一部が同じだけでは合わない（Noto Sans は Noto Sans CJK JP ではない）', but({ sansJa: { status: 0, out: 'Noto Sans' } }), 1],
  ['fc-list が失敗した（終了コードが 0 でない）', but({ ja: { status: 1, out: JA } }), 1],
  ['fc-list が見つからない（status が null）', but({ ja: { status: null, out: '' }, emoji: { status: null, out: '' }, sansJa: { status: null, out: '' } }), 3],
  ['fc-match が失敗した', but({ sansJa: { status: 2, out: 'Noto Sans CJK JP' } }), 1],
  ['何も渡されない（呼びまちがい）', {}, 3],
  ['絵文字の命令が失敗した（出力はあっても合格にしない）', but({ emoji: { status: 1, out: EMOJI } }), 1, /絵文字.*動きません/],
  // 😋 の字を持っていても、絵文字用でないフォント（白黒の記号として持つだけ）しかないなら、絵文字のフォントは入っていない
  ['😋 を持つのが、絵文字用でないフォントだけ', but({ emoji: { status: 0, out: 'DejaVu Sans\nSymbola\n' } }), 1, /絵文字用のフォント/],
  ['絵文字用のフォントの名前は、大文字小文字を区別しない', but({ emoji: { status: 0, out: 'DejaVu Sans\nnoto color EMOJI\n' } }), 0],
  ['選ばれるフォントの名前が 2 つあり、どちらも一覧にない', but({ sansJa: { status: 0, out: 'DejaVu Sans,Liberation Sans' } }), 1, /DejaVu Sans,Liberation Sans/],
  ['出力がない（out が undefined）のに終了コードは 0', but({ ja: { status: 0 } }), 2, /1 つもありません/],
  ['fc-list が失敗した：言うのは「動きませんでした」（「一覧にない」とは言わない）', but({ ja: { status: 1, out: JA } }), 1, /fc-list.*動きません/],
]

for (const [name, input, want, mustSay] of CASES) {
  test(name, () => {
    const got = judgeFonts(input)
    assert.equal(got.length, want, got.join('\n'))
    // 件数だけでは、別の問題と取りちがえても通る。言っている中身も見る
    if (mustSay) assert.match(got.join('\n'), mustSay)
  })
}

// 入口（命令として呼ばれたとき）が、本当に確かめて終了コードを返すか。
// 入口の条件（import.meta.url と argv の比べ）が偽になると、何も確かめずに終了コード 0 で終わる（偽の合格）。
// fontconfig のない状態（PATH を空にする）で呼び、「NG を出して終了コード 1」を見る。Windows でも Linux でも同じ結果になる
test('入口：fc-list・fc-match が見つからない機械では、NG を 3 つ出して終了コード 1', () => {
  const script = fileURLToPath(new URL('./check-ci-fonts.mjs', import.meta.url))
  const r = spawnSync(process.execPath, [script], { encoding: 'utf8', env: { PATH: '', Path: '' } })
  assert.equal(r.status, 1, `stdout=${r.stdout}\nstderr=${r.stderr}`)
  assert.equal((r.stderr.match(/^NG: /gm) ?? []).length, 3, r.stderr)
  assert.doesNotMatch(r.stdout, /OK:/)
})

test('名前の取り出し：カンマで分け、前後の空白を取り、空を捨て、重なりを 1 つにする', () => {
  assert.deepEqual(familiesOf(' A , B\nB\n\n,C,\r\n'), ['A', 'B', 'C'])
})

test('問題の文は、何が足りないかを言う（直す人が読める）', () => {
  const got = judgeFonts(but({ ja: { status: 0, out: '' }, sansJa: { status: 0, out: 'DejaVu Sans' } }))
  assert.match(got.join('\n'), /日本語/)
  assert.match(got.join('\n'), /DejaVu Sans/)
})
