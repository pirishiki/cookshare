// 全マスの表の部品（純粋な関数）：軸の直積を作り、各マスを「行の表」のちょうど 1 行に当てる。
// どの行にも当たらないマス・2 行以上に当たるマス・どのマスにも当たらない行を返す（呼ぶ側のテストが、1 つでもあれば落ちる）。
// 雛形は cooks-matrix.test.ts の中にある同じ考え方（あちらは 3-1 の計画用に作ってあるので、ここでは取り出して使い回せる形にした）。
// 悪い例の表で止まることは src/tips-doc.test.ts が確かめる。
export type Axes = Record<string, readonly string[]>
export type Cell = Record<string, string>
/** m：軸の名前 → その行に当てはまる値（書かなかった軸は「全部」）。impossible：ありえない組み合わせの理由（書くと「ありえない」の行） */
export type Row = { name: string; m: Record<string, readonly string[]>; impossible?: string }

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
