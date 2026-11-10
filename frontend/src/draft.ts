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

export function createDraftStore(storage: Storage) {
  /** 預ける。預けられなかったら false（容量いっぱい・保存禁止のブラウザ） */
  function save(d: Draft): boolean {
    try {
      storage.setItem(DRAFT_KEY, JSON.stringify(d))
      return true
    } catch {
      return false
    }
  }
  /** 預かっているものを読む（消さない）。形がおかしければ捨てて null */
  function peek(): Draft | null {
    let text: string | null
    try {
      text = storage.getItem(DRAFT_KEY)
    } catch {
      return null
    }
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
