// 預かりの受付（2026-12-01、4-1 の C-F6 の再レビュー 1 回目の必須・ユーザー決定 A「置き場で守る」＋「すべてを 1 つの受付に」）。
// 決まりの本体は docs/screen-design.md の 2.4 節「預かりの受付（離れた画面の後始末）」（ここに書き写さない）。
//
// 預かりの置き場（ログイン画面へ移るときの預かり draft・投稿の預かり pendingPost・編集の預かり pendingEdit・作ってみたの預かり cooks）は、
// ここで作り、ここの外へは出さない。画面がもらえるのは「書き手」（StashWriter）だけで、読む・書くは全部それを通す
// （CookShare の型に置き場がないので、別名・引数・分割代入で置き場に触る書き方は、型の検査 vue-tsc が止める）。
//
// 書き手は、置き場の 1 枠（投稿は番号札ごと・編集はレシピごと・作ってみたは人 × レシピ・draft は 1 つ）ごとに、
// 「自分が最後に読んだ・書いた中身」を覚える。画面を離れたら（leave）、そのあとの書きかえ・外すは、
// 枠の中身が、自分が最後に読んだ・書いた中身のままのときだけ行う（新しく開いた画面がその枠を直していたら、何もしない）。
// 送っている間の旗・使っている番号札・記録が確かになった番号（メモリの印）は守りの外：離れた画面でも必ず戻す（戻さないと押しても何もしない）。
import { onBeforeUnmount } from 'vue'
import { DRAFT_UNREADABLE, PENDING_DROPPED, PENDING_NOT_STORED, createDraftStore, createPendingEditStore, createPendingPostStore } from './draft'
import type { Draft, PendingEdit, PendingPost } from './draft'
import { createCookStore } from './cookStore'
import type { PendingCook, PendingCookSend, PendingTip } from './cookStore'
import { readDraftForm } from './recipeForm'
import { screenOf } from './arrangeForm'
import type { Flash } from './flash'

/** 受付を作るのに要るもの（createCookShare から渡す） */
export type StashDeps = { sessionStorage: Storage; randomId: () => string; now: () => number; flash: () => Flash }

/** 書き手（画面ごとに 1 つ）。名前は置き場のときと同じ（画面の書きかえを小さくするため） */
export type StashWriter = ReturnType<ReturnType<typeof createStash>['writer']>
export type Stash = ReturnType<typeof createStash>
/** 作ってみたの書き手（cookExec.ts の applyCookPlan が受け取る） */
export type CookWriter = StashWriter['cook']

export function createStash(deps: StashDeps) {
  const { now } = deps
  // 結果が分からない失敗のあとの預かりは、ログイン画面へ移るときの預かりと別の置き場（片方が、もう片方を上書きして消さないように）。
  // 投稿は番号札ごとの一覧（U14）、編集はレシピごとに 1 つ（U13）
  const pendingPost = createPendingPostStore(deps.sessionStorage)
  const pendingEdit = createPendingEditStore(deps.sessionStorage)
  const rawDraft = createDraftStore(deps.sessionStorage)
  // 作ってみた（3-1）の送信中の旗・番号札・預かり。詳細の画面の部品の外に置く（離れて戻っても 2 回送らない）
  const cooks = createCookStore(deps.sessionStorage, deps.randomId)

  /**
   * ログイン画面へ移るときの預かり（1 件だけ）が、別の画面の預かりで上書きされるとき、前の預かりを一覧の預かりへ移す（推奨 5）。
   * 例：アレンジ画面の預かりが、親を読めるまで残っている間に、別のレシピの編集で札が切れた。
   * 同じ画面（同じ人・同じ種類・投稿は同じ番号札と同じ URL・編集は同じレシピ）の書き直しは、そのまま上書きしてよい。
   * 一言は、上書きのすぐあとにログイン画面（札切れ）か投稿画面（「投稿し直す」）へ移るので、移ったあとも出し続ける（navs：あと何回の移動まで残すか。
   * ログイン画面への道は 2、「投稿し直す」の道は 1。呼ぶ側が draft.save の opts.navs で決める）
   */
  function keepDisplaced(next: Draft, navs: number) {
    const flash = deps.flash()
    const MOVING = { navigating: true, navs } as const
    const old = rawDraft.peek()
    if (!old) return
    const sameScreen =
      old.userId === next.userId &&
      old.kind === next.kind &&
      (old.kind === 'new'
        ? (old.idempotencyKey ?? '') === (next.idempotencyKey ?? '') && screenOf(old).target === screenOf(next).target
        : old.recipeId === next.recipeId)
    if (sameScreen) return
    const form = readDraftForm(old.form)
    if (!form) {
      // 読めない預かり（形がちがう・壊れた）：移せるものがない。黙って上書きせず、戻せなかったと伝える
      flash.show(DRAFT_UNREADABLE, 'notice', MOVING)
      return
    }
    if (old.kind === 'new') {
      // 番号札がない預かり（「新しいレシピとして投稿し直す」の引き継ぎ）は、まだ送っていないので新しい札で預ける
      const key = typeof old.idempotencyKey === 'string' && old.idempotencyKey !== '' ? old.idempotencyKey : deps.randomId()
      const cur = pendingPost.find(key)
      const { arrangeOf, detached, parentRecipeId, parentVersion, parentCopy, parentTitle, revengeOf, revengeDropped } = old
      const { dropped, stored } = pendingPost.upsert({
        userId: old.userId,
        idempotencyKey: key,
        // 同じ番号札の預かりがもうあれば、その預けた時刻のまま（期限を延ばさない）
        savedAt: cur ? cur.savedAt : now(),
        form,
        ...(arrangeOf !== undefined ? { arrangeOf } : {}),
        ...(detached !== undefined ? { detached } : {}),
        ...(parentRecipeId !== undefined ? { parentRecipeId, parentVersion, parentCopy, parentTitle } : {}),
        // revengeOf も親の欄と同じ組として移す（置きかえられた預かりが、リベンジ版でなくなって戻らないように）
        ...(revengeOf !== undefined ? { revengeOf } : {}),
        ...(revengeDropped !== undefined ? { revengeDropped } : {}),
      })
      if (dropped > 0) flash.show(PENDING_DROPPED, 'notice', MOVING)
      // sessionStorage に書けず、メモリにしか移せなかった：画面を閉じると消えることを伝える
      if (!stored) flash.show(PENDING_NOT_STORED, 'error', MOVING)
    } else if (typeof old.recipeId === 'number' && typeof old.version === 'number' && pendingEdit.get(old.recipeId) === null) {
      const stored = pendingEdit.save({ userId: old.userId, recipeId: old.recipeId, version: old.version, savedAt: now(), form, alreadySaved: old.alreadySaved })
      if (!stored) flash.show(PENDING_NOT_STORED, 'error', MOVING)
    } else {
      // そのレシピの編集の預かりがもうある：上書きせず、移せなかったことを伝える（黙って消さない）
      flash.show(PENDING_DROPPED, 'notice', MOVING)
    }
  }

  // ---- 枠の中身の写し（守りの比べに使う）。読めない・ないは null の写し ----
  const fpDraft = () => JSON.stringify(rawDraft.peek())
  const fpPost = (key: string) => JSON.stringify(pendingPost.find(key))
  const fpEdit = (recipeId: number) => JSON.stringify(pendingEdit.get(recipeId))
  const fpCook = (userId: number, recipeId: number) => JSON.stringify(cooks.get(userId, recipeId))
  /** まだ読んでも書いてもいない枠は、「空」を知っていたとみなす（空の枠に書いても、誰の入力も消さない） */
  const EMPTY = JSON.stringify(null)

  /** 画面ごとの書き手を作る。画面の部品の中では useStashWriter を使う（外れるとき leave を必ず呼ぶ） */
  function writer() {
    let left = false
    /** 枠 → この書き手が最後に読んだ・書いた中身の写し */
    const seen = new Map<string, string>()
    /** 読んだ：画面にいる間だけ覚える（離れたあとに読むと、新しい画面の直しを「自分の知っている中身」にしてしまう） */
    const saw = (slot: string, fp: string) => {
      if (!left) seen.set(slot, fp)
    }
    /** 書いてよいか：画面にいる間はいつも。離れたあとは、枠の中身が、自分が最後に読んだ・書いた中身のままのときだけ */
    const may = (slot: string, fp: string) => !left || (seen.get(slot) ?? EMPTY) === fp
    /** 書いた：書いたあとの中身を覚える（離れたあとに続けて書く・外す後始末も、自分の書いた中身として比べる） */
    const wrote = (slot: string, fp: string) => seen.set(slot, fp)

    const draft = {
      peek(): Draft | null {
        const d = rawDraft.peek()
        saw('draft', JSON.stringify(d))
        return d
      },
      /** 預ける（別の画面の預かりを上書きするときは、前の預かりを一覧の預かりへ移す＝keepDisplaced）。書けなかったら false */
      save(d: Draft, opts?: { navs?: number }): boolean {
        if (!may('draft', fpDraft())) return true
        keepDisplaced(d, opts?.navs ?? 2)
        const ok = rawDraft.save(d)
        wrote('draft', fpDraft())
        return ok
      },
      clear() {
        if (!may('draft', fpDraft())) return
        rawDraft.clear()
        wrote('draft', fpDraft())
      },
      takeBroken: () => rawDraft.takeBroken(),
      persisted: () => rawDraft.persisted(),
      /** ログインしたとき：別の人の預かりなら捨てて true */
      discardIfOtherUser: (userId: number) => rawDraft.discardIfOtherUser(userId),
    }

    const post = {
      find(key: string): PendingPost | null {
        const p = pendingPost.find(key)
        saw(`post:${key}`, JSON.stringify(p))
        return p
      },
      has(key: string): boolean {
        return post.find(key) !== null
      },
      newestFor(userId: number, readForm: (f: unknown) => unknown, accept?: (x: PendingPost) => boolean): PendingPost | null {
        const p = pendingPost.newestFor(userId, readForm, accept)
        if (p) saw(`post:${p.idempotencyKey}`, JSON.stringify(p))
        return p
      },
      /** 預ける（同じ番号札の預かりは差しかえる。上限を超えたら最も古い書きかけを捨てる）。離れたあとで枠が変わっていれば、何もしない */
      upsert(entry: PendingPost): { dropped: number; stored: boolean } {
        const slot = `post:${entry.idempotencyKey}`
        if (!may(slot, fpPost(entry.idempotencyKey))) return { dropped: 0, stored: true }
        const r = pendingPost.upsert(entry)
        wrote(slot, fpPost(entry.idempotencyKey))
        return r
      },
      remove(key: string) {
        const slot = `post:${key}`
        if (!may(slot, fpPost(key))) return
        pendingPost.remove(key)
        wrote(slot, fpPost(key))
      },
      /** 札を使い終えた印（メモリだけ。守りの外） */
      markUsed: (key: string, fingerprint: string) => pendingPost.markUsed(key, fingerprint),
      usedAs: (key: string) => pendingPost.usedAs(key),
      persisted: () => pendingPost.persisted(),
      takeBroken: () => pendingPost.takeBroken(),
      discardIfOtherUser: (userId: number) => pendingPost.discardIfOtherUser(userId),
    }

    const edit = {
      get(recipeId: number): unknown {
        const p = pendingEdit.get(recipeId)
        saw(`edit:${recipeId}`, JSON.stringify(p))
        return p
      },
      save(entry: PendingEdit): boolean {
        const slot = `edit:${entry.recipeId}`
        if (!may(slot, fpEdit(entry.recipeId))) return true
        const ok = pendingEdit.save(entry)
        wrote(slot, fpEdit(entry.recipeId))
        return ok
      },
      remove(recipeId: number) {
        const slot = `edit:${recipeId}`
        if (!may(slot, fpEdit(recipeId))) return
        pendingEdit.remove(recipeId)
        wrote(slot, fpEdit(recipeId))
      },
      persisted: () => pendingEdit.persisted(),
      takeBroken: () => pendingEdit.takeBroken(),
      discardIfOtherUser: (userId: number) => pendingEdit.discardIfOtherUser(userId),
    }

    /** 作ってみたの枠の書きかえ（守りつき） */
    function cookWrite<T>(userId: number, recipeId: number, skip: T, fn: () => T): T {
      const slot = `cook:${userId}:${recipeId}`
      if (!may(slot, fpCook(userId, recipeId))) return skip
      const r = fn()
      wrote(slot, fpCook(userId, recipeId))
      return r
    }
    const cook = {
      /** 画面の外で持つ旗（送信中・開き直させる回数）。読むだけ */
      live: cooks.live,
      get(userId: number, recipeId: number): PendingCook | null {
        const e = cooks.get(userId, recipeId)
        saw(`cook:${userId}:${recipeId}`, JSON.stringify(e))
        return e
      },
      put: (userId: number, recipeId: number, part: { cook?: PendingCookSend | null; tip?: PendingTip; dropTip?: number }, at: number, opts?: { exactSent?: boolean }) =>
        cookWrite(userId, recipeId, true, () => cooks.put(userId, recipeId, part, at, opts)),
      dropPendingCook: (userId: number, recipeId: number, key: string, at: number) => cookWrite(userId, recipeId, undefined, () => cooks.dropPendingCook(userId, recipeId, key, at)),
      markPendingSent: (userId: number, recipeId: number, key: string, at: number) => cookWrite(userId, recipeId, undefined, () => cooks.markPendingSent(userId, recipeId, key, at)),
      dropPendingTip: (userId: number, recipeId: number, cookId: number, at: number, bodies?: string[]) =>
        cookWrite(userId, recipeId, undefined, () => cooks.dropPendingTip(userId, recipeId, cookId, at, bodies)),
      // ここから下はメモリの印（守りの外：離れた画面でも必ず戻す・使う）
      isSending: cooks.isSending,
      setSending: cooks.setSending,
      isTipSending: cooks.isTipSending,
      setTipSending: cooks.setTipSending,
      keyFor: cooks.keyFor,
      adoptKey: cooks.adoptKey,
      dropKey: cooks.dropKey,
      noteMade: cooks.noteMade,
      lastMade: cooks.lastMade,
      expired: cooks.expired,
      persisted: cooks.persisted,
      takeBroken: cooks.takeBroken,
      /** ログインしたとき：別の人の預かりを捨てる（画面にいる間だけ呼ばれる。別の人の枠なので守りの比べはしない） */
      discardIfOtherUser: (userId: number) => cooks.discardIfOtherUser(userId),
    }

    return {
      draft,
      post,
      edit,
      cook,
      /** 画面を離れた（部品が外れた）。このあとの書きかえ・外すは、枠が自分の最後に読んだ・書いた中身のままのときだけ */
      leave() {
        left = true
      },
    }
  }

  return { writer }
}

/**
 * 画面の部品の中で書き手をもらう（setup の中で呼ぶ）。部品が外れるときに leave を必ず呼ぶ
 * （画面が呼び忘れて、離れた画面の後始末が新しい画面の直しを上書きする穴を作らないため）
 */
export function useStashWriter(stash: Stash): StashWriter {
  const w = stash.writer()
  onBeforeUnmount(() => w.leave())
  return w
}
