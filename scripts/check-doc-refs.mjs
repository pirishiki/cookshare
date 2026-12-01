// 「X.md の N 節「題」」の題が、参照先の **N 節の中** にあるかを確かめる（scripts/check-docs.sh の 8 が呼ぶ）。
// check-docs.sh の 5 は「題が文書のどこかにあるか」しか見ないので、節の番号の書きまちがい（3 節にある題を「5 節」と書く）を通していた。
// 見るのは、コードのコメントと文書の本文の両方。
// **見ない形**：ファイル名のない「N 節の「題」」・2 行にまたがる参照・題のかぎかっこがない「N 節」だけの参照（番号があることも確かめない）
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, basename } from 'node:path'
import { pathToFileURL } from 'node:url'

const NUM = '[0-9]+(?:\\.[0-9]+)*'
const BETWEEN = '\\s*(?:の表の?|にある|の)?\\s*' // 節と題の間の書き方
// ファイル名 → 節の番号 → 題の開きかっこ。「a.md の 3 節」「a.md（写真）の 3 節」「a.md §3」「[…](a.md#x) の 3 節」
const HEAD = new RegExp(`([A-Za-z0-9_./-]+\\.md)(?:#[^)\\s]*)?\\)?(?:（[^）]*）)?\\s*(?:の)?\\s*(?:§\\s*(${NUM})|(${NUM})\\s*節)${BETWEEN}(?=[「『])`, 'g')
// 同じ行で続く 2 つ目以降：「と 5 節「題」」（節が変わる）・「・「題」」（同じ節）。ファイルは直前のものを引き継ぐ
const NEXT = new RegExp(`^\\s*(?:と|・|、)\\s*(?:(?:§\\s*(${NUM})|(${NUM})\\s*節)${BETWEEN})?(?=[「『])`)
// ファイル名のない参照（「3 節の「題」」）も、ほかを指しているだけなので、題の本体に数えない
const POINTER = new RegExp(`${NUM}\\s*節${BETWEEN}(?:「[^」]+」|『[^』]+』)`, 'g')
// 強調とコードの記号は外す。「 」の中に引用するときは内側を『 』に書きかえるので、2 つは同じ字として比べる
const plain = (s) => s.replace(/[`*]/g, '').replaceAll('『', '「').replaceAll('』', '」')

/** from の位置の開きかっこに対応する閉じかっこまでを返す（入れ子を数える）。閉じていなければ null */
function quoted(text, from) {
  let depth = 0
  for (let i = from; i < text.length; i++) {
    if (text[i] === '「' || text[i] === '『') depth++
    else if (text[i] === '」' || text[i] === '』') {
      if (--depth === 0) return { title: text.slice(from + 1, i), end: i + 1 }
    }
  }
  return null
}

/** text（1 行）の中の参照を全部取り出す */
export function extractRefs(line) {
  const text = line.replace(/`|\*\*/g, '') // ファイル名がコードの記号・太字の中にあっても読む
  const refs = []
  for (const m of text.matchAll(HEAD)) {
    const file = m[1]
    let number = m[2] ?? m[3]
    let at = m.index + m[0].length
    for (;;) {
      const q = quoted(text, at)
      if (!q) {
        // 参照の形なのに、題のかぎかっこが閉じていない：黙って飛ばさず、通らない参照として返す（title: null）
        refs.push({ hit: text.slice(m.index), file, number, title: null })
        break
      }
      refs.push({ hit: text.slice(m.index, q.end), file, number, title: q.title })
      const next = NEXT.exec(text.slice(q.end))
      if (!next) break
      number = next[1] ?? next[2] ?? number
      at = q.end + next[0].length
    }
  }
  return refs
}

/** 見出し「## 3. 題」「### 5.1 題」の番号が number の節を返す（次の同じ深さか浅い見出しの手前まで。下の節もふくむ）。なければ null */
export function sectionOf(doc, number) {
  const lines = doc.split(/\r?\n/)
  let level = 0
  let out = null
  let inFence = false
  for (const line of lines) {
    if (line.startsWith('```')) inFence = !inFence
    const head = inFence ? null : /^(#{1,6})\s+(.*)$/.exec(line)
    if (head) {
      if (out && head[1].length <= level) break
      if (!out && new RegExp(`^${number.replace(/\./g, '\\.')}(?:\\.(?![0-9])|(?![0-9.]))`).test(head[2])) {
        level = head[1].length
        out = []
      }
    }
    if (out) out.push(line)
  }
  return out ? out.join('\n') : null
}

/** 題が「題の形」（見出し・太字の書き出し・表の行の頭）で書かれた行があるか */
function defines(text, title) {
  return text.split(/\r?\n/).some((line) => {
    const l = line.replace(/`/g, '').replaceAll('『', '「').replaceAll('』', '」')
    const t = plain(title)
    if (/^#{1,6}\s/.test(l)) return plain(l).includes(t)
    return l.includes(`**${t}`) || (l.startsWith('|') && plain(l).replace(/^\|\s*/, '').startsWith(t))
  })
}

/** text の中の参照のうち、通らないものを理由つきで返す。readDoc(ファイル名) は文書の中身か null */
export function findBadRefs(text, readDoc) {
  const bad = []
  for (const { hit, file, number, title } of extractRefs(text)) {
    if (title === null) {
      bad.push({ hit, why: '題のかぎかっこが閉じていないので、確かめられません（1 行で閉じる）' })
      continue
    }
    const doc = readDoc(file)
    if (doc === null) continue // ファイルがない参照は、ここでは見ない（リンクは check-docs.sh の 2）
    const section = sectionOf(doc, number)
    if (section === null) {
      bad.push({ hit, why: `${basename(file)} に ${number} 節がありません` })
      continue
    }
    // 題の形の行が文書にある題は、その行が指定の節にあることを求める（言葉がただの文として別の節に出るだけでは通さない）。
    // 題の形がどこにもない言葉は、節の中にあればよい。節の中の「ほかを指す参照」は、本体に数えない
    const found = defines(doc, title) ? defines(section, title) : plain(section.replace(POINTER, '')).includes(plain(title))
    if (!found) bad.push({ hit, why: `${basename(file)} の ${number} 節の中に、題「${title}」がありません` })
  }
  return bad
}

function walk(dir, keep, out = []) {
  if (!existsSync(dir)) return out
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', 'out', '.git'].includes(e.name)) continue
    const path = join(dir, e.name)
    if (e.isDirectory()) walk(path, keep, out)
    else if (keep(e.name)) out.push(path)
  }
  return out
}

function main() {
  const readDoc = (file) => {
    for (const cand of [join('docs', basename(file)), basename(file)]) if (existsSync(cand)) return readFileSync(cand, 'utf8')
    return null
  }
  const code = (name) => /\.(go|ts|vue|mjs|sh|tf)$/.test(name) && !name.startsWith('check-doc-refs')
  const files = [
    ...walk('backend', code), ...walk(join('frontend', 'src'), code), ...walk('e2e', code), ...walk('scripts', code),
    ...walk('infra', code), ...walk('deploy', code), ...walk('docs', (n) => n.endsWith('.md')), 'README.md', 'CLAUDE.md',
  ].filter((f) => existsSync(f))
  let count = 0
  let seen = 0
  for (const f of files) {
    readFileSync(f, 'utf8').split(/\r?\n/).forEach((line, i) => {
      seen += extractRefs(line).length
      for (const { hit, why } of findBadRefs(line, readDoc)) {
        console.log(`NG: ${f.replaceAll('\\', '/')}:${i + 1} 「${hit}」：${why}`)
        count++
      }
    })
  }
  // 読むファイルや書き方の読み取りが壊れて 1 件も見ていないのに、黙って通さない
  if (seen < 30) {
    console.log(`NG: 節の中の題の参照を ${seen} 件しか読めていません（読み取りが壊れているおそれ）`)
    count++
  }
  process.exit(count ? 1 : 0)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()
