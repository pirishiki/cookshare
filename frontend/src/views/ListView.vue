<script setup lang="ts">
// 一覧（画面設計書 3 節・screen-design-arrange.md 9 節）：並びのチップ 3 つ・アレンジの印・「さらに読み込む」・読み進める間の帯と合図。
// 帯と合図の決まりの本体は screen-design-arrange.md 9 節の「読み進める間の帯と合図」と状態の組み合わせ表 K1〜K18（3 つの並びで同じ）。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { useCookShare } from '../context'
import { localDate } from '../format'
import { focusAfter, takeFocusTicket } from '../focus'
import { freshSignalIds } from '../listSignal'
import { REVENGE_EMOJI, REVENGE_LABEL, kindOf } from '../tipText'
import RecipePhoto from '../components/RecipePhoto.vue'
import { validPhoto } from '../photo'
import { isCount } from '../toggleCount'
import { favoriteCountCard } from '../socialText'
import { createPhotoLedger } from '../photoLedger'
import { createPhotoRetry } from '../photoRetry'
import { ApiError } from '../session'

type Sort = 'created' | 'updated' | 'arranged'
/** 一覧の 1 件。childCount・isArrangement は壊れた値も来うるので unknown で受け、印を出すときに確かめる（LS25） */
type Item = {
  id: number
  title: string
  authorDisplayName: string
  ingredientCount: number
  createdAt: string
  updatedAt: string
  childCount?: unknown
  isArrangement?: unknown
  /** 3-2：`"revenge"`・`"arrange"`・null（api-design-stage3.md の 3 節「arrange.kind（詳細）と枝の kind（家系図）」）。壊れた値も来うるので unknown */
  kind?: unknown
  /** 3-5：写真。壊れた値も来うるので unknown（表示の部品が形を確かめる） */
  photo?: unknown
  /** 3-4：お気に入りの数（そのつど数えた数）。壊れた値も来うるので unknown（favoriteMark が確かめる） */
  favorites?: unknown
}
type ListRes = { items: Item[]; nextBefore: string | null }
type HeadResult = 'ok' | 'fail' | 'stale'

const cs = useCookShare()
const route = useRoute()
const router = useRouter()

// 並びは URL の ?sort= で決める。updated・arranged 以外（空・大文字・知らない値）は新しい順として読む
const SORTS_IN_URL = ['updated', 'arranged'] as const
const sort = computed<Sort>(() => (route.query.sort === 'updated' || route.query.sort === 'arranged' ? route.query.sort : 'created'))

/** 並びごとのちがい（screen-design-arrange.md 9 節の「並びごとのちがい」）：帯の文言・赤の文言・「さらに読み込む」で先頭を取り直すか */
const BAND_TEXT: Record<Sort, string> = {
  created: '更新があります。先頭から読み直す',
  updated: '更新があります。先頭から読み直す',
  arranged: '並びが変わりました。先頭から読み直す',
}
const RED_TEXT: Record<Sort, string> = {
  created: '更新を確かめられませんでした', // 新しい順は取り直さないので出ない
  updated: '更新を確かめられませんでした',
  arranged: '並びを確かめられませんでした',
}
const recheckOnMore = (s: Sort) => s !== 'created'

const items = ref<Item[]>([])
const nextBefore = ref<string | null>(null)
const phase = ref<'loading' | 'ready' | 'error'>('loading') // 先頭の読み込みの状態（loading は出ている分が空の読み込み）
const reloading = ref(false) // 読み直し中（出ている分を残したまま、先頭から読み直している）
const moreState = ref<'idle' | 'loading' | 'error'>('idle') // 「さらに読み込む」の状態
const notice = ref(false) // 帯「更新があります…」「並びが変わりました…」
const checkFailed = ref(false) // 赤「更新を確かめられませんでした」「並びを確かめられませんでした」
const headFailed = ref(false) // 読み直し（先頭から）に失敗した。出ている一覧は残す

// ---- 返事の札 ----
// epoch：先頭から読み始めるたび（並びを変える・読み直す・送り直す）に増やす。続き・取り直しの返事は、
// 送った時点の epoch と同じときだけ使う（読み直す前に送った続きを、読み直した先頭のあとに付けない＝間のレシピが黙って飛ぶのを防ぐ）
let epoch = 0
// headId：先頭の読み込み 1 本ごとの番号。送り直したら、前の返事は捨てる
let headId = 0
let alive = true
/** 最後に先頭から読んだときの先頭 1 ページ（帯のために比べる相手。出ている一覧ではない） */
let headPage: Item[] = []
/** 続きの返事を 1 回でも一覧に使ったか（「読み進めたか」。件数では決めない＝2-7 で変えた所の 4） */
let usedMore = false
let checkSeq = 0 // 「さらに読み込む」ごとに増やす番号（古い押しの取り直しの失敗を捨てる）
let checkHeadSeq = 0 // そっと取り直し（checkHead）ごとに増やす番号（送った順）
let headArrivedSeq = 0 // 先頭だけのときに、読めて届いたそっと取り直しの、いちばん新しい番号（これより古い返事で差しかえない。K13）
/** 続きを待っている間に届いた合図の番号（K14c：その続きの返事に番号のレシピが入っていたら帯） */
let idsWhileWaiting = new Set<number>()
// 写真の台帳（photoLedger.ts。photo-design.md の 5.4）：カードに出す写真は、送った順がいちばん後の、成功した返事のもの。
// 一覧の返事も写真だけの読み直しもここを通すので、どの順番で届いても、古い写真に戻らない
const photos = createPhotoLedger()
/** 台帳が知っている、いちばん新しい写真にしたカードの並び */
const withLatestPhotos = (xs: Item[]) => xs.map((x) => ({ ...x, photo: photos.latest(x.id, x.photo ?? null) }))
/** 番号 stamp の返事で分かった写真を台帳に入れ、出ているカードに当てる（返事の中身を一覧に使わないときも呼ぶ） */
function learnPhotos(xs: readonly { id: number; photo?: unknown }[], stamp: number) {
  let changed = false
  for (const x of xs) if (photos.learn(x.id, stamp, x.photo ?? null)) changed = true
  if (changed && items.value.some((x) => (x.photo ?? null) !== photos.latest(x.id, x.photo ?? null))) items.value = withLatestPhotos(items.value)
}
/** 合図の番号を、どこまで読んだか（listSignal.ts の total）。一覧を開いたときより前の合図は見ない */
let seenVersion = cs.listVersion.total
let seenCheck = cs.listCheck.total

onBeforeUnmount(() => {
  alive = false
  epoch++
  headId++
  settleHead('stale')
})

// ---- 印の値（壊れた値は、印を出さない＝0・偽として扱う。LS25） ----
/** 件数の印に出す数。1 以上の安全な整数のときだけその数、ほかは 0（印なし） */
const countMark = (x: Item) => (typeof x.childCount === 'number' && Number.isSafeInteger(x.childCount) && x.childCount >= 1 ? x.childCount : 0)
/** 版の印。true のときだけ真（"true"・1・null・欠けは偽） */
const versionMark = (x: Item) => x.isArrangement === true
/**
 * リベンジの印（3-2。screen-design-stage3.md 2.1 節「リベンジの印」）：kind がちょうど "revenge" のときだけ真。
 * 真なら青紫の「🔁 リベンジ版」を、橙の「🌱 アレンジ版」の代わりに出す（両方は出さない）。null・ない・知らない値は今までの出し方（版の印）
 */
const revengeMark = (x: Item) => kindOf(x.kind) === 'revenge'
/** ♡ の数の印（3-4。screen-design-social.md の 1 節「一覧のカード」）：1 以上の整数のときだけその数、ほかは 0（印なし。0・形が外れた値は出さない） */
const favoriteMark = (x: Item) => (isCount(x.favorites) && x.favorites >= 1 ? x.favorites : 0)

// ---- 比べる値（screen-design-arrange.md 9 節の「比べる値」） ----
// 表示する値の全部。日時は秒までしかないので、同じ秒の中で直されても気づけるよう、表示する項目も比べる。
// 項目の境目があいまいにならないよう JSON の形にする（タイトルに : や | があっても、別の内容が同じ文字にならない）
const shownValues = (xs: Item[]) =>
  JSON.stringify(
    xs.map((x) => [x.id, x.updatedAt, x.title, x.authorDisplayName, x.ingredientCount, countMark(x), versionMark(x), revengeMark(x), validPhoto(x.photo)?.url ?? null, favoriteMark(x)]),
  )
/**
 * 帯のために比べる値。新しい順・更新順は表示する値の全部、アレンジが多い順は「id・件数の印・版の印」の並びだけ
 * （タイトルなどはアレンジが多い順の並びに関係せず、比べると「並びが変わりました」が嘘になるため）。件数（ページの長さ）のちがいも「変わった」
 */
const bandValues = (s: Sort, xs: Item[]) =>
  s === 'arranged'
    ? JSON.stringify(xs.map((x) => [x.id, countMark(x), versionMark(x)]))
    : // 写真は帯の比較に入れない（photo-design.md の 5.4 の PG6「帯は出さない」）。出ているカードの写真は refreshPhoto が直すが、
      // 比べる相手の headPage は古いままなので、入れると自分で写真を変えただけで帯が出る。
      // ♡ の数も入れない（screen-design-arrange.md の 9 節「比べる値」。ほかの人がよく押すので、読み進めるたびに帯が出すぎる。2026-11-28 ユーザー決定）
      shownValues(xs.map((x) => ({ ...x, photo: null, favorites: 0 })))

function listUrl(s: Sort, before?: string | null) {
  const p = new URLSearchParams()
  if (s !== 'created') p.set('sort', s)
  if (before) p.set('before', before)
  const q = p.toString()
  return '/api/recipes' + (q ? `?${q}` : '')
}

/**
 * 続きに同じレシピがもう一度出たら、id で 1 つにまとめる。位置は最初に出ていた場所のまま（出ている一覧が突然飛ばない）。
 * 残す値：新しい順・更新順は updatedAt が新しいほう（同じ値・読めない値のときは、あとから取ったもの）。
 * アレンジが多い順は、いつもあとから読んだ値（childCount が新しいほうが正しい。並べ直しはしない）
 */
function mergeById(s: Sort, current: Item[], incoming: Item[]): Item[] {
  const out = [...current]
  const at = new Map(out.map((x, i) => [x.id, i]))
  for (const it of incoming) {
    const i = at.get(it.id)
    if (i === undefined) {
      at.set(it.id, out.length)
      out.push(it)
    } else if (s === 'arranged' || !(Date.parse(out[i].updatedAt) > Date.parse(it.updatedAt))) {
      out[i] = it
    }
  }
  return out
}

/**
 * 一覧の取得。どの呼び出しも session.call の 30 秒の時間切れ（AbortSignal）つき。読めない形の返事は null。
 * **読めた返事の写真は、ここで必ず台帳に入れる**（呼ぶ側で返事を捨てる場合も。呼ぶ側に書くと、捨てる道で入れ忘れる）
 */
async function fetchList(s: Sort, before?: string | null): Promise<ListRes | null> {
  const stamp = photos.stamp() // 要求を送る直前の番号
  const data = readable((await cs.session.call<ListRes>('GET', listUrl(s, before))).data)
  if (data && alive) learnPhotos(data.items, stamp)
  return data
}
/** 1 件が、一覧に出せる形か（入れ物で、id が 1 以上の安全な整数・title が文字列）。childCount・isArrangement は見ない（壊れていても印を出さないだけ。LS25） */
const usableItem = (x: unknown): x is Item =>
  !!x && typeof x === 'object' && Number.isSafeInteger((x as Item).id) && (x as Item).id >= 1 && typeof (x as Item).title === 'string'
/**
 * 返事の形を確かめる。2xx でも、items が配列でない、または 1 件でも出せない形なら、返事全体を読めない返事＝失敗として扱う
 * （screen-design-arrange.md 9 節の「失敗」の題の「読めない返事」。1 件だけ黙って捨てると、出ていたレシピが理由なく消え、目印ともずれる。
 * そのまま使うと、mergeById・shownValues・カードの描画の r.id で TypeError になり画面が壊れる。LS54）
 */
function readable(d: unknown): ListRes | null {
  if (!d || typeof d !== 'object') return null
  const items = (d as ListRes).items
  if (!Array.isArray(items) || !items.every(usableItem)) return null
  const nb = (d as ListRes).nextBefore
  return { items, nextBefore: typeof nb === 'string' && nb !== '' ? nb : null }
}

// ---- 先頭の読み込みの終わりを待つ人（押したボタンの印の行き先を、送り直しのあとの結果で決めるため） ----
let headWaiters: ((r: HeadResult) => void)[] = []
function settleHead(r: HeadResult) {
  const ws = headWaiters
  headWaiters = []
  for (const w of ws) w(r)
}
const whenHeadSettled = () => new Promise<HeadResult>((res) => headWaiters.push(res))

/**
 * 先頭から読む。
 * - reset（開いたとき・並びを変えたとき・失敗の画面の「もう一度読み込む」）：出ている分を空にして「読み込んでいます…」
 * - keep（帯・上の「もう一度読み込む」・先頭だけのときの listVersion）：出ている分を残したまま読み直す（読み直し中）。成功するまで消さない
 * どちらも、待っている続き・取り直しの返事は捨てる（epoch を進める）。
 */
async function loadHead(mode: 'reset' | 'keep') {
  const id = ++headId
  epoch++
  const s = sort.value
  if (mode === 'reset' || items.value.length === 0) {
    phase.value = 'loading'
    reloading.value = false
    items.value = []
    nextBefore.value = null
    headFailed.value = false
  } else {
    reloading.value = true // 上の赤（読み直しの失敗）は、読めるまで残す（K16）
  }
  // 待っていた続きは捨てたので、「さらに読み込む」を押せる形の元に戻す（読み直し中は押せない形で出す。K4）
  moreState.value = 'idle'
  idsWhileWaiting = new Set()
  notice.value = false
  checkFailed.value = false
  checkSeq++
  let data: ListRes | null = null
  try {
    data = await fetchList(s)
  } catch {
    data = null
  }
  if (!alive || id !== headId) return // 古い返事（送り直した・並びを変えた・一覧を離れた）は捨てる
  if (data) {
    items.value = withLatestPhotos(data.items)
    nextBefore.value = data.nextBefore
    headPage = data.items
    usedMore = false
    phase.value = 'ready'
    reloading.value = false
    headFailed.value = false
    settleHead('ok')
  } else {
    // 出ている分があれば残して、一覧の上に赤の帯を出す。なければ、画面いっぱいの「読み込めませんでした」
    if (mode === 'keep' && items.value.length > 0) headFailed.value = true
    else phase.value = 'error'
    reloading.value = false
    settleHead('fail')
  }
}

// ---- 入力の印（フォーカス）の行き先（focus.ts・screen-design-arrange.md 9 節の「印の行き先」） ----
const cardList = ref<HTMLElement | null>(null)
const moreError = ref<HTMLElement | null>(null)
const topRetry = ref<HTMLElement | null>(null)
const errorRetry = ref<HTMLElement | null>(null)
/**
 * 帯・上の「もう一度読み込む」（keep）・失敗の画面の「もう一度読み込む」（reset）。
 * 押したボタンは読み込むと消えるので、読めたら選んでいる並びのチップ、また失敗なら出し直した「もう一度読み込む」へ印を移す。
 * 読み込み中・読み直し中は何もしない（そのときはボタンが出ていないか、上の赤のボタンだけ＝同じ読み直しの続き）
 */
async function reloadFromButton(mode: 'reset' | 'keep') {
  if (phase.value === 'loading' || reloading.value) return
  const ticket = takeFocusTicket() // 待っている間に別の場所をクリックしていたら、終わっても印を奪わない
  const waiting = whenHeadSettled()
  void loadHead(mode)
  // 合図で送り直した（K3）ときは、送り直した読み込みの結果で決める
  const r = await waiting
  if (r === 'stale') return // 並びを変えた・一覧を離れた
  await nextTick()
  const target = r === 'ok' ? chips[sort.value].value : mode === 'reset' ? errorRetry.value : topRetry.value
  focusAfter(ticket, target)
}

// ---- 「さらに読み込む」 ----
async function loadMore() {
  // 2 回押し・読み直し中（K4・K10）・続きがないときは送らない（ボタンは押せない形）
  if (moreState.value === 'loading' || reloading.value || phase.value !== 'ready' || !nextBefore.value) return
  const ticket = takeFocusTicket()
  const r = await loadMoreInner()
  if (r.result === 'stale') return
  // 続きがなくなって「さらに読み込む」が消えたら、新しく出た最初のカードへ印を移す（なければチップへ）。失敗したら、出てきた「もう一度読み込む」へ。
  // 「新しく出た最初」は、続きを付ける直前の件数で数える（押した時点で数えると、待つ間に削除の合図で 1 件外れたとき、2 枚目へ飛ぶ。LS55）
  await nextTick()
  const first = cardList.value?.querySelectorAll('li')[r.shownBefore]?.querySelector('a') as HTMLElement | undefined
  focusAfter(ticket, moreError.value?.querySelector('button') ?? first ?? chips[sort.value].value)
}

/**
 * 続きを読む。終わるのは続きの返事が届いたとき（先頭の取り直しは待たない＝2-7 で変えた所の 1）。
 * shownBefore は、続きを付ける直前に出ていた件数（印の行き先に使う）
 */
async function loadMoreInner(): Promise<{ result: 'ok' | 'fail' | 'stale'; shownBefore: number }> {
  const ep = epoch
  const s = sort.value
  const before = nextBefore.value
  moreState.value = 'loading'
  checkFailed.value = false // 赤は押した時点で消し、この押しの取り直しが失敗したら出し直す
  idsWhileWaiting = new Set()
  const mySeq = ++checkSeq
  // 更新順・アレンジが多い順は、続きと同時に先頭を取り直す（どちらの返事も待たずに 2 本。定期的には見に行かない）
  const recheck = recheckOnMore(s) ? fetchList(s).catch(() => null) : null
  let data: ListRes | null = null
  try {
    data = await fetchList(s, before)
  } catch {
    data = null
  }
  if (!alive || ep !== epoch) return { result: 'stale', shownBefore: 0 } // 並びを変えた・読み直したあとに届いた返事。別の並び・古い先頭の目印は使わない
  const shownBefore = items.value.length // 付ける直前に数え直す（待つ間に dropGone で減っていることがある）
  if (!data) {
    moreState.value = 'error' // 出ている分は消さない。この回の取り直しの結果は使わない（帯も赤も出さない）
    return { result: 'fail', shownBefore }
  }
  items.value = withLatestPhotos(mergeById(s, items.value, data.items))
  nextBefore.value = data.nextBefore
  usedMore = true
  moreState.value = 'idle'
  // K14c：待っている間に番号つきの合図が来ていて、この返事にそのレシピが入っていたら帯（合図の前に読まれた古い数かもしれない）
  if (idsWhileWaiting.size > 0 && data.items.some((x) => idsWhileWaiting.has(x.id))) notice.value = true
  idsWhileWaiting = new Set()
  if (recheck) {
    // 取り直しの結果は、あとから届いた時点で帯に使う（続きの返事を待たせない）
    void recheck.then((r) => {
      if (!alive || ep !== epoch) return
      // 「変わっていた」は古い押しの取り直しでも事実なので使う。失敗は、新しい押しが始まっていたら古い失敗として捨てる
      if (r) {
        if (bandValues(s, r.items) !== bandValues(s, headPage)) notice.value = true
      } else if (mySeq === checkSeq) {
        checkFailed.value = true // 続きの読み込みは止めない
      }
    })
  }
  return { result: 'ok', shownBefore }
}

function choose(s: Sort) {
  void router.push({ path: '/', query: s === 'created' ? {} : { sort: s } })
}

// ?sort= が updated・arranged 以外（空・大文字など手で打たれたもの）なら、URL から外す（API の 400 を画面に出さない）
watch(
  () => route.query.sort,
  (q) => {
    if (q !== undefined && !(SORTS_IN_URL as readonly unknown[]).includes(q)) {
      const rest = { ...route.query }
      delete rest.sort
      void router.replace({ path: route.path, query: rest })
    }
  },
  { immediate: true },
)
// 並びが変わった（チップ・戻る進む。K1）：出ている分・目印・帯を全部消し、新しい並びの先頭を読む。待っている返事は全部捨てる
watch(
  sort,
  () => {
    settleHead('stale')
    void loadHead('reset')
  },
  { immediate: true },
)

// ---- 別の画面からの「一覧が古くなった」の合図（listVersion・listCheck。K3〜K14c） ----
/** 読み進めたか：続きの返事を 1 回でも使った、または続きの返事を待っている */
const readDeep = () => usedMore || moreState.value === 'loading'
/** 削除されたと分かっているレシピを、出ている分から外す（読み進めた分と位置はそのまま） */
function dropGone() {
  const gone = new Set(cs.gone.ids)
  if (items.value.some((x) => gone.has(x.id))) items.value = items.value.filter((x) => !gone.has(x.id))
}
/**
 * 先頭 1 ページをそっと取り直す（K13・K14）。失敗しても何も出さない（頼まれていない読み込みで赤を出さない・消さない）。
 * - 先頭だけ出している：表示する値が変わっていれば先頭 1 ページを差しかえる（帯は出さない）
 * - 読み進めている：比べる値が変わっていれば帯（もう出ていればそのまま）
 */
async function checkHead() {
  const ep = epoch
  const mine = ++checkHeadSeq
  const s = sort.value
  let data: ListRes | null = null
  try {
    data = await fetchList(s) // 写真は、下で返事を帯の比較にしか使わない・捨てる場合も、カードに当たる
  } catch {
    return
  }
  // 並びを変えた・読み直した・一覧を離れた：古い返事は捨てる
  if (!data || !alive || ep !== epoch || phase.value !== 'ready' || reloading.value) return
  if (!readDeep()) {
    // K13：読めて届いた返事のうち、いちばん新しい番号より古い番号の返事だけを捨てる。5 秒・15 秒の listCheck などで 2 本重なり、
    // 1 本目が 2 本目より後に届くと、古い中身で items・headPage・nextBefore を戻してしまう（新しいレシピが消える・子の数が戻る。LS51）。
    // 失敗した返事は「届いた」に数えない（上の catch・!data で、headArrivedSeq を進めずに戻る）：あとから送ったほうが失敗しても、
    // 先に送ったほうが読めれば使う（「いちばん新しく送ったものだけ」にすると、それが失敗したとき、済んだ投稿が黙って出ないまま。LS56）
    if (mine < headArrivedSeq) return
    headArrivedSeq = mine
    if (shownValues(data.items) === shownValues(headPage)) return
    items.value = withLatestPhotos(data.items)
    nextBefore.value = data.nextBefore
    headPage = data.items
    return
  }
  if (bandValues(s, data.items) !== bandValues(s, headPage)) notice.value = true
}

/** 合図を受けたとき（状態の組み合わせ表の K3〜K14c。上の行が先に当たる） */
function onSignal(kind: 'version' | 'check', ids: number[], lost: boolean) {
  // K3：読み込み中・読み直し中は、送り直す（前の返事は捨てる。読み直す前の古い写しと比べた帯を残さない）。
  // 先に消えたレシピを外す（送り直した読み直しが失敗すると出ている分が残るので、外さないと、消えたレシピを押して「見つかりませんでした」になる。LS52）
  if (phase.value === 'loading') {
    dropGone()
    void loadHead('reset')
    return
  }
  if (reloading.value) {
    dropGone()
    void loadHead('keep')
    return
  }
  if (phase.value === 'error') {
    // K5：listVersion は先頭から読む。K6：listCheck は失敗の画面を変えない（押せる「もう一度読み込む」が出たまま）
    if (kind === 'version') void loadHead('reset')
    return
  }
  dropGone()
  if (!readDeep()) {
    // 先頭だけ：listVersion は出ている分を残したまま読み直す（K12。番号は見ない＝全部新しくなる）。listCheck はそっと取り直す（K13）
    if (kind === 'version') void loadHead('keep')
    else void checkHead()
    return
  }
  // 読み進めている（K14）：先頭をそっと取り直し、比べる値が変われば帯
  void checkHead()
  if (ids.length === 0 && !lost) return
  // 番号つき：取り直しの結果を待たずに帯を出す（取り直しが失敗しても出す。赤は出さない。「番号で出す帯と、取り直しの失敗の関係」）
  if (sort.value === 'arranged' || lost) {
    // K14a：アレンジが多い順は、番号のレシピが出ていなくても帯（子の数が変わると位置が動き、続きから黙って飛ばされるため）。
    // 番号が押し出されて分からない（lost）ときは、どの並びでも安全側で帯（「合図の番号」の題の「番号が押し出されたとき」・決めたこと 15）
    notice.value = true
  } else if (items.value.some((x) => ids.includes(x.id))) {
    notice.value = true // K14b：新しい順・更新順は、番号のレシピが出ているときだけ（並びは子の数で動かない）
  }
  // K14c：続きを待っているなら、その返事に番号のレシピが入っていれば帯（loadMoreInner で見る）
  if (moreState.value === 'loading') for (const id of ids) idsWhileWaiting.add(id)
}

// 合図の番号は、前に読んだところから増えた分だけを取り出す（2 回続けて来て、watch が 1 回にまとめて呼ばれても取りこぼさない）
watch(
  () => cs.listVersion.n,
  () => {
    const { ids, lost } = freshSignalIds(cs.listVersion, seenVersion)
    seenVersion = cs.listVersion.total
    onSignal('version', ids, lost)
  },
)
// 時間切れのあとの遅れた確かめ（5 秒・15 秒）：もとの合図と同じ番号が付いて来る
watch(
  () => cs.listCheck.n,
  () => {
    const { ids, lost } = freshSignalIds(cs.listCheck, seenCheck)
    seenCheck = cs.listCheck.total
    onSignal('check', ids, lost)
  },
)

// ---- 写真が変わった合図（photo-design.md の 5.4 の PG6） ----
// 合図が来たら、一覧の状態（読み込み中・先頭だけ・読み進めた・続きを待っている）を見ないで、いつもそのレシピの写真を読み直す。
// 返事は台帳に入れ、カードが出ていれば当てる。まだ出ていなくても覚えておき、あとから届く古い一覧の返事に負けない（帯は出さない・並びは変えない）。
// 場面ごとに条件を分けていたときは、分け目のすき間で古い写真が残った（2026-11-26 のレビューで 2 回）
let seenPhoto = cs.photoSignal.total
async function refreshPhoto(id: number): Promise<'done' | 'failed'> {
  const stamp = photos.stamp()
  try {
    const { data } = await cs.session.call<{ recipe?: { id?: number; photo?: unknown } }>('GET', `/api/recipes/${id}`)
    if (!alive) return 'done'
    if (data?.recipe?.id !== id) return 'failed'
    learnPhotos([{ id, photo: data.recipe.photo }], stamp)
    return 'done'
  } catch (e) {
    // 読めなければ今の表示のまま（頼まれていない読み込みで、帯は出さない）。削除されていた（404）ものは、やり直さない
    return e instanceof ApiError && e.status === 404 ? 'done' : 'failed'
  }
}
const photoRetry = createPhotoRetry(refreshPhoto)
onBeforeUnmount(() => photoRetry.dispose())
watch(
  () => cs.photoSignal.n,
  () => {
    const { ids } = freshSignalIds(cs.photoSignal, seenPhoto)
    seenPhoto = cs.photoSignal.total
    for (const id of ids) photoRetry.start(id)
  },
)

// 選んでいるチップは、スマホ幅でも画面の中に動かす（横スクロールの行の外に隠れないように）
const chips: Record<Sort, Ref<HTMLElement | null>> = {
  created: ref<HTMLElement | null>(null),
  updated: ref<HTMLElement | null>(null),
  arranged: ref<HTMLElement | null>(null),
}
const CHIP_LABEL: [Sort, string][] = [
  ['created', '新しい順'],
  ['updated', '更新順'],
  ['arranged', 'アレンジが多い順'],
]
async function revealChip() {
  await nextTick()
  chips[sort.value].value?.scrollIntoView({ inline: 'center', block: 'nearest' })
}
onMounted(revealChip)
watch(sort, revealChip)

// 日付の見出し：更新順のときだけ「更新」、新しい順・アレンジが多い順は「投稿」（作成日）
const dateLabel = (r: Item) => (sort.value === 'updated' ? `更新 ${localDate(r.updatedAt)}` : `投稿 ${localDate(r.createdAt)}`)
/** 「さらに読み込む」を押せない形にするとき（続きを待っている・読み直し中） */
const moreBusy = computed(() => moreState.value === 'loading' || reloading.value)
</script>

<template>
  <!-- 帯：3 つの並びで同じ部品。帯全体が 1 つのボタンで、外側を role="status" の入れ物で包む（ボタンに role を付けると押せるものと読み上げられないため） -->
  <div role="status">
    <button v-if="notice" type="button" class="banner banner-notice banner-button" @click="reloadFromButton('keep')">{{ BAND_TEXT[sort] }}</button>
  </div>
  <p v-if="checkFailed" class="banner banner-error" role="alert">{{ RED_TEXT[sort] }}</p>
  <div v-if="headFailed">
    <p class="banner banner-error" role="alert">読み込めませんでした</p>
    <!-- 上の赤は読めるまで残す（K16）。読み直している間は、押しても何もしないことが分かるよう押せない形にする -->
    <button ref="topRetry" type="button" class="btn btn-block" :aria-disabled="reloading ? 'true' : undefined" @click="reloadFromButton('keep')">
      {{ reloading ? '読み込んでいます…' : 'もう一度読み込む' }}
    </button>
  </div>

  <div class="chips" role="group" aria-label="並び">
    <button
      v-for="[s, label] in CHIP_LABEL"
      :key="s"
      :ref="(el) => (chips[s].value = el as HTMLElement)"
      type="button"
      class="chip"
      :aria-pressed="sort === s"
      @click="choose(s)"
    >
      {{ label }}
    </button>
  </div>

  <p v-if="phase === 'loading'" class="muted">読み込んでいます…</p>

  <div v-else-if="phase === 'error'">
    <p class="banner banner-error" role="alert">読み込めませんでした</p>
    <button ref="errorRetry" type="button" class="btn btn-block" @click="reloadFromButton('reset')">もう一度読み込む</button>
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
          <RecipePhoto :photo="r.photo" :title="r.title" card />
          <!-- アレンジの印（版が左・件数が右）。絵文字は読み上げから外し、文字で伝える（色と絵文字だけに頼らない） -->
          <!-- リベンジ版は、版の印を青紫の「🔁 リベンジ版」にする（橙の「アレンジ版」と両方は出さない。文字の印で、色だけに頼らない） -->
          <span v-if="revengeMark(r) || versionMark(r) || countMark(r) > 0" class="card-marks">
            <span v-if="revengeMark(r)" class="card-mark card-mark-revenge"><span aria-hidden="true">{{ REVENGE_EMOJI }}</span> {{ REVENGE_LABEL }}</span>
            <span v-else-if="versionMark(r)" class="card-mark"><span aria-hidden="true">🌱</span> アレンジ版</span>
            <span v-if="countMark(r) > 0" class="card-mark"><span aria-hidden="true">🌱</span> アレンジ {{ countMark(r) }} 件</span>
          </span>
          <span class="card-meta">{{ r.authorDisplayName }}／材料 {{ r.ingredientCount }} 点／{{ dateLabel(r) }}</span>
          <!-- ♡ の数（見せるだけ。押す場所は詳細だけ＝S1。0・形が外れた値は出さない） -->
          <span v-if="favoriteMark(r) > 0" class="card-favorites">{{ favoriteCountCard(favoriteMark(r)) }}</span>
        </RouterLink>
      </li>
    </ul>
    <div v-if="moreState === 'error'" ref="moreError">
      <p class="banner banner-error" role="alert">読み込めませんでした</p>
      <button type="button" class="btn btn-block" @click="loadMore">もう一度読み込む</button>
    </div>
    <!-- 読み込んでいる間・読み直し中は disabled にせず aria-disabled（disabled にすると印がページの先頭へ飛ぶ）。2 回押しは loadMore() で止める -->
    <button v-else-if="nextBefore" type="button" class="btn btn-block" :aria-disabled="moreBusy ? 'true' : undefined" @click="loadMore">
      {{ moreBusy ? '読み込んでいます…' : 'さらに読み込む' }}
    </button>
  </template>
</template>
