<script setup lang="ts">
// 人の一覧（/users/:id/followers・/users/:id/following。第 3 段階 3-6）。決まりの本体は docs/screen-design-social.md の 3 節の「人の一覧」の箇条（G11・G12）。
// 札を付けずに読む（中身はだれが見ても同じなので、札切れ・人の入れかわりで動きを変えない）。遅れた返事は tipsLoadGuard.ts の札で捨てる
// （離れた・:id や種類が変わった・先頭から読み直した）。人の札を持たないので、人で捨てる判定（userChanged）は起きない（ticket の user はいつも null）。
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { focusAfter, takeFocusTicket } from '../focus'
import { RouterLink, useRoute } from 'vue-router'
import { useCookShare } from '../context'
import { ApiError } from '../session'
import { parseRecipeId } from '../recipeId'
import { judgeReply, takeLoadTicket, type LoadKind, type LoadNow } from '../tipsLoadGuard'
import { MINE_MORE, MINE_MORE_FAIL, MINE_RELOAD, MINE_RETRY, MINE_LOADING } from '../mineText'
import { BACK_TO_USER, FOLLOWERS_TITLE, FOLLOWING_TITLE, PEOPLE_EMPTY, PEOPLE_LOAD_FAIL, USER_GONE } from '../followText'
import UserText from '../components/UserText.vue'
import { useListReread } from '../changeLedger'
import { screenKeys } from '../changeKeys'

const LOADING = '読み込み中…'

type Person = { id: number; displayName: string }
type PageReply = { items?: unknown; nextBefore?: unknown }

const props = defineProps<{ kind: 'followers' | 'following' }>()
const cs = useCookShare()
const route = useRoute()
const idParam = computed(() => String(route.params.id ?? ''))
const target = computed(() => parseRecipeId(idParam.value))

const phase = ref<'loading' | 'ready' | 'notfound' | 'error'>('loading')
const people = ref<Person[]>([])
const next = ref<string | null>(null)
const moreState = ref<'idle' | 'loading' | 'fail'>('idle')
/** 先頭からの読み込みの最中か（「先頭から読み直す」を押せなくする） */
const headLoading = ref(false)

// 遅れた返事の札（tipsLoadGuard.ts）。世代は、先頭から読むたび（開いた・:id や種類が変わった・先頭から読み直した）に進める
let alive = true
let listGen = 0
const now = (): LoadNow => ({ alive, listGen, successSeq: 0, user: null, logoutSeq: 0 })

// ---------------------------------------------------------------- 押した操作が終わったときの印（focus.ts。分かれ道 G23）
// 押したボタン（もっと見る・先頭から読み直す・もう一度読む）は、成功・失敗・見つからないのどれでも画面の替わりで消えることがある。
// 出口ごとに行き先を書き足すと漏れる（「押したボタンが消えて印が行き場を失う」が 4 回続いた）ので、操作が終わったら focusTarget の 1 か所で決める
// （コツの一覧 TipsSection.vue と同じ作り）。移すのは、押したときの控えがあり、そのあと別の場所を押しておらず、印が行き場を失っているときだけ
const goneBox = ref<HTMLElement | null>(null)
const heading = ref<HTMLElement | null>(null)
const listEl = ref<HTMLElement | null>(null)
const errorRetry = ref<HTMLElement | null>(null)
const moreRetry = ref<HTMLElement | null>(null)
const moreBtn = ref<HTMLElement | null>(null)
/** :id・種類が変わるたびに進める（返事を待っている間に移ったら、前の操作は終わっても印を動かさない） */
let opGen = 0
/** いちばん最近の「続き」で足した最初の行の位置（足していなければ -1。読み込みのたびに始めに戻す） */
let firstAdded = -1
/**
 * 行き先：見つかりません → 読み込みの失敗の「もう一度読む」→ 続きの失敗の「もう一度読む」→（先頭からの読み込みが読めたなら見出し）→
 * 足した最初の行 → 「もっと見る」→ 見出し（先頭からの読み込みの成功は、コツ・コメントの一覧と同じく見出し＝G27）
 */
function focusTarget(kind: 'head' | 'more'): HTMLElement | null {
  if (phase.value === 'notfound') return goneBox.value
  if (phase.value === 'error') return errorRetry.value
  if (moreState.value === 'fail') return moreRetry.value
  if (kind === 'head') return heading.value
  if (firstAdded >= 0) return listEl.value?.querySelectorAll<HTMLElement>('a')[firstAdded] ?? null
  if (next.value !== null) return moreBtn.value
  return heading.value
}
/**
 * 押した操作を動かし、終わったら印の行き先を決める。控えは操作ごとに持つ（コツ・コメント・マイ記録の一覧と同じ＝G26）。
 * 押せない間（読んでいる間。aria-disabled でもクリックは届く）は何もしない。各操作も自分で早く戻るが、
 * ここで先に戻るのは保険（空の操作の控えで、進行中の操作の印の行き先を上書きしないため）
 */
async function act(kind: 'head' | 'more', run: () => unknown) {
  if (busy.value) return // 保険：押せない間は控えも取らない
  const ticket = takeFocusTicket()
  const gen = opGen
  await run()
  if (gen !== opGen) return // 返事を待っている間に :id・種類が変わった（新しい画面の印は動かさない）
  await nextTick()
  focusAfter(ticket, focusTarget(kind))
}

/** 返事の 1 件の形を確かめる（番号が 1 以上の整数・表示名が文字のものだけ） */
function readPeople(items: unknown): Person[] {
  if (!Array.isArray(items)) return []
  const out: Person[] = []
  for (const it of items) {
    const id = (it as { id?: unknown })?.id
    const name = (it as { displayName?: unknown })?.displayName
    if (typeof id === 'number' && Number.isInteger(id) && id >= 1 && typeof name === 'string') out.push({ id, displayName: name })
  }
  return out
}
const readNext = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null)

async function fetchPage(kind: LoadKind, before: string | null) {
  const t = takeLoadTicket(kind, now())
  const q = before === null ? '' : `?before=${encodeURIComponent(before)}`
  try {
    const { data } = await cs.session.call<PageReply>('GET', `/api/users/${target.value}/${props.kind}${q}`)
    return { ok: true as const, verdict: judgeReply(t, now()), data }
  } catch (e) {
    return { ok: false as const, verdict: judgeReply(t, now()), error: e }
  }
}

/** 先頭から読む（開いたとき・:id や種類が変わった・もう一度読む・先頭から読み直す） */
async function loadHead(showLoading: boolean, quiet = false): Promise<'done' | 'failed'> {
  const hadMore = moreState.value // 静かな読み直しが失敗したら、続きの状態（「続きを読めませんでした」）を元に戻す（再レビュー 2 回目の S-d）
  listGen++
  moreState.value = 'idle'
  firstAdded = -1
  if (target.value === null) {
    phase.value = 'notfound'
    return 'done'
  }
  if (showLoading) phase.value = 'loading'
  headLoading.value = true
  const r = await fetchPage('head', null)
  if (r.verdict !== 'use') return 'done' // 離れた・追い越された（あとから始めた読み込みが結果を出す）
  headLoading.value = false
  if (!r.ok) {
    const gone = r.error instanceof ApiError && r.error.status === 404
    // quiet：台帳の合図による静かな読み直し（docs/change-ledger.md の 5.2 節。2026-11-30、再レビュー 1 回目の M2・ユーザー決定 A）。
    // 読めなかったとき（404 以外）は、出している一覧を消さず、'failed' を返して 5 秒・10 秒でやり直させる
    if (quiet && !gone && phase.value === 'ready') {
      if (hadMore === 'fail') moreState.value = 'fail'
      return 'failed'
    }
    phase.value = gone ? 'notfound' : 'error'
    return 'done'
  }
  // 2xx でも一覧の形でない返事（items が配列でない）は、読めなかったのと同じ（よい一覧を黙って「まだいません」にしない。
  // 2026-11-30、再レビュー 2 回目の推奨 3。マイ記録・コツの一覧は前から「読めない」で失敗にしている）
  if (!Array.isArray(r.data?.items)) {
    if (quiet && phase.value === 'ready') {
      if (hadMore === 'fail') moreState.value = 'fail'
      return 'failed'
    }
    phase.value = 'error'
    return 'done'
  }
  people.value = dedupe(readPeople(r.data?.items))
  next.value = readNext(r.data?.nextBefore)
  phase.value = 'ready'
  return 'done'
}

/** 同じ番号の行は 1 つにまとめる（読み進めている間に付け直された人は、前のページと重なることがある） */
function dedupe(list: Person[]): Person[] {
  const seen = new Set<number>()
  return list.filter((p) => (seen.has(p.id) ? false : (seen.add(p.id), true)))
}

async function loadMore() {
  if (moreState.value === 'loading' || headLoading.value || next.value === null) return
  moreState.value = 'loading'
  firstAdded = -1
  const r = await fetchPage('more', next.value)
  if (r.verdict !== 'use') return
  if (!r.ok) {
    // 続きの 404：その人が途中で消えた。画面を「見つかりません」に替える
    if (r.error instanceof ApiError && r.error.status === 404) {
      phase.value = 'notfound'
      return
    }
    moreState.value = 'fail'
    return
  }
  const before = people.value.length
  people.value = dedupe([...people.value, ...readPeople(r.data?.items)])
  next.value = readNext(r.data?.nextBefore)
  moreState.value = 'idle'
  firstAdded = people.value.length > before ? before : -1 // 印の行き先（focusTarget）が使う
}

/** 読んでいる間（先頭・続きのどちらでも）か。「先頭から読み直す」を押せなくする */
const busy = computed(() => headLoading.value || moreState.value === 'loading')
/** 読み込みの終わりを返す（押した操作の終わりを act が待って、印の行き先を決めるため） */
function reloadFromTop(): Promise<unknown> | undefined {
  if (busy.value) return // 読んでいる間は押せない（aria-disabled）
  return loadHead(false)
}

watch(
  [idParam, () => props.kind],
  () => {
    opGen++ // :id・種類が変わった：前の画面で押した操作（まだ終わっていないものも）は、終わっても印を動かさない（再レビュー 3 回目の指摘 4）
    void loadHead(true)
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  alive = false
})

// 変わったものの台帳の読み手（docs/change-ledger.md の 6 節。鍵はこの人）。この人のフォロワー・フォロー中が変わった（かもしれない）とき、
// 先頭から読み直す（「先頭から読み直す」と同じ。読み進めた分は閉じる）。先頭からの読み込みは前の返事を追い越して捨てるので、
// 読み込み中に合図が来ても読み直してよい（読み手はいつも表示中）。「読み込めませんでした」「見つかりません」の画面は読み直さない（5.2 節）
// 共通の部品（changeLedger.ts の useListReread）：印の控えを取って静かに読み、失敗なら 5 秒・10 秒でやり直す（M2・再レビュー 2 回目）。
// 読み終えたら、行が消えて印が失われたときだけ見出しへ移す（focusAfter。押した操作の act と同じ行き先の決め方）
const reader = useListReread({
  cs,
  keys: () => (target.value === null ? [] : screenKeys({ screen: 'followList', id: target.value })),
  canReread: () => alive && phase.value !== 'error' && phase.value !== 'notfound',
  scope: () => listEl.value?.parentElement ?? null,
  reload: async (ticket) => {
    const gen = opGen
    const r = await loadHead(false, true)
    if (gen !== opGen || !alive) return r
    await nextTick()
    focusAfter(ticket, focusTarget('head'))
    return r
  },
})
// :id・種類が替わった：前の人の一覧のやり直しの待ちをやめる（新しい一覧は上の watch が読む。再レビュー 3 回目の R-9）
watch([idParam, () => props.kind], () => reader.restart())

const title = computed(() => (props.kind === 'followers' ? FOLLOWERS_TITLE : FOLLOWING_TITLE))
</script>

<template>
  <section class="people-page">
    <p v-if="target !== null" class="people-back"><RouterLink :to="`/users/${target}`">{{ BACK_TO_USER }}</RouterLink></p>
    <h1 ref="heading" tabindex="-1">{{ title }}</h1>
    <p v-if="phase === 'loading'">{{ LOADING }}</p>
    <div v-else-if="phase === 'notfound'" ref="goneBox" tabindex="-1" class="banner banner-error" role="alert">{{ USER_GONE }}</div>
    <div v-else-if="phase === 'error'" class="banner banner-error" role="alert">
      <span>{{ PEOPLE_LOAD_FAIL }}</span>
      <button ref="errorRetry" type="button" class="btn" @click="act('head', () => loadHead(true))">{{ MINE_RETRY }}</button>
    </div>
    <template v-else>
      <p v-if="people.length === 0">{{ PEOPLE_EMPTY }}</p>
      <ul v-else ref="listEl" class="people-list">
        <li v-for="p in people" :key="p.id">
          <RouterLink :to="`/users/${p.id}`"><UserText tag="span" :text="p.displayName" /></RouterLink>
        </li>
      </ul>
      <!-- 続きの失敗：出した行は残し、一言と「もう一度読む」（同じ目印で続きを読み直す） -->
      <p v-if="moreState === 'fail'" class="banner banner-error" role="alert">
        <span>{{ MINE_MORE_FAIL }}</span>
        <button ref="moreRetry" type="button" class="btn" @click="act('more', () => { moreState = 'idle'; return loadMore() })">{{ MINE_RETRY }}</button>
      </p>
      <button
        v-else-if="next !== null"
        ref="moreBtn"
        data-testid="people-more"
        type="button"
        class="btn"
        :aria-disabled="moreState === 'loading' || headLoading ? 'true' : undefined"
        @click="act('more', loadMore)"
      >
        {{ moreState === 'loading' || headLoading ? MINE_LOADING : MINE_MORE }}
      </button>
      <button type="button" class="btn" data-testid="people-reload" :aria-disabled="busy ? 'true' : undefined" @click="act('head', reloadFromTop)">{{ busy ? MINE_LOADING : MINE_RELOAD }}</button>
    </template>
  </section>
</template>
