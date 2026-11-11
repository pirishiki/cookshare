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
  /** 入力の中身（形は書いた画面だけが知っている） */
  form: unknown
}

export const DRAFT_KEY = 'cookshare.draft'
export const DRAFT_MISMATCH = '前に書いていた内容は別のアカウントのものなので、戻しませんでした'
/** 同じ人の預かりなのに、形がちがう・version がない（別の版の画面が預けたもの、壊れたもの）ので戻せない */
export const DRAFT_UNREADABLE = '前に書いていた内容を読み取れなかったので、戻せませんでした'

export function createDraftStore(storage: Storage) {
  // sessionStorage に書けなかったとき（容量いっぱいなど）の、この画面のメモリの預かり。
  // ログイン画面へ移ってログインし直すのは同じ画面の中なので、再読み込みしない限りこれで戻せる
  // （書けなかったからといって、書いていた入力を黙って捨てない）
  let memory: string | null = null

  /** 預ける。sessionStorage に書けなかったら、この画面のメモリに預けて false（再読み込みすると消える） */
  function save(d: Draft): boolean {
    const text = JSON.stringify(d)
    try {
      storage.setItem(DRAFT_KEY, text)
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
      text = storage.getItem(DRAFT_KEY)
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
      storage.removeItem(DRAFT_KEY)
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
