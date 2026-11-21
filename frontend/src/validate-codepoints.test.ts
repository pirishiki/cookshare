// 画面（validate.ts）とサーバー（backend/validate.go）の判定を、全コードポイントで突き合わせるテスト（画面側）。
// 決まりの本体は docs/scenarios-validate-codepoints.md。Go 側は backend/validate_codepoints_test.go。
//
// 仕組み：backend/testdata/validate_codepoints.txt が「正解表」。Go の本物の関数を全コードポイントに流した結果が、
// 規則ごとの範囲の一覧で書いてある。ここでは、画面の本物の関数を同じ入力で全コードポイントに流し、正解表と一致するかを確かめる。
// Node（ブラウザ）の Unicode の版が上がって結果が変わると、ここが落ちる。
// 規則の名前・入力は Go 側（codepointRules）と同じにする（片方だけ足すと、行の数が合わず落ちる）。
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { checkDisplayName, checkEmail, checkPassword, checkUsername, cleanText, hasBadText, MSG, trimEdges } from './validate'

const GOLDEN = `${__dirname}/../../backend/testdata/validate_codepoints.txt`
const MAX_CP = 0x10ffff

// コードポイント 1 つの文字列。対でないサロゲート（U+D800〜U+DFFF）は、1 つの UTF-16 の単位そのもの
const cpString = (cp: number) => (cp >= 0xd800 && cp <= 0xdfff ? String.fromCharCode(cp) : String.fromCodePoint(cp))
const isSurrogateCP = (cp: number) => cp >= 0xd800 && cp <= 0xdfff

// 規則の一覧（Go の codepointRules と、名前・順番・入力を同じにする）
const rules: Array<{ name: string; fn: (cp: number) => boolean }> = [
  { name: 'trimEdge', fn: (cp) => trimEdges(cpString(cp)) === '' },
  { name: 'emptyText', fn: (cp) => cleanText(cpString(cp)) === '' },
  { name: 'badText', fn: (cp) => hasBadText(cpString(cp)) },
  { name: 'emailBadMiddle', fn: (cp) => checkEmail('a' + cpString(cp) + 'b@c.de').error !== undefined },
  { name: 'emailBadEdge', fn: (cp) => checkEmail(cpString(cp) + 'a@b.cd').error !== undefined },
  { name: 'emailBadDomain', fn: (cp) => checkEmail('a@b' + cpString(cp) + 'c.de').error !== undefined },
  { name: 'emailBadTail', fn: (cp) => checkEmail('a@b.cd' + cpString(cp)).error !== undefined },
  { name: 'displayBadMiddle', fn: (cp) => checkDisplayName('a' + cpString(cp) + 'b').error === MSG.forbidden },
  { name: 'displayEmptyAlone', fn: (cp) => checkDisplayName(cpString(cp)).error === MSG.displayNameEmpty },
  { name: 'usernameOK', fn: (cp) => checkUsername('ab' + cpString(cp)) === undefined },
  // 対でないサロゲートは、画面とサーバーで別の文言（Go 側のコメントのとおり）なので比べない（常に false）
  { name: 'passwordKind', fn: (cp) => !isSurrogateCP(cp) && checkPassword(cpString(cp) + 'xxxxxxx') === MSG.passwordKind },
]

// 壊れやすい並び（Go の codepointSequences と同じ。順番も同じ）
const sequences: number[][] = [
  [0x1f3f4, 0xe0067, 0xe0062, 0xe0065, 0xe006e, 0xe0067, 0xe007f],
  [0x1f1ef, 0x1f1f5],
  [0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467],
  [0x2764, 0xfe0f],
  [0x3000, 0x61, 0x3000],
  [0x61, 0x200b, 0x62],
  [0x200b, 0x61, 0x200b],
  [0x200b, 0x200d, 0xfe0f],
  [0x0085, 0x61, 0x0085],
  [0x2800],
  [0x3164, 0x61],
]

const hex = (n: number) => n.toString(16).toUpperCase().padStart(4, '0')
const hexList = (cps: number[]) => cps.map(hex).join(' ')

/** true だったコードポイントの一覧を「開始-終わり,開始,…」の形にする（Go 側の ranges と同じ形） */
function ranges(hit: number[]): string {
  const parts: string[] = []
  for (let i = 0; i < hit.length; ) {
    let j = i
    while (j + 1 < hit.length && hit[j + 1] === hit[j] + 1) j++
    parts.push(i === j ? hex(hit[i]) : `${hex(hit[i])}-${hex(hit[j])}`)
    i = j + 1
  }
  return parts.join(',')
}

/** 画面の本物の関数を全コードポイントに流した結果を、正解表と同じ形の行で返す */
function tsTable(): string[] {
  const lines: string[] = []
  for (const r of rules) {
    const hit: number[] = []
    for (let cp = 0; cp <= MAX_CP; cp++) if (r.fn(cp)) hit.push(cp)
    lines.push(`rule ${r.name}: ${ranges(hit)}`)
  }
  for (const seq of sequences) {
    const out = cleanText(String.fromCodePoint(...seq))
    lines.push(`seq ${hexList(seq)} => ${hexList(Array.from(out).map((c) => c.codePointAt(0) as number))}`)
  }
  return lines
}

/** 正解表の行（# で始まる説明行と空行は除く。改行は CRLF でも LF でもよい） */
function loadGolden(): string[] {
  return readFileSync(GOLDEN, 'utf8')
    .replace(/\r/g, '')
    .split('\n')
    .filter((l) => l !== '' && !l.startsWith('#'))
}

/** 「開始-終わり,開始,…」の一覧を、コードポイントの集まりにする */
function toSet(line: string): Set<number> {
  const rest = line.slice(line.indexOf(': ') + 2)
  const s = new Set<number>()
  if (rest === '') return s
  for (const p of rest.split(',')) {
    const [lo, hi] = p.split('-')
    for (let c = parseInt(lo, 16); c <= parseInt(hi ?? lo, 16); c++) s.add(c)
  }
  return s
}

/** 2 つの規則行で、片方にしかないコードポイント（最大 8 個） */
function diffCPs(want: string, got: string): string {
  if (!want.startsWith('rule ')) return '（seq の行の中身を見る）'
  const w = toSet(want)
  const g = toSet(got)
  const d = [...w].filter((c) => !g.has(c)).concat([...g].filter((c) => !w.has(c)))
  d.sort((a, b) => a - b)
  return d.length === 0 ? '（字の一覧は同じ）' : hexList(d.slice(0, 8)) + ' など'
}

describe('画面とサーバーの判定の突き合わせ（全コードポイント。正解表は backend/testdata/validate_codepoints.txt）', () => {
  it('画面の判定が、正解表と、規則ごと・並びごとに一致する', () => {
    const want = loadGolden()
    const got = tsTable()
    expect(got.length, '行の数（規則や並びを足したなら、Go 側も足して正解表を作り直す）').toBe(want.length)
    for (let i = 0; i < want.length; i++) {
      // 1 行ずつ比べる。ちがう行のときだけ、ちがう字を調べて出す（一致する行で差分を作ると、約 110 万件の行で遅い）
      if (got[i] !== want[i]) expect.fail(`${i + 1} 行目がちがう：${want[i].slice(0, 60)}…／ちがう字：${diffCPs(want[i], got[i])}`)
    }
    // 全コードポイント × 規則を流すので時間がかかる。CI（2 vCPU）でも既定の 5 秒に収まらない恐れがあるため、時間切れを延ばす
  }, 60_000)

  // 正解表そのものが壊れていないこと（「ある」の対）。空・極端な形・主な字の抜けは、ここで落ちる
  it('正解表に、主な字が入っている・入っていない（空や全部 true の表を通さない）', () => {
    const byName = new Map<string, Set<number>>()
    for (const l of loadGolden()) {
      if (l.startsWith('rule ')) byName.set(l.slice(5, l.indexOf(': ')), toSet(l))
    }
    for (const r of rules) expect(byName.has(r.name), `正解表に規則 ${r.name} がある`).toBe(true)
    const must: Array<[string, number, boolean]> = [
      ['trimEdge', 0x20, true],
      ['trimEdge', 0x3000, true],
      ['trimEdge', 0x200b, true],
      ['trimEdge', 0x61, false],
      ['trimEdge', 0xe007f, false], // 旗の絵文字の末尾（Cf）は前後から取らない
      ['emptyText', 0xfe0f, true],
      ['emptyText', 0x2800, true],
      ['emptyText', 0x1f1ef, false],
      ['badText', 0x00, true],
      ['badText', 0x202e, true],
      ['badText', 0xd800, true],
      ['badText', 0x0a, false],
      ['badText', 0x09, false],
      ['badText', 0x61, false],
      ['emailBadMiddle', 0x20, true],
      ['emailBadMiddle', 0x61, false],
      ['emailBadEdge', 0x40, true], // 先頭の @ は断る
      ['emailBadEdge', 0x61, false],
      ['emailBadDomain', 0x20, true], // ドメインの途中の空白は断る
      ['emailBadDomain', 0x61, false],
      ['emailBadTail', 0x40, true], // 末尾の @ は断る
      ['emailBadTail', 0x20, false], // 末尾の空白は前後から取るので断らない
      ['emailBadTail', 0x61, false],
      ['displayBadMiddle', 0x202e, true],
      ['displayBadMiddle', 0x61, false],
      ['displayEmptyAlone', 0x200b, true], // 見えない字だけの表示名は「空」
      ['displayEmptyAlone', 0x61, false],
      ['usernameOK', 0x5f, true],
      ['usernameOK', 0x3042, false],
      ['passwordKind', 0x31, false],
      ['passwordKind', 0x21, true],
    ]
    // 全部の規則に、「入っている字」と「入っていない字」の項目が 1 つ以上ある（規則を足して項目を足し忘れると落ちる）
    for (const r of rules) {
      expect(must.some(([n, , w]) => n === r.name && w), `${r.name} に「入っている」項目がある`).toBe(true)
      expect(must.some(([n, , w]) => n === r.name && !w), `${r.name} に「入っていない」項目がある`).toBe(true)
    }
    for (const [rule, cp, want] of must) {
      expect(byName.get(rule)?.has(cp), `${rule} の U+${hex(cp)}`).toBe(want)
    }
    // 旗（イングランド）は、取りのぞかれずに残る形で正解表にある
    const flag = `seq ${hexList(sequences[0])} => ${hexList(sequences[0])}`
    expect(loadGolden()).toContain(flag)
    expect(loadGolden().filter((l) => l.startsWith('seq ')).length).toBe(sequences.length)
  })
})
