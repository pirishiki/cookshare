<script setup lang="ts">
// ユーザーの画面（/users/:id。第 3 段階 3-6）。決まりの本体は docs/screen-design-social.md の 3 節「ユーザーの画面・フォロー（3-6）」と
// 「3-6 の画面の細部」（分かれ道 G8〜G29 のうち画面のもの。表の本体は docs/api-design-stage3.md の 7 節）。文言は followText.ts、付け外しと数の読み直しは mineToggle.ts（種類 follow）に任せ、ここは読み込みと見せ方だけ。
// ログインなしでも読める（F1）。ログイン中は札を付けて読む（followedByMe のため）。
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { focusAfter, takeFocusTicket, type FocusTicket } from '../focus'
import { RouterLink, useRoute } from 'vue-router'
import { useCookShare } from '../context'
import { ApiError, RefreshUnavailableError, SessionExpiredError } from '../session'
import { parseRecipeId } from '../recipeId'
import { inLogoutWindow } from '../tipsLoadGuard'
import { createMineToggle, toggleStamp, type MineToggle as MineToggleState } from '../mineToggle'
import { isCount } from '../toggleCount'
import { useChangeReread } from '../changeLedger'
import { screenKeys } from '../changeKeys'
import { MINE_RETRY } from '../mineText'
import { FAVORITE_COUNT_FAIL, FAVORITES_TITLE } from '../socialText'
import {
  FOLLOW_BUTTON, FOLLOW_CHECKING, FOLLOW_PRESSED_MARK, FOLLOW_STATE_UNSURE, FOLLOWERS_LINK, FOLLOWING_LINK, USER_GONE, USER_LOAD_FAIL, followersCount, followingCount,
} from '../followText'
import UserText from '../components/UserText.vue'

const LOADING = '読み込み中…'
/** 札が切れて札なしで読み直したときの一言（詳細の画面と同じ文） */
const RELOGIN = 'もう一度ログインしてください'

type UserReply = { id?: unknown; displayName?: unknown; followers?: unknown; following?: unknown; followedByMe?: unknown }

const cs = useCookShare()
const route = useRoute()
const idParam = computed(() => String(route.params.id ?? ''))

const phase = ref<'loading' | 'ready' | 'notfound' | 'error'>('loading')
const user = ref<{ id: number; displayName: string; followers: unknown; following: unknown } | null>(null)
/** フォローのボタンの状態（自分自身の画面・ログインなしの「自分」判定ができないときも作る。自分自身なら null） */
const toggle = shallowRef<MineToggleState | null>(null)
/** 「このユーザーは見つかりません」の文（404 で画面を替えたときの印の行き先） */
const goneBox = ref<HTMLElement | null>(null)
/** 見出し（表示名。「もう一度読む」が読めたときの印の行き先） */
const heading = ref<HTMLElement | null>(null)
/** 読み込みの失敗の「もう一度読む」（また失敗したときの印の行き先） */
const errorRetry = ref<HTMLElement | null>(null)
/** 人が変わったあとの読み直しの最中か（ボタンを「確認中」にして押せなくする） */
const checking = ref(false)
/**
 * 画面を出した読み込みを、だれのために始めたか（読み始めた時点のいまの人。札の取り直しが使えず札なしで読んだときも、その人のまま）。
 * 「確認中」と、人が変わったあとの読み直しは、これといまの人を比べる（札を付けて読めたかで比べると、札なしで読んだだけで「変わった」と見て
 * 読み直し続ける＝再レビュー 1 回目の必須 1・分かれ道 G19）。G10 の「確認中」も、この人といまの人がちがう間だけ
 */
const readFor = ref<number | null>(null)
/**
 * 相手がいない（404）と一度分かったか。分かったら、:id が変わるまで「このユーザーは見つかりません」を出し続ける
 * （あとで届いた読み直しの成功で、消えた人の画面に戻さない＝再レビュー 1 回目の必須 3・分かれ道 G18）
 */
const goneLatched = ref(false)
/** 見せる画面。相手がいないと分かっていれば、ほかの読み込みの結果によらず「見つかりません」 */
const view = computed(() => (goneLatched.value ? 'notfound' : phase.value))
/** 押したとき・「もう一度読む」を押したときの印の控え（「見つかりません」に替わったとき、印を移してよいかを決める。focus.ts） */
let actionTicket: FocusTicket | null = null

let loadId = 0 // 読み込みの通し番号（あとから始めた読み込みが勝つ。古い返事は捨てる）
let alive = true

const me = () => cs.session.state.user?.id ?? null
/** 自分自身の画面か（読んだ人ではなく、いまの人で見る） */
const isSelf = computed(() => user.value !== null && me() !== null && me() === user.value.id)

function disposeToggle() {
  toggle.value?.dispose()
  toggle.value = null
}

/**
 * GET /api/users/{id} を読む。keep＝人が変わったあとの読み直し（画面は出したまま、ボタンだけ「確認中」にする）
 */
async function load(keep = false) {
  const id = ++loadId
  const wanted = idParam.value
  const target = parseRecipeId(wanted) // 番号の形の決まりは、レシピの番号と同じ（サーバーの F3 と同じ。読めなければ送らずに「見つかりません」）
  reader.started()
  if (target === null) {
    disposeToggle()
    phase.value = 'notfound'
    reader.loaded(false)
    return
  }
  if (!keep) {
    disposeToggle()
    goneLatched.value = false // 開き直し・:id が変わった：前の相手の「見つかりません」は持ち越さない
    actionTicket = null // 前の画面で押した控えも持ち越さない（「もう一度読む」は、この直後に控えを入れ直す。再レビュー 2 回目の R7）
    phase.value = 'loading'
  } else if (me() !== null) checking.value = true // ログアウトして人がいなくなったときは確認中にしない（押すとログイン画面へ。G10）
  // ログアウトのあとの読み直しで残す部品と、その読み直しの台帳の番号（失敗したときも catch で使う。G13・G15）
  let keptToggle: MineToggleState | null = null
  let countSeq = 0
  try {
    await cs.session.whenReady()
    if (!alive || id !== loadId) return
    const viewerId = me()
    const seq0 = cs.session.state.logoutSeq // 読み始めた時点の明示のログアウトの通し番号（ログアウトを押したあとの札切れに「ログインしてください」を出さない）
    // 付け外しの最初の状態のための番号（GET を送る直前。このあとに終わった付け外しの結果は、この GET の中身より正しい。judgeToggleStart）
    const loadedAt = toggleStamp(cs)
    // 人がいなくなったあとの読み直しで、いまの部品を残すときに数を入れるための番号（送る直前に取る。送った順の決まりは toggleCount.ts）
    keptToggle = keep && viewerId === null ? toggle.value : null
    countSeq = keptToggle ? keptToggle.stampCount() : 0
    let readBy = viewerId
    let data: UserReply
    try {
      data = (await cs.session.call<UserReply>('GET', `/api/users/${target}`, viewerId !== null ? { auth: true } : undefined)).data
    } catch (e) {
      // 札が切れた・取り直しを確かめられなかった：ユーザーの画面は札なしでも読めるので、札なしで読み直す（詳細と同じ）
      if (!(e instanceof SessionExpiredError) && !(e instanceof RefreshUnavailableError)) throw e
      readBy = null
      data = (await cs.session.call<UserReply>('GET', `/api/users/${target}`)).data
      // フォローの状態が出ない理由を黙らない（詳細の画面と同じ）：本物の札切れなら「もう一度ログインしてください」。ログアウトを押した窓の中では出さない
      if (alive && id === loadId && e instanceof SessionExpiredError) {
        if (viewerId !== null && cs.session.state.user === null && !inLogoutWindow(seq0, cs.session.state)) cs.flash.show(RELOGIN, 'notice')
      }
      // 取り直しが使えなかった（取り直しの 500・通信切れ。人は同じでログインのまま）：フォローしているかを確かめられず、
      // ボタンは押していない表示になるので、黙らない（G20。詳細の画面の DETAIL_MINE_UNSURE と同じ考え）
      // 自分自身の画面はボタンがないので出さない（G24）
      if (alive && id === loadId && e instanceof RefreshUnavailableError && viewerId !== target) cs.flash.show(FOLLOW_STATE_UNSURE, 'notice')
    }
    if (!alive || id !== loadId || wanted !== idParam.value) return // 古い返事は捨てる（:id が変わった・あとの読み込みが始まった）
    // 読んでいる間に人が変わった：前の人向けの followedByMe は使わない（下の watch が、いまの人でもう一度読む）
    if (me() !== readBy) readBy = null
    const name = typeof data?.displayName === 'string' ? data.displayName : ''
    if (keep && readBy === null && keptToggle && toggle.value === keptToggle) {
      // ログアウトして人がいなくなったあとの読み直し：ボタンの部品は作り直さない。送っている途中の付け外しの 204 と、そのあとの数の読み直しは、
      // いまの部品に届く（作り直すと、捨てた部品に届いて数が古いまま残る）。押した状態は、人がいないので部品が「押していない」で出す
      user.value = { id: target, displayName: name, followers: data?.followers, following: data?.following }
      keptToggle.learnCount(countSeq, data?.followers) // 読み直した数を入れる（あとに送った 204 のあとの読み直しがあれば、そちらが勝つ）
      readFor.value = viewerId
      phase.value = 'ready'
      reader.loaded(true)
      return
    }
    disposeToggle()
    user.value = { id: target, displayName: name, followers: data?.followers, following: data?.following }
    readFor.value = viewerId
    if (readBy === null || readBy !== target) {
      // 最初の状態は followedByMe がちょうど true のときだけ（false・null・文字・数・配列・キーなしは押していない）
      toggle.value = createMineToggle({
        cs,
        recipeId: target,
        title: name,
        kind: 'follow',
        viewerId: readBy,
        loadedOn: readBy !== null && data?.followedByMe === true,
        loadedAt,
        count: { initial: data?.followers },
        readerToken: reader.token,
      })
    }
    phase.value = 'ready'
    reader.loaded(true)
    // 読んでいる間に別の人になっていた（watch(me) は読み込みの最中だったので読み直していない）：いまの人でもう一度読む
    // （「確認中」のまま止めない。最初のレビューの R1）。いまの人がいない（ログアウト）は、札なしで読んだ中身のままでよい。
    // 比べるのは読み始めた人（viewerId）：札の取り直しが使えず札なしで読んだだけ（人は同じ）なら、読み直さない（くり返さない。G19）
    if (me() !== null && me() !== viewerId) queueMicrotask(() => void load(true))
  } catch (e) {
    if (!alive || id !== loadId || wanted !== idParam.value) return
    const gone = e instanceof ApiError && e.status === 404
    if (keptToggle && toggle.value === keptToggle) {
      // ログアウトのあとの読み直しが失敗（G15）：画面は替えず、数は前のまま「数を更新できませんでした」（台帳の決まり。あとの成功で消える）。
      // 相手がいない（404）ときだけ、画面を「このユーザーは見つかりません」に替える（F9）
      readFor.value = null
      if (gone) goneLatched.value = true
      else keptToggle.failCount(countSeq)
      // 画面は替えない（前の数のまま）ので、台帳の読み手も表示中のまま（このあとの合図を受ける。2026-11-30、再レビュー 1 回目の R6）
      reader.loaded(true)
      return
    }
    reader.loaded(false) // 画面を「読み込めませんでした」「見つかりません」に替える：合図は受けない（「もう一度読む」で読み直す）
    if (keep) {
      // 別の人に変わったあとの読み直しが失敗：前の人の状態を出さないよう、読み込みの失敗の画面にする（「もう一度読む」で直せる）
      phase.value = gone ? 'notfound' : 'error'
      disposeToggle()
      return
    }
    phase.value = e instanceof ApiError && e.status === 404 ? 'notfound' : 'error'
  } finally {
    if (id === loadId) checking.value = false
  }
}

// ---- 変わったものの台帳（docs/change-ledger.md の 6 節）：この人のフォロワー・フォロー中の数が変わった（かもしれない）とき、静かに読み直す ----
/**
 * 静かな読み直し 1 回：数だけを入れかえる（札なしで読む。数はだれが見ても同じ）。押した状態・ボタンの部品・一言は触らない
 * （押した状態は mineToggle.ts の inflights が直す）。ボタンの部品があれば、フォロワーの数は ♡ と同じ数の台帳（toggleCount.ts）に入れる。
 * 相手がいない（404）は、付け外しの 404 と同じく「このユーザーは見つかりません」。ほかの失敗は今の表示のまま
 */
async function quietReload(seq: number): Promise<'done' | 'failed'> {
  const u = user.value
  if (!alive || !u || phase.value !== 'ready') return 'done'
  const myLoad = loadId
  const t = toggle.value
  const countSeq = t ? t.stampCount() : 0
  try {
    const { data } = await cs.session.call<UserReply>('GET', `/api/users/${u.id}`)
    if (!alive || myLoad !== loadId || user.value?.id !== u.id) return 'done'
    if (!reader.accept(seq)) return 'done' // あとに送った読み直しが、もう使われた
    user.value = { ...u, followers: data?.followers, following: data?.following }
    if (t && toggle.value === t) t.learnCount(countSeq, data?.followers)
    return 'done'
  } catch (e) {
    if (!alive || myLoad !== loadId) return 'done'
    if (e instanceof ApiError && e.status === 404) {
      goneLatched.value = true
      return 'done'
    }
    return 'failed'
  }
}
// 台帳の読み手（鍵はこの人）。読み込み（load）が始めと終わりを知らせるので、watch(immediate) の読み込みより前に置く
const reader = useChangeReread({
  cs,
  keys: () => (user.value ? screenKeys({ screen: 'user', id: user.value.id }) : []),
  reread: quietReload,
})

watch(idParam, () => void load(), { immediate: true })

// 人が変わった（ログアウト・別の人のログイン）：画面を読み始めた人といまの人がちがう間は「確認中」にし、いまの人で読み直す（G10）
watch(me, (now) => {
  if (phase.value !== 'ready' || now === readFor.value) return
  void load(true)
})

// 付け外し・数の読み直しで相手がいないと分かった：画面を「このユーザーは見つかりません」に替える（F9）。一度分かったら戻さない（G18）。
// ボタンの部品は、画面を離れる（:id が変わる・外れる）まで外さない：送っている途中の付け外しの返事と、そのあとの読み直しの決まり
// （204 がいまの画面に届けば必ず数を読み直す＝countStep）を、♡ と同じに保つため。画面にはボタンも数も出さないので、届いても見た目は変わらない
watch(
  () => toggle.value?.gone ?? false,
  (gone) => {
    if (gone) goneLatched.value = true
  },
)

// 画面が替わった：押したボタン（フォロー・「もう一度読む」）は画面ごと消えるので、押したときの控えがあり、そのあと別の場所を押しておらず、
// 印が行き場を失っているときだけ、印を移す（読み上げで「押しても何も起きない」にしない。最初のレビューの R4・再レビュー 1 回目の推奨 5・
// 再レビュー 2 回目の R4・C3）。「見つかりません」ならその文へ、「もう一度読む」が読めたら見出し（表示名）へ
// 行き先は 1 か所で決める（分かれ道 G23。出口ごとに書き足すと漏れる）：見つかりません → その文・読み込みの失敗 → 出し直した「もう一度読む」・読めた → 見出し
watch(view, async (v, old) => {
  if (v === old || v === 'loading') return
  const ticket = actionTicket
  actionTicket = null
  if (!ticket) return
  await nextTick()
  focusAfter(ticket, v === 'notfound' ? goneBox.value : v === 'error' ? errorRetry.value : heading.value)
})

/** ボタン・「もう一度読む」を押したときに、印の控えを取ってから動かす */
function pressFollow() {
  if (!toggle.value || showChecking.value) return
  actionTicket = takeFocusTicket()
  void toggle.value.press()
}
function retry() {
  // 控えは押した時点で取り、読み込みを始めた（load が前の控えを捨てた）あとに入れる。画面の書きかえは次の描画なので、取った時点の印はボタンにある
  const ticket = takeFocusTicket()
  void load()
  actionTicket = ticket
}

onBeforeUnmount(() => {
  alive = false
  disposeToggle()
})

// 確認中：画面を読んだ人と、いまログインしている人がちがう間（いまの人がいないときは、押すとログイン画面へ行くだけなので確認中にしない）
const showChecking = computed(() => checking.value || (me() !== null && me() !== readFor.value && view.value === 'ready'))
// フォロワーの数：ボタンがあれば、204 のあとの読み直しの台帳の数（toggleCount.ts）。自分自身の画面（ボタンなし）は読んだ返事の数
const followers = computed(() => {
  if (toggle.value) return toggle.value.count
  return user.value && isCount(user.value.followers) ? user.value.followers : null
})
const followingN = computed(() => (user.value && isCount(user.value.following) ? user.value.following : null))
</script>

<template>
  <section class="user-page">
    <p v-if="view === 'loading'">{{ LOADING }}</p>
    <!-- 相手がいない：帯ではなく、画面ごとこの文に替える（F9。数とボタンは出さない） -->
    <p v-else-if="view === 'notfound'" ref="goneBox" tabindex="-1">{{ USER_GONE }}</p>
    <div v-else-if="view === 'error'" class="banner banner-error" role="alert">
      {{ USER_LOAD_FAIL }}
      <button ref="errorRetry" type="button" class="btn" @click="retry">{{ MINE_RETRY }}</button>
    </div>
    <template v-else-if="user">
      <h1 ref="heading" tabindex="-1"><UserText tag="span" :text="user.displayName" /></h1>
      <p class="user-counts">
        <RouterLink :to="`/users/${user.id}/followers`">{{ followers !== null ? followersCount(followers) : FOLLOWERS_LINK }}</RouterLink>
        <RouterLink :to="`/users/${user.id}/following`">{{ followingN !== null ? followingCount(followingN) : FOLLOWING_LINK }}</RouterLink>
      </p>
      <!-- 自分自身の画面：フォローを出さず、お気に入りしたレシピへのリンク -->
      <p v-if="isSelf" class="mine-favorites-link"><RouterLink to="/me/favorites">{{ FAVORITES_TITLE }}</RouterLink></p>
      <p v-else-if="toggle" class="mine-toggle">
        <!-- 名前はいつも「フォロー」（aria-label。G8）。付いているかは aria-pressed と、見た目の印「✓ フォロー中」（読み上げない）で出す。
             送っている間・人が変わった直後は disabled にせず aria-disabled（印がページの先頭へ飛ばないように）。押しても何もしない -->
        <button
          type="button"
          class="btn follow-btn"
          :aria-label="FOLLOW_BUTTON"
          :aria-pressed="!showChecking && toggle.pressed ? 'true' : 'false'"
          :aria-disabled="toggle.sending || showChecking ? 'true' : undefined"
          @click="pressFollow"
        >
          <!-- 付いているときは、見える文字を印だけにする（「フォロー ✓ フォロー中」と 2 回出さない。読み上げの名前は aria-label の「フォロー」のまま） -->
          <template v-if="showChecking || !toggle.pressed">{{ FOLLOW_BUTTON }}</template>
          <span v-if="showChecking" aria-hidden="true"> {{ FOLLOW_CHECKING }}</span>
          <span v-else-if="toggle.pressed" aria-hidden="true">{{ FOLLOW_PRESSED_MARK }}</span>
        </button>
        <span v-if="toggle.countNote" class="mine-count-note">{{ FAVORITE_COUNT_FAIL }}</span>
        <span v-if="toggle.band" class="banner banner-error mine-band" role="alert">{{ toggle.band }}</span>
      </p>
    </template>
  </section>
</template>
