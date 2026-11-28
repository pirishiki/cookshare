// 全マスの表の部品（純粋な関数）：軸の直積を作り、各マスを「行の表」のちょうど 1 行に当てる。
// どの行にも当たらないマス・2 行以上に当たるマス・どのマスにも当たらない行を返す（呼ぶ側のテストが、1 つでもあれば落ちる）。
// 雛形は cooks-matrix.test.ts の中にある同じ考え方（あちらは 3-1 の計画用に作ってあるので、ここでは取り出して使い回せる形にした）。
// 悪い例の表で止まることは src/tips-doc.test.ts が確かめる。
export type Axes = Record<string, readonly string[]>
export type Cell = Record<string, string>
/** 「返らない」の主張：道（「POST /api/recipes/{id}/comments」の形）と、返らない状態。when は「〇〇のときは」の条件（書くと、偽のサーバーで流して確かめる） */
export type Never = {
  road: string
  status: readonly number[]
  when?: string
  field?: string
  /**
   * 条件つき（when）の主張を、本物のサーバーと結びつける名前（2026-11-28、3-4 の画面の最初のレビュー R2。偽のサーバーで流すだけだと、偽が本物とずれても緑）。
   * real：本物の規則の表がある道（backend/testdata/road_statuses_when.json に載る道）の、条件の名前。一覧のその条件の状態に、status が入っていないこと。
   * realTest：規則の表がない道の、本物のサーバーの Go のテストの名前（backend/never_claims_test.go の TestNever_* など）。
   * 偽のサーバーで流して確かめる条件つきの行は、どちらか 1 つを必ず書く（checkNeverReal）
   */
  real?: string
  realTest?: string | readonly string[]
}
// field：「その状態で、この欄（fields の名前）の返事は返らない」と言うとき（例：revengeOf を送らないので fields.revengeOf の 400 は返らない）。
// 道全体の状態の一覧では確かめられないので、偽のサーバーで流す（確かめは「状態:欄」の文字を返す。testing/neverProofs.ts の sendFields）
/** m：軸の名前 → その行に当てはまる値（書かなかった軸は「全部」）。impossible：ありえない組み合わせの理由（書くと「ありえない」の行）。never：理由が「返らない」の行の主張 */
export type Row = { name: string; m: Record<string, readonly string[]>; impossible?: string; never?: Never }

// 「ありえない」で除く理由の種類（2026-11-27 にユーザーが決定。除きすぎが 3-4 で 2 回続いたため）。理由の文の頭に「種類：」を必ず付ける。
//   返らない　　：サーバーがその返事を返さない（never に道と状態を書き、本物の表の一覧か偽のサーバーで確かめる）
//   押せない　　：その状態では、画面にその操作のボタン・道がない
//   製品にない道：その出来事に至る道が、製品にない（念のための守りは、別の手書きの場面で確かめる）
//   定義上ない　：軸の値どうしが、言葉の意味で両立しない（読み直していないのに、読み直しの返事がある、など）
export const IMPOSSIBLE_KINDS = ['返らない', '押せない', '製品にない道', '定義上ない'] as const
// 「結果が別のマスと同じ」は、除く理由にならない（チェックリスト共通 2）。その形の言い回しを止める。
// 起きるマスは、結果が同じでも流して確かめる（同じなら、期待も同じ行で書けばよい）。
export const SAME_RESULT_WORDS = ['結果が同じ', '効かない', '同じ動き', '同じ見え方', '区別がつかない', '同じ判定を通る'] as const
const ROAD = /^(GET|POST|PUT|PATCH|DELETE) \/api\/\S+$/

const kindOf = (why: string) => IMPOSSIBLE_KINDS.find((k) => why.startsWith(`${k}：`))

// 「押せない」「製品にない道」は、画面の作りについての主張なので、それを確かめているテストの題を理由の終わりに書く
// （2026-11-28、3-4 の画面の最初のレビュー R3：前は理由の頭の字が合えば通り、本当に押せないかを誰も確かめていなかった）。
// 形：理由の文の終わりに「（確かめ：「題の一部」・「題の一部」）」。題の一部が、どこかのテストの題（it・describe）にあるかは、
// src/matrix-impossible.test.ts の実物の検査が見る（seenTitles）
export const NEED_SEEN_KINDS = ['押せない', '製品にない道'] as const
const SEEN = /（確かめ：((?:「[^」]+」・?)+)）\s*$/

/** 理由の文の終わりの「（確かめ：「…」）」から、題の一部を取り出す（なければ空） */
export function seenOf(why: string): string[] {
  const m = SEEN.exec(why)
  if (!m) return []
  return [...m[1].matchAll(/「([^」]+)」/g)].map((x) => x[1])
}

/** 理由の文だけの問題（種類の頭・長さ・「結果が同じ」の言い回し・確かめの題）。行の検査とファイルの文字の検査の両方が使う */
export function reasonProblems(why: string): string[] {
  const kind = kindOf(why)
  if (!kind) return [`理由の頭に種類（${IMPOSSIBLE_KINDS.join('・')}）と「：」がない`]
  const p: string[] = []
  if (why.slice(kind.length + 1).trim().length < 10) p.push('理由が短い（10 字以上で、なぜ起きないかを書く）')
  for (const w of SAME_RESULT_WORDS) if (why.includes(w)) p.push(`「${w}」は除く理由にならない（起きるマスなら流して確かめる）`)
  if ((NEED_SEEN_KINDS as readonly string[]).includes(kind) && seenOf(why).length === 0)
    p.push(`「${kind}」の理由の終わりに、それを確かめるテストの題を「（確かめ：「題の一部」）」で書く`)
  // 短い題の一部は、別のテストの題に偶然当たる（2026-11-28 の F5）。8 字以上で、どのテストかが決まる長さにする
  for (const s of seenOf(why)) if ([...s].length < 8) p.push(`確かめの題の一部「${s}」が短い（8 字以上。別のテストの題に偶然当たらないように）`)
  return p
}

/** テストのファイルの文字から、テストの題（it・test・describe と、その .each の題）を全部取り出す。純粋な関数 */
export function testTitles(src: string): string[] {
  // 2026-11-28、再レビュー 1 回目の F5：前の正規表現は、コメント・文字列の中の it('…')・飛ばしている it.skip・ふつうの関数の f(a)('…') まで
  // 題と読み、「確かめ」が偽に通った。いまは、コメントと文字列を飛ばしながら読み、it・test・describe の呼び出し（.each(…) のあとも）の
  // 1 つ目の文字だけを題にする。.skip・.only・.todo の題は数えない（流れていないテストは、確かめにならない）
  // 限界（2026-11-28、再レビュー 2 回目の S3。どれも「題がない」と止まる側＝安全側に倒れる）：題を変数・式・文字の足し算で作るテスト
  // （it(TITLE, …)・it(`${a}…`) の ${…} の中身・it('a' + b, …)）は、1 つ目の文字の字面しか読まない。it を別名で呼ぶ・関数に包んで呼ぶテストも題に数えない。
  // 確かめに使う題は、字面の文字で書いたテストの題から選ぶ
  const out: string[] = []
  const n = src.length
  let i = 0
  /** i が引用符の上のとき、その文字列の中身を返し、i を閉じる引用符のあとへ進める */
  const readString = (): string => {
    const q = src[i]
    let s = ''
    i++
    while (i < n && src[i] !== q) {
      if (src[i] === '\\') {
        s += src[i + 1] ?? ''
        i += 2
        continue
      }
      s += src[i++]
    }
    i++
    return s
  }
  const skipSpace = () => {
    while (i < n && /\s/.test(src[i])) i++
  }
  /** i が ( の上のとき、対応する ) のあとへ進める（中の文字列・コメントも飛ばす） */
  const skipParens = () => {
    let depth = 0
    while (i < n) {
      const ch = src[i]
      if (ch === "'" || ch === '"' || ch === '`') {
        readString()
        continue
      }
      if (ch === '/' && src[i + 1] === '/') {
        while (i < n && src[i] !== '\n') i++
        continue
      }
      if (ch === '/' && src[i + 1] === '*') {
        const e = src.indexOf('*/', i + 2)
        i = e < 0 ? n : e + 2
        continue
      }
      if (ch === '(') depth++
      else if (ch === ')') {
        depth--
        if (depth === 0) {
          i++
          return
        }
      }
      i++
    }
  }
  while (i < n) {
    const ch = src[i]
    if (ch === "'" || ch === '"' || ch === '`') {
      readString() // 文字列の中の it('…') は題ではない
      continue
    }
    if (ch === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') i++
      continue
    }
    if (ch === '/' && src[i + 1] === '*') {
      const e = src.indexOf('*/', i + 2)
      i = e < 0 ? n : e + 2
      continue
    }
    const w = /^(?:it|test|describe)\b/.exec(src.slice(i, i + 9))
    const prev = i > 0 ? src[i - 1] : ''
    if (!w || /[\w$.]/.test(prev)) {
      i++
      continue
    }
    i += w[0].length
    // .each(…)・.skip・.only・.todo
    let skipped = false
    while (src[i] === '.') {
      const mod = /^\.(each|skip|only|todo|concurrent|sequential)\b/.exec(src.slice(i, i + 12))
      if (!mod) break
      i += mod[0].length
      if (mod[1] === 'skip' || mod[1] === 'only' || mod[1] === 'todo') skipped = true
      if (mod[1] === 'each') {
        skipSpace()
        if (src[i] === '(') skipParens()
      }
    }
    skipSpace()
    if (src[i] !== '(') continue
    i++
    skipSpace()
    const q = src[i]
    if (q !== "'" && q !== '"' && q !== '`') continue
    const title = readString()
    if (!skipped) out.push(title)
  }
  return out
}

/**
 * テストのファイルの文字から、`impossible:` の理由を全部読み出して調べる（classify を通らない表も見落とさないため）。純粋な関数。
 * 理由は文字（' " `）で書く。変数・式は読めないので止める（読めないまま数え漏れにしない）。
 * 「返らない」の行があるファイルは、describeNeverProofs を呼ぶ（主張を一覧か偽のサーバーで確かめる）。
 */
export function sweepImpossibleSource(src: string): { count: number; problems: string[]; seen: string[] } {
  const problems: string[] = []
  let count = 0
  let hasNever = false
  const seen: string[] = [] // 理由の終わりの「（確かめ：「…」）」の題の一部（実物の検査が、テストの題にあるかを見る）
  // 「impossible?:」（型）・「.impossible」（読む所）は数えない。プロパティを書く所だけ
  const re = /(?<![.\w?])impossible\s*:/g
  for (let m = re.exec(src); m; m = re.exec(src)) {
    count++
    let i = m.index + m[0].length
    while (/\s/.test(src[i] ?? '')) i++
    const head = src.slice(i, i + 30).replace(/\s+/g, ' ')
    // 名前 1 つだけの値（NO_FORM など）は、同じファイルの「const 名前 = '…'」の文字を読む
    const ident = /^([A-Za-z_$][\w$]*)\s*[,}\n]/.exec(src.slice(i))
    if (ident) {
      const def = new RegExp(`const ${ident[1]}\\s*=\\s*(['"\`])`).exec(src)
      if (!def) {
        problems.push(`理由を文字で書く（「${ident[1]}」の const の文字が同じファイルにない）`)
        continue
      }
      i = def.index + def[0].length - 1
    }
    const q = src[i]
    if (q !== "'" && q !== '"' && q !== '`') {
      problems.push(`理由を文字で書く（読めない：${head}）`)
      continue
    }
    // 閉じる引用符まで読む（\ のあとの字は飛ばす）
    let j = i + 1
    while (j < src.length && src[j] !== q) j += src[j] === '\\' ? 2 : 1
    const why = src.slice(i + 1, j)
    if (why.startsWith('返らない：')) hasNever = true
    seen.push(...seenOf(why))
    for (const p of reasonProblems(why)) problems.push(`${p}（${why.slice(0, 40)}）`)
  }
  // 「流さない印」の欄を Row に足して、impossible 以外の名前でマスを除く形（3-1 の new-revenge-matrix の same＝「ほかの行と同じ動き」で 50 マス除いていた）
  const ext = /Row\s*&\s*\{([^}]*)\}/g
  for (let m = ext.exec(src); m; m = ext.exec(src)) {
    const f = /\b(same|skip\w*|defer\w*|later)\??\s*:/.exec(m[1])
    if (f) problems.push(`Row に流さない印の欄「${f[1]}」がある（除くのは impossible だけ。同じ動きのマスも流して確かめる）`)
  }
  if (hasNever && !src.includes('describeNeverProofs(')) problems.push('「返らない」の行があるのに describeNeverProofs を呼んでいない（主張を確かめていない）')
  problems.push(...otherExclusionProblems(src))
  return { count, problems, seen }
}

/**
 * 「impossible:」の行（classify の Row）以外の書き方で、マスを除く宣言を探す（2026-11-28、3-4 の画面の最初のレビュー M3）。
 * 字の形（impossible:）で拾う検査は、配列 `const IMPOSSIBLE = [{ hit }]` や関数 `const impossible = (c) => …` で除く表を数えない
 * （toggleCount.test.ts の 489 マス・photo-matrix.test.ts の表が、理由の種類も「結果が同じ」の止めも通らずにいた）。
 * 名前に impossible・exclude・除く・ありえない を含む宣言（const・let・var・function）は、同じ行で Row の `.impossible` から作ったもの
 * （`ROWS.filter((r) => r.impossible)` など）だけを許す。純粋な関数：悪い例の表は src/matrix-impossible.test.ts
 */
export function otherExclusionProblems(src: string): string[] {
  const out: string[] = []
  // 2026-11-28、再レビュー 2 回目の R6：前は「行頭の const・let・var・function」だけを 1 行ずつ見ていて、async function・export default function・
  // 複数行の分割代入・行の途中（; のあと）の宣言・別名（{ a: 名前 }・import の as）・許す形の後ろに条件を足す形で抜けられた。
  // そこで、コメントと文字の中身を消してから（行の位置は残す）、ファイル全体で、名前を作る所（宣言・関数・クラス・別名）を全部拾う
  const code = blankCommentsAndStrings(src)
  const push = (name: string, init: string) => {
    if (!isExclusionName(name) || EXCLUSION_NAME_ALLOWED.includes(name)) return
    // 許すのは、Row の impossible から作った一覧だけ：.filter((r) => r.impossible) か namesOf((r) => !!r.impossible) の形で、
    // かっこがすぐ閉じるもの（後ろに || や && で条件を足すと、impossible でない行も混ざる。R6）。
    // init は元の字（文字を消す前）ではなく、消したあとの字で見る（文字の中に書いた形で抜けられない）
    if (/(?:\.filter|namesOf)\(\s*\(?([A-Za-z_$][\w$]*)\)?\s*=>\s*!*\1\.impossible\s*\)/.test(init)) return
    out.push(`「impossible:」の行以外で、マスを除く宣言「${name}」がある（除くのは classify の Row の impossible だけ。理由の種類と言い回しの検査を通らない）`)
  }
  const ID = '[\\p{L}_$][\\p{L}\\p{N}_$]*'
  // 関数・クラスの名前（async・export default・行の途中もふくむ）
  for (const m of code.matchAll(new RegExp(`\\b(?:function\\s*\\*?|class)\\s+(${ID})`, 'gu'))) push(m[1], '')
  // import の別名（import { a as 名前 }・import * as 名前）
  for (const m of code.matchAll(new RegExp(`\\bas\\s+(${ID})`, 'gu'))) push(m[1], '')
  // const・let・var（行の途中・; のあと・複数行の分割代入もふくむ）
  for (const m of code.matchAll(/\b(?:const|let|var)\s+/gu)) {
    for (const d of declaratorsAt(code, m.index! + m[0].length)) push(d.name, d.init)
  }
  return out
}

/**
 * コメント（// と /* *\/）と文字（' " `）の中身を空白にする（改行は残す。文字の引用符も残す）。テンプレートの ${…} の中も、文字として消す
 * （名前を作る所だけを拾うため。文字の中の「const impossible」は宣言ではない）
 */
function blankCommentsAndStrings(src: string): string {
  let out = ''
  let i = 0
  const blank = (s: string) => s.replace(/[^\n]/g, ' ')
  while (i < src.length) {
    const ch = src[i]
    if (ch === '/' && src[i + 1] === '/') {
      const j = src.indexOf('\n', i)
      const end = j < 0 ? src.length : j
      out += blank(src.slice(i, end))
      i = end
    } else if (ch === '/' && src[i + 1] === '*') {
      const j = src.indexOf('*/', i + 2)
      const end = j < 0 ? src.length : j + 2
      out += blank(src.slice(i, end))
      i = end
    } else if (ch === "'" || ch === '"' || ch === '`') {
      let j = i + 1
      while (j < src.length && src[j] !== ch) j += src[j] === '\\' ? 2 : 1
      out += ch + blank(src.slice(i + 1, j)) + (j < src.length ? ch : '')
      i = j + 1
    } else {
      out += ch
      i++
    }
  }
  return out
}

/**
 * const・let・var のすぐあと（at）から、名前と初めの値（= のあと）の組を返す。深さ 0 の , で次の名前へ、深さ 0 の ; か、
 * 深さ 0 の改行（前の字が , でないとき）で終わる。分割代入（{ a, b: 別名 }・[a, b]）は、かっこが閉じるまで行をまたいで読む。
 * { a: b } のときに名前になるのは b（a はキー）
 */
function declaratorsAt(code: string, at: number): { name: string; init: string }[] {
  const out: { name: string; init: string }[] = []
  let i = at
  for (;;) {
    // 左辺：分割代入ならかっこの終わりまで、ふつうの名前なら名前だけ
    while (i < code.length && /\s/.test(code[i])) i++
    let lhs = ''
    if (code[i] === '{' || code[i] === '[') {
      let depth = 0
      const start = i
      for (; i < code.length; i++) {
        if ('{['.includes(code[i])) depth++
        else if ('}]'.includes(code[i]) && --depth === 0) {
          i++
          break
        }
      }
      lhs = code.slice(start, i)
      // { a: b } の a（キー）を外し、= のあとの既定値（{ a = 1 }）も外す
      lhs = lhs.replace(/([\p{L}_$][\p{L}\p{N}_$]*)\s*:(?!:)/gu, ' ').replace(/=[^,}\]]*/g, ' ')
    } else {
      const m = /^[\p{L}_$][\p{L}\p{N}_$]*/u.exec(code.slice(i))
      if (!m) return out
      lhs = m[0]
      i += m[0].length
    }
    // 型の注釈（: T）と = の値を、深さ 0 の , ; 改行まで読む
    let depth = 0
    let init = ''
    let seenEq = false
    let lastNonSpace = ''
    let end: 'comma' | 'stop' = 'stop'
    for (; i < code.length; i++) {
      const ch = code[i]
      if ('([{'.includes(ch)) depth++
      else if (')]}'.includes(ch)) depth--
      if (depth < 0) break
      if (depth === 0 && ch === ',') {
        end = 'comma'
        i++
        break
      }
      if (depth === 0 && ch === ';') break
      if (depth === 0 && ch === '\n' && lastNonSpace !== ',' && lastNonSpace !== '=' && seenEq && init.trim() !== '') break
      if (!seenEq && ch === '=' && code[i + 1] !== '=' && code[i + 1] !== '>') {
        seenEq = true
        continue
      }
      if (seenEq) init += ch
      if (!/\s/.test(ch)) lastNonSpace = ch
    }
    for (const n of lhs.matchAll(/[\p{L}_$][\p{L}\p{N}_$]*/gu)) out.push({ name: n[0], init })
    if (end !== 'comma') return out
  }
}

/** マスを除くように見える名前の語（小文字・_ を外して比べる） */
const EXCLUSION_WORDS = ['impossible', 'exclud', '除く', '除き', 'ありえない', '除外', '対象外', 'skip', 'omit', 'unreachable', 'notpossible']
const isExclusionName = (name: string) => {
  const low = name.toLowerCase().replaceAll('_', '')
  return EXCLUSION_WORDS.some((w) => low.includes(w))
}
/** 名前に語を含むが、マスを除かないもの（理由つき）。足すときは理由を書く */
const EXCLUSION_NAME_ALLOWED: readonly string[] = [
  'skip', // testing/harness.ts：ボタンの名前の一覧から、記号だけのものを飛ばす正規表現（マスではない）
]


/** ありえない行（と never）の形の問題を返す（空なら問題なし）。純粋な関数：悪い例の表は src/matrix-impossible.test.ts */
export function impossibleProblems(row: Row): string[] {
  const p: string[] = []
  const why = row.impossible
  if (why === undefined) {
    if (row.never) p.push('never は「返らない」の行だけに書く')
    return p
  }
  p.push(...reasonProblems(why))
  const kind = kindOf(why)
  if (!kind) return p
  if (kind !== '返らない') {
    if (row.never) p.push('never は「返らない」の行だけに書く')
    return p
  }
  if (!row.never) {
    p.push('「返らない」の行には never（道と状態）を書く')
    return p
  }
  if (!ROAD.test(row.never.road)) p.push(`道「${row.never.road}」の形がちがう（「POST /api/recipes/{id}/comments」の形）`)
  if (row.never.status.length === 0 || row.never.status.some((s) => !Number.isInteger(s) || s < 100 || s > 599)) p.push('返らない状態が空か、100〜599 の整数でない')
  if (row.never.field !== undefined && row.never.field.trim() === '') p.push('欄（field）の名前が空')
  return p
}

/** 偽のサーバーで流す確かめ（keys）が、要る行（need）とちょうど同じかを比べる。missing：要るのにない・extra：要らないのにある */
export function proofMismatch(need: readonly string[], keys: readonly string[]): { missing: string[]; extra: string[] } {
  return { missing: need.filter((n) => !keys.includes(n)), extra: keys.filter((k) => !need.includes(k)) }
}

/** 道 → 本物のサーバーの全マスの表が返す状態の一覧（backend/testdata/road_statuses.json。Go のテストが表と同じことを縛る） */
export type RoadStatuses = Record<string, readonly number[]>

/**
 * 「返らない」の行の主張を、本物のサーバーの一覧と突き合わせる。純粋な関数。
 * wrong：一覧にある（本物は返す）状態を「返らない」と言っている行。
 * needProof：条件つき（when）か、一覧にない道の行。偽のサーバーで流して確かめる（testing/neverProofs.ts の describeNeverProofs）。
 */
export function checkNever(rows: Row[], roads: RoadStatuses): { wrong: string[]; needProof: string[] } {
  const wrong: string[] = []
  const needProof: string[] = []
  for (const r of rows) {
    if (!r.never) continue
    const known = roads[r.never.road]
    // 条件つき・欄つきの主張は、道全体の一覧では確かめられない（その条件・その欄のときだけ返らない）
    if (r.never.when !== undefined || r.never.field !== undefined || !known) {
      needProof.push(r.name)
      continue
    }
    for (const s of r.never.status) if (known.includes(s)) wrong.push(`${r.name}：${r.never.road} は ${s} を返す（本物のサーバーの表）`)
  }
  return { wrong, needProof }
}

/** 道 → 条件の名前 → 本物のサーバーの規則の表で、その条件のときに返る状態（backend/testdata/road_statuses_when.json。Go の TestRoadStatusesWhen_MatchMatrix が縛る） */
export type RoadStatusesWhen = Record<string, Record<string, readonly number[]>>

/**
 * 偽のサーバーで流す条件つきの「返らない」の行（fake）を、本物の側の名前と突き合わせる。純粋な関数（悪い例の表は src/matrix-impossible.test.ts）。
 * - 規則の表がある道：real が必ずあり、一覧のその条件があり、status がその条件の状態に入っていない
 * - 規則の表がない道：realTest が必ずある（Go のテストの中身は呼ぶ側が goTestProblems で見る）
 * 返すのは問題の文の一覧（空なら問題なし）
 */
export function checkNeverReal(rows: readonly Row[], whenRoads: RoadStatusesWhen): string[] {
  const out: string[] = []
  for (const r of rows) {
    const nv = r.never
    if (!nv || nv.when === undefined) continue
    const table = whenRoads[nv.road]
    if (table) {
      if (nv.realTest !== undefined) out.push(`${r.name}：${nv.road} は本物の規則の表があるので、realTest ではなく real（条件の名前）を書く`)
      if (nv.real === undefined) {
        out.push(`${r.name}：条件つきの主張に、本物の規則の表の条件（real）がない（偽のサーバーだけで確かめている）`)
        continue
      }
      const st = table[nv.real]
      if (!st) {
        out.push(`${r.name}：条件「${nv.real}」が road_statuses_when.json の ${nv.road} にない（Go の whenConds に足す）`)
        continue
      }
      for (const s of nv.status) if (st.includes(s)) out.push(`${r.name}：本物の規則の表では、条件「${nv.real}」のとき ${s} を返す`)
    } else {
      if (nv.real !== undefined) out.push(`${r.name}：${nv.road} は本物の規則の表がないので、real ではなく realTest（Go のテストの名前）を書く`)
      const names = nv.realTest === undefined ? [] : typeof nv.realTest === 'string' ? [nv.realTest] : nv.realTest
      if (names.length === 0) out.push(`${r.name}：条件つきの主張に、本物のサーバーの Go のテストの名前（realTest）がない（偽のサーバーだけで確かめている）`)
    }
  }
  return out
}

export function crossProduct(axes: Axes): Cell[] {
  let cells: Cell[] = [{}]
  for (const [axis, values] of Object.entries(axes)) {
    if (values.length === 0) throw new Error(`軸「${axis}」が空`)
    cells = cells.flatMap((c) => values.map((v) => ({ ...c, [axis]: v })))
  }
  return cells
}

export const rowMatches = (row: Row, cell: Cell): boolean =>
  Object.entries(row.m).every(([axis, vals]) => {
    if (!(axis in cell)) throw new Error(`行「${row.name}」が、軸にない「${axis}」を書いている`)
    return vals.includes(cell[axis])
  })

/**
 * 時点の入る軸（timed）に触れる「ありえない」の行の問題（2026-11-28、再レビュー 1 回目の F1。除きすぎの 4 回目）。純粋な関数。
 * 状況・届く順のような軸は「いつの状況か」で意味が変わる（「離れたあとは押せない」と書いて、離れる前に済ませた押下まで除いていた）。
 * その軸に触れて除く行は、理由に「（時点：…）」で、その軸の値がいつのものか・ほかの出来事とどちらが先かを書く。
 * timed は表ごとに必ず書く（なければ [] と書き、時点の入る軸がないことを、表を作る人が言い切る）
 * m に書かない軸は「その軸の全部の値」に当たるので、時点の軸を m に書かない除く行も、その軸に触れたと数える
 * （2026-11-28、再レビュー 2 回目の R1。書かなければ全部の値を巻き込んで除いても検査を通っていた＝除きすぎの 5 回目の穴）
 */
export function timedProblems(rows: readonly Row[], timed: readonly string[], axes: readonly string[]): string[] {
  const out: string[] = []
  for (const t of timed) if (!axes.includes(t)) out.push(`時点の軸「${t}」が、表の軸にない`)
  for (const r of rows) {
    if (r.impossible === undefined) continue
    if (timed.length === 0 || r.impossible.includes('（時点：')) continue
    // m に書いた時点の軸と、書かずに全部の値を巻き込む時点の軸を分けて知らせる
    const written = timed.filter((t) => t in r.m)
    const unwritten = timed.filter((t) => !(t in r.m))
    const parts = [
      ...(written.length > 0 ? [`時点の入る軸（${written.join('・')}）に触れて除く`] : []),
      ...(unwritten.length > 0 ? [`時点の入る軸（${unwritten.join('・')}）を m に書かず、全部の値を巻き込んで除く`] : []),
    ]
    out.push(`行「${r.name}」：${parts.join('。また、')}ので、理由に「（時点：…）」で、その値がいつのものかを書く`)
  }
  return out
}

export function classify(
  cells: Cell[],
  rows: Row[],
  opts: { timed: readonly string[] },
): { unmatched: Cell[]; multi: { cell: Cell; rows: string[] }[]; unusedRows: string[]; byRow: Map<string, Cell[]> } {
  // ありえない行の理由の形を、表を分ける前に確かめる（classify を通る表は全部この検査を通る）
  const axes = cells.length > 0 ? Object.keys(cells[0]) : []
  const bad = [...rows.flatMap((r) => impossibleProblems(r).map((p) => `行「${r.name}」：${p}`)), ...timedProblems(rows, opts.timed, axes)]
  if (bad.length > 0) throw new Error(`ありえない行の理由の種類・形が悪い：\n${bad.join('\n')}`)
  const byRow = new Map<string, Cell[]>(rows.map((r) => [r.name, []]))
  const unmatched: Cell[] = []
  const multi: { cell: Cell; rows: string[] }[] = []
  for (const cell of cells) {
    const hit = rows.filter((r) => rowMatches(r, cell))
    if (hit.length === 0) unmatched.push(cell)
    else if (hit.length > 1) multi.push({ cell, rows: hit.map((r) => r.name) })
    else byRow.get(hit[0].name)!.push(cell)
  }
  const unusedRows = rows.filter((r) => byRow.get(r.name)!.length === 0 && !multi.some((m) => m.rows.includes(r.name))).map((r) => r.name)
  const names = rows.map((r) => r.name)
  const dup = names.find((n, i) => names.indexOf(n) !== i)
  if (dup) throw new Error(`行の名前が重複：${dup}`)
  return { unmatched, multi, unusedRows, byRow }
}
