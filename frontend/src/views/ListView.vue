<script setup lang="ts">
// 一覧（画面設計書 3 節）：並びのチップ・「さらに読み込む」・更新順で読み進める間の変化の知らせ
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { useCookShare } from '../context'
import { localDate } from '../format'
import { focusIfLost } from '../focus'

type Sort = 'created' | 'updated'
type Item = { id: number; title: string; authorDisplayName: string; ingredientCount: number; createdAt: string; updatedAt: string }
type ListRes = { items: Item[]; nextBefore: string | null }

const cs = useCookShare()
const route = useRoute()
const router = useRouter()

// 並びは URL の ?sort= で決める。updated 以外（空・大文字・知らない値）は新しい順として読む
const sort = computed<Sort>(() => (route.query.sort === 'updated' ? 'updated' : 'created'))

const items = ref<Item[]>([])
const nextBefore = ref<string | null>(null)
const phase = ref<'loading' | 'ready' | 'error'>('loading') // 先頭の読み込みの状態
const moreState = ref<'idle' | 'loading' | 'error'>('idle') // 「さらに読み込む」の状態
const updatedNotice = ref(false) // 更新順で読み進める間に、先頭が変わった
const checkFailed = ref(false) // 先頭の取り直しに失敗した
const headFailed = ref(false) // 読み直し（先頭から）に失敗した。出ている一覧は残す

// 返事が来たとき「いまも同じ読み込みか」を確かめるための番号。並びを変える・読み直すたびに増やす。
// 古い返事（別の並びの返事、別の nextBefore）を画面に使わないため
let loadId = 0
let alive = true
// 先頭 1 ページ目の「id と更新日時」の並び。取り直した先頭と比べて、変わったかを調べる
let snapshot = ''
let checkSeq = 0 // 「さらに読み込む」ごとに増やす番号

onBeforeUnmount(() => {
  alive = false
  loadId++
})

// 日時は秒までしかないので、同じ秒の中で直されても気づけるよう、表示する項目も比べる
// 項目の境目があいまいにならないよう、JSON の形にする（タイトルに : や | があっても、別の内容が同じ文字にならない）
const fingerprint = (xs: Item[]) => JSON.stringify(xs.map((x) => [x.id, x.updatedAt, x.title, x.authorDisplayName, x.ingredientCount]))

function listUrl(s: Sort, before?: string | null) {
  const p = new URLSearchParams()
  if (s === 'updated') p.set('sort', 'updated')
  if (before) p.set('before', before)
  const q = p.toString()
  return '/api/recipes' + (q ? `?${q}` : '')
}

/** 続きに同じレシピがもう一度出たら、id で 1 つにまとめる。残すのは updatedAt が新しいほう。
 * 同じ値（日時は秒まで）や読めない値のときは、あとから取ったもの（新しい内容）を残す */
function mergeById(current: Item[], incoming: Item[]): Item[] {
  const out = [...current]
  const at = new Map(out.map((x, i) => [x.id, i]))
  for (const it of incoming) {
    const i = at.get(it.id)
    if (i === undefined) {
      at.set(it.id, out.length)
      out.push(it)
    } else if (!(Date.parse(out[i].updatedAt) > Date.parse(it.updatedAt))) {
      out[i] = it
    }
  }
  return out
}

/**
 * 先頭から読む。reset が true（並びを変えたとき・開いたとき）は、出ているものを空にして読み直す。
 * false（「先頭から読み直す」・「もう一度読み込む」・削除のあと）は、成功するまで出ている分を消さない（失敗しても残す）
 */
async function loadHead(reset = true) {
  const id = ++loadId
  const s = sort.value
  if (reset || items.value.length === 0) {
    phase.value = 'loading'
    items.value = []
    nextBefore.value = null
  }
  moreState.value = 'idle'
  updatedNotice.value = false
  checkFailed.value = false
  headFailed.value = false
  try {
    const { data } = await cs.session.call<ListRes>('GET', listUrl(s))
    if (!alive || id !== loadId) return // 古い返事は捨てる
    items.value = data.items
    nextBefore.value = data.nextBefore ?? null
    snapshot = fingerprint(data.items)
    phase.value = 'ready'
  } catch {
    if (!alive || id !== loadId) return
    // 出ている分があれば残して、一覧の上に赤の帯を出す。なければ、画面いっぱいの「読み込めませんでした」
    if (phase.value === 'ready' && items.value.length > 0) headFailed.value = true
    else phase.value = 'error'
  }
}

// ---- 入力の印（フォーカス）の行き先（focus.ts） ----
// 押したボタンが読み直しで消えたとき、印がページの先頭へ飛ばないよう、選んでいる並びのチップへ移す
const cardList = ref<HTMLElement | null>(null)
const moreError = ref<HTMLElement | null>(null)
async function reloadFromButton(reset: boolean) {
  await loadHead(reset)
  await nextTick()
  focusIfLost(chips[sort.value].value)
}

async function loadMore() {
  if (moreState.value === 'loading' || !nextBefore.value) return // 2 回押し
  const shownBefore = items.value.length
  try {
    await loadMoreInner()
  } finally {
    // 続きがなくなって「さらに読み込む」が消えたら、新しく出た最初のカードへ印を移す（なければチップへ）
    await nextTick()
    // 失敗したときは、出てきた「もう一度読み込む」へ
    const first = cardList.value?.querySelectorAll('li')[shownBefore]?.querySelector('a') as HTMLElement | undefined
    focusIfLost(moreError.value?.querySelector('button') ?? first ?? chips[sort.value].value)
  }
}

async function loadMoreInner() {
  const id = loadId
  const s = sort.value
  const before = nextBefore.value
  moreState.value = 'loading'
  checkFailed.value = false
  // 先頭の取り直しの結果は、何回目の「さらに読み込む」のものかを確かめて使う（前の返事が新しい結果を上書きしない）
  const mySeq = ++checkSeq
  // 更新順のときだけ、続きと一緒に先頭を取り直す（定期的には見に行かない）
  const recheck =
    s === 'updated'
      ? cs.session.call<ListRes>('GET', listUrl(s)).then(
          (r) => ({ ok: true as const, data: r.data }),
          () => ({ ok: false as const }),
        )
      : null
  try {
    const { data } = await cs.session.call<ListRes>('GET', listUrl(s, before))
    if (!alive || id !== loadId) return // 並びを変えたあとに届いた返事。別の並びの nextBefore は使わない
    items.value = mergeById(items.value, data.items)
    nextBefore.value = data.nextBefore ?? null
    moreState.value = 'idle'
  } catch {
    if (alive && id === loadId) moreState.value = 'error' // 出ている分は消さない
    return
  }
  if (recheck) {
    const r = await recheck
    if (!alive || id !== loadId) return
    // 「変わっていた」は、古い取り直しの返事でも事実なので、番号に関係なく知らせる（snapshot は読み直したときしか変わらない）。
    // 失敗のほうは、新しい取り直しが始まっていたら古い失敗として捨てる（新しい成功の結果を上書きしない）
    if (r.ok) {
      if (fingerprint(r.data.items) !== snapshot) updatedNotice.value = true
    } else if (mySeq === checkSeq) {
      checkFailed.value = true // 続きの読み込みは止めない
    }
  }
}


function choose(s: Sort) {
  void router.push({ path: '/', query: s === 'updated' ? { sort: 'updated' } : {} })
}

// ?sort= が updated 以外（空・大文字など手で打たれたもの）なら、URL から外す
watch(
  () => route.query.sort,
  (q) => {
    if (q !== undefined && q !== 'updated') {
      const rest = { ...route.query }
      delete rest.sort
      void router.replace({ path: route.path, query: rest })
    }
  },
  { immediate: true },
)
watch(sort, () => void loadHead(), { immediate: true })
// 削除などで一覧が古くなったと知らされたら、出ている分を残したまま先頭から読み直す
watch(
  () => cs.listVersion.n,
  () => void loadHead(false),
)

// 選んでいるチップは、スマホ幅でも画面の中に動かす（横スクロールの行の外に隠れないように）
const chips = { created: ref<HTMLElement | null>(null), updated: ref<HTMLElement | null>(null) }
async function revealChip() {
  await nextTick()
  chips[sort.value].value?.scrollIntoView({ inline: 'center', block: 'nearest' })
}
onMounted(revealChip)
watch(sort, revealChip)

const dateLabel = (r: Item) => (sort.value === 'updated' ? `更新 ${localDate(r.updatedAt)}` : `投稿 ${localDate(r.createdAt)}`)
</script>

<template>
  <button v-if="updatedNotice" type="button" class="banner banner-notice banner-button" @click="reloadFromButton(false)">更新があります。先頭から読み直す</button>
  <p v-if="checkFailed" class="banner banner-error" role="alert">更新を確かめられませんでした</p>
  <div v-if="headFailed">
    <p class="banner banner-error" role="alert">読み込めませんでした</p>
    <button type="button" class="btn btn-block" @click="reloadFromButton(false)">もう一度読み込む</button>
  </div>

  <div class="chips" role="group" aria-label="並び">
    <button :ref="(el) => (chips.created.value = el as HTMLElement)" type="button" class="chip" :aria-pressed="sort === 'created'" @click="choose('created')">新しい順</button>
    <button :ref="(el) => (chips.updated.value = el as HTMLElement)" type="button" class="chip" :aria-pressed="sort === 'updated'" @click="choose('updated')">更新順</button>
  </div>

  <p v-if="phase === 'loading'" class="muted">読み込んでいます…</p>

  <div v-else-if="phase === 'error'">
    <p class="banner banner-error" role="alert">読み込めませんでした</p>
    <button type="button" class="btn btn-block" @click="reloadFromButton(true)">もう一度読み込む</button>
  </div>

  <div v-else-if="items.length === 0">
    <p>まだレシピがありません。最初の 1 件を投稿してみましょう</p>
    <RouterLink to="/recipes/new" class="btn btn-primary btn-block">最初のレシピを投稿する</RouterLink>
  </div>

  <template v-else>
    <ul ref="cardList" class="cards">
      <li v-for="r in items" :key="r.id">
        <RouterLink :to="`/recipes/${r.id}`" class="card">
          <strong class="card-title">{{ r.title }}</strong>
          <span class="card-meta">{{ r.authorDisplayName }}／材料 {{ r.ingredientCount }} 点／{{ dateLabel(r) }}</span>
        </RouterLink>
      </li>
    </ul>
    <div v-if="moreState === 'error'" ref="moreError">
      <p class="banner banner-error" role="alert">読み込めませんでした</p>
      <button type="button" class="btn btn-block" @click="loadMore">もう一度読み込む</button>
    </div>
    <!-- 読み込んでいる間は disabled にせず aria-disabled（disabled にすると印がページの先頭へ飛ぶ）。2 回押しは loadMore() で止める -->
    <button v-else-if="nextBefore" type="button" class="btn btn-block" :aria-disabled="moreState === 'loading' ? 'true' : undefined" @click="loadMore">
      {{ moreState === 'loading' ? '読み込んでいます…' : 'さらに読み込む' }}
    </button>
  </template>
</template>
