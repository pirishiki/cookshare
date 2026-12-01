<script setup lang="ts">
// 差分（画面設計書 screen-design-arrange.md 4 節・8.1 節）：子と、アレンジした時点の親（写し）の比べ。
// 画面は差分を自分で計算しない。API の返事（rows・counts・steps・same）を、そのまま出す
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { useCookShare } from '../context'
import { ApiError } from '../session'
import { parseRecipeId } from '../recipeId'
import { focusAfter, takeFocusTicket } from '../focus'
import { PLUS, MINUS, TILDE } from '../arrangeText'
import { useChangeReread } from '../changeLedger'
import { screenKeys } from '../changeKeys'
import UserText from '../components/UserText.vue'

type Item = { name: string; amount: string }
type Kind = 'same' | 'added' | 'removed' | 'changed'
type Row = { kind: Kind; parent: Item | null; child: Item | null }
type Diff = {
  parent: { id: number; title: string | null; deleted: boolean }
  rows: Row[]
  counts: { added: number; removed: number; changed: number }
  steps: { added: { number: number; body: string }[]; removedCount: number; reordered: boolean }
  same: boolean
}

const cs = useCookShare()
const route = useRoute()

const idParam = computed(() => String(route.params.id ?? ''))
// notfound＝そのレシピがない／norel＝アレンジではないので比べる相手がない／error＝読み込めなかった
const phase = ref<'loading' | 'ready' | 'notfound' | 'norel' | 'error'>('loading')
const diff = ref<Diff | null>(null)
const childTitle = ref('')

// 返事が来たとき「まだこの画面か・同じレシピか」を確かめるための番号（古い返事を使わない）
let loadId = 0
let alive = true
// 「もう一度読み込む」を押して読み直している間（2 回押しで 2 回送らない）
// 読み直しごとの札（押すたびに作る。2 回押しを弾く）。別のレシピへ移ったとき（番号が変わったとき）は null に戻す
// （古い読み直しが残っていても、戻った先の「もう一度読み込む」を弾かないため）
let retryToken: object | null = null
// 台帳の読み手（鍵は子と、差分の返事の親）。読み込み（load）が始めと終わりを知らせるので、watch(immediate) の読み込みより前に置く
const reader = useChangeReread({
  cs,
  keys: () => {
    const id = parseRecipeId(idParam.value)
    return id === null ? [] : screenKeys({ screen: 'diff', id, parent: diff.value?.parent.id ?? null })
  },
  reread: quietReload,
})
onBeforeUnmount(() => {
  alive = false
  loadId++
})

// ---- 返事の形の確認（読めない返事を「空の差分」に見せない。読めなければ「読み込めませんでした」にする） ----
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
const isItem = (x: unknown) => x === null || (isObj(x) && typeof x.name === 'string' && typeof x.amount === 'string')
function isDiff(x: unknown): x is Diff {
  if (!isObj(x)) return false
  const p = x.parent
  if (!isObj(p) || !isNum(p.id) || typeof p.deleted !== 'boolean' || !(p.title === null || typeof p.title === 'string')) return false
  if (!Array.isArray(x.rows)) return false
  for (const r of x.rows) {
    if (!isObj(r) || !['same', 'added', 'removed', 'changed'].includes(String(r.kind)) || !isItem(r.parent) || !isItem(r.child)) return false
  }
  const c = x.counts
  if (!isObj(c) || !isNum(c.added) || !isNum(c.removed) || !isNum(c.changed)) return false
  const s = x.steps
  if (!isObj(s) || !Array.isArray(s.added) || !isNum(s.removedCount) || typeof s.reordered !== 'boolean') return false
  for (const a of s.added) if (!isObj(a) || !isNum(a.number) || typeof a.body !== 'string') return false
  return typeof x.same === 'boolean'
}

const is404 = (r: PromiseSettledResult<unknown>) => r.status === 'rejected' && r.reason instanceof ApiError && r.reason.status === 404

/** 差分と、見出しに使う子のタイトル（差分の返事に子のタイトルはない）を同時に読み、画面の状態に分ける（読み込みと静かな読み直しで同じ） */
async function fetchDiff(wanted: string): Promise<{ phase: 'notfound' | 'norel' | 'error' } | { phase: 'ready'; title: string; diff: Diff }> {
  const [d, r] = await Promise.allSettled([
    cs.session.call<{ diff: unknown }>('GET', `/api/recipes/${wanted}/diff`),
    cs.session.call<{ recipe: { title: unknown } }>('GET', `/api/recipes/${wanted}`),
  ])
  // 子のレシピ自体がない → 「見つかりませんでした」。差分だけ 404 → アレンジではない
  if (is404(r)) return { phase: 'notfound' }
  if (r.status === 'rejected' || (d.status === 'rejected' && !is404(d))) return { phase: 'error' }
  if (d.status === 'rejected') return { phase: 'norel' }
  const title = r.value.data?.recipe?.title
  const body = d.value.data?.diff
  if (typeof title !== 'string' || !isDiff(body)) return { phase: 'error' } // 2xx でも中身が読めない返事（別の JSON など）
  return { phase: 'ready', title, diff: body }
}

async function load() {
  const id = ++loadId
  const wanted = idParam.value
  diff.value = null
  childTitle.value = ''
  reader.started()
  // 番号として読めないもの（abc・0・符号つき・桁あふれ）は、サーバーに聞かずに「見つからない」
  if (parseRecipeId(wanted) === null) {
    phase.value = 'notfound'
    reader.loaded(false)
    return
  }
  phase.value = 'loading'
  const got = await fetchDiff(wanted)
  if (!alive || id !== loadId || wanted !== idParam.value) return // 古い返事は捨てる（移動も帯も印の移動もしない）
  if (got.phase !== 'ready') {
    phase.value = got.phase
    reader.loaded(false)
    return
  }
  childTitle.value = got.title
  diff.value = got.diff
  phase.value = 'ready'
  reader.loaded(true)
}

// ---- 変わったものの台帳（docs/change-ledger.md の 6 節）：子と親の中身が変わった（かもしれない）とき、静かに読み直す ----
/** 静かな読み直し 1 回。帯・「読み込んでいます」を出さない。子が消えていれば「見つかりませんでした」。ほかの失敗は今の表示のまま */
async function quietReload(seq: number): Promise<'done' | 'failed'> {
  if (!alive || phase.value !== 'ready') return 'done'
  const myLoad = loadId
  const wanted = idParam.value
  const got = await fetchDiff(wanted)
  if (!alive || myLoad !== loadId || wanted !== idParam.value) return 'done'
  if (got.phase === 'notfound') {
    phase.value = 'notfound'
    return 'done'
  }
  if (got.phase !== 'ready') return 'failed'
  if (!reader.accept(seq)) return 'done' // あとに送った読み直しが、もう使われた
  childTitle.value = got.title
  diff.value = got.diff
  return 'done'
}
watch(
  idParam,
  () => {
    retryToken = null // 番号が変わった：前の読み直しの札は、もう効かせない
    void load()
  },
  { immediate: true },
)

// ---- 入力の印（フォーカス）の行き先（focus.ts） ----
const heading = ref<HTMLElement | null>(null)
const stateBox = ref<HTMLElement | null>(null)
/** 「もう一度読み込む」：押したボタンは読み込むと消えるので、読めたら見出し・見つからなければ戻るリンク・また失敗なら出し直したボタンへ */
async function retry() {
  if (retryToken !== null) return // 2 回押し
  const mine = {}
  retryToken = mine
  let stolen = false // 読み直しの間に札を外された（別のレシピへ移った・別の読み直しに取られた）なら、終わっても印を動かさない
  const startedFor = idParam.value // 読み直しの間に別のレシピへ移っていたら、新しい画面の見出しに印を移さない
  const ticket = takeFocusTicket() // 押した時点の控え（待つ間に別の場所を押したら、終わっても印を奪わない）
  try {
    await load()
  } finally {
    stolen = retryToken !== mine
    if (!stolen) retryToken = null
  }
  await nextTick()
  if (stolen || startedFor !== idParam.value) return
  // 失敗の画面では「もう一度読み込む」（ボタン）を先に、見つからない画面では戻るリンクへ
  focusAfter(ticket, heading.value ?? stateBox.value?.querySelector<HTMLElement>('button') ?? stateBox.value?.querySelector<HTMLElement>('a') ?? null)
}

// ---- 表示 ----
const backTo = computed(() => `/recipes/${idParam.value}`)
/** 親の側・子の側の、行頭の記号（足した＋・減らした−・変えた～。同じは記号なし。色だけに頼らない） */
const markParent = (k: Kind) => (k === 'removed' ? MINUS : k === 'changed' ? TILDE : '')
const markChild = (k: Kind) => (k === 'added' ? PLUS : k === 'changed' ? TILDE : '')
/** 格子の行の数：見出し 1 行＋材料の行 */
const gridRows = computed(() => (diff.value ? diff.value.rows.length + 1 : 1))
</script>

<template>
  <div v-if="phase === 'loading'">
    <RouterLink :to="backTo">← 戻る</RouterLink>
    <p class="muted">読み込んでいます…</p>
  </div>

  <div v-else-if="phase === 'notfound'" ref="stateBox">
    <p class="banner banner-notice" role="status">このレシピは見つかりませんでした</p>
    <RouterLink to="/">← 一覧へ</RouterLink>
  </div>

  <div v-else-if="phase === 'norel'" ref="stateBox">
    <RouterLink :to="backTo">← 戻る</RouterLink>
    <p class="banner banner-notice" role="status">このレシピはアレンジではないので、比べる相手がありません</p>
  </div>

  <div v-else-if="phase === 'error'" ref="stateBox">
    <RouterLink :to="backTo">← 戻る</RouterLink>
    <p class="banner banner-error" role="alert">読み込めませんでした</p>
    <button type="button" class="btn btn-block" @click="retry">もう一度読み込む</button>
  </div>

  <article v-else-if="diff" class="diff-page">
    <RouterLink :to="backTo">← 戻る</RouterLink>
    <!-- tabindex="-1"：「もう一度読み込む」が消えたあと、印をここへ移せるように（Tab の順には入れない） -->
    <h1 ref="heading" tabindex="-1">「{{ childTitle }}」と アレンジ元の比べ</h1>
    <!-- 数は API の counts のまま（0 件の種類も出す） -->
    <p class="diff-counts">
      <span class="diff-count diff-count-added">{{ PLUS }}{{ diff.counts.added }} 足した</span>
      <span class="diff-count diff-count-removed">{{ MINUS }}{{ diff.counts.removed }} 減らした</span>
      <span class="diff-count diff-count-changed">{{ TILDE }}{{ diff.counts.changed }} 変えた</span>
    </p>

    <!-- 材料：左右の行は rows の順のまま。パソコン幅は親と子を左右に、スマホ幅は上下に（親の列の次に子の列） -->
    <div class="diff-grid" :style="{ '--diff-rows': gridRows }">
      <h2 class="diff-head">
        <template v-if="diff.parent.deleted">親：削除されました</template>
        <template v-else>親：<RouterLink :to="`/recipes/${diff.parent.id}`">{{ diff.parent.title ?? '元のレシピ' }}</RouterLink></template>
      </h2>
      <div v-for="(row, i) in diff.rows" :key="`p${i}`" class="diff-cell" :class="`diff-${row.kind}`">
        <template v-if="row.parent">
          <span v-if="markParent(row.kind)" class="diff-mark">{{ markParent(row.kind) }}</span>
          <span class="diff-name">{{ row.parent.name }}</span>
          <span v-if="row.parent.amount" class="diff-amount">{{ row.parent.amount }}</span>
        </template>
        <span v-else class="muted">（なし）</span>
      </div>
      <h2 class="diff-head">子：{{ childTitle }}</h2>
      <div v-for="(row, i) in diff.rows" :key="`c${i}`" class="diff-cell" :class="`diff-${row.kind}`">
        <template v-if="row.child">
          <span v-if="markChild(row.kind)" class="diff-mark">{{ markChild(row.kind) }}</span>
          <span class="diff-name">{{ row.child.name }}</span>
          <span v-if="row.child.amount" class="diff-amount">{{ row.child.amount }}</span>
        </template>
        <span v-else class="muted">（なし）</span>
      </div>
    </div>

    <!-- 手順の違い：API の steps と same のまま。画面は手順の食いちがいを自分で見つけない -->
    <ul v-if="diff.same || diff.steps.added.length > 0 || diff.steps.removedCount >= 1 || diff.steps.reordered" class="diff-steps">
      <li v-if="diff.same">材料・手順は同じです</li>
      <!-- 手順の本文はユーザーが書いた文：改行と長い字の折り返しを UserText でそろえる（チェックリスト C7・4-1 の C-F5） -->
      <li v-for="(s, i) in diff.steps.added" :key="i">{{ s.number }} 番「<UserText tag="span" :text="s.body" />」が新しい手順です</li>
      <li v-if="diff.steps.removedCount >= 1">なくなった手順が {{ diff.steps.removedCount }} 個あります</li>
      <li v-if="diff.steps.reordered">手順の順番が変わっています</li>
    </ul>
  </article>
</template>
