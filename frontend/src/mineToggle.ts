// 詳細の「📌 作りたい」「⭐ 定番にする」「♡ お気に入り」1 つぶんの状態と動き（第 3 段階 3-3 の ②-1・3-4。決まりの本体は
// docs/screen-design-stage3.md の 2.2 節「付ける・外す」とその全マスの表、♡ の数と A→B→A は docs/screen-design-social.md の 1 節。
// 全マスは src/mine-toggle-matrix.test.ts・src/favorite-toggle-matrix.test.ts・src/favorite-count-matrix.test.ts、A→B→A は src/mine-toggle-inflight.test.ts）。
// 見た目は components/MineToggle.vue。文言は mineText.ts・socialText.ts の関数が返す文だけを使う（種類ごとの選び分けは toggleTexts）。
//
// 部品の中ではなく、ここ（持ち主が作って渡す）に状態を置く理由：「⭐」は成功の画面（記録 → 失敗 → また成功、で何度も作り直される箱）の中に出るので、
// 箱の中に状態を置くと、押した結果が作り直しで「最初の状態」に戻って食いちがう（付いているのに「付いていない」と出る）。
// 持ち主（DetailView の作りたい・♡・CookSection の定番）はレシピごとに 1 つ作り、離れるとき（レシピが変わる・画面を外す）に dispose する。
import { computed, reactive, shallowRef } from 'vue'
import type { CookShare } from './context'
import { ApiError, SessionExpiredError } from './session'
import { isLimitError } from './saveError'
import { judgeExpiry } from './tipsLoadGuard'
import { MINE_RECIPE_GONE, mineButtonName, mineLeftMessage, mineUnsure, type MineKind } from './mineText'
import { FAVORITE_BUTTON, FAVORITE_RECIPE_GONE, favoriteLeftMessage, favoriteUnsure } from './socialText'
import { createCountLedger } from './toggleCount'

/** 付ける・外すの種類（道の末尾 /api/recipes/{id}/{kind} と同じ）。マイ記録のタブと 1 対 1 の MineKind に、3-4 の ♡ を足したもの */
export type ToggleKind = MineKind | 'favorite'

/** 種類ごとの文言（名前・404・結果が分からない・離れた先の一言）。作りたい・定番は mineText.ts、♡ は socialText.ts */
export function toggleTexts(kind: ToggleKind) {
  if (kind === 'favorite') {
    return {
      name: FAVORITE_BUTTON,
      gone: FAVORITE_RECIPE_GONE,
      unsure: (putting: boolean) => favoriteUnsure(putting),
      left: (reason: 'unsure' | 'gone', title: string) => favoriteLeftMessage(reason, title),
    }
  }
  return {
    name: mineButtonName(kind),
    gone: MINE_RECIPE_GONE,
    unsure: (putting: boolean) => mineUnsure(kind, putting),
    left: (reason: 'unsure' | 'gone', title: string) => mineLeftMessage(reason, kind, title),
  }
}

export type MineToggleOptions = {
  cs: CookShare
  recipeId: number
  title: string
  kind: ToggleKind
  /** 詳細を読んだ人（札を付けて読んだ人の番号。ログインなしなら null） */
  viewerId: number | null
  /** 詳細の返事の myWant・myStaple・favoritedByMe が「ちょうど true」だったか（false・null・文字・数・配列・キーなしは false） */
  loadedOn: boolean
  /**
   * 204 のあとに数を読み直す（♡ のお気に入りの数）。initial は詳細の返事の favorites（形が外れた値は出さない）。
   * 読み直しは GET /api/recipes/{id} を札なしで 1 回（S12）。届く順の決まりは toggleCount.ts
   */
  count?: { initial: unknown }
}

// ---------------------------------------------------------------- 送っている最中の操作（アプリ全体で 1 つ。S13）
// 送っている間に別のレシピへ移って戻ると（A→B→A）、戻った詳細は送る前の中身で開く。部品の中だけで旗を持つと、戻った画面が押せて 2 本目を送り、
// 返事のあとも「送る前の状態」のまま黙る（mine-toggle-inflight.test.ts）。そこで、送っている最中の操作をアプリ（CookShare）ごとに覚え、
// 同じ人・同じレシピ・同じ種類の部品を作り直したら、送っている間は押せなくし、返事の結果（分かったときだけ）に合わせる。
/** done は、返事のあとの状態（204 なら押した結果・404 なら付いていない・分からない／失敗なら null＝戻った画面の中身のままにする） */
type Inflight = { user: number; done: Promise<boolean | null> }
const inflights = new WeakMap<CookShare, Map<string, Inflight>>()
const inflightOf = (cs: CookShare) => {
  let m = inflights.get(cs)
  if (!m) inflights.set(cs, (m = new Map()))
  return m
}

export function createMineToggle(o: MineToggleOptions) {
  const { cs, recipeId, title, kind } = o
  const texts = toggleTexts(kind)
  const me = () => cs.session.state.user?.id ?? null
  /** 持ち主が外れた（別のレシピへ移った・画面を離れた）か。外れたあとの返事は、いまの画面に混ぜず、移った先に一言だけ出す */
  let alive = true
  const key = `${kind}:${recipeId}`

  // 押した結果は、押した人の番号つきで持つ（いまの人のものだけを見せる。人が変わったあとに、前の人の押した状態・送っている印・帯を出さない）。
  // 値は shallowRef：中の印（mark）を === で比べるので、reactive の包み（proxy）にしない
  /** 押した結果（押した瞬間の次の状態。失敗・404 では押す前・付いていないへ直す）。null＝まだ押していない（詳細の返事の値を見せる） */
  const override = shallowRef<{ user: number; on: boolean } | null>(null)
  const sending = shallowRef<{ user: number } | null>(null)
  const bandNow = shallowRef<{ user: number; text: string } | null>(null)

  // 数（♡ だけ）。台帳は reactive でないので、変えたら版の番号を進めて computed に知らせる
  const ledger = o.count ? createCountLedger(o.count.initial) : null
  const ledgerVersion = shallowRef(0)

  /** いま見せる状態。ログインなし・詳細を読んだ人と別の人のときは「押していない」（前の人の押した状態を出さない。isCookViewer と同じ守り） */
  const pressed = computed(() => {
    const u = me()
    if (u === null) return false
    if (override.value && override.value.user === u) return override.value.on
    return o.viewerId === u && o.loadedOn
  })
  const isSending = computed(() => sending.value !== null && sending.value.user === me())
  const band = computed(() => (bandNow.value && bandNow.value.user === me() ? bandNow.value.text : ''))
  /** 出す数（♡ だけ。数を持たない種類・形が外れた値は null） */
  const count = computed(() => {
    void ledgerVersion.value
    return ledger ? ledger.count() : null
  })
  /** 「数を更新できませんでした」を出すか */
  const countNote = computed(() => {
    void ledgerVersion.value
    return ledger ? ledger.note() : false
  })

  /** 204 のあとの数の読み直し（♡ だけ）。返事は、いまの画面・同じ人のときだけ入れる（離れた・人が変わったら捨てる） */
  async function reread(user: number) {
    if (!ledger) return
    const seq = ledger.stamp()
    const stillHere = () => alive && me() === user
    try {
      const { data } = await cs.session.call<{ favorites?: unknown }>('GET', `/api/recipes/${recipeId}`)
      if (!stillHere()) return
      ledger.learn(seq, data?.favorites)
    } catch (e) {
      if (!stillHere()) return
      if (e instanceof ApiError && e.status === 404) {
        ledger.gone(seq)
        bandNow.value = { user, text: texts.gone } // 数は前のまま。レシピが消えたことだけ帯で知らせる
      } else ledger.fail(seq) // 通信切れ・時間切れ・読めない返事
    }
    ledgerVersion.value++
  }

  // 作り直す前に送っていた同じ操作があれば、それが終わるまで押せなくし、終わったら結果に合わせる（A→B→A）
  const before = inflightOf(cs).get(key)
  if (before && before.user === me()) {
    const mark = { user: before.user }
    sending.value = mark
    void before.done.then((on) => {
      if (sending.value === mark) sending.value = null
      if (!alive || me() !== before.user || on === null) return
      override.value = { user: before.user, on }
      void reread(before.user) // 前の部品は外れていて読み直さないので、こちらで数を合わせる
    })
  }

  async function press() {
    if (isSending.value) return // 送っている間（2 回押しは 1 回目だけ送る）
    const user = me()
    if (user === null) {
      // ログインなし：ログイン画面へ（戻る先は同じレシピ）。ログインしたあとに自動では付けない
      void cs.goLogin()
      return
    }
    const putting = !pressed.value
    const mark = { user }
    // 押した時点の明示のログアウトの通し番号（札切れの返事が、ログアウトを押したあとの窓に届いたかを見分ける。tipsLoadGuard.ts の judgeExpiry）
    const seq = cs.session.state.logoutSeq
    sending.value = mark
    bandNow.value = null
    ledger?.pressed() // 「数を更新できませんでした」は、次に押したときに消す（S26）
    ledgerVersion.value++
    override.value = { user, on: putting } // 押した瞬間に次の状態を出す。204 で確定（そのまま残す）
    // アプリ全体に「送っている最中」を覚える（作り直した部品が見る）
    let settleDone!: (on: boolean | null) => void
    const entry: Inflight = { user, done: new Promise((r) => (settleDone = r)) }
    inflightOf(cs).set(key, entry)
    let result: boolean | null = null
    try {
      await cs.session.call(putting ? 'PUT' : 'DELETE', `/api/recipes/${recipeId}/${kind}`, { auth: true })
      result = putting
      if (alive && me() === user) void reread(user)
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) result = false
      fail(e, user, putting, seq)
    } finally {
      if (sending.value === mark) sending.value = null
      if (inflightOf(cs).get(key) === entry) inflightOf(cs).delete(key)
      settleDone(result)
    }
  }

  /** 失敗の扱い（2.2 節「失敗の扱い」「送っている間に離れた」）。いまの画面の帯か、離れていれば移った先への一言（flash） */
  function fail(e: unknown, user: number, putting: boolean, seq: number) {
    const tell = (here: string, away: string) => {
      if (alive) bandNow.value = { user, text: here }
      else cs.flash.show(away, 'error')
    }
    if (e instanceof SessionExpiredError) {
      // 札切れの行き先は judgeExpiry だけが決める（押した時点の人・明示のログアウトの通し番号と、いまの値を比べる）
      const x = judgeExpiry({ user, logoutSeq: seq }, { user: me(), logoutSeq: cs.session.state.logoutSeq })
      // ignore＝取り直しの間に別の人がログインした・ログアウトを押したあと（窓の中でも）：前の人の操作。いまの画面に何も混ぜず、
      //   一言も出さず、ログイン画面へも動かさず、新しい人の札で送り直さない（ログアウトを押したのに行き先がログイン画面になる穴を作らない）
      if (x === 'ignore') return
      if (x === 'login') {
        // 取り直しもだめ（本物の札切れ）：押す前に戻し、ログイン画面へ（ログイン後に自動では付けない）。離れたあとは、移った先を動かさず一言も出さない
        override.value = { user, on: !putting }
        if (alive) void cs.goLogin()
        return
      }
      // unsure＝同じ人がまだログイン中（別のタブで取り直された）：この操作は送れたか分からない。下の「結果が分からない」と同じ扱い
    } else if (me() !== user) {
      return // 人が変わった（ログアウト・別の人）：成功も失敗も、いまの画面に混ぜない（一言も出さない）
    }
    if (e instanceof ApiError && e.status === 404) {
      // レシピが消えた（開いたままの古い画面）：「付いていない」に落ち着かせる（送り直さない）
      override.value = { user, on: false }
      tell(texts.gone, texts.left('gone', title))
      return
    }
    override.value = { user, on: !putting } // 押す前の状態に戻す（押し直せる）
    // 上限（429）：サーバーの detail をそのまま出す（「分かりません」を付けない。サーバーが断ったのは確か）
    if (isLimitError(e)) tell(e.detail, e.detail)
    else tell(texts.unsure(putting), texts.left('unsure', title)) // 通信切れ・時間切れ・読めない返事・code なしの 4xx
  }

  /** 持ち主が外れる（別のレシピへ移る・画面を離れる）。以後の返事は、移った先への一言だけにする */
  function dispose() {
    alive = false
  }

  // reactive で包む：テンプレートから ref を 1 つずつ .value で触らずに済む（computed・shallowRef が自動で外れる）
  return reactive({ pressed, sending: isSending, band, count, countNote, press, dispose })
}
export type MineToggle = ReturnType<typeof createMineToggle>
