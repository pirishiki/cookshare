// 「おすすめで決めた分」（Claude が選び、PR のときにユーザーが A/B で確認する箇条）の範囲が古くないかを確かめる。
// 2026-11-28（3-4 の画面の最初のレビュー M4）：screen-design-social.md の冒頭が「S1〜S28」のままで、箇条は（当時）S34 まであった（いまの範囲は設計書の冒頭。この検査が箇条の最大と突き合わせる）。
// 範囲が古いと、足した分（当時は S29〜S34）が PR の確認から漏れる。check-docs.sh の 6 は表の行（「| SC1 |」）しか見ないので、箇条の形は見ていなかった。
//
// 決まり：
//   - 箇条は、その設計書の中の「- **S12**」「- **P11（題）**」の形の行。番号は 1 から抜けなく並ぶ（抜けがあれば NG）。
//   - 範囲「S1〜Sn」は、n が箇条の最大と同じ（その設計書の中と、その設計書の名前を書いた README・docs の行）。
//   - 1 から始まらない範囲（「S11〜S28」）は、終わりが最大を超えなければよい（一部を指す書き方はわざと使う）。
import { readFileSync, readdirSync } from 'node:fs'
import { join, basename } from 'node:path'
import { pathToFileURL } from 'node:url'

// 見る設計書と、その箇条の頭の字。足すときはここに足す
export const TARGETS = [
  { doc: 'docs/screen-design-social.md', pfx: 'S' },
  { doc: 'docs/photo-design.md', pfx: 'P' },
  { doc: 'docs/screen-design-stage3.md', pfx: 'G' }, // 3-3 ②-2 のおすすめで決めた分（いまは範囲の書き方がない。足したときに止める）
  { doc: 'docs/change-ledger.md', pfx: 'LG' }, // 4-1 の C-F3・F4 の変わったものの台帳（2026-11-30、再レビュー 1 回目の M3：README の範囲が古いまま漏れた）
]

// コードの枠（```）の中は例なので読まない
function prose(text) {
  let skip = false
  return text
    .replace(/\r/g, '')
    .split('\n')
    .filter((l) => {
      if (l.startsWith('```')) {
        skip = !skip
        return false
      }
      return !skip
    })
}

// 箇条の番号を集め、最大と抜けを返す
export function itemsOf(text, pfx) {
  const nums = new Set()
  const re = new RegExp(`^- \\*\\*${pfx}([0-9]+)(?![0-9])`)
  for (const l of prose(text)) {
    const m = re.exec(l)
    if (m) nums.add(Number(m[1]))
  }
  const max = nums.size ? Math.max(...nums) : 0
  const missing = []
  for (let i = 1; i <= max; i++) if (!nums.has(i)) missing.push(i)
  return { max, missing }
}

// 1 行の中の範囲を、古い・表にない番号を指すものについて問題として返す
export function rangeProblems(line, pfx, max) {
  const out = []
  // 前が英字のもの（「SC1〜SC9」の SC など）は別の頭なので見ない
  const re = new RegExp(`(?<![A-Za-z])${pfx}([0-9]+)〜${pfx}([0-9]+)`, 'g')
  for (const m of line.matchAll(re)) {
    const from = Number(m[1])
    const to = Number(m[2])
    if (from === 1 && to !== max) out.push(`範囲「${m[0]}」が、箇条の最大（${pfx}${max}）と食いちがいます`)
    else if (to > max) out.push(`範囲「${m[0]}」の終わりが、箇条の最大（${pfx}${max}）より大きい（ない箇条を指しています）`)
  }
  return out
}

// 1 つの設計書について、設計書そのものとほかの文書（その設計書の名前を書いた行）を調べる
// others は [{ name, text }]
export function findStaleRanges(docName, docText, pfx, others) {
  const problems = []
  const { max, missing } = itemsOf(docText, pfx)
  if (max === 0) return [`${docName}: 「- **${pfx}1**」の形の箇条が 1 つもありません（書き方が変わったなら、この検査も直す）`]
  if (missing.length) problems.push(`${docName}: 箇条の番号が抜けています（${missing.map((n) => pfx + n).join('・')}）`)
  for (const l of prose(docText)) for (const p of rangeProblems(l, pfx, max)) problems.push(`${docName}: ${p}`)
  const base = basename(docName)
  for (const o of others) {
    if (o.name === docName) continue
    for (const l of prose(o.text)) {
      if (!l.includes(base)) continue
      for (const p of rangeProblems(l, pfx, max)) problems.push(`${o.name}: ${p}`)
    }
  }
  return problems
}

function main() {
  const files = ['README.md', ...readdirSync('docs').filter((f) => f.endsWith('.md')).map((f) => join('docs', f).replaceAll('\\', '/'))]
  const others = files.map((name) => ({ name, text: readFileSync(name, 'utf8') }))
  let bad = 0
  for (const t of TARGETS) {
    const text = readFileSync(t.doc, 'utf8')
    for (const p of findStaleRanges(t.doc, text, t.pfx, others)) {
      console.log(`NG: ${p}`)
      bad++
    }
  }
  if (bad) process.exit(1)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()
