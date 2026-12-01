// コメントの書きかけの置き場（3-4。sessionStorage の cookshare.pendingComment。書けなければこの画面のメモリ＝draft.ts の createSlot）。
// 決まりの本体は docs/screen-design-social.md の 2 節「書きかけの預かり」（置き場は 1 人分だけ・レシピごとに {key, body, sent, savedAt}・期限はない）。
// 何を預ける・外すかは commentPlan.ts が決め、commentExec.ts が当てはめる。ここは読み書きだけ。
// 読み方の全マスと壊れた形の表は src/comments-exec-matrix.test.ts。
import { createSlot } from './draft'

export const PENDING_COMMENT_KEY = 'cookshare.pendingComment'
/** 置き場の版（形を変えたら上げる。版ちがいは壊れたと同じに捨てる） */
const VERSION = 1

/** 1 件（レシピごと）。sent：この札で一度でも送ったか（届いたかもしれない札を捨てない） */
export type PendingComment = { key: string; body: string; sent: boolean; savedAt: number }
type Slot = { v: number; userId: number; items: Record<string, PendingComment> }

/** 読んだ結果。other＝置き場の持ち主が、この人とちがう（中身があるときだけ）。broken＝壊れた・版ちがい（黙って none にしない） */
export type PendingCommentRead = { state: 'none' } | { state: 'entry'; entry: PendingComment } | { state: 'broken' } | { state: 'other' }

const isId = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 1
function readItem(x: unknown): PendingComment | null {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null
  const o = x as Record<string, unknown>
  if (typeof o.key !== 'string' || o.key === '' || typeof o.body !== 'string' || typeof o.sent !== 'boolean' || typeof o.savedAt !== 'number') return null
  return { key: o.key, body: o.body, sent: o.sent, savedAt: o.savedAt }
}
/** 置き場を読む。空なら null、壊れていれば 'broken' */
function parse(text: string | null): Slot | null | 'broken' {
  if (text === null) return null
  let d: unknown
  try {
    d = JSON.parse(text)
  } catch {
    return 'broken'
  }
  if (!d || typeof d !== 'object' || Array.isArray(d)) return 'broken'
  const o = d as Record<string, unknown>
  if (o.v !== VERSION || !isId(o.userId) || !o.items || typeof o.items !== 'object' || Array.isArray(o.items)) return 'broken'
  const items: Record<string, PendingComment> = {}
  for (const [rid, raw] of Object.entries(o.items as Record<string, unknown>)) {
    const it = readItem(raw)
    // レシピの番号として読めない名前・形の外れた 1 件があれば、置き場ごと壊れた扱い（一部だけ戻して、残りを黙って捨てない）
    if (!/^[1-9]\d*$/.test(rid) || it === null) return 'broken'
    items[rid] = it
  }
  return { v: VERSION, userId: o.userId, items }
}

export function createCommentStore(storage: Storage, newKey: () => string = () => crypto.randomUUID(), now: () => number = () => Date.now()) {
  const box = createSlot(storage, PENDING_COMMENT_KEY)
  const load = () => parse(box.read())
  const save = (s: Slot): boolean => box.write(JSON.stringify(s))
  return {
    newKey,
    read(userId: number, recipeId: number): PendingCommentRead {
      const s = load()
      if (s === 'broken') return { state: 'broken' }
      if (s === null || Object.keys(s.items).length === 0) return { state: 'none' }
      if (s.userId !== userId) return { state: 'other' }
      const it = s.items[String(recipeId)]
      return it ? { state: 'entry', entry: it } : { state: 'none' }
    },
    /** 預ける。置き場の持ち主がちがう・壊れていれば、この人の置き場に作り直す（1 人分だけを持つ）。書けなければ false（この画面のメモリに残る） */
    put(userId: number, recipeId: number, e: { key: string; body: string; sent: boolean }): boolean {
      const s = load()
      const base: Slot = s !== null && s !== 'broken' && s.userId === userId ? s : { v: VERSION, userId, items: {} }
      base.items[String(recipeId)] = { ...e, savedAt: now() }
      return save(base)
    },
    /** この人・このレシピの分を外す（持ち主がちがう・壊れていれば何もしない＝dropAll を使う） */
    drop(userId: number, recipeId: number) {
      const s = load()
      if (s === null || s === 'broken' || s.userId !== userId) return
      delete s.items[String(recipeId)]
      if (Object.keys(s.items).length === 0) box.remove()
      else save(s)
    },
    /** 置き場ごと捨てる（壊れた・別の人のもの） */
    dropAll() {
      box.remove()
    },
  }
}
export type CommentStore = ReturnType<typeof createCommentStore>
