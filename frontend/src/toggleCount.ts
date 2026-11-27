// ♡ の数の台帳（決まりの本体は docs/screen-design-social.md の 1 節「数の合わせ方」の「届く順の決まり」）。
// 付ける・外すの返事は 204 で数が入っていないので、204 のたびに詳細を読み直して数だけを入れかえる。読み直しの返事の届く順で
// 中身が変わるので、決まりをここ 1 か所に置く（photoLedger.ts と同じ作り。場面ごとに条件を足さない）。画面 1 つ・レシピ 1 つにつき 1 つ作る。
//   - 出す数：送った順がいちばんあとの、成功した読み直しのもの（届いた順ではない）。成功がなければ、詳細を開いたときの数
//   - 「数を更新できませんでした」：最後に送った読み直しが失敗したときだけ。次に押したとき・それより新しい読み直しが成功したときに消す
//   - 404（レシピが消えた）は、数を変えず、この一言も出さない（帯は呼ぶ側が出す）
// 離れたときの返事は、呼ぶ側（mineToggle.ts の reread）が捨てて、ここに入れない（ここは画面の状況を知らない）。
// 人が変わったときの返事は入れる（数は札なしで読む、だれが見ても同じ値。2026-11-28 にユーザーが決定）。
// 全マスの表は src/toggleCount.test.ts。

export type CountLedger = {
  /** 読み直しを送る直前に 1 つ取る通し番号 */
  stamp(): number
  /** 番号 seq の読み直しが成功して、数が n だった。n が 0 以上の整数でなければ「読めない返事」として fail と同じに扱う */
  learn(seq: number, n: unknown): void
  /** 番号 seq の読み直しが失敗した（通信切れ・時間切れ・読めない返事） */
  fail(seq: number): void
  /** 番号 seq の読み直しが 404（レシピが消えた） */
  gone(seq: number): void
  /** ボタンが押された（一言を消す） */
  pressed(): void
  /** いま出す数。出さない（最初の数の形が外れていて、成功もまだない）ときは null */
  count(): number | null
  /** 「数を更新できませんでした」を出すか */
  note(): boolean
}

/** 数として出せる値か（0 以上の整数）。形が外れた値（負・小数・文字・null・NaN）は出さない（S25） */
export const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0

export function createCountLedger(initial: unknown): CountLedger {
  let lastStamp = 0 // いちばんあとに送った読み直しの番号
  let best: { seq: number; n: number } | null = null // 送った順がいちばんあとの成功
  let failedSeq = 0 // 一言の元になっている失敗の番号（0 なら一言なし）
  const failAt = (seq: number) => {
    // 最後に送った読み直しの失敗だけが一言になる（もっとあとに送ったものがあれば、古い失敗は数に関係ない）
    if (seq === lastStamp) failedSeq = seq
  }
  return {
    stamp: () => ++lastStamp,
    learn(seq, n) {
      if (!isCount(n)) return failAt(seq)
      if (!best || best.seq < seq) best = { seq, n }
      // それより新しい（同じか、あとに送った）読み直しが成功したら、一言を消す。古い成功は、新しい失敗の一言を消さない
      if (failedSeq !== 0 && seq >= failedSeq) failedSeq = 0
    },
    fail: failAt,
    // 404 は、数も一言も変えない（帯は呼ぶ側）。一言の元の失敗と同じ番号の 404 は来ない（1 つの読み直しの返事は 1 つ）ので、消すものもない
    gone() {},
    pressed() {
      failedSeq = 0
    },
    count: () => (best ? best.n : isCount(initial) ? initial : null),
    note: () => failedSeq !== 0,
  }
}
