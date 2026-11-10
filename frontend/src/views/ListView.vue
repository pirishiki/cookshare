<script setup lang="ts">
// 一覧（画面設計書 3 節）：並びのチップ・「さらに読み込む」・更新順で読み進める間の変化の知らせ
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { useCookShare } from '../context'
import { localDate } from '../format'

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

// 返事が来たとき「いまも同じ読み込みか」を確かめるための番号。並びを変える・読み直すたびに増やす。
// 古い返事（別の並びの返事、別の nextBefore）を画面に使わないため
let loadId = 0
let alive = true
// 先頭 1 ページ目の「id と更新日時」の並び。取り直した先頭と比べて、変わったかを調べる
let snapshot = ''

onBeforeUnmount(() => {
  alive = false
  loadId++
})

const fingerprint = (xs: Item[]) => xs.map((x) => `${x.id}:${x.updatedAt}`).join(',')

function listUrl(s: Sort, before?: string | null) {
  const p = new URLSearchParams()
  if (s === 'updated') p.set('sort', 'updated')
  if (before) p.set('before', before)
  const q = p.toString()
  return '/api/recipes' + (q ? `?${q}` : '')
}

/** 続きに同じレシピがもう一度出たら、id で 1 つにまとめる。残すのは updatedAt が新しいほう */
function mergeById(current: Item[], incoming: Item[]): Item[] {
  const out = [...current]
  const at = new Map(out.map((x, i) => [x.id, i]))
  for (const it of incoming) {
    const i = at.get(it.id)
    if (i === undefined) {
      at.set(it.id, out.length)
      out.push(it)
    } else if (Date.parse(it.updatedAt) > Date.parse(out[i].updatedAt)) {
      out[i] = it
    }
  }
  return out
}

async function loadHead() {
  const id = ++loadId
  const s = sort.value
  phase.value = 'loading'
  items.value = []
  nextBefore.value = null
  moreState.value = 'idle'
  updatedNotice.value = false
  checkFailed.value = false
  try {
    const { data } = await cs.session.call<ListRes>('GET', listUrl(s))
    if (!alive || id !== loadId) return // 古い返事は捨てる
    items.value = data.items
    nextBefore.value = data.nextBefore ?? null
    snapshot = fingerprint(data.items)
    phase.value = 'ready'
  } catch {
    if (!alive || id !== loadId) return
    phase.value = 'error'
  }
}

async function loadMore() {
  if (moreState.value === 'loading' || !nextBefore.value) return // 2 回押し
  const id = loadId
  const s = sort.value
  const before = nextBefore.value
  moreState.value = 'loading'
  checkFailed.value = false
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
    if (!r.ok) checkFailed.value = true // 続きの読み込みは止めない
    else if (fingerprint(r.data.items) !== snapshot) updatedNotice.value = true
  }
}

function retry() {
  if (phase.value === 'error') void loadHead()
  else void loadMore()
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
  <button v-if="updatedNotice" type="button" class="banner banner-notice banner-button" @click="loadHead">更新があります。先頭から読み直す</button>
  <p v-if="checkFailed" class="banner banner-error" role="alert">更新を確かめられませんでした</p>

  <div class="chips" role="group" aria-label="並び">
    <button :ref="(el) => (chips.created.value = el as HTMLElement)" type="button" class="chip" :aria-pressed="sort === 'created'" @click="choose('created')">新しい順</button>
    <button :ref="(el) => (chips.updated.value = el as HTMLElement)" type="button" class="chip" :aria-pressed="sort === 'updated'" @click="choose('updated')">更新順</button>
  </div>

  <p v-if="phase === 'loading'" class="muted">読み込んでいます…</p>

  <div v-else-if="phase === 'error'">
    <p class="banner banner-error" role="alert">読み込めませんでした</p>
    <button type="button" class="btn" @click="retry">もう一度読み込む</button>
  </div>

  <div v-else-if="items.length === 0">
    <p>まだレシピがありません。最初の 1 件を投稿してみましょう</p>
    <RouterLink to="/recipes/new" class="btn btn-primary">最初のレシピを投稿する</RouterLink>
  </div>

  <template v-else>
    <ul class="cards">
      <li v-for="r in items" :key="r.id">
        <RouterLink :to="`/recipes/${r.id}`" class="card">
          <strong class="card-title">{{ r.title }}</strong>
          <span class="card-meta">{{ r.authorDisplayName }}／材料 {{ r.ingredientCount }} 点／{{ dateLabel(r) }}</span>
        </RouterLink>
      </li>
    </ul>
    <div v-if="moreState === 'error'">
      <p class="banner banner-error" role="alert">読み込めませんでした</p>
      <button type="button" class="btn" @click="retry">もう一度読み込む</button>
    </div>
    <button v-else-if="nextBefore" type="button" class="btn btn-block" :disabled="moreState === 'loading'" @click="loadMore">
      {{ moreState === 'loading' ? '読み込んでいます…' : 'さらに読み込む' }}
    </button>
  </template>
</template>
