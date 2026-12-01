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
} & ArrangeFields

/**
 * アレンジして作る画面（screen-design-arrange.md 3 節・8.2 節の決めたこと 11）の預かりに足す欄。
 * 親の欄（parentRecipeId・parentVersion・parentCopy・parentTitle）は、再読み込みのあと親を読まずに画面を開くために入れる。
 * arrangeOf は「どの親のアレンジ画面の預かりか」の印（親の欄が壊れて読めなくても、別の画面の預かりと取りちがえないため）。
 * 親の欄の形は、使う画面（arrangeForm.ts の readParentFields）が確かめる。ここでは中身を問わない
 */
export type ArrangeFields = {
  arrangeOf?: number
  /**
   * 「新しいレシピとして投稿する」でふつうの投稿に切りかえた画面の預かり（2026-11-18 決定・必須 1）。
   * URL は ?parent= のまま（決めたこと 8）なので、arrangeOf はその親の番号。同じ URL で開き直すと「親なしの投稿」として戻す
   */
  detached?: boolean
  parentRecipeId?: unknown
  parentVersion?: unknown
  parentCopy?: unknown
  parentTitle?: unknown
  /** リベンジ版の投稿（3-3 ②-2）：失敗の記録の番号。親の欄と同じ組で預かり・戻し・外す（読む画面が正の整数かを確かめる） */
  revengeOf?: unknown
  /**
   * 利用者が自分で外したリベンジ版の記録の番号（「アレンジ版として投稿する」「新しいレシピとして投稿する」を押して revengeOf を外した）。
   * ログイン画面へ移って URL の ?revenge= が残ったまま戻っても、自分で外したのに「リベンジ版としては開いていません」（G4）を出さないための印
   * （番号つき：別の記録〔?revenge=8〕で開いたときは、使われなかったことを伝える）。読む画面が正の整数かを確かめる
   */
  revengeDropped?: unknown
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

/**
 * 1 つの置き場（sessionStorage の 1 つのキー）に、文字を出し入れする部品。
 * sessionStorage に書けなかったとき（容量いっぱいなど）は、この画面のメモリに預ける。
 * ログイン画面へ移ってログインし直すのは同じ画面の中なので、再読み込みしない限りこれで戻せる
 * （書けなかったからといって、書いていた入力を黙って捨てない）
 * コメントの書きかけの置き場（commentStore.ts）も、これを使う（3-4）
 */
export function createSlot(storage: Storage, slot: string) {
  let memory: string | null = null
  // 中身が壊れていて捨てたことがある（JSON として読めない）。画面が「読み取れなかった」の一言を出すまで覚えておく
  let broken = false
  return {
    /** 書く。書けなかったらメモリに預けて false */
    write(text: string): boolean {
      try {
        storage.setItem(slot, text)
        memory = null
        return true
      } catch {
        memory = text
        return false
      }
    },
    /**
     * 読む。メモリに預けたものがあれば、そちらを先に使う（書けなくなる前の古い中身が sessionStorage に残っていても、
     * それを戻さない。メモリのほうが新しい）
     */
    read(): string | null {
      if (memory !== null) return memory
      try {
        return storage.getItem(slot)
      } catch {
        return null
      }
    },
    /** sessionStorage に入っているか（false＝書けずにこの画面のメモリだけにある。画面を閉じると消える） */
    persisted(): boolean {
      return memory === null
    },
    remove() {
      memory = null
      try {
        storage.removeItem(slot)
      } catch {
        // 消せなくても、次に預けるときに上書きされる
      }
    },
    /** 壊れた中身を捨てた印をつける */
    markBroken() {
      broken = true
    },
    /** 壊れた中身を捨てたことがあれば true を返し、印を消す（一言を 1 回だけ出すため） */
    takeBroken(): boolean {
      const b = broken
      broken = false
      return b
    },
  }
}

/** JSON として読む。読めなければ undefined（null は「入っていない」と区別する） */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** slot：置き場の名前（ログイン画面へ移るときの預かりは DRAFT_KEY） */
export function createDraftStore(storage: Storage, slot: string = DRAFT_KEY) {
  const box = createSlot(storage, slot)

  /**
   * 預ける。sessionStorage に書けなかったら、この画面のメモリに預けて false（再読み込みすると消える）。
   * opts.navs：別の画面の預かりを上書きするときの一言を、このあとの移動の何回目まで残すか（createCookShare の keepDisplaced が使う。
   * ログイン画面へ移る道は 2、「投稿し直す」で投稿画面へ移る道は 1。ここでは使わない）
   */
  function save(d: Draft, _opts?: { navs?: number }): boolean {
    return box.write(JSON.stringify(d))
  }
  /** 預かっているものを読む（消さない）。形がおかしければ捨てて null（捨てたことは takeBroken で分かる） */
  function peek(): Draft | null {
    const text = box.read()
    if (text === null) return null
    const d = parseJson(text) as any
    if (d && typeof d === 'object' && typeof d.userId === 'number' && (d.kind === 'new' || d.kind === 'edit')) return d as Draft
    // 壊れた中身：捨てるが、黙って捨てない（投稿・編集の画面が「読み取れなかった」の一言を出す）
    box.remove()
    box.markBroken()
    return null
  }
  function clear() {
    box.remove()
  }
  /** ログインしたとき：別の人の預かりなら捨てて true（「戻しませんでした」を出す）。同じ人なら残して false */
  function discardIfOtherUser(userId: number): boolean {
    const d = peek()
    if (!d || d.userId === userId) return false
    clear()
    return true
  }
  return { save, peek, clear, discardIfOtherUser, takeBroken: box.takeBroken, persisted: box.persisted }
}
export type DraftStore = ReturnType<typeof createDraftStore>

// ---------------------------------------------------------------- 結果が分からない失敗のあとの預かり（U1〜U16）

/** 投稿の預かりの 1 件（番号札ごと） */
/**
 * sent：false は、タブが隠れた・閉じるときに預けた、まだその札で送っていない書きかけ（期限の判定をしない）。
 * ないときは送ったもの（前の版の画面が書いた預かり＝安全側）。screen-design.md の 2.4 節「タブが隠れたとき・閉じるときの書きかけの預かり」
 */
export type PendingPost = { userId: number; idempotencyKey: string; savedAt: number; form: unknown; sent?: false } & ArrangeFields
/** 投稿の預かりの上限（U14）。超えたら最も古いものを捨て、一言を出す */
export const PENDING_POST_LIMIT = 5
export const PENDING_DROPPED = '古い書きかけを 1 件、保存できませんでした'
/** 預かりを戻したときの一言（U13・U16） */
export const PENDING_RESTORED = '前に書いていた内容を戻しました'
/** sessionStorage に書けず、この画面のメモリにしか預けられなかったときの一言（黙って「預かってあります」と言わない） */
export const PENDING_NOT_STORED = '入力を預かれませんでした。この画面を閉じると消えます'

/**
 * 投稿の預かり：番号札ごとの一覧（U14）。投稿画面を 2 回開いて両方が結果の分からない失敗になっても、先の預かりを上書きしない。
 * - 一覧の並びは「預けた順」（後ろほど新しい）。時計が戻っても順番がくずれないよう、savedAt では並べない
 * - 書くたびに置き場を読み直してから書く（同じ置き場を使うほかの画面が足した分を、古い一覧で上書きして消さない）
 * - 1 件ずつ形を確かめる。読めない 1 件は、ほかの読める預かりを巻きこまない
 */
export function createPendingPostStore(storage: Storage, slot: string = PENDING_POST_KEY) {
  const box = createSlot(storage, slot)
  // この画面で、読めない 1 件を見つけて捨てたか（全体が壊れていたときの印とは別に数える）
  let droppedUnreadable = false
  /**
   * 使い終えた番号札（2xx が届いた）→ 送った中身の指紋。この画面のメモリだけ（預かりではない）。
   * 送っている間に離れ、新しく開いた投稿画面が同じ札の預かりを戻していたとき、その画面が投稿済みの入力を
   * 「送っていない書きかけ」として書き戻さないために使う（2026-12-01、C-F6 のレビューの S3・ユーザー決定 A）
   */
  const used = new Map<string, string>()

  /** 一覧を読む。全体が壊れていたら捨てて空にし、印をつける。1 件ずつの形は、ここでは確かめない（並びと数を保つため） */
  function readAll(): unknown[] {
    const text = box.read()
    if (text === null) return []
    const v = parseJson(text)
    if (Array.isArray(v)) return v
    // 前の版の画面が預けた形（1 件だけのオブジェクト）：一覧の 1 件として読む（版を上げただけで預かりを消さない）
    if (v && typeof v === 'object' && (v as any).kind === 'new') return [v]
    box.remove()
    box.markBroken()
    return []
  }
  /** 書く。sessionStorage に書けたら true（空にしたときも true） */
  function writeAll(list: unknown[]): boolean {
    if (list.length === 0) {
      box.remove()
      return true
    }
    return box.write(JSON.stringify(list))
  }
  /** 1 件が「この形」か（userId・番号札・入力がある。savedAt は数でなくても期限切れとして扱うので、ここでは問わない） */
  const isEntry = (x: any): x is PendingPost =>
    !!x && typeof x === 'object' && typeof x.userId === 'number' && typeof x.idempotencyKey === 'string' && x.idempotencyKey !== ''
  const keyOf = (x: any): string | null => (x && typeof x === 'object' && typeof x.idempotencyKey === 'string' ? x.idempotencyKey : null)

  return {
    /**
     * その人の、いちばん新しい「読める」預かりを返す（消さない）。
     * その人の読めない預かり（形がちがう・入力が読めない）は、ここで捨てて印をつける（黙って捨てない）。
     * readForm は入力の形を確かめる関数（recipeForm.ts の readDraftForm）。
     * accept を渡したときは、それが真の預かりの中からだけ選ぶ（アレンジ画面は同じ親のもの、ふつうの投稿画面は親のないもの）。
     * 選ばなかった預かりは、消さずにそのまま残す（別の画面で戻すため）
     */
    newestFor(userId: number, readForm: (f: unknown) => unknown, accept: (x: PendingPost) => boolean = () => true): PendingPost | null {
      const list = readAll()
      const kept: unknown[] = []
      let removed = false
      for (const x of list) {
        const mine = !!x && typeof x === 'object' && (x as any).userId === userId
        // 自分の預かりで、形が読めないもの：捨てる（別の人のものは、ここでは触らない＝discardIfOtherUser の仕事）
        if (mine && (!isEntry(x) || readForm((x as any).form) === null)) {
          removed = true
          continue
        }
        // 持ち主も分からない壊れた 1 件：だれのものか分からないので、自分の画面で「読み取れなかった」と伝えて捨てる
        if (!mine && !(x && typeof x === 'object' && typeof (x as any).userId === 'number')) {
          removed = true
          continue
        }
        kept.push(x)
      }
      if (removed) {
        writeAll(kept)
        droppedUnreadable = true
      }
      for (let i = kept.length - 1; i >= 0; i--) {
        const x = kept[i] as PendingPost
        if (x.userId === userId && accept(x)) return x
      }
      return null
    },
    /** その番号札の預かりがあるか（離れる確認の文言を決めるため） */
    has(key: string): boolean {
      return readAll().some((x) => keyOf(x) === key)
    },
    /** その番号札の預かりを返す（消さない）。形が合わなければ null */
    find(key: string): PendingPost | null {
      const x = readAll().find((e) => keyOf(e) === key)
      return isEntry(x) ? x : null
    },
    /**
     * 預ける（同じ番号札があれば、その場所で中身を差しかえる。なければ後ろに足す）。
     * 上限を超えたら、前から（古いものから）捨てる。捨てた件数（0 でなければ一言を出す）と、sessionStorage に書けたかを返す
     */
    upsert(entry: PendingPost): { dropped: number; stored: boolean } {
      const list = readAll()
      const i = list.findIndex((x) => keyOf(x) === entry.idempotencyKey)
      if (i >= 0) list[i] = entry
      else list.push(entry)
      let dropped = 0
      while (list.length > PENDING_POST_LIMIT) {
        list.shift()
        dropped++
      }
      return { dropped, stored: writeAll(list) }
    },
    /** sessionStorage に入っているか（false なら、この画面のメモリだけ） */
    persisted: box.persisted,
    /** その番号札の預かりだけを外す（成功・404・期限切れ）。ほかの番号札の預かりは消さない */
    remove(key: string) {
      const list = readAll()
      const next = list.filter((x) => keyOf(x) !== key)
      if (next.length !== list.length) writeAll(next)
    },
    /** ログインしたとき：別の人の預かりを全部捨てる。捨てたら true（「戻しませんでした」を出す） */
    discardIfOtherUser(userId: number): boolean {
      const list = readAll()
      const next = list.filter((x) => !!x && typeof x === 'object' && (x as any).userId === userId)
      if (next.length === list.length) return false
      writeAll(next)
      // 持ち主の分からない壊れた 1 件だけを捨てたときは「別のアカウント」とは言わない（読み取れなかった、の印にする）
      const others = list.some((x) => !!x && typeof x === 'object' && typeof (x as any).userId === 'number' && (x as any).userId !== userId)
      if (!others) {
        droppedUnreadable = true
        return false
      }
      return true
    },
    /** 壊れた中身（全体・1 件）を捨てたことがあれば true を返し、印を消す */
    takeBroken(): boolean {
      const b = box.takeBroken() || droppedUnreadable
      droppedUnreadable = false
      return b
    },
    /** その札で 2xx が届いた（送った中身の指紋を覚える。メモリだけ） */
    markUsed(key: string, fingerprint: string) {
      used.set(key, fingerprint)
    },
    /** その札を使い終えていれば、送った中身の指紋。まだなら null */
    usedAs: (key: string): string | null => used.get(key) ?? null,
  }
}
export type PendingPostStore = ReturnType<typeof createPendingPostStore>

/**
 * 編集の預かりの 1 件（レシピごとに 1 つ。U13）。
 * - sentBody：結果が分からなかった保存で送った中身。開き直したあとの 409 で「先に保存された内容」がこれと同じなら、
 *   自分の前の送信が保存されていたと分かる（「前の送信がすでに保存されていました…」を出す）
 * - alreadySaved：投稿の送り直しで「前の送信がすでに保存されていて、中身がちがう」と分かった入力の引き継ぎ（U3）。
 *   編集画面は 409 と同じ 2 択で見せ、送る version は開いたときに読んだ version（version はここでは使わない）
 */
export type PendingEdit = {
  userId: number
  recipeId: number
  version: number
  savedAt: number
  form: unknown
  sentBody?: unknown
  alreadySaved?: boolean
}
export const PENDING_EDIT_KEY = 'cookshare.pendingEdit'

/**
 * 編集の預かり：レシピの番号ごとに 1 つ（U13）。置き場の中は { "番号": 預かり } の形。
 * 期限は設けない（2026-11-13 にユーザーと決定）：保存は読んだときの version で送るので、古ければ 409 の画面になり、黙って上書きしない。
 * 期限切れで戻さないと入力が黙って消えるため、時間では掃除しない。空にするのは、成功・404・403・「先に保存された内容を使う」・
 * 別の人のログインのとき（sessionStorage なので、タブを閉じれば消える）
 */
export function createPendingEditStore(storage: Storage, slot: string = PENDING_EDIT_KEY) {
  const box = createSlot(storage, slot)

  function readAll(): Record<string, unknown> {
    const text = box.read()
    if (text === null) return {}
    const v = parseJson(text)
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>
    box.remove()
    box.markBroken()
    return {}
  }
  /** 書く。sessionStorage に書けたら true（空にしたときも true） */
  function writeAll(all: Record<string, unknown>): boolean {
    if (Object.keys(all).length === 0) {
      box.remove()
      return true
    }
    return box.write(JSON.stringify(all))
  }

  return {
    /** そのレシピの預かりを読む（消さない）。形は呼ぶ側が確かめる */
    get(recipeId: number): unknown {
      return readAll()[String(recipeId)] ?? null
    },
    /** 預ける。sessionStorage に書けたら true（false なら、この画面のメモリだけ） */
    save(entry: PendingEdit): boolean {
      const all = readAll()
      all[String(entry.recipeId)] = entry
      return writeAll(all)
    },
    /** sessionStorage に入っているか（false なら、この画面のメモリだけ） */
    persisted: box.persisted,
    remove(recipeId: number) {
      const all = readAll()
      if (!(String(recipeId) in all)) return
      delete all[String(recipeId)]
      writeAll(all)
    },
    /** ログインしたとき：別の人の預かりを全部捨てる。捨てたら true */
    discardIfOtherUser(userId: number): boolean {
      const all = readAll()
      let other = false
      let changed = false
      for (const k of Object.keys(all)) {
        const e = all[k] as any
        const owner = e && typeof e === 'object' && typeof e.userId === 'number' ? (e.userId as number) : null
        if (owner === userId) continue
        delete all[k]
        changed = true
        // 持ち主の分からない壊れた 1 件は「別のアカウント」とは言わず、「読み取れなかった」の印にする
        if (owner === null) box.markBroken()
        else other = true
      }
      if (changed) writeAll(all)
      return other
    },
    takeBroken: box.takeBroken,
  }
}
export type PendingEditStore = ReturnType<typeof createPendingEditStore>
