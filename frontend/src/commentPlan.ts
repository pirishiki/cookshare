// コメントの書きかけの預かりを「どうするか」を決める 1 か所（3-4。cookPlan.ts と同じ作り）。
// 画面（CommentsSection.vue）は、出来事と、いまの状態（送っているか・預かりの状態・欄・人）を渡し、ここが返す計画を、そのまま実行するだけにする。
// ここは画面にも置き場にも触らない（純粋な関数）。決まりの本体は docs/screen-design-social.md の 2 節「書きかけの預かりの全マスの表」のあとの「決まり」。
// 全マスの表は src/commentPlan.test.ts（1,260 マス）。ありえない組み合わせを渡されても、例外を出さず NONE を返す（預かりを黙って書きかえない）。

/** 出来事（設計書の表の「出来事」の並び） */
export const COMMENT_EVENTS = [
  'type', // 打つ
  'leave', // 画面の中で離れる（部品が外れる）
  'pagehide', // ページが隠れる
  'hidden', // 見えなくなる（visibilitychange）
  'beforeSend', // 送る直前
  'ok', // 201／200
  'bad', // 400
  'limit', // 429
  'gone', // 404／409
  'expired', // 401（取り直せない）
  'uncertain', // 結果が分からない
  'loginSame', // ログイン（同じ人）
  'loginOther', // ログイン（別の人）
  'open', // 開き直す
] as const
export type CommentEventKind = (typeof COMMENT_EVENTS)[number]

/**
 * いまの状態。pending：預かりの状態（unsent＝sent: false・sent＝sent: true・broken＝壊れた／版ちがい・other＝置き場の持ち主が書く人とちがう）。
 * field：欄（same＝送った文〔送っている間は送った文、送っていないときは預かりの文〕と同じ・more＝打ち足した）。
 * ログアウトしたあとは、ログアウトのときに預けた文を欄として渡す。
 * person：いまログインしている人が、この欄を書いた人と比べてどうか
 */
export type CommentNow = {
  sending: boolean
  pending: 'none' | 'unsent' | 'sent' | 'broken' | 'other'
  field: 'empty' | 'same' | 'more'
  person: 'same' | 'loggedOut' | 'other'
}

/**
 * 計画。drop：預かりを外す（壊れた・別の人のものは置き場ごと）。dropKey：この画面の札を捨てる（次は新しい札）。
 * put.key：pending＝預かりの札・sending＝送った札・new＝新しい札。put.body：field＝いまの欄の文・fieldOrSent＝欄が空なら送った文。
 * put.sent：before＝送る前の値に戻す（実行する側が、送った記録の「送る前の sent」で埋める）。
 * restore：預かりの文と札を欄に戻す。notice：読み取れない・別の人の一言
 */
export type CommentPlan = {
  drop: boolean
  dropKey: boolean
  put: null | { key: 'pending' | 'sending' | 'new'; body: 'field' | 'fieldOrSent'; sent: boolean | 'before' }
  restore: boolean
  notice: null | 'unreadable' | 'mismatch'
}

const NONE: CommentPlan = { drop: false, dropKey: false, put: null, restore: false, notice: null }
const plan = (p: Partial<CommentPlan>): CommentPlan => ({ ...NONE, ...p })

const REPLIES: readonly CommentEventKind[] = ['ok', 'bad', 'limit', 'gone', 'expired', 'uncertain']
const STASHES: readonly CommentEventKind[] = ['leave', 'pagehide', 'hidden']

export function planComment(ev: CommentEventKind, now: CommentNow): CommentPlan {
  const kept = now.pending === 'unsent' || now.pending === 'sent'
  if (REPLIES.includes(ev)) return planReply(ev, now, kept)
  if (ev === 'open' || ev === 'loginSame' || ev === 'loginOther') return planMount(ev, now)
  // 打つ・離れる・隠れる・送る直前：欄は、いまログインしている書く人のものだけ（ほかは、ありえない）
  if (now.person !== 'same' || now.pending === 'broken' || now.pending === 'other') return NONE
  if (now.sending) {
    if (!kept) return NONE // 送る直前に必ず預けてある
    // 送っている間に離れる・隠れる：送った札・sent: true で、いまの文（空なら送った文）に書き直す。打つは返事の後始末に任せる
    return STASHES.includes(ev) ? plan({ put: { key: 'sending', body: 'fieldOrSent', sent: true } }) : NONE
  }
  if (now.pending === 'none' && now.field === 'same') return NONE // 比べる文がない（ありえない）
  if (ev === 'beforeSend') {
    if (now.field === 'empty') return NONE // 送る前の検査で止まる（ありえない）
    // 預かりの札（なければ新しい札）で、いまの文。sent は預かりの値のまま（前の送信の結果が分からない札を捨てない）
    return plan({ put: { key: now.pending === 'none' ? 'new' : 'pending', body: 'field', sent: now.pending === 'sent' } })
  }
  // 打つ・離れる・隠れる（送っていない）
  if (now.pending === 'none') {
    // 打つは何もしない（離れる・隠れるときに預ける）。離れる・隠れるは、文があれば新しい札の sent: false
    return ev !== 'type' && now.field === 'more' ? plan({ put: { key: 'new', body: 'field', sent: false } }) : NONE
  }
  if (now.field === 'same') return NONE // 預かりと同じ文
  // 欄を空にした：sent: false は外す。sent: true は札を残して文だけ空にする（届いたかもしれない札を捨てない）
  if (now.field === 'empty' && now.pending === 'unsent') return plan({ drop: true })
  return plan({ put: { key: 'pending', body: 'field', sent: now.pending === 'sent' } })
}

function planReply(ev: CommentEventKind, now: CommentNow, kept: boolean): CommentPlan {
  // 返事は送っている間にだけ届く。人が別の人なら何もしない（前の人の預かりはログインのときに捨ててある。いまの人の預かりに触らない）
  if (!now.sending || now.person === 'other') return NONE
  if (!kept) return NONE // 送る直前に必ず預けてある（ありえない）
  switch (ev) {
    case 'ok':
      // 外して札を捨てる。打ち足した文があれば、新しい札の sent: false で預ける（S10）
      return now.field === 'more' ? plan({ dropKey: true, put: { key: 'new', body: 'field', sent: false } }) : plan({ drop: true, dropKey: true })
    case 'gone':
      // 404／409：札を捨て、いまの文（空なら送った文）を新しい札の sent: false で
      return plan({ dropKey: true, put: { key: 'new', body: 'fieldOrSent', sent: false } })
    case 'uncertain':
      return plan({ put: { key: 'sending', body: 'fieldOrSent', sent: true } })
    default:
      // 400・429・401（取り直せない）：サーバーは記録していない。送った札で、送る前の sent に戻す
      return plan({ put: { key: 'sending', body: 'fieldOrSent', sent: 'before' } })
  }
}

function planMount(ev: CommentEventKind, now: CommentNow): CommentPlan {
  // 開いた画面は、まだ送っておらず欄は空
  if (now.sending || now.field !== 'empty') return NONE
  // ログインなしで開いた：何も戻さず何も捨てない（同じ人がログインし直せば戻る）。ほかの人の値は、ログインした人・開いた人が書く人なので、ありえない
  if (now.person !== 'same') return NONE
  if (now.pending === 'broken') return plan({ drop: true, notice: 'unreadable' })
  if (now.pending === 'other') return ev === 'loginSame' ? NONE : plan({ drop: true, notice: 'mismatch' })
  if (now.pending === 'none') return NONE
  // 預かりがある：同じ人は欄に戻す。ログイン（別の人）で持ち主が同じことはない（ありえない）
  return ev === 'loginOther' ? NONE : plan({ restore: true })
}
