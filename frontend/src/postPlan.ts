// 投稿（NewView）の預かりを「どうするか」を決める 1 か所（2026-11-30、4-1 の C-F6b。作ってみたの cookPlan.ts と同じ形）。
// 画面は、出来事（返事・タブが隠れた・入力を直した）と、いまの状態を渡し、ここが返す計画（預ける・外す・送ったものにする・戻す）を
// そのまま当てはめるだけにする。ここは画面にも保存先にも触らない（純粋な関数）。
// 決まりの本体は docs/screen-design.md の 2.4 節（ログイン画面へ移るときの預かり・結果が分からない失敗のあとの預かり・
// タブが隠れたとき・閉じるときの書きかけの預かり）と、screen-design-arrange.md の預かりの決め（ここに書き写さない）。
// 全マスの表は src/postPlan-matrix.test.ts。実際に預かりへ当てはめる所は、画面の表（post-hidden-matrix・post-hidden-sending-matrix・
// uncertain*.test.ts など）が確かめる

import { ApiError, SessionExpiredError } from './session'
import { isUncertain } from './saveError'
import { PARENT_BODY_FIELDS } from './arrangeForm'

/**
 * 投稿の返事の分け方。ok＝2xx で中身が同じ（または 201）／okDiffers＝200（同じ番号札の再送）で、保存済みの中身が送った入力とちがう（U3）／
 * uncertain＝結果が分からない（通信切れ・時間切れ・5xx・2xx なのに読めない）／expired＝札切れ（取り直しもだめ）／
 * gone＝同じ番号札のレシピが削除されていた（404。revengeOf・親の欄の 404 はふくまない）／refused＝それ以外の確かな失敗（400・409・revengeOf・親の欄の 404 など）
 */
export type PostOutcome = 'ok' | 'okDiffers' | 'uncertain' | 'expired' | 'gone' | 'refused'

/**
 * 返事のときの状態。alive＝まだこの画面にいる。canHandOff＝そのレシピの編集の預かりに引き継げる（編集の預かりがない・同じ入力の引き継ぎ。
 * 前の編集の直しかけがあれば false＝上書きしない）。pendingExists＝送った札の投稿の預かりが、もうある（離れたあと、新しく開いた画面が戻して直したかもしれない）。
 * hiddenOnly＝送っている間に隠れて預けていて、送る前の預かりはなかった（その預かりが、入力の唯一の置き場かもしれない）
 */
export type PostReplyNow = { outcome: PostOutcome; alive: boolean; canHandOff: boolean; pendingExists: boolean; hiddenOnly: boolean }

/**
 * 返事の計画。noteSent：送った札の預かりが「送っていない書きかけ」なら送ったものにする（2xx・結果が分からない＝サーバーに届いたかもしれない）。
 * undoHide：送っている間に隠れて書いた預かりを、送る前に戻す（確かな失敗・札切れ＝この送信はサーバーに記録されていない）。
 * keepUnsent：戻すとき、送る前の預かりがなくても外さず、送った中身を「送っていない書きかけ」として残す（離れた画面の入力は、もう預かりにしか
 *   残っていない。2026-12-01、C-F6 のレビューの必須 M1・ユーザー決定 A。作ってみたの「離れた × 400・429」と同じ）
 * handOff：入力を、保存済みのレシピの編集の預かりに引き継ぐ（U3）。write：送った札・送った中身で、投稿の預かりに書く。
 * drop：key＝送った札の預かりを外す／ifUnchanged＝離れた画面の後始末として外す（新しく開いた画面が直していたら外さない。比べるのは受付 stash.ts＝screen-design.md の 2.4 節「預かりの受付（離れた画面の後始末）」）。
 * newKey：この画面の番号札を新しくする（404 の札は使えない）。login：入力と札を預けてログイン画面へ（札切れ。画面にいるときだけ）
 */
export type PostReplyPlan = {
  noteSent: boolean
  undoHide: boolean
  keepUnsent: boolean
  handOff: boolean
  write: boolean
  drop: 'none' | 'key' | 'ifUnchanged'
  newKey: boolean
  login: boolean
}
const REPLY_NONE: PostReplyPlan = { noteSent: false, undoHide: false, keepUnsent: false, handOff: false, write: false, drop: 'none', newKey: false, login: false }
const reply = (p: Partial<PostReplyPlan>): PostReplyPlan => ({ ...REPLY_NONE, ...p })

export function planPostReply(s: PostReplyNow): PostReplyPlan {
  switch (s.outcome) {
    case 'ok':
      // 成功した分は預かりから外す（U14）。離れていたら、新しく開いた画面が同じ札で直した中身は消さない
      return reply({ noteSent: true, drop: s.alive ? 'key' : 'ifUnchanged' })
    case 'okDiffers':
      // 前の送信がすでに保存されていて、中身がちがう（U3）：入力は編集の預かりに引き継ぐ。引き継げない（前の編集の直しかけがある）ときは、
      // 編集の預かりを上書きせず、投稿の預かりに残す（どちらの入力も失わない）。離れていて同じ札の預かりがもうあれば書きかえない
      if (s.canHandOff) return reply({ noteSent: true, handOff: true, drop: s.alive ? 'key' : 'ifUnchanged' })
      return reply({ noteSent: true, write: s.alive || !s.pendingExists })
    case 'uncertain':
      // 結果が分からない：入力・札・預けた時刻を預ける（開き直しても同じ札で送れて 2 件にならない）。離れていて同じ札の預かりがもうあれば書きかえない
      return reply({ noteSent: true, write: s.alive || !s.pendingExists })
    case 'expired':
      // 札切れ：送る前の預かりに戻し、画面にいれば入力と札を預けてログイン画面へ（離れた画面は一言だけ）
      return reply({ undoHide: true, keepUnsent: !s.alive && s.hiddenOnly, login: s.alive })
    case 'gone':
      // 番号札のレシピが削除されていた：画面にいれば、その札の預かりを外して新しい札にする（自動では送らない）。
      // 離れていたら外さない（入力はもう預かりにしか残っていない。次に開くと戻り、送ると 404 で新しい札に変わる＝黙って消さない）
      return reply({ undoHide: true, keepUnsent: !s.alive && s.hiddenOnly, drop: s.alive ? 'key' : 'none', newKey: s.alive })
    case 'refused':
      // 確かな失敗：札は使い切られず、入力も画面に残っている。送る前の預かりに戻すだけ
      // 離れていて、隠れて書いた預かりが入力の唯一の置き場なら、外さずに送っていない書きかけとして残す（M1）
      return reply({ undoHide: true, keepUnsent: !s.alive && s.hiddenOnly })
  }
}

/**
 * タブが隠れた（visibilitychange の hidden）・閉じる（pagehide）ときの状態。owned＝この画面に預ける人がいる（ログインして開いた）。
 * ready＝入力欄が出ている。otherUser＝別の人がログインしている。sending＝送っている。held＝もう預けている。unchanged＝入力が変えていない形
 */
/**
 * used：この画面の札を、別の画面（送っている間に離れた古い画面）がもう使い終えたか。no＝まだ／same＝使い終えて、いまの入力は送った中身と同じ／
 * changed＝使い終えて、いまの入力は直してある（2026-12-01、C-F6 のレビューの S3・ユーザー決定 A）
 */
export type PostKeyUsed = 'no' | 'same' | 'changed'
export type PostHideNow = { owned: boolean; ready: boolean; otherUser: boolean; sending: boolean; held: boolean; unchanged: boolean; used: PostKeyUsed }
/**
 * none＝何もしない／whileSending＝送った札・送った中身で、届いたかもしれない預かりを書く（送っている間の後始末に任せる前に。2.4 節）／
 * writeUnsent＝送っていない書きかけとして新しく預ける／write＝いまの預かりを、いまの入力で書き直す
 */
export type PostHidePlan = 'none' | 'whileSending' | 'writeUnsent' | 'write'
export function planPostHide(s: PostHideNow): PostHidePlan {
  // 別の人がログインしている・入力欄が出ていない：触らない
  if (!s.owned || !s.ready || s.otherUser) return 'none'
  if (s.sending) return 'whileSending'
  // 札を使い終えていて、入力が送った中身のまま：投稿済みの入力を預かりに書き戻さない（開き直して「戻しました」で出さない）。
  // 直してあれば、送ったことのある札の預かりとして書く（同じ札で送ると、保存済みと中身がちがう＝編集に引き継ぐ道）
  if (s.used === 'same') return 'none'
  if (s.used === 'changed') return 'write'
  // まだ預けていない：入力があるときだけ、送っていない書きかけとして預ける（中身のない預かりを作らない）
  if (!s.held) return s.unchanged ? 'none' : 'writeUnsent'
  return 'write'
}

// ---------------------------------------------------------------- 送っている間の後始末（2026-12-01、C-F6 の再レビュー 1 回目の推奨 2：前は画面の noteSent・stashWhileSending・undoSendingStash の中で決めていた）
// 離れた画面の後始末が、新しく開いた画面の直しを書きかえないことは、受付（stash.ts）が守る。ここは「何を書くか」だけを決める

/**
 * 送っている間に隠れた・閉じるときの、預けた時刻。前に送って結果が分からなかった札の預かりがあれば、その時刻のまま（期限を延ばさない）。
 * なければ（送っていない書きかけ・預かりなし）送った時刻（それまでサーバーに札はなかった）
 */
export function whileSendingSince(pre: { savedAt: number; sent?: false } | null, sentAt: number): number {
  return pre && pre.sent !== false ? pre.savedAt : sentAt
}

/**
 * 送っている間に書いた預かりを、送る前に戻す（planPostReply・planEditReply の undoHide）。wrote＝送っている間に隠れて書いた。
 * hasPre＝送る前の預かりがあった。keepUnsent＝計画の keepUnsent（離れた画面の入力の唯一の置き場）。owned＝送った人が分かる。
 * none＝何もしない（書いていない）／restorePre＝送る前の預かりに戻す／writeUnsent＝送った中身を「送っていない書きかけ」として残す／remove＝外す
 */
export type UndoSendingPlan = 'none' | 'restorePre' | 'writeUnsent' | 'remove'
export function planUndoSending(s: { wrote: boolean; hasPre: boolean; keepUnsent: boolean; owned: boolean }): UndoSendingPlan {
  if (!s.wrote) return 'none'
  if (s.hasPre) return 'restorePre'
  // 送った人が分からないと、送っていない書きかけとして書けない（持ち主のない預かりを作らない）。そのときは外す（今までどおり）
  if (s.keepUnsent && s.owned) return 'writeUnsent'
  return 'remove'
}

/** その札で送って、2xx が届いた・結果が分からない（planPostReply の noteSent）：預かりが「送っていない書きかけ」なら、送ったものにする */
export function planNoteSent(cur: { sent?: false } | null): boolean {
  return cur !== null && cur.sent === false
}

/** 預けているあいだに入力を直したときの状態。heldSent＝いまの預かりが、送ったことのある札のもの */
export type PostEditNow = { held: boolean; sending: boolean; heldSent: boolean; unchanged: boolean; used: PostKeyUsed }
/** none＝何もしない（送っている間は返事の後始末に任せる）／drop＝預かりを外す／write＝預かりも直す */
export type PostEditPlan = 'none' | 'drop' | 'write'
export function planPostEdit(s: PostEditNow): PostEditPlan {
  if (!s.held || s.sending) return 'none'
  // 札を使い終えていて、入力が送った中身のまま：書き戻さない（S3）。直してあれば書く（画面は、使い終えた札を送ったものとして書く）
  if (s.used === 'same') return 'none'
  if (s.used === 'changed') return 'write'
  // 送っていない書きかけのまま、入力を変えていない形に戻した：中身のない預かりを残さない（送ったことのある預かりは札を持つので残す）
  if (!s.heldSent && s.unchanged) return 'drop'
  return 'write'
}

/**
 * 開いたときの ①（ログイン画面へ移る前に預けた入力。受付の draft）。present＝投稿の預かりがある（kind が new）。owned＝ログインして開いた。
 * sameUser＝預けた人といまの人が同じ。mine＝この画面（URL の ?parent=）の預かり。readable＝入力の形が読める。
 * keepForParent＝アレンジ画面で、預かりの親の欄が読めず親を読み直す（読めるまで預かりを空にしない）
 */
export type PostDraftNow = { present: boolean; owned: boolean; sameUser: boolean; mine: boolean; readable: boolean; keepForParent: boolean }
/**
 * none＝何もしない／mismatch＝別のアカウントの預かり：戻さずに捨て、一言／leave＝別の画面の預かり：使わず、消さない（その画面で戻る）／
 * restore＝戻す（clear＝すぐ空にする。親を読み直すときは、読めるまで残す）／unreadable＝読めない：黙って捨てず、戻せなかったと伝えて捨てる
 */
export type PostDraftPlan = { action: 'none' | 'mismatch' | 'leave' | 'restore' | 'unreadable'; clear: boolean }
export function planPostDraft(s: PostDraftNow): PostDraftPlan {
  if (!s.present || !s.owned) return { action: 'none', clear: false }
  if (!s.sameUser) return { action: 'mismatch', clear: true }
  if (!s.mine) return { action: 'leave', clear: false }
  if (s.readable) return { action: 'restore', clear: !s.keepForParent }
  return { action: 'unreadable', clear: true }
}

/**
 * 開いたときの ②（結果が分からない失敗のあとの投稿の預かり。受付の post）。found＝見る預かりがある（① で同じ札を戻したときはその札、
 * 何も戻していないときはこの画面のいちばん新しい預かり）。readable＝入力の形が読める（① で戻したときは ① の入力を使う）。
 * expired＝送ったことのある札で、6 日を過ぎた・時計が戻った（送っていない書きかけは期限を当てない）。
 * needParent＝アレンジ画面で、親の欄がどこからも読めず親を読み直す（親を読めるまで預かりを外さない）
 */
export type PostPendingNow = { found: boolean; readable: boolean; expired: boolean; needParent: boolean }
/**
 * none＝何もしない／restore＝戻す（札・預けた時刻もそのまま使う）／
 * expiredKeep＝期限切れ：札は使わない。入力は戻し、預かりは親を読めるまで残す／expiredDrop＝期限切れ：札は使わず、預かりを外す（入力は戻す）
 */
export type PostPendingPlan = 'none' | 'restore' | 'expiredKeep' | 'expiredDrop'
export function planPostPending(s: PostPendingNow): PostPendingPlan {
  if (!s.found || !s.readable) return 'none'
  if (s.expired) return s.needParent ? 'expiredKeep' : 'expiredDrop'
  return 'restore'
}

/**
 * 投稿の失敗の返事を分ける（2026-12-01、C-F6 のレビューの推奨 R1：前は画面の catch の中で決めていて、表で確かめていなかった）。
 * revengeRefused＝revengeOf が断られた（400・404 で fields に revengeOf だけ。親の欄の断りと一緒なら親の側）。
 * parentMissing＝親が見つからない（404 で fields に parentRecipeId）。どちらも、番号札のレシピが削除された 404（gone）とは取りちがえない
 * （取りちがえると、入力の預かりを捨てて札を変える道に入る）。sent：送った中身に revengeOf・親の欄を付けたか
 */
export function postFailureOf(e: unknown, sent: { revenge: boolean; parent: boolean }): { outcome: PostOutcome; revengeRefused: boolean; parentMissing: boolean } {
  const fields: Record<string, string> = e instanceof ApiError ? { ...(e.fields ?? {}) } : {}
  const revengeRefused = sent.revenge && e instanceof ApiError && (e.status === 400 || e.status === 404) && 'revengeOf' in fields && !PARENT_BODY_FIELDS.some((k) => k in fields)
  const parentMissing = sent.parent && e instanceof ApiError && e.status === 404 && 'parentRecipeId' in fields
  const outcome: PostOutcome = isUncertain(e)
    ? 'uncertain'
    : e instanceof SessionExpiredError
      ? 'expired'
      : e instanceof ApiError && e.status === 404 && !revengeRefused && !parentMissing
        ? 'gone'
        : 'refused'
  return { outcome, revengeRefused, parentMissing }
}

// ---------------------------------------------------------------- 親を読んだあと・ログイン画面へ移るとき（2026-12-01、C-F6 のレビューの推奨 R2：前は画面が自分で決めていた）

/**
 * 親を読んだ（開くとき・もう一度読み込む）結果のあとの後始末。result：ok＝読めた（預かりの親の欄で開いたときも）／notfound＝見つからない／
 * failed＝読めない／switched＝待っている間に人が変わった。draftPending＝親を読めるまで ① を残している。expiredKey＝親を読めるまで、期限切れの札の ② を残している。
 * keepInput＝預かりの入力を画面に戻している（親の中身で入力欄を作らない）。owned＝ログインして開いた。restoredPending＝② を戻している
 */
export type PostParentNow = { result: 'ok' | 'notfound' | 'failed' | 'switched'; draftPending: boolean; expiredKey: boolean; keepInput: boolean; owned: boolean; restoredPending: boolean }
/**
 * clearDraft：① を空にする（入力欄に移し終えた）。dropExpired：期限切れの札の ② を外す（入力は画面にあり、札は新しくした）。
 * movePendingToPlain：② を「ふつうの投稿」の預かりに移す（親が見つからず画面を開けない：黙って使われないままにしない）。
 * rewriteDraftAsPlain：① を「ふつうの投稿」の形で書き直す（同じ理由）
 */
export type PostParentPlan = { clearDraft: boolean; dropExpired: boolean; movePendingToPlain: boolean; rewriteDraftAsPlain: boolean }
export function planPostParent(s: PostParentNow): PostParentPlan {
  if (s.result === 'ok') return { clearDraft: s.draftPending, dropExpired: s.expiredKey, movePendingToPlain: false, rewriteDraftAsPlain: false }
  // 親が見つからない：預かりの入力を戻していれば、ふつうの投稿の預かりに移す（親の画面は開けないので、ふつうの投稿画面で戻る）
  if (s.result === 'notfound' && s.keepInput && s.owned) return { clearDraft: false, dropExpired: false, movePendingToPlain: s.restoredPending, rewriteDraftAsPlain: s.draftPending }
  // 読めない・人が変わった：触らない（「もう一度読み込む」で読み直す。預かりは残す）
  return { clearDraft: false, dropExpired: false, movePendingToPlain: false, rewriteDraftAsPlain: false }
}

/** 親の情報が変わった（読み直し・書き直し）：預けていて送っていなければ、預かりの親の欄も新しくする（再読み込みのあと古い親の欄で開かない） */
export function planPostSync(s: { held: boolean; sending: boolean }): boolean {
  return s.held && !s.sending
}

/**
 * ログインし直す道（札切れ・ログアウトしたあとに押した）。otherUser＝別の人がログインしている（その人を追い出さず、預かりにも触らない）。
 * keepForm＝入力を預ける（入力欄がまだない画面で、預かりの入力を戻していなければ預けない）。owned＝ログインして開いた
 */
export function planPostLogin(s: { otherUser: boolean; keepForm: boolean; owned: boolean }): { save: boolean; go: boolean } {
  if (s.otherUser) return { save: false, go: false }
  return { save: s.keepForm && s.owned, go: true }
}
/**
 * ログイン画面へ移れなかった（待っている間に別の人がログインした、など）：このとき預けたものだけ外す（入力は画面に残っている）。
 * 前からあった ①（親を読めるまで残している draftPending）は消さない（そこにしか入力がないことがある）
 */
export function planPostLoginStayed(s: { saved: boolean; draftPending: boolean }): boolean {
  return s.saved && !s.draftPending
}
