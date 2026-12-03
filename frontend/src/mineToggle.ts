// 詳細の「📌 作りたい」「⭐ 定番にする」「♡ お気に入り」1 つぶんの状態と動き（第 3 段階 3-3 の ②-1・3-4。決まりの本体は
// docs/screen-design-stage3.md の 2.2 節「付ける・外す」とその全マスの表、♡ の数と A→B→A は docs/screen-design-social.md の 1 節。
// 全マスは src/mine-toggle-matrix.test.ts・src/favorite-toggle-matrix.test.ts・src/favorite-count-matrix.test.ts、A→B→A は src/mine-toggle-inflight.test.ts、作るときの最初の状態の決め方は src/mine-toggle-start.test.ts）。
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
import { MINE_RECIPE_GONE, mineButtonName, mineLeftMessage, minePressedText, mineUnsure, type MineKind } from './mineText'
import { FAVORITE_BUTTON, FAVORITE_BUTTON_ON, FAVORITE_RECIPE_GONE, favoriteLeftMessage, favoriteUnsure } from './socialText'
import { FOLLOW_BUTTON, FOLLOW_PRESSED_MARK, USER_GONE, followLeftMessage, followUnsure } from './followText'
import { createCountLedger } from './toggleCount'
import { write } from './changeLedger'
import type { RoadCtx } from './changeKeys'

/**
 * 付ける・外すの種類。マイ記録のタブと 1 対 1 の MineKind に、3-4 の ♡ と 3-6 のフォローを足したもの。
 * 作りたい・定番・♡ は /api/recipes/{id}/{kind}、フォローは /api/users/{id}/follow（docs/screen-design-social.md の 3 節「3-6 の画面の細部」）
 */
export type ToggleKind = MineKind | 'favorite' | 'follow'

/** 種類ごとの文言（名前・付いているときの見える文字・404・結果が分からない・離れた先の一言）。作りたい・定番は mineText.ts、♡ は socialText.ts、フォローは followText.ts */
export function toggleTexts(kind: ToggleKind) {
  if (kind === 'follow') {
    return {
      name: FOLLOW_BUTTON,
      pressed: FOLLOW_PRESSED_MARK,
      gone: USER_GONE,
      unsure: (putting: boolean) => followUnsure(putting),
      // フォローの title は相手の表示名
      left: (reason: 'unsure' | 'gone', title: string) => followLeftMessage(reason, title),
    }
  }
  if (kind === 'favorite') {
    return {
      name: FAVORITE_BUTTON,
      pressed: FAVORITE_BUTTON_ON,
      gone: FAVORITE_RECIPE_GONE,
      unsure: (putting: boolean) => favoriteUnsure(putting),
      left: (reason: 'unsure' | 'gone', title: string) => favoriteLeftMessage(reason, title),
    }
  }
  return {
    name: mineButtonName(kind),
    pressed: minePressedText(kind),
    gone: MINE_RECIPE_GONE,
    unsure: (putting: boolean) => mineUnsure(kind, putting),
    left: (reason: 'unsure' | 'gone', title: string) => mineLeftMessage(reason, kind, title),
  }
}

export type MineToggleOptions = {
  cs: CookShare
  /** 付け外しの相手の番号（作りたい・定番・♡ はレシピの番号、フォローはユーザーの番号） */
  recipeId: number
  /** 離れた先の一言に入れる名前（レシピの題。フォローは相手の表示名） */
  title: string
  kind: ToggleKind
  /** 詳細を読んだ人（札を付けて読んだ人の番号。ログインなしなら null） */
  viewerId: number | null
  /** 詳細の返事の myWant・myStaple・favoritedByMe が「ちょうど true」だったか（false・null・文字・数・配列・キーなしは false） */
  loadedOn: boolean
  /** その詳細の GET を送る直前に取った toggleStamp(cs)（GET のあとに終わった付け外しの結果を、古い中身より先に使う。judgeToggleStart） */
  loadedAt: number
  /**
   * 204 のあとに数を読み直す（♡ のお気に入りの数・フォローのフォロワーの数）。initial は開いたときの返事の favorites・followers（形が外れた値は出さない）。
   * 読み直しは札なしで 1 回（♡ は GET /api/recipes/{id}＝S12、フォローは GET /api/users/{id}＝G9）。届く順の決まりは toggleCount.ts
   */
  count?: { initial: unknown }
  /**
   * 持ち主の画面の台帳の読み手の札（changeLedger.ts の useChangeReread の token。docs/change-ledger.md の 5.1 節）。
   * 押した結果をこの部品が自分で出す（まだ外れていない）とき、持ち主の画面はその合図を受けない。読み手でない持ち主は渡さない
   */
  readerToken?: object | null
}

/** 種類ごとの台帳の道（id はレシピの番号。フォローは相手の人の番号で、押した人も鍵に入る） */
function roadOf(kind: ToggleKind, id: number, me: number): RoadCtx {
  if (kind === 'follow') return { road: 'toggleFollow', target: id, me }
  if (kind === 'want') return { road: 'toggleWant', id }
  if (kind === 'favorite') return { road: 'toggleFavorite', id }
  return { road: 'toggleStaple', id }
}
/** 種類ごとの道（付け外しの道・数を読み直す道と、その返事の数の欄） */
function toggleRoads(kind: ToggleKind, id: number) {
  if (kind === 'follow') return { change: `/api/users/${id}/follow`, reread: `/api/users/${id}`, countField: 'followers' }
  return { change: `/api/recipes/${id}/${kind}`, reread: `/api/recipes/${id}`, countField: 'favorites' }
}

// ---------------------------------------------------------------- 送っている最中の操作（アプリ全体で 1 つ。S13）
// 送っている間に別のレシピへ移って戻ると（A→B→A）、戻った詳細は送る前の中身で開く。部品の中だけで旗を持つと、戻った画面が押せて 2 本目を送り、
// 返事のあとも「送る前の状態」のまま黙る（mine-toggle-inflight.test.ts）。そこで、送っている最中の操作をアプリ（CookShare）ごとに覚え、
// 同じ人・同じレシピ・同じ種類の部品を作り直したら、送っている間は押せなくし、返事の結果（分かったときだけ）に合わせる。
/**
 * done は、返事のあとの状態（204 なら押した結果・404 なら付いていない・分からない／失敗なら null＝戻った画面の中身のままにする）。
 * 終わったあとも、終わった時点の通し番号（endedAt）と結果（result）を、次に同じ操作を押すまで残す（下の judgeToggleStart）
 */
type Inflight = { user: number; done: Promise<boolean | null>; endedAt: number | null; result: boolean | null }
const inflights = new WeakMap<CookShare, Map<string, Inflight>>()
const inflightOf = (cs: CookShare) => {
  let m = inflights.get(cs)
  if (!m) inflights.set(cs, (m = new Map()))
  return m
}
// 通し番号（アプリごと）。詳細の読み込みを送る直前（toggleStamp）と、付け外しの返事が届いた時点で 1 つずつ進める
const clocks = new WeakMap<CookShare, { n: number }>()
const tick = (cs: CookShare) => {
  let c = clocks.get(cs)
  if (!c) clocks.set(cs, (c = { n: 0 }))
  return ++c.n
}
/** 詳細の読み込み（付け外しの最初の状態を読む GET）を送る直前に 1 つ取る。作る部品に loadedAt として渡す */
export const toggleStamp = (cs: CookShare) => tick(cs)

/**
 * 部品を作るときの最初の状態の決め方（2026-11-28、3-4 の画面の最初のレビュー M2。全マスは src/mine-toggle-start.test.ts）。
 * 読み込みの GET を送ったあとに終わった付け外しは、サーバーが GET を先に読んでいれば、GET の中身に入っていない。
 * そのときは、終わった操作の結果のほうが正しい（GET の古い中身で「押す前」に戻すと、もう一度押したとき付けたものを外す）。
 *   - 'loaded'：読み込みの中身を使う（記録がない・別の人の操作・結果が分からない・GET を送る前に終わっていた）
 *   - 'wait'：同じ人の操作がまだ送っている最中。終わるまで押せなくし、終わったら結果に合わせる（A→B→A）
 *   - 'ended'：同じ人の操作が、GET を送ったあとに終わった。その結果（on）に合わせ、数を読み直す
 */
export function judgeToggleStart(
  entry: { user: number; endedAt: number | null; result: boolean | null } | undefined,
  me: number | null,
  loadedAt: number,
): { kind: 'loaded' } | { kind: 'wait' } | { kind: 'ended'; on: boolean } {
  if (!entry || me === null || entry.user !== me) return { kind: 'loaded' }
  if (entry.endedAt === null) return { kind: 'wait' }
  if (entry.endedAt < loadedAt || entry.result === null) return { kind: 'loaded' }
  return { kind: 'ended', on: entry.result }
}

/**
 * ♡ の数の、離れたときの決まり（2026-11-28、再レビュー 2 回目の R2・R3。純粋な関数。全マスは src/toggleCount.test.ts が、この関数を呼んで流す）。
 *   - '204'：付け外しの 204 が届いた。いまの画面なら数を読み直す（'send'）。離れたあとなら読み直さない（'drop'。移った先には数を出す所がない）
 *   - 'reread'：数の読み直しの返事が届いた。いまの画面なら台帳に入れる（'learn'）。離れたあとなら捨てる（'drop'）
 * 人が変わったか（ログアウト）は見ない：数は札なしで読む、だれが見ても同じ値（docs/screen-design-social.md の 1 節「数の合わせ方」）
 * 呼ぶ所（読み直しを送る・返事を入れるかを、ここ以外で alive から決めない）：press の 204・reread の返事 2 つ・作り直した部品の
 * 「前の 204 を知った」2 つ（start が ended・待っていた before.done）。mine-toggle-static.test.ts が、alive を直接見る読み直しを止める
 */
export function countStep(event: '204' | 'reread', alive: boolean): 'send' | 'learn' | 'drop' {
  if (!alive) return 'drop'
  return event === '204' ? 'send' : 'learn'
}

export function createMineToggle(o: MineToggleOptions) {
  const { cs, recipeId, title, kind } = o
  const texts = toggleTexts(kind)
  const roads = toggleRoads(kind, recipeId)
  /**
   * 相手がいない（404）と分かった（フォローだけ）。持ち主の画面（UserView）は、これを見て画面を「このユーザーは見つかりません」に替える（F9）。
   * 読み直しの 404 は人によらず立てる（数はだれが見ても同じ）。押した返事の 404 は、押した人がいまの人のときだけ立てる
   */
  const goneScreen = shallowRef(false)
  const me = () => cs.session.state.user?.id ?? null
  /** 持ち主が外れた（別のレシピへ移った・画面を離れた）か。外れたあとの返事は、いまの画面に混ぜず、移った先に一言だけ出す */
  let alive = true
  // 送信中の記録の名前は、種類・レシピ・人の組（2026-11-28、再レビュー 1 回目の F2：人がないと、別の人の押下が前の人の記録を上書きする）
  const keyOf = (user: number) => `${kind}:${recipeId}:${user}`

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

  /**
   * 204 のあとの数の読み直し（♡ だけ）。返事は、いまの画面（離れていない）なら入れる。
   * 人が変わっても入れる：数は札なしで読む、だれが見ても同じ値なので、捨てると数が知らせなしに古いまま残る
   * （2026-11-28 にユーザーが決定。docs/screen-design-social.md の 1 節「数の合わせ方」）。404 の帯だけは押した人のもの（band が人で絞る）
   */
  async function reread(user: number) {
    if (!ledger) return
    const seq = ledger.stamp()
    try {
      const { data } = await cs.session.call<Record<string, unknown>>('GET', roads.reread)
      if (countStep('reread', alive) === 'drop') return
      ledger.learn(seq, data?.[roads.countField])
    } catch (e) {
      if (countStep('reread', alive) === 'drop') return
      if (e instanceof ApiError && e.status === 404) {
        ledger.gone(seq)
        // 数は前のまま。♡ はレシピが消えたことだけ帯で知らせ、フォローは画面を「このユーザーは見つかりません」に替える（F9）
        if (kind === 'follow') goneScreen.value = true
        else bandNow.value = { user, text: texts.gone }
      } else ledger.fail(seq) // 通信切れ・時間切れ・読めない返事
    }
    ledgerVersion.value++
  }

  // 作り直す前に送っていた同じ操作があれば、それが終わるまで押せなくし、終わったら結果に合わせる（A→B→A）。
  // GET を送ったあとに終わっていれば、その結果に合わせる（judgeToggleStart）
  const meNow = me()
  const before = meNow === null ? undefined : inflightOf(cs).get(keyOf(meNow))
  const start = judgeToggleStart(before, meNow, o.loadedAt)
  // 読み込みより前に終わった記録は、もう役目がない（このあとの読み込みは、その結果を知っている）ので捨てる（記録が増え続けない）
  if (meNow !== null && before && start.kind === 'loaded' && before.endedAt !== null && before.endedAt < o.loadedAt) inflightOf(cs).delete(keyOf(meNow))
  if (start.kind === 'ended') {
    override.value = { user: before!.user, on: start.on }
    // GET の数も、付け外しより前に読んだものかもしれない。前の部品の 204 を、いまここで知った（作ったばかりで外れていないので送る）
    if (countStep('204', alive) === 'send') void reread(before!.user)
  }
  if (start.kind === 'wait' && before) {
    const mark = { user: before.user }
    sending.value = mark
    void before.done.then((on) => {
      if (sending.value === mark) sending.value = null
      if (on === null) return
      // 前の部品の 204 が届いた。この部品も離れていれば、押した状態も数も合わせない（読み直すかは countStep 1 か所で決める。
      // 2026-11-28、再レビュー 3 回目の小さい指摘：前はここだけ alive を直接見ていた）
      if (countStep('204', alive) === 'drop') return
      // 押した状態は押した人のものなので、同じ人のときだけ合わせる。数は人によらないので、人が変わっていても読み直す
      if (me() === before.user) override.value = { user: before.user, on }
      // 前の部品は外れていて読み直さないので、こちらで数を合わせる。前の押下が 404（on が false）でも読み直す：その読み直しも 404 になり、
      // 戻った画面に「削除された」の帯を出す（前の部品の帯は、作り直した部品にない）。余分なのは GET 1 本だけで、数も一言もずれない
      // （2026-11-28、再レビュー 4 回目の小さい指摘。わざと残す）
      void reread(before.user)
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
    const entry: Inflight = { user, done: new Promise((r) => (settleDone = r)), endedAt: null, result: null }
    inflightOf(cs).set(keyOf(user), entry)
    let result: boolean | null = null
    try {
      // 台帳を通して送る（docs/change-ledger.md の 3 節 toggleWant・toggleFavorite・toggleStaple・toggleFollow）。マイ記録・お気に入りのタブ、
      // 一覧のカードの ♡ の数、人の数に合図が出る。この部品がまだ外れていなければ、持ち主の画面は合図を受けない（押した状態はこの部品が出す）
      await write(cs, roadOf(kind, recipeId, user), putting ? 'PUT' : 'DELETE', roads.change, { auth: true }, () => (alive ? (o.readerToken ?? null) : null))
      result = putting
      // 返事が届いた時点の番号（これより前に送った GET は、この結果を知らないかもしれない）。
      // reread より先に付ける：reread が作り直しを起こしても、記録はもう終わった形になっている
      entry.endedAt = tick(cs)
      entry.result = putting
      if (countStep('204', alive) === 'send') void reread(user) // 人が変わっていても数は読み直す（上の reread の説明）
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) result = false
      fail(e, user, putting, seq)
    } finally {
      if (sending.value === mark) sending.value = null
      // 終わった記録は消さずに残す（次に同じ操作を押すと set で入れかわる）。失敗・404 も終わった時点を付ける
      if (entry.endedAt === null) entry.endedAt = tick(cs)
      entry.result = result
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
      // レシピ・相手が消えた（開いたままの古い画面）：「付いていない」に落ち着かせる（送り直さない）
      override.value = { user, on: false }
      // フォローは、帯の文が「このユーザーは見つかりません」になったことを合図に、持ち主が画面ごと替える（下の gone。F9）。離れたあとは移った先に一言
      tell(texts.gone, texts.left('gone', title))
      return
    }
    override.value = { user, on: !putting } // 押す前の状態に戻す（押し直せる）
    // フォローの 400（自分自身。ボタンを出さないので古い画面だけ）：サーバーが断ったのは確かなので、detail をそのまま出す（429 と同じ扱い）
    if (kind === 'follow' && e instanceof ApiError && e.status === 400 && e.detail) {
      tell(e.detail, e.detail)
      return
    }
    // 上限（429）：サーバーの detail をそのまま出す（「分かりません」を付けない。サーバーが断ったのは確か）
    if (isLimitError(e)) tell(e.detail, e.detail)
    else tell(texts.unsure(putting), texts.left('unsure', title)) // 通信切れ・時間切れ・読めない返事・code なしの 4xx
  }

  /**
   * 持ち主が自分で読み直した数を、台帳に入れる（フォロー：ログアウトのあとに、ユーザーの画面が札なしで読み直したとき。部品は作り直さない）。
   * 読み直しを送る直前に stampCount で番号を取り、返事が届いたら learnCount に渡す（送った順の決まりは 204 のあとの読み直しと同じ＝toggleCount.ts）
   */
  const stampCount = () => (ledger ? ledger.stamp() : 0)
  function learnCount(seq: number, n: unknown) {
    if (!ledger || seq === 0) return
    ledger.learn(seq, n)
    ledgerVersion.value++
  }
  /** 持ち主が自分で読み直した数が、読めなかった（通信切れ・時間切れ・読めない返事）。台帳の決まりで「数を更新できませんでした」を出す（G15） */
  function failCount(seq: number) {
    if (!ledger || seq === 0) return
    ledger.fail(seq)
    ledgerVersion.value++
  }

  /** 持ち主が外れる（別のレシピへ移る・画面を離れる）。以後の返事は、移った先への一言だけにする */
  function dispose() {
    alive = false
  }

  // reactive で包む：テンプレートから ref を 1 つずつ .value で触らずに済む（computed・shallowRef が自動で外れる）
  /**
   * 相手がいない（フォローだけ）。数の読み直しの 404（人によらない）か、押した返事の 404 の帯（押した人がいまの人のときだけ出る＝band）。
   * 持ち主（UserView）は、これが真になったら画面を「このユーザーは見つかりません」に替える（F9）
   */
  const gone = computed(() => kind === 'follow' && (goneScreen.value || band.value === texts.gone))

  return reactive({ pressed, sending: isSending, band, count, countNote, gone, press, dispose, stampCount, learnCount, failCount })
}
export type MineToggle = ReturnType<typeof createMineToggle>

/**
 * 詳細の静かな読み直し（docs/change-ledger.md の 6 節）で、この部品を新しい中身で作り直してよいか。
 * 送っている最中・帯や数の一言を出している間は作り直さない（押した結果・出している一言を、読み直しで消さない）
 */
export const refreshable = (t: MineToggle): boolean => !t.sending && !t.band && !t.countNote
