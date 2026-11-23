// 設計書（docs/screen-design-stage3.md）の表・文を読む純粋な関数（3-2 の画面のテストが使う）。
// 純粋な関数に取り出す理由（docs/checklist-before-writing.md の共通の手順 3）：実物の設計書にだけ当てると、部品が壊れても緑になる。
// 悪い例の表で「止まる」ことは src/tips-doc.test.ts が確かめる。

/** 見出しの行（`## 2.1 …`）から、次の同じ階層の見出しの手前までの文。見つからなければ例外（空文字で黙って通さない） */
export function sectionOf(md: string, headingStart: string): string {
  const lines = md.split(/\r?\n/) // Windows の改行（CRLF）でも読める
  const from = lines.findIndex((l) => l.startsWith(headingStart))
  if (from < 0) throw new Error(`見出し「${headingStart}」が設計書にない`)
  let to = lines.length
  for (let i = from + 1; i < lines.length; i++) {
    if (/^## /.test(lines[i])) {
      to = i
      break
    }
  }
  return lines.slice(from, to).join('\n')
}

/** 「…」で囲まれた文を全部取り出す（入れ子の「」は、いちばん内側だけ）。重複は 1 つにまとめる */
export function quotedTokens(text: string): string[] {
  const out = new Set<string>()
  for (const m of text.matchAll(/「([^「」\n]+)」/g)) out.add(m[1])
  return [...out]
}

/** 表の行 `| SC82 | 場面 | 期待 |` を、番号 → { scene, expect } にする。番号の重複・形のおかしい行は例外 */
export function scRows(md: string): Map<string, { scene: string; expect: string }> {
  const out = new Map<string, { scene: string; expect: string }>()
  for (const line of md.split(/\r?\n/)) {
    const m = /^\| (SC\d+) \| (.*) \| (.*) \|$/.exec(line)
    if (!m) continue
    if (out.has(m[1])) throw new Error(`${m[1]} が表に 2 回ある`)
    out.set(m[1], { scene: m[2], expect: m[3] })
  }
  return out
}

/** 「・」で分ける。ただし（）の中の「・」では分けない */
export function splitTopLevel(s: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of s) {
    if (ch === '（' || ch === '(') depth++
    if (ch === '）' || ch === ')') depth--
    if (ch === '・' && depth === 0) {
      out.push(cur)
      cur = ''
    } else cur += ch
  }
  out.push(cur)
  return out.map((x) => x.trim()).filter((x) => x !== '')
}

/**
 * 題（`**「なるほど」の全マスの表**` のような太字の行）のすぐあとの「軸 | 値」の表だけを読む：軸の名前 → 値の並び。
 * 1 つの節に表が複数あるとき（なるほど・消す・読み進め。2026-11-23）に、どの表かを題で選ぶ。
 * 題がない・題が 2 回ある・題のあとに表がない・軸の名前が重複したら例外（空の結果で黙って通さない）。表は、題のあとの最初の「| 軸 | 値 |」から、表でない行の手前まで
 */
export function matrixAxesAfter(md: string, title: string): Record<string, string[]> {
  const lines = md.split(/\r?\n/)
  const at = lines.flatMap((l, i) => (l.startsWith(`**${title}**`) ? [i] : []))
  if (at.length === 0) throw new Error(`表の題「${title}」が設計書にない`)
  if (at.length > 1) throw new Error(`表の題「${title}」が 2 回ある`)
  let i = at[0] + 1
  while (i < lines.length && !lines[i].startsWith('|')) {
    if (lines[i].startsWith('**')) throw new Error(`表の題「${title}」のあとに表がない（次の題が先に来た）`)
    i++
  }
  if (i >= lines.length || !/^\| 軸 \| 値 \|$/.test(lines[i])) throw new Error(`表の題「${title}」のあとに「| 軸 | 値 |」の表がない`)
  const out: Record<string, string[]> = {}
  for (i += 1; i < lines.length && lines[i].startsWith('|'); i++) {
    const m = /^\| ([^|]+?) \| (.*) \|$/.exec(lines[i])
    if (!m || /^-+$/.test(m[1])) continue // 区切りの行
    if (out[m[1]]) throw new Error(`軸「${m[1]}」が 2 回ある`)
    out[m[1]] = splitTopLevel(m[2].replace(/`/g, ''))
  }
  return out
}

/** 全マスの表の「軸 | 値」の小さい表を読む：軸の名前 → 値の並び。軸の名前が重複したら例外 */
export function matrixAxes(md: string): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const line of md.split(/\r?\n/)) {
    const m = /^\| (出来事|結果|状況|対象) \| (.*) \|$/.exec(line)
    if (!m) continue
    if (out[m[1]]) throw new Error(`軸「${m[1]}」が 2 回ある`)
    out[m[1]] = splitTopLevel(m[2].replace(/`/g, ''))
  }
  return out
}
