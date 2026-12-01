// 預かりの受付（2026-12-01、4-1 の C-F6 の再レビュー 1 回目の必須・ユーザー決定 A「置き場で守る」＋「すべてを 1 つの受付に」）。
// 決まりの本体は docs/screen-design.md の 2.4 節「預かりの受付（離れた画面の後始末）」（ここに書き写さない）。
//
// 預かりの置き場（ログイン画面へ移るときの預かり draft・投稿の預かり pendingPost・編集の預かり pendingEdit・作ってみたの預かり cooks）は、
// ここで作り、ここの外へは出さない。書き手（StashWriter）も、ここの外へは出さない（テストだけが、createCookShare の onStash で受け取る。2026-12-02、再レビュー 6 回目：書き手を引く口を書き出さない）。
// 画面がもらえるのは「画面の口」（ScreenStash：読む口・メモリの印・run・leave）だけで、書く・外すは依頼書（stashOps.ts の op）を run に渡す
// （2026-12-01、C-F6 の再レビュー 4 回目・ユーザー決定「鍵を渡さない形にする」：前は画面に書き手を渡し、使い方を見張りで止めていたが、
// 書き方を 1 つふさぐと別の書き方が出た〔検査の網のすり抜けの 9 回目〕。画面の口に書く口が実物ごとないので、型をごまかしても書けない）。
//
// 読む口（draft.peek・cook.get など）は、読むだけではない：置き場が壊れた預かりを見つけると、捨てて壊れた印を付ける（置き場の決まり。
// 世代は進めない。壊れた中身だけなので入力は失われない。2026-12-01、再レビュー 5 回目の小さい S4）。
// 書き手の守り（どの単位の枠で比べるか・離れたあとに書ける条件・守りの外のメモリの印・部品の作り直し）は、上の 2.4 節の
// 「預かりの受付（離れた画面の後始末）」の箇条のとおり（ここに書き写さない。2026-12-01、C-F6 の再レビュー 3 回目の小さい 9）。
import { getCurrentInstance, onBeforeUnmount } from 'vue'
import { DRAFT_UNREADABLE, PENDING_DROPPED, PENDING_NOT_STORED, createDraftStore, createPendingEditStore, createPendingPostStore } from './draft'
import type { Draft, PendingEdit, PendingPost } from './draft'
import { createCookStore } from './cookStore'
import type { PendingCook, PendingCookSend, PendingTip } from './cookStore'
import { readDraftForm } from './recipeForm'
import { screenOf } from './arrangeForm'
import type { Flash } from './flash'
import { applyOp } from './stashOps'
import type { StashOp } from './stashOps'

/** 受付を作るのに要るもの（createCookShare から渡す） */
/**
 * userId：いまログインしている人（createCookShare が session から読む）。別の人の預かりを捨てるとき、受付がこれを読む
 * （画面や呼ぶ側から人の番号を受け取らない＝好きな番号を渡して、いまの人の預かりを「別の人のもの」として消す道を作らない。
 * 2026-12-02、再レビュー 7 回目の推奨 1）
 */
export type StashDeps = { sessionStorage: Storage; randomId: () => string; now: () => number; flash: () => Flash; userId: () => number | null }

/** 書き手（画面ごとに 1 つ）。名前は置き場のときと同じ（画面の書きかえを小さくするため） */
export type StashWriter = ReturnType<ReturnType<typeof createStash>['writer']>
export type Stash = ReturnType<typeof createStash>

/**
 * 見直さない口（sessionStorage に触らない、メモリだけの口）。2026-12-02、再レビュー 8 回目の推奨 2：全部の口を包むと、送信中の旗など
 * 画面が描くたびに呼ぶ口でも、覚えている枠を全部読み直していた。ここは「見直さない」の一覧にする（載せ忘れても遅くなるだけで、守りは外れない。
 * 逆に「見直す」の一覧にすると、新しい口の載せ忘れで世代が進まなくなる）。載せた口が storage に触らないことは stash.test.ts が数えて確かめる
 */
const MEMORY_ONLY = new Set([
  'isSending', 'setSending', 'isTipSending', 'setTipSending', 'keyFor', 'adoptKey', 'dropKey', 'noteMade', 'lastMade', 'expired', 'markUsed', 'usedAs', 'persisted',
])

export function createStash(deps: StashDeps) {
  const { now } = deps
  // 結果が分からない失敗のあとの預かりは、ログイン画面へ移るときの預かりと別の置き場（片方が、もう片方を上書きして消さないように）。
  // 投稿は番号札ごとの一覧（U14）、編集はレシピごとに 1 つ（U13）
  // 置き場は、作ったその場で watch で包む（包む前の置き場は、どの変数にも入れない）。包んだ口は、どの口を呼んでも、呼んだあとに
  // 受付が覚えている枠の中身を全部見直し、変わった枠の世代を進める（下の noteChanges。出口 1 か所）
  const pendingPost = watch(createPendingPostStore(deps.sessionStorage))
  const pendingEdit = watch(createPendingEditStore(deps.sessionStorage))
  const rawDraft = watch(createDraftStore(deps.sessionStorage))
  // 作ってみた（3-1）の送信中の旗・番号札・預かり。詳細の画面の部品の外に置く（離れて戻っても 2 回送らない）
  const cooks = watch(createCookStore(deps.sessionStorage, deps.randomId))

  /**
   * ログイン画面へ移るときの預かり（1 件だけ）が、別の画面の預かりで上書きされるとき、前の預かりを一覧の預かりへ移す（推奨 5）。
   * 例：アレンジ画面の預かりが、親を読めるまで残っている間に、別のレシピの編集で札が切れた。
   * 同じ画面（同じ人・同じ種類・投稿は同じ番号札と同じ URL・編集は同じレシピ）の書き直しは、そのまま上書きしてよい。
   * 一言は、上書きのすぐあとにログイン画面（札切れ）か投稿画面（「投稿し直す」）へ移るので、移ったあとも出し続ける（navs：あと何回の移動まで残すか。
   * ログイン画面への道は 2、「投稿し直す」の道は 1。呼ぶ側が draft.save の opts.navs で決める）
   */
  function keepDisplaced(
    next: Draft,
    navs: number,
    guard: { mayPost: (key: string) => boolean; wrotePost: (key: string) => void; mayEdit: (recipeId: number) => boolean; wroteEdit: (recipeId: number) => void },
  ) {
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
      // 離れた書き手：移す先の投稿の枠を新しい画面が直していたら、上書きしない（新しい画面のほうが、同じ入力の新しい中身。
      // 2026-12-01、C-F6 の再レビュー 2 回目の F6-c）。画面にいる書き手は、いつも移す。
      // 移せなかった古い書きかけは、このあとの draft の上書きで消えるので、黙って消さず一言を出す（再レビュー 4 回目の小さい S-1）
      if (!guard.mayPost(key)) {
        flash.show(PENDING_DROPPED, 'notice', MOVING)
        return
      }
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
      guard.wrotePost(key)
      if (dropped > 0) flash.show(PENDING_DROPPED, 'notice', MOVING)
      // sessionStorage に書けず、メモリにしか移せなかった：画面を閉じると消えることを伝える
      if (!stored) flash.show(PENDING_NOT_STORED, 'error', MOVING)
    } else if (typeof old.recipeId === 'number' && typeof old.version === 'number' && !guard.mayEdit(old.recipeId)) {
      // 離れた書き手：移す先の編集の枠を新しい画面が直していた（外したもふくむ＝保存が済んだ）なら、古い書きかけを戻さない
      // （投稿の枠と同じ。2026-12-01、C-F6 の再レビュー 3 回目の推奨 3）。移せなかったことは一言で伝える（再レビュー 4 回目の小さい S-1）
      flash.show(PENDING_DROPPED, 'notice', MOVING)
      return
    } else if (typeof old.recipeId === 'number' && typeof old.version === 'number' && pendingEdit.get(old.recipeId) === null) {
      const stored = pendingEdit.save({ userId: old.userId, recipeId: old.recipeId, version: old.version, savedAt: now(), form, alreadySaved: old.alreadySaved })
      guard.wroteEdit(old.recipeId)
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
  // 作ってみたの枠は、記録の部分とコツ（記録の番号ごと）を別の枠として比べる（2026-12-01、4-1 の C-F6 の再レビュー 2 回目の必須 F2：
  // 人・レシピの 1 つの中身で比べると、新しい画面がほかの部分〔記録のメモ・別の記録へのコツ〕を書いただけで、離れた画面の後始末が止まり、
  // 送り済みの預かりが残って 2 件になりえた）。置き場の put は渡した部分だけを変え、ほかの部分はそのまま写す（cookStore.ts の put）
  const cookSlot = (userId: number, recipeId: number, part: string) => `cook:${userId}:${recipeId}:${part}`
  const fpCookPart = (userId: number, recipeId: number, part: string) => {
    const e = cooks.get(userId, recipeId)
    return JSON.stringify((part === 'cook' ? e?.cook : e?.tips?.[Number(part.slice(4))]) ?? null)
  }
  /** まだ読んでも書いてもいない枠は、「空」を知っていたとみなす（空の枠に書いても、誰の入力も消さない） */
  const EMPTY = JSON.stringify(null)
  /**
   * 枠 → 受付を通して中身を変えた回数（世代）。書く・外すで中身が変われば 1 つ進む
   * （2026-12-01、C-F6 の再レビュー 4 回目の推奨 3・ユーザー決定 A：中身だけで比べると、新しい画面が書いてから外して空に戻した枠を、
   * 古い画面が「空のまま」と見て古い書きかけを戻した。世代は、中身が同じに戻った並び〔ABA〕も「ほかの書き手が変えた」と分かる）。
   * 中身が変わらない書きこみ（いまと同じ中身をそのまま書く）では進めない（再レビュー 5 回目の推奨 4・ユーザー決定：編集の画面が開いたときに
   * 同じ中身を書き戻すだけで世代が進み、古い画面の保存の成功が預かりを外さず、次に開くと保存済みの内容が「戻しました」と出た）。
   * 世代は枠を外しても消さない（消すと 0 に戻り、「空と知っていた」古い画面の ABA の守りが外れる。数字 1 つなので、タブの間だけ持つ）
   */
  const gens = new Map<string, number>()
  const genOf = (slot: string) => gens.get(slot) ?? 0
  /**
   * 枠 → 受付が最後に読んだ・書いた中身の写し（どの書き手でも）。書いたあとの中身がこれと同じなら、中身は変わっていない＝世代を進めない。
   * 覚えている枠を書く前に読み直さない（読むと壊れた預かりの印を付ける副作用がある。再レビュー 2 回目の F6-b）。まだ覚えていない枠は、書く前に 1 回だけ読んで覚える（may）
   */
  const lastFp = new Map<string, string>()

  /** 枠の名前 → いまの中身の写し（枠の名前は 'draft'・'post:<番号札>'・'edit:<レシピの番号>'・'cook:<人>:<レシピ>:<部分>'） */
  function fpOf(slot: string): string {
    if (slot === 'draft') return fpDraft()
    if (slot.startsWith('post:')) return fpPost(slot.slice('post:'.length))
    if (slot.startsWith('edit:')) return fpEdit(Number(slot.slice('edit:'.length)))
    const [, u, r, ...part] = slot.split(':')
    return fpCookPart(Number(u), Number(r), part.join(':'))
  }
  /** 見直しの途中か（見直しの中で中身を読む口も包んであるので、見直しが見直しを呼ばないように） */
  let scanning = false
  /**
   * 出口 1 か所（2026-12-02、再レビュー 7 回目の必須 1・ユーザー決定「出口 1 か所で進める」）：置き場のどの口が呼ばれたあとも、
   * 受付が覚えている枠（lastFp）の中身を全部見直し、変わった枠の世代を進めて、覚えている中身をいまの中身にする。
   * 前は、書き手の書く・外す口（wrote）だけが世代を進め、ログインの片づけ（別の人の預かりを捨てる）・投稿の上限の押し出しは進めなかった。
   * 捨てたあと同じ中身が書き直されると、中身も世代も離れた古い画面の知っているままに見え、古い画面の外す・書くが新しい入力を消した。
   * 口ごとに「進める」を足す形だと、新しい口を足すたびに忘れうるので、置き場の口をまとめて包む（watch）。
   * 覚えていない枠（受付がまだ読んでも書いてもいない）は見ない（その枠を知っている書き手はいない。初めて書く前に may が覚える）。
   * 口を呼ぶ前にも見直す（受付を通らない変化〔期限切れの片づけ・別の受付〕に、書く前に必ず気づく。前に読んだかどうかで結果を変えない。
   * 呼ぶ前に見ないと、X→〔外〕Y→〔書き手〕X の並びが、書く前にたまたま読んだ置き場〔draft〕では ABA、読まない置き場では「変わっていない」になった）
   */
  function noteChanges() {
    if (scanning) return
    scanning = true
    try {
      for (const [slot, fp] of lastFp) {
        const cur = fpOf(slot)
        if (cur !== fp) {
          gens.set(slot, genOf(slot) + 1)
          lastFp.set(slot, cur)
        }
      }
    } finally {
      scanning = false
    }
  }
  /** 置き場の口を全部包む（関数の欄は、呼ぶ前と呼んだあとに noteChanges。メモリだけの口と、関数でない欄〔cooks.live などのメモリの印〕はそのまま） */
  function watch<T extends object>(store: T): T {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(store)) {
      out[k] =
        typeof v === 'function' && !MEMORY_ONLY.has(k)
          ? (...args: unknown[]) => {
              noteChanges()
              try {
                return (v as (...a: unknown[]) => unknown)(...args)
              } finally {
                noteChanges()
              }
            }
          : v
    }
    return out as T
  }
  /** いまログインしている人（だれもいなければ null）。別の人の預かりを捨てる discardOthers が読む */
  const me = () => deps.userId()

  /** 画面ごとの書き手を作る（受付の中とテストだけ。画面には screen で、書く口のない画面の口を渡す） */
  function writer() {
    let left = false
    /** 枠 → この書き手が最後に読んだ・書いたときの世代と中身の写し */
    const seen = new Map<string, { gen: number; fp: string }>()
    /** 読んだ：画面にいる間だけ覚える（離れたあとに読むと、新しい画面の直しを「自分の知っている中身」にしてしまう） */
    const saw = (slot: string, fp: string) => {
      lastFp.set(slot, fp)
      if (!left) seen.set(slot, { gen: genOf(slot), fp })
    }
    /**
     * 書いてよいか：画面にいる間はいつも。離れたあとは、自分が最後に読んだ・書いたあと、ほかの書き手が枠を一度も書いていない
     * （世代が同じ）、かつ中身も同じ（受付を通らない変わり方〔上限の押し出し・期限切れの片づけ〕も止める）ときだけ。
     * 枠のいまの中身（fp）は、離れたときと、受付がまだ覚えていない枠のとき（1 回だけ）に読む（画面にいる間に毎回読み直さない。
     * 読むと壊れた印を付ける副作用もある。再レビュー 2 回目の F6-b）
     */
    const may = (slot: string, fp: () => string) => {
      // 受付が覚えていない枠は、書く前の中身をまず覚える（読むだけ。この書き手の知っている中身〔seen〕にはしない）。
      // 書いたあとの中身と比べて、中身が変わったときだけ世代を進めるため（2026-12-02、再レビュー 8 回目の小さい 3：前は覚えていない枠を
      // 必ず「変わった」と数え、空の枠を外すだけで世代が進み、触れていない離れた画面の書きが止まった。覚えていない枠を読むのは、その枠で 1 回だけ）
      if (!lastFp.has(slot)) lastFp.set(slot, fp())
      if (!left) return true
      const s = seen.get(slot) ?? { gen: 0, fp: EMPTY }
      return s.gen === genOf(slot) && s.fp === fp()
    }
    /**
     * 書いた：中身が変わったら世代を進め、書いたあとの世代と中身を覚える（離れたあとに続けて書く・外す後始末も、自分の書いた中身として比べる）。
     * 中身が変わらない書きこみでも、自分の知っている中身にはする（同じ中身なので、ほかの書き手の守りも変わらない）。
     * 書く前に may が枠を覚えるので、ここで覚えていない枠は来ない（来たら安全側で「変わった」と数える）
     */
    const wrote = (slot: string, fp: string) => {
      if (lastFp.get(slot) !== fp) gens.set(slot, genOf(slot) + 1)
      lastFp.set(slot, fp)
      seen.set(slot, { gen: genOf(slot), fp })
    }

    const draft = {
      peek(): Draft | null {
        const d = rawDraft.peek()
        saw('draft', JSON.stringify(d))
        return d
      },
      /**
       * 預ける（別の画面の預かりを上書きするときは、前の預かりを一覧の預かりへ移す＝keepDisplaced）。書けなかったら false。
       * 離れた画面が守りで止められたときは true（false は「sessionStorage に書けずメモリだけ」の意味で、呼ぶ側が「画面を閉じると消えます」を出す。
       * 止められたのは新しい画面が書いていたからで、離れた画面の入力は、隠れたときの預かりに残っている。2026-12-01、再レビュー 5 回目の小さい S5）
       */
      save(d: Draft, opts?: { navs?: number }): boolean {
        if (!may('draft', fpDraft)) return true
        keepDisplaced(d, opts?.navs ?? 2, {
          mayPost: (key) => may(`post:${key}`, () => fpPost(key)),
          wrotePost: (key) => wrote(`post:${key}`, fpPost(key)),
          mayEdit: (recipeId) => may(`edit:${recipeId}`, () => fpEdit(recipeId)),
          wroteEdit: (recipeId) => wrote(`edit:${recipeId}`, fpEdit(recipeId)),
        })
        const ok = rawDraft.save(d)
        wrote('draft', fpDraft())
        return ok
      },
      clear() {
        if (!may('draft', fpDraft)) return
        rawDraft.clear()
        wrote('draft', fpDraft())
      },
      takeBroken: () => rawDraft.takeBroken(),
      persisted: () => rawDraft.persisted(),
      /** ログインしたとき・投稿画面を開いたとき：いまの人でない人の預かりなら捨てて true（人は受付が読む＝me） */
      discardOthers: () => { const u = me(); return u !== null && rawDraft.discardIfOtherUser(u) },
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
        if (!may(slot, () => fpPost(entry.idempotencyKey))) return { dropped: 0, stored: true }
        const r = pendingPost.upsert(entry)
        wrote(slot, fpPost(entry.idempotencyKey))
        // 上限（5 件）を超えて、最も古い書きかけを捨てた：黙って捨てない（U14）。一言は受付が出す
        // （前は呼ぶ側ごとに書き、6 か所のうち 1 か所にしかなかった。2026-12-01、C-F6 の再レビュー 2 回目の F6-a）
        if (r.dropped > 0) deps.flash().show(PENDING_DROPPED, 'notice')
        return r
      },
      remove(key: string) {
        const slot = `post:${key}`
        if (!may(slot, () => fpPost(key))) return
        pendingPost.remove(key)
        wrote(slot, fpPost(key))
      },
      /** 札を使い終えた印（メモリだけ。守りの外） */
      markUsed: (key: string, fingerprint: string) => pendingPost.markUsed(key, fingerprint),
      usedAs: (key: string) => pendingPost.usedAs(key),
      persisted: () => pendingPost.persisted(),
      takeBroken: () => pendingPost.takeBroken(),
      discardOthers: () => { const u = me(); return u !== null && pendingPost.discardIfOtherUser(u) },
    }

    const edit = {
      get(recipeId: number): unknown {
        const p = pendingEdit.get(recipeId)
        saw(`edit:${recipeId}`, JSON.stringify(p))
        return p
      },
      save(entry: PendingEdit): boolean {
        const slot = `edit:${entry.recipeId}`
        if (!may(slot, () => fpEdit(entry.recipeId))) return true
        const ok = pendingEdit.save(entry)
        wrote(slot, fpEdit(entry.recipeId))
        return ok
      },
      remove(recipeId: number) {
        const slot = `edit:${recipeId}`
        if (!may(slot, () => fpEdit(recipeId))) return
        pendingEdit.remove(recipeId)
        wrote(slot, fpEdit(recipeId))
      },
      persisted: () => pendingEdit.persisted(),
      takeBroken: () => pendingEdit.takeBroken(),
      discardOthers: () => { const u = me(); return u !== null && pendingEdit.discardIfOtherUser(u) },
    }

    /**
     * 作ってみたの枠の書きかえ（守りつき）。parts＝この書きかえが変える部分（'cook'＝記録・'tip:<記録の番号>'＝そのコツ）。
     * 離れたあとは、変える部分が全部、ほかの書き手が中身を変えていない（世代と中身が、自分の最後に読んだ・書いたときのまま）ときだけ書く（1 つでもちがえば、何も書かない）
     */
    function cookWrite<T>(userId: number, recipeId: number, parts: string[], skip: T, fn: () => T): T {
      if (!parts.every((p) => may(cookSlot(userId, recipeId, p), () => fpCookPart(userId, recipeId, p)))) return skip
      const r = fn()
      for (const p of parts) wrote(cookSlot(userId, recipeId, p), fpCookPart(userId, recipeId, p))
      return r
    }
    /** put が変える部分（渡した部分だけ。cookStore.ts の put は、ほかの部分をそのまま写す） */
    const putParts = (part: { cook?: PendingCookSend | null; tip?: PendingTip; dropTip?: number }) => [
      ...(part.cook !== undefined ? ['cook'] : []),
      ...(part.tip ? [`tip:${part.tip.cookId}`] : []),
      ...(part.dropTip !== undefined ? [`tip:${part.dropTip}`] : []),
    ]
    const cook = {
      /** 画面の外で持つ旗（送信中・開き直させる回数）。読むだけ */
      live: cooks.live,
      get(userId: number, recipeId: number): PendingCook | null {
        const e = cooks.get(userId, recipeId)
        // 読んだ部分を覚える（記録の部分は、ないときも「ない」を覚える。コツは、ある記録の番号の分だけ。ないコツは「空」とみなす＝EMPTY）
        saw(cookSlot(userId, recipeId, 'cook'), JSON.stringify(e?.cook ?? null))
        for (const [id, body] of Object.entries(e?.tips ?? {})) saw(cookSlot(userId, recipeId, `tip:${id}`), JSON.stringify(body))
        // 前に読んだ・書いたが、いまはないコツ（期限切れの片づけなど、受付を通らずに消えた）も「ない」と読んだことにする（lastFp を古いまま残さない。
        // 2026-12-02、再レビュー 6 回目の小さい S1）
        const prefix = cookSlot(userId, recipeId, 'tip:')
        for (const slot of [...lastFp.keys()]) if (slot.startsWith(prefix) && !(slot.slice(prefix.length) in (e?.tips ?? {}))) saw(slot, EMPTY)
        return e
      },
      put: (userId: number, recipeId: number, part: { cook?: PendingCookSend | null; tip?: PendingTip; dropTip?: number }, at: number, opts?: { exactSent?: boolean }) =>
        cookWrite(userId, recipeId, putParts(part), true, () => cooks.put(userId, recipeId, part, at, opts)),
      dropPendingCook: (userId: number, recipeId: number, key: string, at: number) =>
        cookWrite(userId, recipeId, ['cook'], undefined, () => cooks.dropPendingCook(userId, recipeId, key, at)),
      markPendingSent: (userId: number, recipeId: number, key: string, at: number) =>
        cookWrite(userId, recipeId, ['cook'], undefined, () => cooks.markPendingSent(userId, recipeId, key, at)),
      dropPendingTip: (userId: number, recipeId: number, cookId: number, at: number, bodies?: string[]) =>
        cookWrite(userId, recipeId, [`tip:${cookId}`], undefined, () => cooks.dropPendingTip(userId, recipeId, cookId, at, bodies)),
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
      /** ログインしたとき：いまの人でない人の預かりを捨てる（別の人の枠なので守りの比べはしない。世代は noteChanges が進める） */
      discardOthers: () => { const u = me(); return u !== null && cooks.discardIfOtherUser(u) },
    }

    const w = {
      draft,
      post,
      edit,
      cook,
      /** 依頼書（stashOps.ts の op で作った物）を、この書き手で実行する。封のない物は例外で止める */
      run<R>(o: StashOp<R>): R {
        return applyOp(o, w)
      },
      /** 画面を離れた（部品が外れた）。このあとの書きかえ・外すは、ほかの書き手がその枠の中身を変えていないときだけ（may） */
      leave() {
        left = true
      },
    }
    return w
  }

  /**
   * 画面の口（画面の部品がもらう物）。書き手から、読む口・守りの外のメモリの印・run・leave だけを写す。
   * 書く・外す口は実物ごと入れない（型をごまかしても呼べない。書くのは run に依頼書を渡すときだけ。
   * 2026-12-01、C-F6 の再レビュー 4 回目・ユーザー決定「鍵を渡さない形にする」）
   */
  function screen() {
    const w = writer()
    return Object.freeze({
      draft: Object.freeze({ peek: w.draft.peek, takeBroken: w.draft.takeBroken, persisted: w.draft.persisted }),
      post: Object.freeze({
        find: w.post.find,
        has: w.post.has,
        newestFor: w.post.newestFor,
        markUsed: w.post.markUsed,
        usedAs: w.post.usedAs,
        persisted: w.post.persisted,
        takeBroken: w.post.takeBroken,
      }),
      edit: Object.freeze({ get: w.edit.get, persisted: w.edit.persisted, takeBroken: w.edit.takeBroken }),
      cook: Object.freeze({
        live: w.cook.live,
        get: w.cook.get,
        isSending: w.cook.isSending,
        setSending: w.cook.setSending,
        isTipSending: w.cook.isTipSending,
        setTipSending: w.cook.setTipSending,
        keyFor: w.cook.keyFor,
        adoptKey: w.cook.adoptKey,
        dropKey: w.cook.dropKey,
        noteMade: w.cook.noteMade,
        lastMade: w.cook.lastMade,
        expired: w.cook.expired,
        persisted: w.cook.persisted,
        takeBroken: w.cook.takeBroken,
      }),
      run: w.run,
      leave: w.leave,
    })
  }

  /**
   * ログインしたあとの片づけ（createCookShare が、session のログインの受け口 onLogin からだけ呼ぶ。画面からは呼べない）。
   * いまログインした人でない人の預かりを 4 つの置き場の全部で捨て、壊れた印を全部取り出して、結果（捨てたか・壊れていたか）だけを返す。
   * 全部を必ず確かめる（|| で片方だけにしない。残った印があとの画面で 2 回目の一言にならないように）。
   * 2026-12-02、再レビュー 7 回目の推奨 1・ユーザー決定「ログインの処理の中に移す」：前は stash.ts が settleOnLogin を書き出していて、
   * どの画面からでも好きな番号で呼べ、いまの人の預かりが「別の人のもの」として黙って消えた
   */
  function settleLogin(): { otherUser: boolean; broken: boolean } {
    const w = writer()
    const other = [w.draft.discardOthers(), w.post.discardOthers(), w.edit.discardOthers(), w.cook.discardOthers()]
    const broken = [w.draft.takeBroken(), w.post.takeBroken(), w.edit.takeBroken(), w.cook.takeBroken()]
    w.leave()
    return { otherUser: other.some(Boolean), broken: broken.some(Boolean) }
  }

  return { writer, screen, settleLogin }
}

/** 画面の口（useStash の結果） */
export type ScreenStash = ReturnType<Stash['screen']>

/**
 * アプリの文脈（CookShare）に置く受付の印。中身のない凍った物で、screen も writer も持たない
 * （2026-12-01、再レビュー 5 回目の推奨 2：前は screen を持ち、部品の中で cs.stash.screen() と書くと、離れる印のない画面の口が作れた）。
 * 画面の口をもらえるのは、部品の setup の中の useStash()（＝useScreenStash。外れるとき leave）だけ。ログイン後の片づけは、session のログインの受け口から createCookShare が受付の settleLogin を呼ぶ（画面からは呼べない）。
 * 書き手を引く口・離れる印のない画面の口は、どこにも書き出さない（どの書き方で stash.ts を読み込んでも手に入らない。import の決まりは src/stash-imports-static.test.ts が補助で見る）
 */
export type StashFront = { readonly __stashFront: true }
/** 印 → 中の受付（画面の口を作るときに引く。この部品の外へは出さない） */
const internals = new WeakMap<StashFront, Stash>()

/** 受付から、アプリの文脈に置く印を作る（createCookShare だけが呼ぶ） */
export function frontOf(s: Stash): StashFront {
  const f = Object.freeze({}) as StashFront
  internals.set(f, s)
  return f
}
function stashOf(f: StashFront): Stash {
  const s = internals.get(f)
  if (!s) throw new Error('受付の印ではない')
  return s
}
/**
 * 画面の部品の中で画面の口をもらう（setup の中で呼ぶ）。部品が外れるときに leave を必ず呼ぶ
 * （画面が呼び忘れて、離れた画面の後始末が新しい画面の直しを上書きする穴を作らないため）。
 * 部品の setup の外（部品がない所・onMounted の中など）で呼ぶと、外れるときの leave が付かないので、例外で止める
 * （2026-12-02、再レビュー 6 回目の小さい S5・ユーザー決定「危ない口を書き出さない」：画面の口は、必ず離れる印つきでしか作れない）
 */
export function useScreenStash(front: StashFront): ScreenStash {
  const inst = getCurrentInstance()
  if (!inst || inst.isMounted) throw new Error('useStash は画面の部品の setup の中で呼ぶ（外れるときに「離れた」を付けるため）')
  const sc = stashOf(front).screen()
  onBeforeUnmount(() => sc.leave())
  return sc
}
