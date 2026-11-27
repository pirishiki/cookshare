// 全マスの表の部品（純粋な関数）：軸の直積を作り、各マスを「行の表」のちょうど 1 行に当てる。
// どの行にも当たらないマス・2 行以上に当たるマス・どのマスにも当たらない行を返す（呼ぶ側のテストが、1 つでもあれば落ちる）。
// 雛形は cooks-matrix.test.ts の中にある同じ考え方（あちらは 3-1 の計画用に作ってあるので、ここでは取り出して使い回せる形にした）。
// 悪い例の表で止まることは src/tips-doc.test.ts が確かめる。
export type Axes = Record<string, readonly string[]>
export type Cell = Record<string, string>
/** 「返らない」の主張：道（「POST /api/recipes/{id}/comments」の形）と、返らない状態。when は「〇〇のときは」の条件（書くと、偽のサーバーで流して確かめる） */
export type Never = { road: string; status: readonly number[]; when?: string; field?: string }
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

/** 理由の文だけの問題（種類の頭・長さ・「結果が同じ」の言い回し）。行の検査とファイルの文字の検査の両方が使う */
export function reasonProblems(why: string): string[] {
  const kind = kindOf(why)
  if (!kind) return [`理由の頭に種類（${IMPOSSIBLE_KINDS.join('・')}）と「：」がない`]
  const p: string[] = []
  if (why.slice(kind.length + 1).trim().length < 10) p.push('理由が短い（10 字以上で、なぜ起きないかを書く）')
  for (const w of SAME_RESULT_WORDS) if (why.includes(w)) p.push(`「${w}」は除く理由にならない（起きるマスなら流して確かめる）`)
  return p
}

/**
 * テストのファイルの文字から、`impossible:` の理由を全部読み出して調べる（classify を通らない表も見落とさないため）。純粋な関数。
 * 理由は文字（' " `）で書く。変数・式は読めないので止める（読めないまま数え漏れにしない）。
 * 「返らない」の行があるファイルは、describeNeverProofs を呼ぶ（主張を一覧か偽のサーバーで確かめる）。
 */
export function sweepImpossibleSource(src: string): { count: number; problems: string[] } {
  const problems: string[] = []
  let count = 0
  let hasNever = false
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
    for (const p of reasonProblems(why)) problems.push(`${p}（${why.slice(0, 40)}）`)
  }
  // 「流さない印」の欄を Row に足して、impossible 以外の名前でマスを除く形（3-1 の new-revenge-matrix の same＝「ほかの行と同じ動き」で 50 マス除いていた）
  const ext = /Row\s*&\s*\{([^}]*)\}/g
  for (let m = ext.exec(src); m; m = ext.exec(src)) {
    const f = /\b(same|skip\w*|defer\w*|later)\??\s*:/.exec(m[1])
    if (f) problems.push(`Row に流さない印の欄「${f[1]}」がある（除くのは impossible だけ。同じ動きのマスも流して確かめる）`)
  }
  if (hasNever && !src.includes('describeNeverProofs(')) problems.push('「返らない」の行があるのに describeNeverProofs を呼んでいない（主張を確かめていない）')
  return { count, problems }
}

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

export function classify(cells: Cell[], rows: Row[]): { unmatched: Cell[]; multi: { cell: Cell; rows: string[] }[]; unusedRows: string[]; byRow: Map<string, Cell[]> } {
  // ありえない行の理由の形を、表を分ける前に確かめる（classify を通る表は全部この検査を通る）
  const bad = rows.flatMap((r) => impossibleProblems(r).map((p) => `行「${r.name}」：${p}`))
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
