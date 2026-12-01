// 設計書（docs/screen-design-stage3.md の 2.2 節）の表・文を読む純粋な関数（3-3 ②-1 の画面のテストが使う）。
// 純粋な関数に取り出す理由（docs/checklist-before-writing.md の共通の手順 3）：実物の設計書にだけ当てると、部品が壊れても緑になる。
// 悪い例の表で「止まる」ことは src/mineText.test.ts が確かめる。節の切り出し（sectionOf）・「軸 | 値」の表（matrixAxesAfter）は tipsDoc.ts と同じものを使う。

/** `### 見出し` の行から、次の `###` か `##` の手前まで。見つからなければ例外（空文字で黙って通さない）。見出しが 2 回あっても例外 */
export function subsectionOf(md: string, headingStart: string): string {
  const lines = md.split(/\r?\n/)
  const at = lines.flatMap((l, i) => (l.startsWith(headingStart) ? [i] : []))
  if (at.length === 0) throw new Error(`見出し「${headingStart}」が設計書にない`)
  if (at.length > 1) throw new Error(`見出し「${headingStart}」が 2 回ある`)
  let to = lines.length
  for (let i = at[0] + 1; i < lines.length; i++) {
    if (/^#{2,3} /.test(lines[i])) {
      to = i
      break
    }
  }
  return lines.slice(at[0], to).join('\n')
}

/**
 * 設計書の表（doc）と、画面の文言（expected）を 1 文字ずつ突き合わせる。ちがいの一覧を返す（空なら全部同じ）。
 * 設計書にあって画面にない行・画面にあって設計書にない行・1 文字でもちがう行を、全部出す
 */
export function diffPhrases(doc: ReadonlyMap<string, string>, expected: ReadonlyMap<string, string>): string[] {
  const out: string[] = []
  for (const [k, v] of doc) {
    if (!expected.has(k)) out.push(`設計書にあって画面にない：${k}`)
    else if (expected.get(k) !== v) out.push(`文がちがう：${k}（設計書「${v}」・画面「${expected.get(k)}」）`)
  }
  for (const k of expected.keys()) if (!doc.has(k)) out.push(`画面にあって設計書にない：${k}`)
  return out
}

/**
 * 「| 出来事 | 一言 |」の表を読む：出来事 → 一言（バッククォートは取る）。
 * 表の見出し行がない・2 つある・同じ出来事が 2 回ある・空の欄がある・表が 0 行なら例外（黙って空にしない）。表は見出し行から、表でない行の手前まで
 */
export function phraseTable(md: string): Map<string, string> {
  const lines = md.split(/\r?\n/)
  const heads = lines.flatMap((l, i) => (/^\| 出来事 \| 一言 \|$/.test(l) ? [i] : []))
  if (heads.length === 0) throw new Error('「| 出来事 | 一言 |」の表が設計書にない')
  if (heads.length > 1) throw new Error('「| 出来事 | 一言 |」の表が 2 つある')
  const out = new Map<string, string>()
  for (let i = heads[0] + 1; i < lines.length && lines[i].startsWith('|'); i++) {
    const m = /^\| (.+?) \| (.+) \|$/.exec(lines[i])
    if (!m) throw new Error(`表の行の形がおかしい：${lines[i]}`)
    if (/^-+$/.test(m[1])) continue // 区切りの行
    const [event, text] = [m[1].trim(), m[2].replace(/`/g, '').trim()]
    if (event === '' || text === '') throw new Error(`空の欄がある：${lines[i]}`)
    if (out.has(event)) throw new Error(`出来事「${event}」が表に 2 回ある`)
    out.set(event, text)
  }
  if (out.size === 0) throw new Error('「| 出来事 | 一言 |」の表に行がない')
  return out
}

/**
 * 設計書の小節の「…」の文（tokens）が、画面の文言（exact：設計書の文字 → 画面の文）と、理由つきの「文言ではないもの」（notMessage：文 → 理由）の
 * どちらかに、ちょうど 1 つずつ入っているかを調べる。ちがいの一覧を返す（空なら全部合っている。mineText-revenge.test.ts の expectTokensAccounted が使う）。
 * 実数（total）でも縛る：設計書の「…」の数・「画面の文 + 文言ではないもの」の数のどちらも total と同じでなければ出る。悪い例の表で「止まる」ことは mine-doc.test.ts が確かめる
 */
export function tokenAccountingProblems(tokens: readonly string[], exact: readonly (readonly [string, string])[], notMessage: Readonly<Record<string, string>>, total: number): string[] {
  const out: string[] = []
  const exactKeys = new Set(exact.map(([d]) => d))
  for (const t of tokens) if (!exactKeys.has(t) && !(t in notMessage)) out.push(`対応のない文（mineText に足すか、NOT_A_MESSAGE に理由つきで書く）：${t}`)
  for (const t of tokens) if (exactKeys.has(t) && t in notMessage) out.push(`画面の文と文言ではないものの両方に入っている：${t}`)
  if (tokens.length !== total) out.push(`設計書の「…」の文の数：${tokens.length}（ちょうど ${total} のはず）`)
  if (exact.length + Object.keys(notMessage).length !== total) out.push(`画面の文 + 文言ではないもの：${exact.length + Object.keys(notMessage).length}（ちょうど ${total} のはず）`)
  for (const [d, shown] of exact) {
    if (!tokens.includes(d)) out.push(`設計書に「${d}」がない`)
    if (shown !== d) out.push(`画面の文言が設計書とちがう：${d}（画面「${shown}」）`)
  }
  for (const [k, why] of Object.entries(notMessage)) {
    if (!tokens.includes(k)) out.push(`設計書に「${k}」がない（文言ではないもの）`)
    if (why.length <= 8) out.push(`理由が短すぎる（9 字以上）：${k}`)
  }
  return out
}
