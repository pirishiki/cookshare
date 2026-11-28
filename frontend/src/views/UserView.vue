<script setup lang="ts">
// ユーザーの画面（/users/:id。第 3 段階 3-6）。決まりの本体は docs/screen-design-social.md の 3 節「ユーザーの画面・フォロー（3-6）」と
// 「3-6 の画面の細部」（G8〜G12）。文言は followText.ts、付け外しと数の読み直しは mineToggle.ts（種類 follow）に任せ、ここは読み込みと見せ方だけ。
// ログインなしでも読める（F1）。ログイン中は札を付けて読む（followedByMe のため）。
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { focusLost, focusQuietly } from '../focus'
import { RouterLink, useRoute } from 'vue-router'
import { useCookShare } from '../context'
import { ApiError, RefreshUnavailableError, SessionExpiredError } from '../session'
import { parseRecipeId } from '../recipeId'
import { inLogoutWindow } from '../tipsLoadGuard'
import { createMineToggle, toggleStamp, type MineToggle as MineToggleState } from '../mineToggle'
import { isCount } from '../toggleCount'
import { MINE_RETRY } from '../mineText'
import { FAVORITE_COUNT_FAIL, FAVORITES_TITLE } from '../socialText'
import {
  FOLLOW_BUTTON, FOLLOW_CHECKING, FOLLOW_PRESSED_MARK, FOLLOWERS_LINK, FOLLOWING_LINK, USER_GONE, USER_LOAD_FAIL, followersCount, followingCount,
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
/** 画面を読んだ人（札を付けて読んだ人の番号。札なしで読んだら null）。いまの人とちがう間は「確認中」（G10） */
const readAs = ref<number | null>(null)
/** フォローのボタンの状態（自分自身の画面・ログインなしの「自分」判定ができないときも作る。自分自身なら null） */
const toggle = shallowRef<MineToggleState | null>(null)
/** 「このユーザーは見つかりません」の文（404 で画面を替えたときの印の行き先） */
const goneBox = ref<HTMLElement | null>(null)
/** 人が変わったあとの読み直しの最中か（ボタンを「確認中」にして押せなくする） */
const checking = ref(false)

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
  if (target === null) {
    disposeToggle()
    phase.value = 'notfound'
    return
  }
  if (!keep) {
    disposeToggle()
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
      readAs.value = null
      phase.value = 'ready'
      return
    }
    disposeToggle()
    user.value = { id: target, displayName: name, followers: data?.followers, following: data?.following }
    readAs.value = readBy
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
      })
    }
    phase.value = 'ready'
    // 読んでいる間に別の人になっていた（watch(me) は読み込みの最中だったので読み直していない）：いまの人でもう一度読む
    // （「確認中」のまま止めない。最初のレビューの R1）。いまの人がいない（ログアウト）は、札なしで読んだ中身のままでよい
    if (me() !== null && me() !== readAs.value) queueMicrotask(() => void load(true))
  } catch (e) {
    if (!alive || id !== loadId || wanted !== idParam.value) return
    const gone = e instanceof ApiError && e.status === 404
    if (keptToggle && toggle.value === keptToggle) {
      // ログアウトのあとの読み直しが失敗（G15）：画面は替えず、数は前のまま「数を更新できませんでした」（台帳の決まり。あとの成功で消える）。
      // 相手がいない（404）ときだけ、画面を「このユーザーは見つかりません」に替える（F9）
      readAs.value = null
      if (gone) phase.value = 'notfound'
      else keptToggle.failCount(countSeq)
      return
    }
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

watch(idParam, () => void load(), { immediate: true })

// 人が変わった（ログアウト・別の人のログイン）：画面を読んだ人といまの人がちがう間は「確認中」にし、いまの人で読み直す（G10）
watch(me, (now) => {
  if (phase.value !== 'ready' || now === readAs.value) return
  void load(true)
})

// 付け外し・数の読み直しで相手がいないと分かった：画面を「このユーザーは見つかりません」に替える（F9）。
// ボタンの部品は、画面を離れる（:id が変わる・外れる）まで外さない：送っている途中の付け外しの返事と、そのあとの読み直しの決まり
// （204 がいまの画面に届けば必ず数を読み直す＝countStep）を、♡ と同じに保つため。画面にはボタンも数も出さないので、届いても見た目は変わらない
watch(
  () => toggle.value?.gone ?? false,
  async (gone) => {
    if (!gone) return
    phase.value = 'notfound'
    // 押したボタンは画面ごと消えるので、印が行き場を失っていたら（body・消えた要素）、「このユーザーは見つかりません」の文へ移す
    // （読み上げで「押しても何も起きない」にしない。最初のレビューの R4・チェックリスト C3）。ほかの場所にあれば奪わない
    await nextTick()
    if (focusLost()) focusQuietly(goneBox.value)
  },
)

onBeforeUnmount(() => {
  alive = false
  disposeToggle()
})

// 確認中：画面を読んだ人と、いまログインしている人がちがう間（いまの人がいないときは、押すとログイン画面へ行くだけなので確認中にしない）
const showChecking = computed(() => checking.value || (me() !== null && me() !== readAs.value && phase.value === 'ready'))
// フォロワーの数：ボタンがあれば、204 のあとの読み直しの台帳の数（toggleCount.ts）。自分自身の画面（ボタンなし）は読んだ返事の数
const followers = computed(() => {
  if (toggle.value) return toggle.value.count
  return user.value && isCount(user.value.followers) ? user.value.followers : null
})
const followingN = computed(() => (user.value && isCount(user.value.following) ? user.value.following : null))
</script>

<template>
  <section class="user-page">
    <p v-if="phase === 'loading'">{{ LOADING }}</p>
    <!-- 相手がいない：帯ではなく、画面ごとこの文に替える（F9。数とボタンは出さない） -->
    <p v-else-if="phase === 'notfound'" ref="goneBox" tabindex="-1">{{ USER_GONE }}</p>
    <div v-else-if="phase === 'error'" class="banner banner-error" role="alert">
      {{ USER_LOAD_FAIL }}
      <button type="button" class="btn" @click="load()">{{ MINE_RETRY }}</button>
    </div>
    <template v-else-if="user">
      <h1><UserText tag="span" :text="user.displayName" /></h1>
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
          @click="showChecking ? undefined : toggle.press()"
        >
          {{ FOLLOW_BUTTON }}
          <span v-if="showChecking" aria-hidden="true"> {{ FOLLOW_CHECKING }}</span>
          <span v-else-if="toggle.pressed" aria-hidden="true"> {{ FOLLOW_PRESSED_MARK }}</span>
        </button>
        <span v-if="toggle.countNote" class="mine-count-note">{{ FAVORITE_COUNT_FAIL }}</span>
        <span v-if="toggle.band" class="banner banner-error mine-band" role="alert">{{ toggle.band }}</span>
      </p>
    </template>
  </section>
</template>
