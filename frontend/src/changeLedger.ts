// 変わったものの台帳（決まりの本体は docs/change-ledger.md。2026-11-30、4-1 の C-F3・F4・ユーザー決定 B）。
// 送っている間に移った画面の読み込みが、サーバーで変更より先に読まれると、変更の成功のあとに古い中身で届く。
// そこで、変える道は返事のあとに「何が変わったか（鍵）」の合図を出し、読む画面は自分の鍵と重なる合図で静かに読み直す。
// このファイルの上半分は純粋な部品（全マスは src/changeLedger.test.ts）。
import { markRaw, onBeforeUnmount, watch } from 'vue'
import { ApiError, SessionExpiredError, type CallOptions } from './session'
import { isUncertain } from './saveError'
import type { CookShare } from './context'
import { raiseSignal } from './listSignal'
import { PHOTO_RETRY_WAITS_MS } from './photoRetry'
import { LIST_KEY, LIST_KIDS_PREFIX, PHOTO_PREFIX, roadKeys, type RoadCtx } from './changeKeys'
import { takeFocusTicket, type FocusTicket } from './focus'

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
/** 合図 1 回分。owner＝その合図を自分の表示に当てた読み手の札（その読み手は受けない。離れていれば null） */
export type ChangeItem = { keys: readonly string[]; owner: object | null }
/** 合図。n＝回数、items＝積んだ合図（新しいものが後ろ・最大 CHANGE_KEEP）、total＝これまでに積んだ数（減らない） */
export type ChangeSignal = { n: number; items: ChangeItem[]; total: number }
export const CHANGE_KEEP = 200

export function emptyChanges(): ChangeSignal {
  return { n: 0, items: [], total: 0 }
}
/** 合図を 1 回積む。鍵のない合図は積まない（読み手に何も起こさないので、回数も進めない） */
export function raiseChange(sig: ChangeSignal, item: ChangeItem): void {
  if (item.keys.length === 0) return
  // 札は markRaw で積む（合図の置き場は reactive なので、そのままだと読み出すとき代理に包まれ、読み手の札と === で比べられない）
  sig.items.push({ keys: [...item.keys], owner: item.owner === null ? null : markRaw(item.owner) })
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
  const mineItems = items.filter((i) => i.owner !== me)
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

// ================================================================ ここから Vue へのつなぎ（全部の出口は src/changeLedger-vue.test.ts）

/** 結果が分からないときに台帳の合図を出し直す時刻（返事のあとから。rereadListAfter の 5 秒・15 秒と同じ。LG4） */
export const CHANGE_LATER_MS = [5_000, 15_000] as const

/** 鍵から、一覧への橋の番号（listkids:）・写真の番号（photo:）を取り出す。読めない番号は捨てる */
function numbersOf(keys: readonly string[], prefix: string): number[] {
  return keys.filter((k) => k.startsWith(prefix)).map((k) => Number(k.slice(prefix.length))).filter((n) => Number.isSafeInteger(n) && n >= 1)
}

/**
 * 合図を出す（5.1 節の表。7 節の橋）。outcome が none なら何もしない。
 * 台帳には、一覧・写真の橋の鍵を除いた鍵を積む。一覧（list・listkids）は、成功なら notifyList、分からないなら rereadListAfter に渡す。
 * 写真（photo）は、成功でも分からないでも、すぐ photoSignal に出す（分からないときの 5 秒・15 秒は rereadListAfter が出す）。
 * 分からないときは、台帳の合図も 5 秒・15 秒あとに出し直す（アプリを外したら出さない＝cs.later）。
 * write の外で呼んでよいのは、src/change-ledger-static.test.ts の一覧に載せた所だけ
 */
export function emitChange(cs: CookShare, keys: readonly string[], outcome: ChangeOutcome, e?: unknown, owner: object | null = null): void {
  if (outcome === 'none') return
  const kids = numbersOf(keys, LIST_KIDS_PREFIX)
  const photos = numbersOf(keys, PHOTO_PREFIX)
  const listy = keys.includes(LIST_KEY) || kids.length > 0
  const ledgerKeys = keys.filter((k) => k !== LIST_KEY && !k.startsWith(LIST_KIDS_PREFIX) && !k.startsWith(PHOTO_PREFIX))
  raiseChange(cs.changes, { keys: ledgerKeys, owner })
  if (photos.length > 0) raiseSignal(cs.photoSignal, photos)
  if (outcome === 'changed') {
    if (listy) cs.notifyList(kids)
    return
  }
  if (listy || photos.length > 0) cs.rereadListAfter(e, kids, photos)
  if (ledgerKeys.length === 0) return
  // 出し直しには当てた読み手を付けない：送った画面も、あとでサーバーが済ませた中身を読み直す（再レビュー 1 回目の R1）
  for (const ms of CHANGE_LATER_MS) cs.later(ms, () => raiseChange(cs.changes, { keys: ledgerKeys, owner: null }))
}

/**
 * 変える道を送る（cs.session.call を直接呼ばない。src/change-ledger-static.test.ts が止める）。
 * 返事の結果で合図を出し（outcomeOf）、返事・エラーはそのまま返す（画面の扱いは今までどおり呼ぶ側）。
 * appliedBy：返事が届いた時点で、その結果を自分の表示に当てる読み手の札（useChangeReread の token）を返す。離れていれば null。
 * manual：合図を出さず、送るだけ（呼ぶ側が emitChange で出す）。合図の時点・中身を画面の決まりで決める道（削除＝削除の合図と同じ瞬間に出す・
 * 写真＝photo-design.md の 5.4 節の表）だけが使う。使ってよい所は src/change-ledger-static.test.ts の MANUAL_ALLOWED
 */
export async function write<T = unknown>(
  cs: CookShare,
  road: RoadCtx,
  method: 'PUT' | 'POST' | 'DELETE',
  path: string,
  opts: CallOptions = {},
  appliedBy?: () => object | null,
  manual?: 'manual',
): Promise<{ status: number; data: T }> {
  const keys = roadKeys(road)
  let res: { status: number; data: T }
  try {
    res = await cs.session.call<T>(method, path, opts)
  } catch (e) {
    // 結果が分からないときも、すぐの合図には当てた読み手を付ける（送った画面は「分かりません」の一言と行をそのまま出す＝SC102）。
    // 5 秒・15 秒の出し直しには付けない（emitChange）：あとでサーバーが済ませていれば、送った画面も少しあとに正しい中身になる
    // （2026-11-30、再レビュー 1 回目の R1・ユーザー決定 A）
    if (manual === undefined) emitChange(cs, keys, outcomeOf({ ok: false, error: e }), e, appliedBy?.() ?? null)
    throw e
  }
  if (manual === undefined) emitChange(cs, keys, 'changed', undefined, appliedBy?.() ?? null)
  return res
}

/**
 * 読む画面の部品（5.2 節）。keys は、いま分かっている自分の鍵（読めた中身から決める。changeKeys.ts の screenKeys）。
 * reread は静かな読み直し 1 回：返事を使う前に accept(seq) を確かめ、もう一度やる意味があるときだけ 'failed' を返す
 * （読めた・離れた・削除されていた は 'done'）。画面は、読み込みを始めるとき started()、返事が来たら loaded(読めたか) を呼ぶ。
 * 失敗した読み直しは、PHOTO_RETRY_WAITS_MS（5 秒・そのまた 10 秒）でやり直す。新しい読み直し・始め直し・離れたら、待ちはやめる
 */
export function useChangeReread(o: { cs: CookShare; keys: () => readonly string[]; reread: (seq: number) => Promise<'done' | 'failed'> }) {
  const r = newReader()
  const token = {}
  const gate = createRereadGate()
  let seen = o.cs.changes.total
  let timer: ReturnType<typeof setTimeout> | undefined
  let chain = 0 // 読み直しの続き物の番号（新しい読み直し・始め直しで進める。古い続き物はやり直さない）
  const stopWait = () => {
    clearTimeout(timer)
    timer = undefined
  }
  async function attempt(myChain: number, failures: number) {
    const result = await o.reread(gate.send())
    if (r.phase !== 'ready' || myChain !== chain || result !== 'failed' || failures >= PHOTO_RETRY_WAITS_MS.length) return
    timer = setTimeout(() => void attempt(myChain, failures + 1), PHOTO_RETRY_WAITS_MS[failures])
  }
  function rereadNow() {
    stopWait()
    void attempt(++chain, 0)
  }
  watch(
    () => o.cs.changes.n,
    () => {
      const { items, lost } = freshChanges(o.cs.changes, seen)
      seen = o.cs.changes.total
      if (readerOnChange(r, items, lost, o.keys, token) === 'reread') rereadNow()
    },
  )
  onBeforeUnmount(() => {
    readerLeave(r)
    chain++
    stopWait()
  })
  return {
    /** この読み手の札（write の appliedBy に渡すと、その合図を受けない） */
    token,
    started() {
      readerStart(r)
      gate.reset()
      chain++
      stopWait()
    },
    loaded(ok: boolean) {
      if (readerOnLoaded(r, ok, o.keys)) rereadNow()
    },
    accept: (seq: number) => gate.accept(seq),
  }
}

/**
 * 先頭から読み直す一覧の画面（コツ・マイ記録・人の一覧）の静かな読み直しの共通の部品（docs/change-ledger.md の 5.2 節。
 * 2026-11-30、再レビュー 2 回目：画面ごとに書き足していて、追い越しの結果を捨てる・印の控えを取らない、がばらついたため 1 つにした）。
 * - 先頭からの読み込みが前の返事を追い越して捨てるので、読み手はいつも表示中（読み込み中に合図が来ても、すぐ読み直してよい）
 * - canReread が偽（読み込めない画面・まだ見せていないタブ・ログアウト中など）なら読み直さない
 * - 読み直すたびに、欄（scope）の中の印の控えを取って reload に渡す（行が消えて印が失われたときだけ、画面が決めた行き先へ移す＝focus.ts の focusAfter）
 * - reload は静かに読む 1 回（失敗したら表示を触らず 'failed'。追い越されたあとの読み直し直しの結果も、捨てずにそのまま返す）。'failed' なら 5 秒・10 秒でやり直す
 * - 見ている対象が替わった（人の一覧の :id・種類、コツの欄の人）ときは restart() を呼ぶ：前の対象のやり直しの待ちをやめる
 *   （呼ばないと、前の対象の 5 秒・10 秒のやり直しが、新しい対象を余分に 1 回読む。再レビュー 3 回目の R-9）
 * - 追い越しの判定は、画面の loadHead の世代（新しい読み込みが古い返事を捨てる）が持つので、useChangeReread の accept（読み直しの番号の札）は使わない
 *   （再レビュー 3 回目の R-10。reload は番号を受けない）
 */
export function useListReread(o: { cs: CookShare; keys: () => readonly string[]; canReread: () => boolean; scope: () => Element | null; reload: (ticket: FocusTicket) => Promise<'done' | 'failed'> }) {
  const reader = useChangeReread({
    cs: o.cs,
    keys: o.keys,
    reread: async () => (o.canReread() ? o.reload(takeFocusTicket(o.scope())) : 'done'),
  })
  const restart = () => {
    reader.started()
    reader.loaded(true)
  }
  restart()
  return { token: reader.token, restart }
}
