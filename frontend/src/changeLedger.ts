// 変わったものの台帳（決まりの本体は docs/change-ledger.md。2026-11-30、4-1 の C-F3・F4・ユーザー決定 B）。
// 送っている間に移った画面の読み込みが、サーバーで変更より先に読まれると、変更の成功のあとに古い中身で届く。
// そこで、変える道は返事のあとに「何が変わったか（鍵）」の合図を出し、読む画面は自分の鍵と重なる合図で静かに読み直す。
// このファイルの上半分は純粋な部品（全マスは src/changeLedger.test.ts）。
import { ApiError, SessionExpiredError } from './session'
import { isUncertain } from './saveError'

// ---------------------------------------------------------------- 返事の分け方（5.1 節の表）
export type ChangeOutcome = 'changed' | 'unsure' | 'none'
/**
 * 変える道の返事を分ける。
 * - changed：成功・404（サーバーで変わった、またはもうないと分かった）＝すぐ 1 回
 * - unsure：結果が分からない（isUncertain。通信切れ・時間切れ・5xx・読めない返事・札を確かめられない）＝すぐと 5 秒・15 秒
 * - none：サーバーが断ったと確か（404 以外の 4xx・札切れ）＝出さない
 */
export function outcomeOf(r: { ok: true } | { ok: false; error: unknown }): ChangeOutcome {
  if (r.ok) return 'changed'
  const e = r.error
  if (e instanceof ApiError && e.status === 404) return 'changed'
  if (e instanceof SessionExpiredError) return 'none'
  return isUncertain(e) ? 'unsure' : 'none'
}

// ---------------------------------------------------------------- 合図の積み方
/** 合図 1 回分。skip＝その合図を自分の表示に当てた読み手の札（その読み手は受けない。離れていれば null） */
export type ChangeItem = { keys: readonly string[]; skip: object | null }
/** 合図。n＝回数、items＝積んだ合図（新しいものが後ろ・最大 CHANGE_KEEP）、total＝これまでに積んだ数（減らない） */
export type ChangeSignal = { n: number; items: ChangeItem[]; total: number }
export const CHANGE_KEEP = 200

export function emptyChanges(): ChangeSignal {
  return { n: 0, items: [], total: 0 }
}
/** 合図を 1 回積む。鍵のない合図は積まない（読み手に何も起こさないので、回数も進めない） */
export function raiseChange(sig: ChangeSignal, item: ChangeItem): void {
  if (item.keys.length === 0) return
  sig.items.push({ keys: [...item.keys], skip: item.skip })
  sig.total++
  if (sig.items.length > CHANGE_KEEP) sig.items.splice(0, sig.items.length - CHANGE_KEEP)
  sig.n++
}
/** seen（前に読んだときの total）から増えた合図。lost が真なら、増えた分が CHANGE_KEEP を超えて古いものが押し出された */
export function freshChanges(sig: ChangeSignal, seen: number): { items: ChangeItem[]; lost: boolean } {
  const added = sig.total - seen
  if (added <= 0) return { items: [], lost: false }
  return { items: sig.items.slice(-Math.min(added, sig.items.length)), lost: added > sig.items.length }
}

// ---------------------------------------------------------------- 読み手の決まり（5.2 節の表）
export type Reader = {
  /** idle＝まだ開いていない・loading＝読み込みの返事を待っている・ready＝表示中・failed＝見つからない・読み込めない・left＝離れた */
  phase: 'idle' | 'loading' | 'ready' | 'failed' | 'left'
  /** 読み込み中に来た合図の鍵（読めた中身で自分の鍵が決まるまで、ためる） */
  held: Set<string>
  /** 読み込み中に押し出された合図があった */
  heldLost: boolean
}
export const newReader = (): Reader => ({ phase: 'idle', held: new Set(), heldLost: false })

/** 読み込みを始める（開いた・別のレシピ・もう一度読み込む）。この読み込みは、ためていた合図より新しいので、ためた鍵は捨てる */
export function readerStart(r: Reader): void {
  r.phase = 'loading'
  r.held.clear()
  r.heldLost = false
}
/** 離れた。このあとの合図は受けない */
export function readerLeave(r: Reader): void {
  r.phase = 'left'
  r.held.clear()
  r.heldLost = false
}
/**
 * 読み込みの返事が届いた。ok なら表示中にし、ためた鍵が、読めた中身から決めた自分の鍵（mine）と 1 つでも重なれば（押し出されていれば）
 * 静かに 1 回読み直す（true）。読み込めなければ合図を受けない画面にする
 */
export function readerOnLoaded(r: Reader, ok: boolean, mine: () => readonly string[]): boolean {
  if (r.phase !== 'loading') return false
  const held = r.held
  const lost = r.heldLost
  r.held = new Set()
  r.heldLost = false
  if (!ok) {
    r.phase = 'failed'
    return false
  }
  r.phase = 'ready'
  if (lost) return true
  const m = mine()
  return [...held].some((k) => m.includes(k))
}
/**
 * 合図が来た。me は読み手の札（自分で結果を当てた合図は受けない）。
 * - 読み込み中：鍵をためる（'hold'）
 * - 表示中：自分の鍵と重なる（押し出された）なら 'reread'、ちがえば 'ignore'
 * - それ以外（まだ開いていない・読み込めない・離れた）：'ignore'
 */
export function readerOnChange(r: Reader, items: readonly ChangeItem[], lost: boolean, mine: () => readonly string[], me: object): 'reread' | 'hold' | 'ignore' {
  const mineItems = items.filter((i) => i.skip !== me)
  if (r.phase === 'loading') {
    for (const i of mineItems) for (const k of i.keys) r.held.add(k)
    if (lost) r.heldLost = true
    return 'hold'
  }
  if (r.phase !== 'ready') return 'ignore'
  if (lost) return 'reread'
  const m = mine()
  return mineItems.some((i) => i.keys.some((k) => m.includes(k))) ? 'reread' : 'ignore'
}

// ---------------------------------------------------------------- 読み直しの返事の使い方
/**
 * 静かな読み直しの返事は、送った順がいちばん後の、成功したものだけを使う（photoLedger.ts と同じ考え）。
 * send で番号を取り、成功した返事が届いたら accept(番号)：それより後に送って成功したものを、もう使っていなければ真。
 * reset は読み込みを始め直したとき（前に送った読み直しは使わない）
 */
export function createRereadGate() {
  let sent = 0
  let used = 0
  let floor = 0
  return {
    send: () => ++sent,
    accept(seq: number): boolean {
      if (seq <= floor || seq <= used) return false
      used = seq
      return true
    },
    reset() {
      floor = sent
      used = sent
    },
  }
}
