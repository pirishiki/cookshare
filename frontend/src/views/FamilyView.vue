<script setup lang="ts">
// 家系図（画面設計書 screen-design-arrange.md 5 節・8.1 節）：インデントの木。
// 木は API の nodes の parentId から画面が組む（輪・親がない並びでも、訪れた番号の集合で止めて、固まらない）。
// 数（total・childCount・moreChanges）と変更の 1 行の素（changes）は、API の返事をそのまま出す
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { useCookShare } from '../context'
import { ApiError } from '../session'
import { parseRecipeId } from '../recipeId'
import { focusAfter, takeFocusTicket } from '../focus'
import { PLUS, MINUS, TILDE, ARROW } from '../arrangeText'
import { FAMILY_ARRANGE_MARK, KIND_REVENGE_MARK, kindOf } from '../tipText'
import { useChangeReread } from '../changeLedger'
import { screenKeys } from '../changeKeys'

type Item = { name: string; amount: string }
type Change = { kind: string; from: Item | null; to: Item | null }
type FamNode = {
  id: number
  parentId: number | null
  deleted: boolean
  title: string | null
  author: { id: number; displayName: string } | null
  createdAt: string | null
  generation: number
  childCount: number
  changes: Change[]
  moreChanges: number
  stepChanges: number
  /** 3-2：枝の種類（"arrange"・"revenge"・null。api-design-stage3.md の 3 節）。壊れた値も来うるので unknown（形の確認では見ない＝壊れていても木は出す） */
  kind?: unknown
}
type Family = { rootId: number; rootDeleted: boolean; focusId: number; total: number; truncated: boolean; nodes: FamNode[] }
/** 木を平らに並べた 1 行（親が先・子があと）。depth は木の深さ（元＝0） */
type Row = { node: FamNode; depth: number; folded: boolean }

/** 世代がこの深さ以上の枝は、最初は閉じる（focus から元への道は除く） */
const FOLD_DEPTH = 3
/** インデントはこの深さで頭打ち（横スクロールを出さない）。それより深い節には「第 N 世代」を書く */
const INDENT_MAX = 4
const INDENT_PX = 14

const cs = useCookShare()
const route = useRoute()

const idParam = computed(() => String(route.params.id ?? ''))
const phase = ref<'loading' | 'ready' | 'notfound' | 'error'>('loading')
const family = ref<Family | null>(null)
const expanded = ref(false) // 「さらに N 件を開く」を押したか

// 返事が来たとき「まだこの画面か・同じレシピか」を確かめるための番号（古い返事を使わない）
let loadId = 0
let alive = true
// 「もう一度読み込む」を押して読み直している間（2 回押しで 2 回送らない）
// 読み直しごとの札（押すたびに作る。2 回押しを弾く）。別のレシピへ移ったとき（番号が変わったとき）は null に戻す
// （古い読み直しが残っていても、戻った先の「もう一度読み込む」を弾かないため）
let retryToken: object | null = null
// 台帳の読み手（鍵は家族の元＝返事の rootId）。読み込み（load）が始めと終わりを知らせるので、watch(immediate) の読み込みより前に置く
const reader = useChangeReread({
  cs,
  keys: () => (family.value ? screenKeys({ screen: 'family', root: family.value.rootId }) : []),
  reread: quietReload,
})
onBeforeUnmount(() => {
  alive = false
  loadId++
})

// ---- 返事の形の確認（読めない返事を「空の木」に見せない。読めなければ「読み込めませんでした」にする） ----
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
const isItem = (x: unknown) => x === null || (isObj(x) && typeof x.name === 'string' && typeof x.amount === 'string')
function isNode(x: unknown): x is FamNode {
  if (!isObj(x) || !isNum(x.id) || !(x.parentId === null || isNum(x.parentId)) || typeof x.deleted !== 'boolean') return false
  if (!(x.title === null || typeof x.title === 'string')) return false
  if (!(x.author === null || (isObj(x.author) && typeof x.author.displayName === 'string'))) return false
  if (!isNum(x.generation) || !isNum(x.childCount) || !isNum(x.moreChanges) || !isNum(x.stepChanges)) return false
  if (!Array.isArray(x.changes)) return false
  for (const c of x.changes) if (!isObj(c) || typeof c.kind !== 'string' || !isItem(c.from) || !isItem(c.to)) return false
  return true
}
function isFamily(x: unknown): x is Family {
  if (!isObj(x) || !isNum(x.rootId) || typeof x.rootDeleted !== 'boolean' || !isNum(x.focusId) || !isNum(x.total) || typeof x.truncated !== 'boolean') return false
  return Array.isArray(x.nodes) && x.nodes.every(isNode)
}

async function load() {
  const id = ++loadId
  const wanted = idParam.value
  family.value = null
  expanded.value = false
  reader.started()
  // 番号として読めないもの（abc・0・符号つき・桁あふれ）は、サーバーに聞かずに「見つからない」
  if (parseRecipeId(wanted) === null) {
    phase.value = 'notfound'
    reader.loaded(false)
    return
  }
  phase.value = 'loading'
  try {
    const { data } = await cs.session.call<{ family: unknown }>('GET', `/api/recipes/${wanted}/family`)
    if (!alive || id !== loadId || wanted !== idParam.value) return // 古い返事は捨てる（移動も帯も印の移動もしない）
    if (!isFamily(data?.family)) {
      phase.value = 'error' // 2xx でも中身が読めない返事（別の JSON など）
      reader.loaded(false)
      return
    }
    family.value = data.family
    phase.value = 'ready'
    reader.loaded(true)
  } catch (e) {
    if (!alive || id !== loadId || wanted !== idParam.value) return
    phase.value = e instanceof ApiError && e.status === 404 ? 'notfound' : 'error'
    reader.loaded(false)
  }
}

// ---- 変わったものの台帳（docs/change-ledger.md の 6 節）：家族の枝・題・変更の 1 行が変わった（かもしれない）とき、静かに読み直す ----
/** 静かな読み直し 1 回。帯・「読み込んでいます」を出さない。開いた折りたたみ（expanded）はそのまま。レシピが消えていれば「見つかりませんでした」 */
async function quietReload(seq: number): Promise<'done' | 'failed'> {
  if (!alive || phase.value !== 'ready') return 'done'
  const myLoad = loadId
  const wanted = idParam.value
  try {
    const { data } = await cs.session.call<{ family: unknown }>('GET', `/api/recipes/${wanted}/family`)
    if (!alive || myLoad !== loadId || wanted !== idParam.value) return 'done'
    if (!isFamily(data?.family)) return 'failed'
    if (!reader.accept(seq)) return 'done' // あとに送った読み直しが、もう使われた
    family.value = data.family
    return 'done'
  } catch (e) {
    if (!alive || myLoad !== loadId || wanted !== idParam.value) return 'done'
    if (e instanceof ApiError && e.status === 404) {
      phase.value = 'notfound'
      return 'done'
    }
    return 'failed'
  }
}
watch(
  idParam,
  () => {
    retryToken = null // 番号が変わった：前の読み直しの札は、もう効かせない
    void load()
  },
  { immediate: true },
)

// ---- 木を組む ----
/**
 * nodes（親が先・子があと）から、表示の順（親の下に子が付く）に平らに並べる。
 * 壊れた並び（親が自分・親が nodes にない・輪）の節は、元の節の下に付けて出す（黙って消さない）。
 * 訪れた番号の集合で、どの節も 1 回だけ並べる（輪でも終わる）
 */
function buildRows(f: Family): { rows: Row[]; path: Set<number> } {
  // 同じ番号が 2 回あっても、最初の 1 つだけ使う
  const byId = new Map<number, FamNode>()
  for (const n of f.nodes) if (!byId.has(n.id)) byId.set(n.id, n)
  const nodes = Array.from(byId.values())
  // 木の上の親（自分・nodes にない番号は「親なし」）
  const parentOf = (n: FamNode) => (n.parentId !== null && n.parentId !== n.id && byId.has(n.parentId) ? n.parentId : null)
  const children = new Map<number, FamNode[]>()
  for (const n of nodes) {
    const p = parentOf(n)
    if (p !== null) children.set(p, [...(children.get(p) ?? []), n])
  }
  const visited = new Set<number>()
  const treeParent = new Map<number, number | null>() // 木に並べたときの親（道をたどるのに使う）
  const rows: Row[] = []
  // 深さ優先（親が先）。再帰を使わず、積んだ順に取り出す（深い並びでも固まらない）
  function place(start: FamNode, startDepth: number, attachedTo: number | null) {
    if (visited.has(start.id)) return
    const stack: { node: FamNode; depth: number; from: number | null }[] = [{ node: start, depth: startDepth, from: attachedTo }]
    while (stack.length > 0) {
      const { node, depth, from } = stack.pop()!
      if (visited.has(node.id)) continue
      visited.add(node.id)
      treeParent.set(node.id, from)
      rows.push({ node, depth, folded: false })
      const kids = children.get(node.id) ?? []
      // 先頭の子が先に取り出されるよう、逆順で積む
      for (let i = kids.length - 1; i >= 0; i--) if (!visited.has(kids[i].id)) stack.push({ node: kids[i], depth: depth + 1, from: node.id })
    }
  }
  const rootNode = byId.get(f.rootId) ?? null
  if (rootNode) place(rootNode, 0, null)
  const under = rootNode ? 1 : 0 // 元の節があれば、親のない節・輪の節はその下（1 つ深く）に付ける
  const attach = rootNode ? rootNode.id : null
  // 親のない節（親が nodes にない・自分が親）
  for (const n of nodes) if (parentOf(n) === null) place(n, under, attach)
  // 輪の中にいて、まだ並べていない節
  for (const n of nodes) place(n, under, attach)

  // focus から元（木の頂上）までの道：最初から開く。同じ番号を 2 度たどったら止める
  const path = new Set<number>()
  let cur: number | null | undefined = visited.has(f.focusId) ? f.focusId : null
  while (cur !== null && cur !== undefined && !path.has(cur)) {
    path.add(cur)
    cur = treeParent.get(cur)
  }
  for (const r of rows) r.folded = r.depth >= FOLD_DEPTH && !path.has(r.node.id)
  return { rows, path }
}

const built = computed(() => (family.value ? buildRows(family.value) : { rows: [] as Row[], path: new Set<number>() }))
const hiddenCount = computed(() => built.value.rows.filter((r) => r.folded).length)
const shownRows = computed(() => (expanded.value ? built.value.rows : built.value.rows.filter((r) => !r.folded)))

// 節ごとの、いま nodes にいる直接の子の数（親の番号が同じ節。折りたたまれて隠れている節も「いる」に数える）
const seenKids = computed(() => {
  const m = new Map<number, number>()
  for (const r of built.value.rows) {
    const p = r.node.parentId
    if (p !== null && p !== r.node.id) m.set(p, (m.get(p) ?? 0) + 1)
  }
  return m
})
/** 切れた枝の分：childCount から、いま nodes にいる子を引いた数（0 以下なら出さない） */
const cutKids = (n: FamNode) => Math.max(0, n.childCount - (seenKids.value.get(n.id) ?? 0))

const heading = computed(() => {
  const f = family.value
  if (!f) return ''
  const focus = f.nodes.find((n) => n.id === f.focusId && !n.deleted)
  return `「${focus?.title ?? 'このレシピ'}」の家系図（${f.total} 件）`
})

// ---- 節の中身 ----
const isRoot = (n: FamNode) => !!family.value && n.id === family.value.rootId
const isFocus = (n: FamNode) => !!family.value && n.id === family.value.focusId
/** 変更の 1 つぶんの短い言葉（名前だけ。量は出さない） */
function changeText(c: Change): string {
  const from = c.from?.name ?? ''
  const to = c.to?.name ?? ''
  if (c.kind === 'added') return `${PLUS}${to}`
  if (c.kind === 'removed') return `${MINUS}${from}`
  if (c.kind === 'replaced') return `${TILDE}置きかえ（${from} ${ARROW} ${to}）`
  return `${TILDE}${to || from}` // changed（知らない種類もここ：黙って消さない）
}
const changeClass = (c: Change) => (c.kind === 'added' ? 'fam-added' : c.kind === 'removed' ? 'fam-removed' : 'fam-changed')
const indentPx = (depth: number) => Math.min(depth, INDENT_MAX) * INDENT_PX

// ---- 入力の印（フォーカス）の行き先（focus.ts） ----
const headingEl = ref<HTMLElement | null>(null)
const stateBox = ref<HTMLElement | null>(null)
const tree = ref<HTMLElement | null>(null)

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
  focusAfter(ticket, headingEl.value ?? stateBox.value?.querySelector<HTMLElement>('button') ?? stateBox.value?.querySelector<HTMLElement>('a') ?? null)
}

/** 「さらに N 件を開く」：押したボタンは消えるので、印は開いた枝の最初のリンクへ（見つからなければ見出しへ） */
async function openMore() {
  if (expanded.value) return // 2 回押し
  const ticket = takeFocusTicket()
  // 新しく出る節のうち、文書の順で最初の「リンクのある」節（場所取りにはリンクがない）
  const firstId = built.value.rows.find((r) => r.folded && !r.node.deleted)?.node.id
  expanded.value = true
  await nextTick()
  const link = firstId === undefined ? null : tree.value?.querySelector<HTMLElement>(`a[data-node="${firstId}"]`)
  focusAfter(ticket, link ?? headingEl.value)
}

const backTo = computed(() => `/recipes/${idParam.value}`)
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

  <div v-else-if="phase === 'error'" ref="stateBox">
    <RouterLink :to="backTo">← 戻る</RouterLink>
    <p class="banner banner-error" role="alert">読み込めませんでした</p>
    <button type="button" class="btn btn-block" @click="retry">もう一度読み込む</button>
  </div>

  <article v-else-if="family" class="family-page">
    <RouterLink :to="backTo">← 戻る</RouterLink>
    <!-- tabindex="-1"：「もう一度読み込む」が消えたあと、印をここへ移せるように（Tab の順には入れない） -->
    <h1 ref="headingEl" tabindex="-1">{{ heading }}</h1>

    <ul ref="tree" class="fam-tree" role="list">
      <li v-for="r in shownRows" :key="r.node.id" class="fam-node" :class="{ 'fam-focus': isFocus(r.node), 'fam-gone': r.node.deleted }" :style="{ paddingLeft: `${indentPx(r.depth)}px` }">
        <!-- 場所取り（削除されたレシピ）：リンクなし。その下の枝は、そのまま出る -->
        <p v-if="r.node.deleted" class="fam-line">
          <span class="fam-title muted">削除されたレシピ<template v-if="isRoot(r.node)">（元のレシピ）</template></span>
          <span v-if="cutKids(r.node) >= 1" class="fam-cut muted">子 {{ cutKids(r.node) }} 件</span>
        </p>
        <template v-else>
          <p class="fam-line">
            <!-- 元以外の実在の節は「🌱 アレンジ」の文字（橙。色だけに頼らない）。元は「（元）」、場所取りには付けない。
                 リベンジ版の枝（kind がちょうど "revenge"）は、代わりに青紫の「🔁 リベンジ版」（両方は出さない。ほかの値は今までのまま。3-2） -->
            <span v-if="!isRoot(r.node) && kindOf(r.node.kind) === 'revenge'" class="fam-revenge">{{ KIND_REVENGE_MARK }}</span>
            <span v-else-if="!isRoot(r.node)" class="fam-arrange">{{ FAMILY_ARRANGE_MARK }}</span>
            <!-- 今見ているレシピは「▶」と太字（色だけにしない） -->
            <span v-if="isFocus(r.node)" class="fam-mark" aria-hidden="true">▶</span>
            <RouterLink :to="`/recipes/${r.node.id}`" class="fam-link" :data-node="r.node.id" :aria-current="isFocus(r.node) ? 'true' : undefined">{{ r.node.title ?? '（タイトルなし）' }}</RouterLink>
            <span v-if="isRoot(r.node)" class="muted">（元）</span>
            <span v-if="r.node.author" class="fam-author muted">{{ r.node.author.displayName }}</span>
            <span v-if="r.depth > INDENT_MAX" class="fam-gen muted">第 {{ r.node.generation }} 世代</span>
            <span v-if="cutKids(r.node) >= 1" class="fam-cut muted">子 {{ cutKids(r.node) }} 件</span>
          </p>
          <!-- 何を変えたかの 1 行（元のレシピには出さない）。API の changes・moreChanges・stepChanges のまま -->
          <p v-if="!isRoot(r.node)" class="fam-changes">
            <template v-if="r.node.changes.length > 0">
              <span v-for="(c, i) in r.node.changes" :key="i" class="fam-change" :class="changeClass(c)">{{ changeText(c) }}</span>
              <span v-if="r.node.moreChanges >= 1" class="fam-change muted">ほか {{ r.node.moreChanges }} 件</span>
              <span v-if="r.node.stepChanges >= 1" class="fam-change">／手順を変えた</span>
            </template>
            <template v-else>
              <span v-if="r.node.moreChanges >= 1" class="fam-change muted">ほか {{ r.node.moreChanges }} 件</span>
              <span v-if="r.node.stepChanges >= 1" class="fam-change">手順を変えた</span>
              <span v-else-if="r.node.moreChanges < 1" class="fam-change muted">材料・手順は同じ</span>
            </template>
          </p>
        </template>
      </li>
    </ul>

    <!-- 折りたたんだ枝（世代 3 以降）。押すと全部開く。押したボタンは消えるので、印は開いた枝の最初のリンクへ移す -->
    <button v-if="!expanded && hiddenCount > 0" type="button" class="btn btn-block" @click="openMore">さらに {{ hiddenCount }} 件を開く</button>

    <p v-if="family.truncated" class="banner banner-notice" role="status">ほかにもアレンジがあります（全部で {{ family.total }} 件）。表示しているのは一部です</p>
  </article>
</template>
