// コメントの書きかけの計画（commentPlan.ts の CommentPlan）を、置き場（commentStore.ts）に当てはめる所（3-4。cookExec.ts と同じ役目）。
// 画面は、planComment の計画と、いまの値（人・レシピ・いまの札・送った札・送る前の sent・欄の文・送った文）を渡し、
// 返ってきた札・欄に戻す文・一言を、そのまま画面に当てる。全マスの不変条件は src/comments-exec-matrix.test.ts。
import type { CommentStore } from './commentStore'
import type { CommentPlan } from './commentPlan'
import { cleanText } from './validate'
import { DRAFT_MISMATCH, DRAFT_UNREADABLE, PENDING_NOT_STORED } from './draft'

export type CommentExecCtx = {
  userId: number
  recipeId: number
  /** この画面のいまの札（なければ null） */
  key: string | null
  /** 送っている・送った札（送っていなければ null） */
  sendingKey: string | null
  /** 送った記録の「送る前の sent」（計画の sent: 'before' を埋める） */
  sentBefore: boolean
  /** いまの欄の文（ログアウトしたあとは、ログアウトのときに預けた文） */
  field: string
  /** 送った文（送っていなければ空） */
  sentBody: string
}
/** key：この画面の札（新しい札・捨てた札を当てたあと）。restored：欄に戻す文と札。notices：出す一言（読み取れない・別の人・預かれなかった） */
export type CommentExecResult = { key: string | null; restored: { key: string; body: string } | null; notices: string[] }

export function applyCommentPlan(store: CommentStore, p: CommentPlan, c: CommentExecCtx): CommentExecResult {
  const before = store.read(c.userId, c.recipeId)
  const notices: string[] = []
  const restored = p.restore && before.state === 'entry' ? { key: before.entry.key, body: before.entry.body } : null
  let key = restored ? restored.key : c.key
  if (p.drop) {
    // 壊れた・別の人のものは置き場ごと捨てる（その人の分だけを選べない）。この人のものは、このレシピの分だけ
    if (before.state === 'broken' || before.state === 'other') store.dropAll()
    else store.drop(c.userId, c.recipeId)
  }
  if (p.dropKey) key = null
  if (p.put) {
    key = p.put.key === 'pending' ? c.key : p.put.key === 'sending' ? c.sendingKey : store.newKey()
    // 札がない（いまの札・送った札がない）ときは、新しい札にする（預かりに札のない書きかけを作らない）
    if (key === null) key = store.newKey()
    // 欄が空（空白・見えない字だけも。サーバーと同じ判定＝cleanText）なら、送った文を預ける（fieldOrSent）
    const body = p.put.body === 'fieldOrSent' && cleanText(c.field) === '' ? c.sentBody : c.field
    const sent = p.put.sent === 'before' ? c.sentBefore : p.put.sent
    if (!store.put(c.userId, c.recipeId, { key, body, sent })) notices.push(PENDING_NOT_STORED)
  }
  if (p.notice === 'unreadable') notices.push(DRAFT_UNREADABLE)
  if (p.notice === 'mismatch') notices.push(DRAFT_MISMATCH)
  return { key, restored, notices }
}
