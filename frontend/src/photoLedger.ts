// 写真の新しさの台帳（決まりの本体は docs/photo-design.md の 5.4）。
// 出す写真は「送った順がいちばん後の、成功した返事」のもの。届いた順ではない。
// 一覧の返事・写真だけの読み直し・付けた／消した結果の、どれもここを通す（場面ごとの条件を足さない）。
// 画面 1 つにつき 1 つ作る

export type PhotoLedger = {
  /** 要求を送る直前（結果が分かったときは、分かった時点）に 1 つ取る通し番号 */
  stamp(): number
  /** 番号 stamp の返事で、レシピ id の写真が photo だと分かった。今まででいちばん新しければ覚えて true、古ければ false */
  learn(id: number, stamp: number, photo: unknown): boolean
  /** 覚えているいちばん新しい写真。このレシピを覚えていなければ fallback */
  latest(id: number, fallback: unknown): unknown
}

export function createPhotoLedger(): PhotoLedger {
  let last = 0
  const known = new Map<number, { stamp: number; photo: unknown }>()
  return {
    stamp: () => ++last,
    learn(id, stamp, photo) {
      const cur = known.get(id)
      if (cur && cur.stamp > stamp) return false
      known.set(id, { stamp, photo })
      return true
    },
    latest(id, fallback) {
      const cur = known.get(id)
      return cur ? cur.photo : fallback
    },
  }
}
