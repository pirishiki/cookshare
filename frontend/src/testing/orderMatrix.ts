// 出来事の並びの全マスの表の部品（2026-11-28、再レビュー 3 回目の推奨 1・ユーザー決定 B）。
// 時点を「状況」「届く順」のような別々の軸に持つと、軸の組み合わせごとに「この並びはありえない」を人が考えて書くことになり、
// 送れるマスを除く見落としが続いた（review-findings の「除きすぎ」の型・6 回）。ここでは、時点を「出来事の並び」1 つに持つ：
//   1. 出来事の集まりの並べかえを全部作る（permutations）
//   2. 順番の決まり（「返事は送ったあと」など）に 1 つでも反するものだけを除く（classifyOrders）
// 人が書くのは順番の決まりだけで、どの並びを除くかは機械が決める。決まりの理由は Row の impossible と同じ形
// （種類の頭・言い回しの検査＝matrixRows.ts の reasonProblems）で、src/matrix-impossible.test.ts の網も読む。
import { reasonProblems } from './matrixRows'

/** 順番の決まり。violates が真の並びを除く。impossible は除く理由（種類の頭つき） */
export type OrderRule<C> = { name: string; impossible: string; violates: (c: C) => boolean }

/** 並べかえを全部作る（n 個なら n! 通り。同じ要素は渡さない） */
export function permutations<T>(xs: readonly T[]): T[][] {
  if (new Set(xs).size !== xs.length) throw new Error(`同じ要素がある：${JSON.stringify(xs)}`)
  if (xs.length <= 1) return [[...xs]]
  // 先頭を 1 つずつ選び、残りの並べかえの前に付ける
  return xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((rest) => [x, ...rest]))
}

/** 並びの中の位置（ない出来事は -1）。「a が b より前」は before(order, a, b) */
export const at = (order: readonly string[], e: string): number => order.indexOf(e)
export const before = (order: readonly string[], a: string, b: string): boolean => {
  const i = at(order, a)
  const j = at(order, b)
  if (i < 0 || j < 0) throw new Error(`並びにない出来事を比べた：${a}・${b}（${order.join(' ')}）`)
  return i < j
}

/**
 * 候補を、順番の決まりで「流す」と「除く」に分ける。
 * 理由の形が外れた決まり・どの候補も除かない決まり（書いただけで効いていない）は problems に出す（呼ぶ側は空を確かめる）。
 * 1 つの候補が複数の決まりに反してもよい（決まりは互いに独立に書く。どれか 1 つで除く）
 */
export function classifyOrders<C>(cands: readonly C[], rules: readonly OrderRule<C>[]) {
  const problems: string[] = []
  for (const r of rules) for (const p of reasonProblems(r.impossible)) problems.push(`${r.name}：${p}`)
  if (new Set(rules.map((r) => r.name)).size !== rules.length) problems.push('決まりの名前が重なっている')
  const byRule = new Map<string, C[]>(rules.map((r) => [r.name, []]))
  const kept: C[] = []
  for (const c of cands) {
    const hit = rules.filter((r) => r.violates(c))
    for (const r of hit) byRule.get(r.name)!.push(c)
    if (hit.length === 0) kept.push(c)
  }
  for (const r of rules) if (byRule.get(r.name)!.length === 0) problems.push(`${r.name}：どの並びも除かない（効いていない決まり）`)
  return { kept, byRule, problems }
}
