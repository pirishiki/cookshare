// ログイン画面へ移るときの入力の預かり（画面設計書 2.4 節）。
// 投稿・編集の入力を sessionStorage に預け、「預けた人の id」も一緒に持つ。
// 同じ人がログインしたときだけ戻し、別の人なら戻さずに捨てる。
export type Draft = {
  userId: number
  kind: 'new' | 'edit'
  recipeId?: number
  /** 編集：読んだときの version。ログイン後の保存はこの version で送る（黙って上書きしない） */
  version?: number
  /** 投稿：番号札（Idempotency-Key）。同じキーで送り直せるように */
  idempotencyKey?: string
  /** 結果が分からない失敗のあとの投稿の預かり：預けた時刻（ミリ秒）。6 日を過ぎた・時計が戻ったら番号札を使わない */
  savedAt?: number
  /**
   * 編集：投稿の送り直しで「前の送信がすでに保存されていて、中身がちがう」と分かったときの引き継ぎ（U3）。
   * 編集画面は、入力欄を自分の入力にして、読んだ内容を「先に保存された内容」として 409 と同じ 2 択で見せる
   */
  alreadySaved?: boolean
  /** 入力の中身（形は書いた画面だけが知っている） */
  form: unknown
}

export const DRAFT_KEY = 'cookshare.draft'
/**
 * 結果が分からない失敗のあとの投稿の預かり（画面設計書 2.4 節・U1〜U10）の置き場。
 * ログイン画面へ移るときの預かり（DRAFT_KEY）とは分けて持つ（編集の期限切れ・「投稿し直す」の預かりで、
 * 投稿の入力と番号札が黙って上書きされて消えないように）
 */
export const PENDING_POST_KEY = 'cookshare.pendingPost'
/** 預かりの期限：サーバーの番号札（7 日）より 1 日早く切る */
export const PENDING_MAX_AGE_MS = 6 * 24 * 60 * 60 * 1000
export const PENDING_EXPIRED = '前の投稿が保存されたか分かりません。一覧で確かめてから、もう一度「投稿する」を押してください'

/**
 * 預かりの番号札が、もう使えないか。どちらも安全な側（番号札を使わず「一覧で確かめてから」）に倒す。
 * - 預けた時刻から 6 日を過ぎた（6 日ちょうどはまだ使える）
 * - いまが預けた時刻より前（端末の時計が戻った。経った時間が分からない）
 * - 時刻が数として読めない（壊れた預かり）
 */
export function isPendingExpired(savedAt: unknown, now: number): boolean {
  if (typeof savedAt !== 'number' || !Number.isFinite(savedAt)) return true
  return now < savedAt || now - savedAt > PENDING_MAX_AGE_MS
}
export const DRAFT_MISMATCH = '前に書いていた内容は別のアカウントのものなので、戻しませんでした'
/** 同じ人の預かりなのに、形がちがう・version がない（別の版の画面が預けたもの、壊れたもの）ので戻せない */
export const DRAFT_UNREADABLE = '前に書いていた内容を読み取れなかったので、戻せませんでした'

/** slot：置き場の名前（ログイン画面へ移るときの預かりは DRAFT_KEY、投稿の預かりは PENDING_POST_KEY） */
export function createDraftStore(storage: Storage, slot: string = DRAFT_KEY) {
  // sessionStorage に書けなかったとき（容量いっぱいなど）の、この画面のメモリの預かり。
  // ログイン画面へ移ってログインし直すのは同じ画面の中なので、再読み込みしない限りこれで戻せる
  // （書けなかったからといって、書いていた入力を黙って捨てない）
  let memory: string | null = null

  /** 預ける。sessionStorage に書けなかったら、この画面のメモリに預けて false（再読み込みすると消える） */
  function save(d: Draft): boolean {
    const text = JSON.stringify(d)
    try {
      storage.setItem(slot, text)
      memory = null
      return true
    } catch {
      memory = text
      return false
    }
  }
  /** 預かっているものを読む（消さない）。形がおかしければ捨てて null */
  function peek(): Draft | null {
    let text: string | null
    try {
      text = storage.getItem(slot)
    } catch {
      text = null
    }
    if (text === null) text = memory
    if (text === null) return null
    try {
      const d = JSON.parse(text)
      if (d && typeof d === 'object' && typeof d.userId === 'number' && (d.kind === 'new' || d.kind === 'edit')) return d as Draft
    } catch {
      // 壊れた中身は下で捨てる
    }
    clear()
    return null
  }
  function clear() {
    memory = null
    try {
      storage.removeItem(slot)
    } catch {
      // 消せなくても、次に預けるときに上書きされる
    }
  }
  /** ログインしたとき：別の人の預かりなら捨てて true（「戻しませんでした」を出す）。同じ人なら残して false */
  function discardIfOtherUser(userId: number): boolean {
    const d = peek()
    if (!d || d.userId === userId) return false
    clear()
    return true
  }
  return { save, peek, clear, discardIfOtherUser }
}
export type DraftStore = ReturnType<typeof createDraftStore>
