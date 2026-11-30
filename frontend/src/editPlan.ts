// 編集（EditView）の預かりを「どうするか」を決める 1 か所（2026-11-30、4-1 の C-F6c。投稿の postPlan.ts・作ってみたの cookPlan.ts と同じ形）。
// 画面は、出来事（返事・タブが隠れた・入力を直した・開いた・開いたら削除されていた）と、いまの状態を渡し、ここが返す計画を当てはめるだけにする。
// ここは画面にも保存先にも触らない（純粋な関数）。決まりの本体は docs/screen-design.md の 2.4 節（U13 の編集の預かり・ログイン画面へ移るときの預かり・
// タブが隠れたとき・閉じるときの書きかけの預かり）。全マスの表は src/editPlan-matrix.test.ts。預かりに当てはめる所は、画面の表
// （edit-hidden-matrix・uncertain*.test.ts など）が確かめる

import { ApiError, SessionExpiredError } from './session'
import { isUncertain } from './saveError'

/**
 * 保存の返事の分け方。ok＝2xx（と、409 でも先に保存された内容が送った内容と同じ）／uncertain＝結果が分からない／expired＝札切れ（取り直しもだめ）／
 * forbidden＝403（編集できない）／gone＝404（先に削除されていた）／refused＝それ以外の確かな失敗（409 の食いちがい・400 など）
 */
export type EditOutcome = 'ok' | 'uncertain' | 'expired' | 'forbidden' | 'gone' | 'refused'
/** 保存の失敗の返事を分ける（2026-12-01、C-F6 のレビューの推奨 R1。409 で先に保存された内容が同じ＝成功は、画面が先に見分けて ok にする） */
export function editFailureOf(e: unknown): EditOutcome {
  if (isUncertain(e)) return 'uncertain'
  if (e instanceof SessionExpiredError) return 'expired'
  if (e instanceof ApiError && e.status === 403) return 'forbidden'
  if (e instanceof ApiError && e.status === 404) return 'gone'
  return 'refused'
}
/** alive＝まだこの画面（同じ読み込み）にいる。pendingExists＝このレシピの編集の預かりが、もうある。owned＝送った人が分かる */
/** hiddenOnly＝送っている間に隠れて預けていて、送る前の預かりはなかった（投稿の postPlan.ts と同じ） */
export type EditReplyNow = { outcome: EditOutcome; alive: boolean; pendingExists: boolean; owned: boolean; hiddenOnly: boolean }
/**
 * undoHide：送っている間に隠れて書いた預かりを、送る前に戻す（確かな失敗・札切れ）。keepUnsent：戻すとき、送る前の預かりがなくても外さず、
 * 送った中身を付けない「送っていない書きかけ」として残す（離れた画面の入力は、もう預かりにしか残っていない。2026-12-01、M1・ユーザー決定 A。403 は空にする）。
 * write：送った中身つきで預ける（結果が分からない。画面にいればいまの入力、離れていれば送った時点の控え）。
 * drop：key＝このレシピの預かりを空にする／ifUnchanged＝離れた画面の後始末として空にする（新しく開いた画面が直していたら空にしない。比べるのは受付 stash.ts＝screen-design.md の 2.4 節「預かりの受付（離れた画面の後始末）」）。
 * login：直しかけと読んだ version を預けてログイン画面へ（札切れ。画面にいるときだけ）
 */
export type EditReplyPlan = { undoHide: boolean; keepUnsent: boolean; write: boolean; drop: 'none' | 'key' | 'ifUnchanged'; login: boolean }
const REPLY_NONE: EditReplyPlan = { undoHide: false, keepUnsent: false, write: false, drop: 'none', login: false }

export function planEditReply(s: EditReplyNow): EditReplyPlan {
  switch (s.outcome) {
    case 'ok':
      // 保存できた：このレシピの預かりは空にする（離れていたら、新しく開いた画面の直しは消さない）
      return { ...REPLY_NONE, drop: s.alive ? 'key' : 'ifUnchanged' }
    case 'uncertain':
      // 結果が分からない：入力と送った中身を預ける（開き直すと戻る。U13）。離れていて、このレシピの預かりがもうあれば書きかえない
      return { ...REPLY_NONE, write: s.owned && (s.alive || !s.pendingExists) }
    case 'expired':
      return { ...REPLY_NONE, undoHide: true, keepUnsent: !s.alive && s.hiddenOnly, login: s.alive }
    case 'forbidden':
      // 編集できないと確か：預かりは空にする（離れていても。U13）
      return { ...REPLY_NONE, undoHide: true, drop: 'key' }
    case 'gone':
      // 先に削除されていた：画面にいれば預かりを空にする（入力は画面に残る）。離れていたら外さない
      // （入力はもう預かりにしか残っていない。次に開くと 404 になり、入力を戻して「削除されました」を出し、そこで空にする）
      return { ...REPLY_NONE, undoHide: true, keepUnsent: !s.alive && s.hiddenOnly, drop: s.alive ? 'key' : 'none' }
    case 'refused':
      return { ...REPLY_NONE, undoHide: true, keepUnsent: !s.alive && s.hiddenOnly }
  }
}

/** タブが隠れた・閉じるときの状態（deleted＝「このレシピは削除されました」の状態。asLoaded＝入力が読んだ内容のまま） */
export type EditHideNow = { owned: boolean; ready: boolean; deleted: boolean; otherUser: boolean; sending: boolean; held: boolean; asLoaded: boolean }
/** none／whileSending＝送った中身つきで預ける／write＝いまの入力を預ける（預けていなければ、送っていない書きかけとして） */
export type EditHidePlan = 'none' | 'whileSending' | 'write'
export function planEditHide(s: EditHideNow): EditHidePlan {
  // 別の人がログインしている：開いた人の預かりに触らない。削除されたレシピの預かりは戻す先がないので作らない
  if (!s.owned || !s.ready || s.deleted || s.otherUser) return 'none'
  if (s.sending) return 'whileSending'
  // 預けていなければ、入力があるときだけ書く
  if (!s.held && s.asLoaded) return 'none'
  return 'write'
}

/** 預けているあいだに入力を直したときの状態（heldUnsent＝いまの預かりが、送った中身も U3 の引き継ぎの印もない書きかけ） */
export type EditFormNow = { held: boolean; sending: boolean; ready: boolean; deleted: boolean; heldUnsent: boolean; asLoaded: boolean }
export type EditFormPlan = 'none' | 'drop' | 'write'
export function planEditForm(s: EditFormNow): EditFormPlan {
  if (!s.held || s.sending || !s.ready || s.deleted) return 'none'
  // 送っていない書きかけのまま、読んだ内容に戻した：中身のない預かりを残さない（送った中身のある預かりは残す）
  if (s.heldUnsent && s.asLoaded) return 'drop'
  return 'write'
}

/** 開いたときの ①（このレシピの編集の、ログイン画面へ移る前の預かり）。present＝ある。readable＝入力と version が読める */
export type EditDraftNow = { present: boolean; sameUser: boolean; readable: boolean }
/** mismatch＝別のアカウント：戻さない、一言／restore＝戻す／unreadable＝読めない：戻せなかったと伝える。clear：あれば必ず空にする */
export type EditDraftPlan = { action: 'none' | 'mismatch' | 'restore' | 'unreadable'; clear: boolean }
export function planEditDraft(s: EditDraftNow): EditDraftPlan {
  if (!s.present) return { action: 'none', clear: false }
  return { action: !s.sameUser ? 'mismatch' : s.readable ? 'restore' : 'unreadable', clear: true }
}

/**
 * 開いたときの ②（結果が分からない失敗のあとの、このレシピの編集の預かり。U13。期限はない）。present＝ある（① で U3 の引き継ぎを戻したときは見ない）。
 * otherOwner＝持ち主が読めて、別の人。readable＝形が読める。restoredDraft＝① で直しかけを戻した（その続き）。
 * sameAsLoaded＝預かりの入力が、いま読んだ内容と同じ（前の送信が保存済み）。alreadySaved＝U3 の引き継ぎ
 */
export type EditPendingNow = { present: boolean; otherOwner: boolean; readable: boolean; restoredDraft: boolean; sameAsLoaded: boolean; alreadySaved: boolean }
/**
 * mismatch＝別の人のもの：捨てて一言／unreadable＝読めない：捨てて、戻せなかったと伝える／continue＝① の続き（入力は ① のもの、預かりは続けて使う）／
 * drop＝保存済みの内容と同じ：戻さず空にする（期限がないので、残すと戻り続ける）／restoreAlreadySaved＝U3：入力を戻し、いま読んだ内容と 2 択／restore＝戻す
 */
export type EditPendingPlan = 'none' | 'mismatch' | 'unreadable' | 'continue' | 'drop' | 'restoreAlreadySaved' | 'restore'
export function planEditPending(s: EditPendingNow): EditPendingPlan {
  if (!s.present) return 'none'
  if (s.otherOwner) return 'mismatch'
  if (!s.readable) return 'unreadable'
  if (s.restoredDraft) return 'continue'
  if (s.sameAsLoaded) return 'drop'
  return s.alreadySaved ? 'restoreAlreadySaved' : 'restore'
}

/**
 * 開いたら削除されていた（読み込みの 404）。pending：② の預かり（owner＝持ち主が same・other・unknown〔読めない〕、readable）。draft：このレシピの ①
 * （sameUser・readable）。① があれば ① を戻す（新しいほう）。② は 404 なので、あれば必ず空にする（入力は黙って消さず画面に残す）
 */
export type EditDeletedNow = {
  pending: null | { owner: 'same' | 'other' | 'unknown'; readable: boolean }
  draft: null | { sameUser: boolean; readable: boolean }
}
/** show：none＝戻さない（ふつうの「見つかりません」）／pending・draft＝その入力で「このレシピは削除されました」の状態にする。notice：出す一言 */
export type EditDeletedPlan = { dropPending: boolean; clearDraft: boolean; show: 'none' | 'pending' | 'draft'; notice: 'none' | 'mismatch' | 'unreadable' }
export function planEditDeleted(s: EditDeletedNow): EditDeletedPlan {
  const dropPending = s.pending !== null
  const pendingOk = s.pending !== null && s.pending.owner === 'same' && s.pending.readable
  if (s.draft) {
    const notice = !s.draft.sameUser ? 'mismatch' : !s.draft.readable ? 'unreadable' : 'none'
    if (notice === 'none') return { dropPending, clearDraft: true, show: 'draft', notice }
    // ① が使えない（別の人・読めない）：② が自分の読める預かりなら、② で戻す（② は空にするので、戻さないと入力が黙って消える。
    // 2026-12-01、C-F6 のレビューの推奨 R3）。① の一言は出す
    return { dropPending, clearDraft: true, show: pendingOk ? 'pending' : 'none', notice }
  }
  if (!s.pending) return { dropPending, clearDraft: false, show: 'none', notice: 'none' }
  if (s.pending.owner !== 'same') return { dropPending, clearDraft: false, show: 'none', notice: s.pending.owner === 'other' ? 'mismatch' : 'unreadable' }
  if (!s.pending.readable) return { dropPending, clearDraft: false, show: 'none', notice: 'unreadable' }
  return { dropPending, clearDraft: false, show: 'pending', notice: 'none' }
}

// ---------------------------------------------------------------- ログイン画面へ移る・投稿し直す（2026-12-01、C-F6 のレビューの推奨 R2）

/**
 * 札切れでログイン画面へ（保存の返事）。owned＝開いた人が分かる（直しかけと読んだ version を ① に預ける）。
 * 移ったあと（stayed＝ログアウトを押したあとの窓でなく、移れずにこの画面に残った）：預けた ① を外す（入力は画面に残っている）
 */
export function planEditLogin(s: { owned: boolean }): { save: boolean } {
  return { save: s.owned }
}
export function planEditLoginStayed(s: { byLogout: boolean; stayed: boolean }): boolean {
  return !s.byLogout && s.stayed
}

/**
 * 「新しいレシピとして投稿し直す」で預けた ① の後始末。navFailed＝投稿画面へ移れなかった（この画面に残った）。
 * leftTo＝部品が外れたときの行き先（投稿画面・ログイン画面なら ① を残す。それ以外へ移ったら、あとの投稿画面に急に出さないよう捨てる）
 */
export function planEditRepost(s: { reposting: boolean; navFailed: boolean; leftTo: 'new' | 'login' | 'other' | null }): boolean {
  if (!s.reposting) return false
  if (s.leftTo !== null) return s.leftTo === 'other'
  return s.navFailed
}
