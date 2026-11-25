// 詳細の「📌 作りたい」「⭐ 定番にする」1 つぶんの状態と動き（第 3 段階 3-3 の ②-1。決まりの本体は docs/screen-design-stage3.md の 2.2 節「付ける・外す」と
// その全マスの表。全マスは src/mine-toggle-matrix.test.ts）。見た目は components/MineToggle.vue。文言は mineText.ts の関数が返す文だけを使う。
//
// 部品の中ではなく、ここ（持ち主が作って渡す）に状態を置く理由：「⭐」は成功の画面（記録 → 失敗 → また成功、で何度も作り直される箱）の中に出るので、
// 箱の中に状態を置くと、押した結果が作り直しで「最初の状態」に戻って食いちがう（付いているのに「付いていない」と出る）。
// 持ち主（DetailView の作りたい・CookSection の定番）はレシピごとに 1 つ作り、離れるとき（レシピが変わる・画面を外す）に dispose する。
import { computed, reactive, shallowRef } from 'vue'
import type { CookShare } from './context'
import { ApiError, SessionExpiredError } from './session'
import { isLimitError } from './saveError'
import { judgeExpiry } from './tipsLoadGuard'
import { MINE_RECIPE_GONE, mineLeftMessage, mineUnsure, type MineKind } from './mineText'

export type MineToggleOptions = {
  cs: CookShare
  recipeId: number
  title: string
  kind: MineKind
  /** 詳細を読んだ人（札を付けて読んだ人の番号。ログインなしなら null） */
  viewerId: number | null
  /** 詳細の返事の myWant・myStaple が「ちょうど true」だったか（false・null・文字・数・配列・キーなしは false） */
  loadedOn: boolean
}

export function createMineToggle(o: MineToggleOptions) {
  const { cs, recipeId, title, kind } = o
  const me = () => cs.session.state.user?.id ?? null
  /** 持ち主が外れた（別のレシピへ移った・画面を離れた）か。外れたあとの返事は、いまの画面に混ぜず、移った先に一言だけ出す */
  let alive = true

  // 押した結果は、押した人の番号つきで持つ（いまの人のものだけを見せる。人が変わったあとに、前の人の押した状態・送っている印・帯を出さない）。
  // 値は shallowRef：中の印（mark）を === で比べるので、reactive の包み（proxy）にしない
  /** 押した結果（押した瞬間の次の状態。失敗・404 では押す前・付いていないへ直す）。null＝まだ押していない（詳細の返事の値を見せる） */
  const override = shallowRef<{ user: number; on: boolean } | null>(null)
  const sending = shallowRef<{ user: number } | null>(null)
  const bandNow = shallowRef<{ user: number; text: string } | null>(null)

  /** いま見せる状態。ログインなし・詳細を読んだ人と別の人のときは「押していない」（前の人の押した状態を出さない。isCookViewer と同じ守り） */
  const pressed = computed(() => {
    const u = me()
    if (u === null) return false
    if (override.value && override.value.user === u) return override.value.on
    return o.viewerId === u && o.loadedOn
  })
  const isSending = computed(() => sending.value !== null && sending.value.user === me())
  const band = computed(() => (bandNow.value && bandNow.value.user === me() ? bandNow.value.text : ''))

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
    override.value = { user, on: putting } // 押した瞬間に次の状態を出す。204 で確定（そのまま残す）
    try {
      await cs.session.call(putting ? 'PUT' : 'DELETE', `/api/recipes/${recipeId}/${kind}`, { auth: true })
    } catch (e) {
      fail(e, user, putting, seq)
    } finally {
      if (sending.value === mark) sending.value = null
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
      tell(MINE_RECIPE_GONE, mineLeftMessage('gone', kind, title))
      return
    }
    override.value = { user, on: !putting } // 押す前の状態に戻す（押し直せる）
    // 上限（429）：サーバーの detail をそのまま出す（「分かりません」を付けない。サーバーが断ったのは確か）
    if (isLimitError(e)) tell(e.detail, e.detail)
    else tell(mineUnsure(kind, putting), mineLeftMessage('unsure', kind, title)) // 通信切れ・時間切れ・読めない返事・code なしの 4xx
  }

  /** 持ち主が外れる（別のレシピへ移る・画面を離れる）。以後の返事は、移った先への一言だけにする */
  function dispose() {
    alive = false
  }

  // reactive で包む：テンプレートから ref を 1 つずつ .value で触らずに済む（computed・shallowRef が自動で外れる）
  return reactive({ pressed, sending: isSending, band, press, dispose })
}
export type MineToggle = ReturnType<typeof createMineToggle>
