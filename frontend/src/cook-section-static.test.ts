// 作ってみた（3-1）の全マスの表（cooks-matrix.test.ts）が「製品にない道」で除いた組の、呼ぶ側の作りの確かめ（2026-11-28、再レビュー 1 回目の F6：
// 前は名前の近い別のテストを指していた）。主張はどれも components/CookSection.vue の書き方についてなので、ソースを読んで確かめる。
//   ① keepInput は 😅（result が fail）の成功のときだけ真になる：真を渡しうる settle は 'ok' の 1 か所だけで、ほかの settle は false を渡す
//   ② この画面が送っていれば、アプリ全体の送信中の旗も立っている：inFlight を入れる直前に setSending(…, true)、旗を下ろした直後に inFlight を空にする
// 部品は純粋な関数で、悪い例（わざと壊したソース）で止まることも確かめる
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { callsOf, valueUsesOf } from './testing/sourceAst'

const SRC = readFileSync(`${__dirname}/components/CookSection.vue`, 'utf8').replace(/\r\n/g, '\n')

/** ① の問題（空なら問題なし） */
export function keepInputProblems(src: string): string[] {
  const p: string[] = []
  const def = /const keepInput = ([^\n]+)/.exec(src)
  if (!def) return ['keepInput の定義がない']
  if (!/^result === 'fail' &&/.test(def[1])) p.push(`keepInput が result === 'fail' で始まらない：${def[1]}`)
  // 記録（cook）の settle は、2 つ目の引数が keepInput（真になりうる）か false。'ok' 以外で keepInput を渡していないか
  // 引数が 3 つ以上の settle（記録の settle。コツの settle は引数が 2 つなので数えない）。構文解析で読むので、行をまたぐ呼び出しも数える
  // （2026-11-28、再レビュー 2 回目の S2：前は 1 行の中だけを正規表現で読み、複数行に分けた settle を見ていなかった）
  const calls = settleCalls(src).filter((args) => args.length >= 3)
  const show = (args: string[]) => `settle(${args.join(', ')})`
  // settle を関数として渡すと（.then(settle) など）、引数を読めない呼び出しの道ができる（2026-11-28、再レビュー 3 回目）
  for (const u of valueUsesOf(src, 'settle', 'CookSection.vue')) p.push(`settle を関数として渡している（引数を確かめられない）：${u.lineText}`)
  const withKeep = calls.filter((a) => a[1] === 'keepInput')
  if (withKeep.length !== 1) p.push(`keepInput を渡す settle が ${withKeep.length} か所（1 か所のはず）`)
  for (const a of withKeep) if (a[0] !== "'ok'") p.push(`'ok' 以外の settle に keepInput を渡している：${show(a)}`)
  for (const a of calls) if (a[1] !== 'keepInput' && a[1] !== 'false') p.push(`settle の 2 つ目が keepInput でも false でもない：${show(a)}`)
  return p
}

/**
 * ソースの中の settle(…) の呼び出しを全部（定義の function settle は呼び出しではないので入らない）、引数（空白を詰めた元の字）の並びで返す。
 * .vue は <script> の中を、.ts はそのまま、TypeScript の構文解析で読む（testing/sourceAst.ts。2026-11-28、再レビュー 3 回目の小さい指摘：
 * 前はかっこを自分で数えていて、引数の間のコメントの ( や '・正規表現の字面の中の引用符で、引数の区切りを数えまちがえた）
 */
export function settleCalls(src: string, fileName = src.includes('<script') ? 'CookSection.vue' : 'x.ts'): string[][] {
  return callsOf(src, 'settle', fileName).map((c) => c.args)
}

/** ② の問題（空なら問題なし） */
export function sendingFlagProblems(src: string): string[] {
  const p: string[] = []
  const lines = src.split('\n').map((l) => l.trim())
  const sets = lines.flatMap((l, i) => (/^inFlight = \{/.test(l) ? [i] : []))
  if (sets.length === 0) p.push('inFlight を入れる所がない')
  for (const i of sets) if (!/^cs\.cooks\.setSending\(userId, rid, true\)$/.test(lines[i - 1] ?? '')) p.push(`inFlight を入れる直前（${i} 行目）に setSending(…, true) がない`)
  const offs = lines.flatMap((l, i) => (/^cs\.cooks\.setSending\(userId, rid, false\)$/.test(l) ? [i] : []))
  if (offs.length === 0) p.push('setSending(…, false) がない')
  for (const i of offs) if (!/inFlight = null/.test(lines[i + 1] ?? '')) p.push(`旗を下ろした直後（${i} 行目）に inFlight を空にしていない`)
  return p
}

describe('作ってみたの呼ぶ側の作り（cooks-matrix の「製品にない道」の確かめ）', () => {
  it('keepInput は 😅 の成功のときだけ真になる（ほかの返事の settle には false を渡す）', () => {
    expect(keepInputProblems(SRC)).toEqual([])
  })
  it('この画面が送っていれば、アプリ全体の送信中の旗（isSending）も立っている（送る所が両方を立て、両方を下ろす）', () => {
    expect(sendingFlagProblems(SRC)).toEqual([])
  })
  it('悪い例：keepInput を 😋 でも真にする・ほかの返事に keepInput を渡す・旗を立てずに inFlight を入れる・旗を下ろしても inFlight を残す、を止める', () => {
    // 悪い例も構文解析できるソースで書く（読めないソースは止まる。2026-11-28、再レビュー 3 回目に構文解析にした）
    expect(keepInputProblems(SRC.replace("const keepInput = result === 'fail' &&", 'const keepInput = true ||')).join('／')).toContain("result === 'fail'")
    expect(keepInputProblems(SRC.replace("'certain', false, 'now')", "'certain', keepInput, 'now')")).join('／')).toContain('か所')
    // 2026-11-28 の S2：行をまたいで書いた settle も数える
    expect(keepInputProblems(SRC.replace("'certain', false, 'now')", "'certain',\n      keepInput,\n      'now',\n    )")).join('／')).toContain('か所')
    expect(settleCalls("settle(\n  'ok',\n  keepInput,\n  f(a, b),\n)\nfunction settle(x) {}")).toEqual([["'ok'", 'keepInput', 'f(a, b)']])
    // 2026-11-28、再レビュー 3 回目：引数の間のコメント・正規表現の字面の中の引用符で、引数の区切りを数えまちがえない。文字の中の settle(…) は数えない
    expect(settleCalls("settle('certain', // (see keepInput, 'now')\n  keepInput, 'now')")).toEqual([["'certain'", 'keepInput', "'now'"]])
    expect(settleCalls("settle(/'/.test(x) ? 'a' : 'b', keepInput, 'now')")).toEqual([["/'/.test(x) ? 'a' : 'b'", 'keepInput', "'now'"]])
    expect(settleCalls("const s = \"settle('ok', keepInput, 'now')\"")).toEqual([])
    expect(keepInputProblems(SRC.replace("'certain', false, 'now')", "'certain', // (see\n      keepInput, 'now')")).join('／')).toContain('か所')
    expect(keepInputProblems(SRC.replace('async function retry', 'void Promise.resolve().then(settle)\nasync function retry')).join('／') + keepInputProblems(SRC.replace(/\nfunction /, '\nvoid [1].map(settle)\nfunction ')).join('／')).toContain('関数として渡して')
    expect(sendingFlagProblems(SRC.replace('cs.cooks.setSending(userId, rid, true)\n', '\n')).join('／')).toContain('直前')
    expect(sendingFlagProblems(SRC.replace(/(cs\.cooks\.setSending\(userId, rid, false\)\n\s*)if \(inFlight\?\.key === key\) inFlight = null/, '$1void 0')).join('／')).toContain('直後')
  })
})
