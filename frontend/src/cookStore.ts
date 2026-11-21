// 第 3 段階 3-1「作ってみた」の、画面の部品の外（アプリ全体）で持つもの。
// - 送信中の旗：記録（POST /api/recipes/{id}/cooks）は「人 × レシピ」ごと、コツ（PUT /api/cooks/{id}/tip）は記録ごと。
//   詳細の画面を離れて戻ってきても（A→B→A）、送っている間は押せない（部品の中に持つと、作り直した部品が旗を知らずに 2 回送る）。
// - 番号札：「人 × レシピ」ごとに 1 つ。結果が分からない失敗のあとの押し直しは同じ札。成功（2xx）か、札が使えないと分かった（404）ら捨てる。
// - 預かり（sessionStorage の PENDING_COOK_KEY）：結果が分からない失敗・ログインの期限切れ・送っている間に離れたあとの失敗（F6）のとき、
//   番号札と入力（😅 の理由・メモ／コツは記録ごとに、その記録の番号と文）を預ける。開き直しても同じ札で送り直せる（F3）。置き場は投稿・編集の預かりと分ける。
//   期限は投稿の預かりと同じ（draft.ts の isPendingExpired。6 日・時計が戻ったら使わない）。
// 決まりの本体：docs/screen-design-stage3.md の 3 節（作ってみたの動き）・6 節の SC1〜SC3・SC7。
import { reactive } from 'vue'
import { isPendingExpired } from './draft'

export const PENDING_COOK_KEY = 'cookshare.pendingCook'
/** 失敗の理由のコード（この順で送る。サーバーの cookReasonCodes と同じ） */
export const COOK_REASONS = ['taste', 'moisture', 'heat', 'other'] as const
export type CookReason = (typeof COOK_REASONS)[number]

/**
 * 預けた記録の送信（番号札と、送ろうとした中身）。
 * sent：この札で一度でも送ったか（レビュー指摘 4）。送っていない書きかけ（送る前に離れた）は false＝サーバーに札がないので、
 * 期限の判定をせず、同じ札をそのまま使ってよい（何日たっても 2 件にならない）。送ったものは true（期限 6 日で札を使わない）
 */
export type PendingCookSend = { key: string; result: 'good' | 'fail'; reasons: CookReason[]; note: string; sent: boolean }
/** 預けるコツ 1 つ（どの記録へ送るか・書いた文） */
export type PendingTip = { cookId: number; body: string }
/**
 * 「人 × レシピ」ごとの預かり 1 件。tips：コツは記録ごと（記録の番号 → 文。2026-11-21 にユーザーが決定＝α の A）。
 * 1 つの欄にすると、送っている間に別の記録の成功の画面へ切りかわったとき、記録 2 の書きかけが記録 1 のコツを置きかえる（Opus のレビュー指摘 1）
 */
export type PendingCook = { userId: number; recipeId: number; savedAt: number; cook?: PendingCookSend; tips?: Record<number, string> }
/**
 * 預かりの形の版（レビュー指摘 9）。ちがう版は読まず、壊れたものとして「読み取れなかった」の一言を出す。
 * 2＝コツを記録ごと（tips）。1 と版なしは前の形（コツは 1 つの tip）として読み、書くときは 2 にする
 */
export const PENDING_COOK_VERSION = 2
/** 記録の番号として読める文字（JSON のキーは文字。1 以上の整数だけ） */
const isCookIdKey = (k: string) => /^[1-9][0-9]{0,15}$/.test(k) && Number.isSafeInteger(Number(k))

const slotOf = (userId: number, recipeId: number) => `${userId}:${recipeId}`

/**
 * 1 件の形を確かめる。持ち主とレシピ・版が読めなければ entry は null（壊れた 1 件）。
 * 記録（cook）かコツ（tip）の片方だけが読めないときは、読める方を返し、partBroken＝true（黙って捨てずに一言を出すため）
 */
function readEntry(x: unknown): { entry: PendingCook | null; partBroken: boolean } {
  const none = { entry: null, partBroken: false }
  if (!x || typeof x !== 'object') return none
  const e = x as Record<string, any>
  if (typeof e.userId !== 'number' || typeof e.recipeId !== 'number') return none
  // 版：2（いまの形）・1 と版なし（前の形。コツは tip の 1 つ）だけ読む。ほかは壊れた 1 件
  if (e.v !== undefined && e.v !== 1 && e.v !== PENDING_COOK_VERSION) return none
  const oldShape = e.v !== PENDING_COOK_VERSION
  const out: PendingCook = { userId: e.userId, recipeId: e.recipeId, savedAt: typeof e.savedAt === 'number' ? e.savedAt : NaN }
  let partBroken = false
  const c = e.cook
  if (c !== undefined) {
    if (c && typeof c === 'object' && typeof c.key === 'string' && c.key !== '' && (c.result === 'good' || c.result === 'fail')) {
      out.cook = {
        key: c.key,
        result: c.result,
        reasons: Array.isArray(c.reasons) ? COOK_REASONS.filter((r) => c.reasons.includes(r)) : [],
        note: typeof c.note === 'string' ? c.note : '',
        // sent がない古い版は「送った」として読む（安全側：期限を当てる）
        sent: c.sent !== false,
      }
    } else partBroken = true
  }
  const tips: Record<number, string> = {}
  if (oldShape) {
    // 前の形：コツは 1 つ（tip: { cookId, body }）。記録ごとの形に読みかえる
    const t = e.tip
    if (t !== undefined) {
      if (t && typeof t === 'object' && typeof t.cookId === 'number' && Number.isInteger(t.cookId) && t.cookId > 0 && typeof t.body === 'string') {
        tips[t.cookId] = t.body
      } else partBroken = true
    }
  } else if (e.tips !== undefined) {
    // いまの形：記録の番号 → 文。読めない 1 つ（番号でないキー・文でない値）は捨てて、印をつける（読める記録のコツは残す）
    if (e.tips && typeof e.tips === 'object' && !Array.isArray(e.tips)) {
      for (const [k, b] of Object.entries(e.tips as Record<string, unknown>)) {
        if (isCookIdKey(k) && typeof b === 'string') tips[Number(k)] = b
        else partBroken = true
      }
    } else partBroken = true
  }
  if (Object.keys(tips).length > 0) out.tips = tips
  return { entry: out.cook || out.tips ? out : null, partBroken }
}
/** 預かりに「人が書いたもの」（理由・メモ・コツ）があるか。番号札だけ（😋）のものは、別の人に捨てても「戻しませんでした」と言わない */
const hasWriting = (e: PendingCook) => !!e.tips || (!!e.cook && (e.cook.note !== '' || e.cook.reasons.length > 0 || e.cook.result === 'fail'))

export function createCookStore(storage: Storage, randomId: () => string) {
  // ---- アプリ全体の旗（メモリ） ----
  const live = reactive({
    /** 記録を送っている「人:レシピ」 */
    sending: new Set<string>(),
    /** コツを送っている記録の番号 */
    tipSending: new Set<number>(),
    /** 送っている間に離れた画面が、失敗のあと入力を預けた回数（いま同じ詳細を開いている画面が、これを見て開き直す。F6） */
    restored: 0,
  })
  /** 使っている番号札（「人:レシピ」→ 札）。成功・404 で捨てる。開き直したあとは預かりから戻す */
  const keys = new Map<string, string>()
  /**
   * この画面（アプリ）で記録が確かになった、いちばん新しい記録の番号（「人:レシピ」→ 番号）。どの画面で返事を受けても入れる
   * （送っている間に開いた画面の詳細の myLast は古いことがあるので、いまの記録はこれと myLast の新しいほう。再レビュー指摘 5）
   */
  const made = new Map<string, number>()

  // ---- 預かり（sessionStorage。書けなければこの画面のメモリ。draft.ts の createSlot と同じ考え方） ----
  let memory: string | null = null
  let broken = false
  const read = (): Record<string, unknown> => {
    let text: string | null = memory
    if (text === null) {
      try {
        text = storage.getItem(PENDING_COOK_KEY)
      } catch {
        text = null
      }
    }
    if (text === null) return {}
    try {
      const v = JSON.parse(text)
      if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>
    } catch {
      // 下で捨てる
    }
    // 全体が壊れていた：捨てるが、黙って捨てない（ログインのあと・詳細を開いたとき「読み取れなかった」を出す）
    writeAll({})
    broken = true
    return {}
  }
  /** 書く。sessionStorage に書けたら true（空にしたときも true） */
  function writeAll(all: Record<string, unknown>): boolean {
    if (Object.keys(all).length === 0) {
      memory = null
      try {
        storage.removeItem(PENDING_COOK_KEY)
      } catch {
        // 消せなくても、次に書くときに上書きされる
      }
      return true
    }
    const text = JSON.stringify(all)
    try {
      storage.setItem(PENDING_COOK_KEY, text)
      memory = null
      return true
    } catch {
      memory = text
      return false
    }
  }

  function get(userId: number, recipeId: number): PendingCook | null {
    const all = read()
    const k = slotOf(userId, recipeId)
    if (!(k in all)) return null
    const { entry: e, partBroken } = readEntry(all[k])
    // 形が読めない・版がちがう・持ち主かレシピがちがう：捨てて、壊れた印をつける（黙って捨てない）
    if (!e || e.userId !== userId || e.recipeId !== recipeId) {
      delete all[k]
      writeAll(all)
      broken = true
      return null
    }
    if (partBroken) {
      // 片方（記録かコツ）だけ壊れていた：読める方は残し、壊れた方は捨てて、印をつける（レビュー指摘 9）
      broken = true
      all[k] = { v: PENDING_COOK_VERSION, ...e }
      writeAll(all)
    }
    return e
  }
  /**
   * 預ける（同じ「人:レシピ」の欄だけ差しかえる）。cook は渡したら置きかえ、null なら消す。
   * tip は、その記録のコツだけを置きかえる（ほかの記録のコツには触らない）。dropTip は、その記録のコツだけを消す。sessionStorage に書けたら true。
   * exactSent：sent を渡したとおりに書く（確かな失敗＝サーバーは札を記録していない、と分かったときだけ。
   * ふつうは、一度送った札を、あとの書きかけの書き直し〔sent: false〕で「送っていない」に戻さない）
   */
  function put(
    userId: number,
    recipeId: number,
    part: { cook?: PendingCookSend | null; tip?: PendingTip; dropTip?: number },
    now: number,
    opts: { exactSent?: boolean } = {},
  ): boolean {
    const all = read()
    const k = slotOf(userId, recipeId)
    const cur = k in all ? readEntry(all[k]).entry : null
    const sameKey = !!cur?.cook && !!part.cook && cur.cook.key === part.cook.key
    let cook = part.cook === undefined ? cur?.cook : (part.cook ?? undefined)
    // 一度送った札は、あとの書きかけの書き直し（sent: false）で「送っていない」に戻さない
    if (cook && part.cook && sameKey && cur?.cook?.sent && !opts.exactSent) cook = { ...cook, sent: true }
    // 預けた時刻＝期限を数え始める時刻。期限を延ばさない：同じ札で、すでに「送った」なら、その時刻のまま。
    // 送っていない書きかけ（期限を数えない）が初めて送られたときは、送った時刻から数える（レビュー指摘 4）。札を新しくしたら、時刻も新しく
    const keepTime = cur && (part.cook === undefined || (sameKey && !(cook?.sent && !cur.cook?.sent)))
    const next: PendingCook & { v: number } = { v: PENDING_COOK_VERSION, userId, recipeId, savedAt: keepTime && cur ? cur.savedAt : now }
    // コツ：記録ごとに置きかえ・消す（いまの預かりの写しを直す）
    const tips: Record<number, string> = { ...(cur?.tips ?? {}) }
    if (part.dropTip !== undefined) delete tips[part.dropTip]
    if (part.tip) tips[part.tip.cookId] = part.tip.body
    if (cook) next.cook = cook
    if (Object.keys(tips).length > 0) next.tips = tips
    if (next.cook || next.tips) all[k] = next
    else delete all[k]
    return writeAll(all)
  }

  return {
    live,
    /** 記録を送っているか（この人・このレシピ） */
    isSending: (userId: number, recipeId: number) => live.sending.has(slotOf(userId, recipeId)),
    setSending(userId: number, recipeId: number, on: boolean) {
      if (on) live.sending.add(slotOf(userId, recipeId))
      else live.sending.delete(slotOf(userId, recipeId))
    },
    isTipSending: (cookId: number) => live.tipSending.has(cookId),
    setTipSending(cookId: number, on: boolean) {
      if (on) live.tipSending.add(cookId)
      else live.tipSending.delete(cookId)
    },
    /** いま使う番号札（なければ作る）。結果が分からない失敗のあとの押し直し・開き直しのあとも、同じ札を返す */
    keyFor(userId: number, recipeId: number): string {
      const k = slotOf(userId, recipeId)
      let key = keys.get(k)
      if (!key) {
        key = randomId()
        keys.set(k, key)
      }
      return key
    },
    /** 預かりから戻した札を使う（メモリにまだ札がないときだけ。メモリの札のほうが新しい） */
    adoptKey(userId: number, recipeId: number, key: string) {
      const k = slotOf(userId, recipeId)
      if (!keys.has(k)) keys.set(k, key)
    },
    /** 札を捨てる（成功・404・期限切れ）。いまの札が渡した札のときだけ（別の押下で新しくなった札は捨てない） */
    dropKey(userId: number, recipeId: number, key: string) {
      const k = slotOf(userId, recipeId)
      if (keys.get(k) === key) keys.delete(k)
    },
    /** 記録が確かになった（成功の返事）。番号が大きいほうを残す（同じ札の送り直しの 200 は前の記録＝小さい番号） */
    noteMade(userId: number, recipeId: number, cookId: number) {
      const k = slotOf(userId, recipeId)
      if ((made.get(k) ?? 0) < cookId) made.set(k, cookId)
    },
    lastMade: (userId: number, recipeId: number): number | null => made.get(slotOf(userId, recipeId)) ?? null,
    get,
    put,
    /** 預かりの記録の送信を外す（成功・404）。預かりの札が渡した札のときだけ（新しく開いた画面が別の札で預け直していたら触らない） */
    dropPendingCook(userId: number, recipeId: number, key: string, now: number) {
      const e = get(userId, recipeId)
      if (e?.cook && e.cook.key === key) put(userId, recipeId, { cook: null }, now)
    },
    /**
     * 預かりの記録を「送った」にする（送っている間に人が変わり、結果が分からない返事が来た。B1）。
     * 預かりの札が渡した札のときだけ（新しく開いた画面が別の札で預け直していたら触らない）
     */
    markPendingSent(userId: number, recipeId: number, key: string, now: number) {
      const e = get(userId, recipeId)
      if (e?.cook && e.cook.key === key && !e.cook.sent) put(userId, recipeId, { cook: { ...e.cook, sent: true } }, now)
    },
    /**
     * 預かりのコツを外す（成功）。同じ記録で、文が bodies のどれかのときだけ（送った文・いまの欄の文。あとから直して、まだ送っていない文は消さない）。
     * bodies を渡さないときは、文に関係なく、その記録のコツを外す（404＝記録かレシピが消えた。レビュー指摘 3）
     */
    dropPendingTip(userId: number, recipeId: number, cookId: number, now: number, bodies?: string[]) {
      const body = get(userId, recipeId)?.tips?.[cookId]
      if (body !== undefined && (!bodies || bodies.includes(body))) put(userId, recipeId, { dropTip: cookId }, now)
    },
    /** 預かりの札が期限切れか（6 日・時計が戻った・時刻が読めない）。一度も送っていない書きかけは切れない（サーバーに札がない） */
    expired: (e: PendingCook, now: number) => !!e.cook?.sent && isPendingExpired(e.savedAt, now),
    /** sessionStorage に入っているか（false＝書けずに、この画面のメモリだけ） */
    persisted: () => memory === null,
    /**
     * ログインしたとき：別の人の預かりを全部捨てる。人が書いたもの（理由・メモ・コツ）を捨てたら true（「戻しませんでした」を出す）。
     * 持ち主の分からない壊れた 1 件は、壊れた印にする。メモリの札も、別の人のものは捨てる
     */
    discardIfOtherUser(userId: number): boolean {
      const all = read()
      let other = false
      let changed = false
      for (const k of Object.keys(all)) {
        const e = readEntry(all[k]).entry
        if (e && e.userId === userId) continue
        delete all[k]
        changed = true
        if (!e) broken = true
        else if (hasWriting(e)) other = true
      }
      if (changed) writeAll(all)
      for (const k of [...keys.keys()]) if (!k.startsWith(`${userId}:`)) keys.delete(k)
      return other
    },
    /** 壊れた中身を捨てたことがあれば true を返し、印を消す（一言を 1 回だけ出す） */
    takeBroken(): boolean {
      const b = broken
      broken = false
      return b
    },
  }
}
export type CookStore = ReturnType<typeof createCookStore>
