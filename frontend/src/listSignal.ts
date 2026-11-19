// 一覧が古くなった合図（listVersion・listCheck）の形と、番号の積み方・読み方（screen-design-arrange.md 9 節の「合図の番号」）。
// cs.gone と同じ考え方：番号を後ろに積み、最大 50 件。受け取る側は「前に見たところから増えた分」だけを見る。
// 合図には番号が 0 個のことも 1 個のこともあるので、gone のように「回数の差＝番号の数」とは数えず、積んだ番号の総数（total）で数える。

/** 合図。n＝合図の回数、ids＝積んだ番号（新しいものが後ろ・最大 50）、total＝これまでに積んだ番号の総数（減らない） */
export type ListSignal = { n: number; ids: number[]; total: number }

export const SIGNAL_KEEP = 50

export function emptySignal(): ListSignal {
  return { n: 0, ids: [], total: 0 }
}

/** 番号を積んでから、合図を 1 回出す（番号を先に積むので、合図を受けた側はいつも番号を読める） */
export function raiseSignal(sig: ListSignal, ids: readonly number[] = []): void {
  for (const id of ids) {
    if (!Number.isSafeInteger(id) || id < 1) continue // 番号として読めないものは積まない（一覧の id と比べられないため）
    sig.ids.push(id)
    sig.total++
  }
  if (sig.ids.length > SIGNAL_KEEP) sig.ids.splice(0, sig.ids.length - SIGNAL_KEEP)
  sig.n++
}

/**
 * seen（前に読んだときの total）から増えた番号を返す。
 * lost が真なら、増えた番号が 50 件を超えて古いものが押し出された（どの番号かが全部は分からない）。
 * 受け取る側は、そのとき「番号のレシピが出ているかもしれない」として安全側に扱う
 */
export function freshSignalIds(sig: ListSignal, seen: number): { ids: number[]; lost: boolean } {
  const added = sig.total - seen
  if (added <= 0) return { ids: [], lost: false }
  return { ids: sig.ids.slice(-Math.min(added, sig.ids.length)), lost: added > sig.ids.length }
}
