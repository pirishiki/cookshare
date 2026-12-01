<script setup lang="ts">
// 詳細（画面設計書 4 節）：材料・手順の表示、本人だけの「編集する」「削除する」、削除の確認の枠
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { focusAfter, focusQuietly, takeFocusTicket } from '../focus'
import type { FocusTicket } from '../focus'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { useCookShare } from '../context'
import { ApiError, RefreshUnavailableError, SessionExpiredError } from '../session'
import { inLogoutWindow } from '../tipsLoadGuard'
import { localDate } from '../format'
import { parseRecipeId } from '../recipeId'
import { isUncertain } from '../saveError'
import CookSection from '../components/CookSection.vue'
import TipsSection from '../components/TipsSection.vue'
import CommentsSection from '../components/CommentsSection.vue'
import ReceivedSection from '../components/ReceivedSection.vue'
import UserText from '../components/UserText.vue'
import MineToggle from '../components/MineToggle.vue'
import RecipePhoto from '../components/RecipePhoto.vue'
import PhotoSection from '../components/PhotoSection.vue'
import { validPhoto, type Photo } from '../photo'
import { createPhotoLedger } from '../photoLedger'
import { createPhotoRetry } from '../photoRetry'
import { freshSignalIds } from '../listSignal'
import { createMineToggle, refreshable, toggleStamp, type MineToggle as MineToggleState } from '../mineToggle'
import { emitChange, outcomeOf, useChangeReread, write } from '../changeLedger'
import { famFromDetail, roadKeys, screenKeys, type Fam } from '../changeKeys'
import { KIND_REVENGE_MARK, kindOf } from '../tipText'
import { COOK_REASONS } from '../cookStore'
import { DETAIL_MINE_UNSURE, REASON_NAMES, lastLine } from '../cookText'

type Recipe = {
  id: number
  title: string
  description: string
  ingredients: { name: string; amount: string }[]
  steps: string[]
  cookingMinutes: number | null
  servings: number | null
  author: { id: number; username: string; displayName: string }
  createdAt: string
  updatedAt: string
  version: number
  /** 写真（3-5）。壊れた値も来うるので unknown（表示の部品が形を確かめる） */
  photo?: unknown
  /** アレンジの情報（api-design-arrange.md 4 節）。第 1 段階までの形の返事には無い */
  arrange?: Arrange
}
type Arrange = {
  parentRecipeId: number | null
  parentDeleted: boolean
  parentTitle: string | null
  childCount: number
  familySize: number | null
  familyAuthorCount: number | null
  /** 3-2：`"arrange"`・`"revenge"`・null（api-design-stage3.md の 3 節）。壊れた値も来うるので unknown（validArrange では見ない） */
  kind?: unknown
  /** 家族の元のレシピの番号（api-design-arrange.md 4 節。元自身は自分の番号）。台帳の鍵にだけ使う。壊れた値も来うるので unknown */
  rootRecipeId?: unknown
}
/** 詳細の GET の返事（読み込みと静かな読み直しで同じ） */
type DetailReply = {
  recipe: Recipe
  cookers?: unknown
  failReasons?: unknown
  myLast?: unknown
  myWant?: unknown
  myStaple?: unknown
  // 3-4：お気に入りの数（ログインなしでも）と、ログイン中だけの favoritedByMe（形は読んで確かめる。api-design-stage3.md の 6 節）
  favorites?: unknown
  favoritedByMe?: unknown
}

/** 削除の結果が分からない失敗の帯（画面設計書 4 節の表・2.2 節） */
const DELETE_UNSURE = '通信が途中で切れました。削除できたか分かりません。もう一度「削除する」を押してください'

const cs = useCookShare()
const route = useRoute()
const router = useRouter()

const idParam = computed(() => String(route.params.id ?? ''))
const phase = ref<'loading' | 'ready' | 'notfound' | 'error'>('loading')
const recipe = ref<Recipe | null>(null)
const confirming = ref(false) // 削除の確認の枠を出しているか
const deleting = ref(false) // 削除を送っている間（2 回押しを防ぐ）
/** 削除の確認の枠を開いたときに読み直した、アレンジの件数（null＝まだ・読み直せなかった。そのときは読み込んだときの数のまま） */
const freshChildCount = ref<number | null>(null)
/** 枠を開いた時点の件数（ボタンの上に件数の行を出すかどうかを、開いたとき 1 回だけ決める） */
const openedChildCount = ref(0)
/** 読み直しで最後に分かった件数（null＝まだ分かっていない）。枠を閉じてまた開くとき、「開いた時点の数」はこれを使う（詳細を最初に読んだ古い値にしない） */
const knownChildCount = ref<number | null>(null)
/** 件数の行をボタンの上に出す枠か（開いた時点で 1 以上だった。一度出したら、同じ画面の間は出し続ける＝行は増減しない） */
const topRowKept = ref(false)
const banner = ref('')
/**
 * 作ってみた（3-1）の、詳細の返事の最上段の欄（api-design-stage3.md の 3 節「詳細の返事の形」）。
 * viewerId：札を付けて読んだ人（ログインなしなら null）。いまの人とちがえば、その人向けの欄（前回の一言・メモ・失敗の理由のまとめ）を出さない
 */
const cookExtras = ref<{ cookers: number | null; failReasons: unknown; myLast: unknown; myStaple: unknown; viewerId: number | null; loadedAt: number }>({
  cookers: null,
  failReasons: undefined,
  myLast: undefined,
  myStaple: undefined,
  viewerId: null,
  loadedAt: 0, // 読む前は 0（読めたら GET を送る直前の番号に置きかわる。CookSection は読めたあとにだけ出る）
})
/**
 * 「📌 作りたい」の状態と動き（3-3 の ②-1。src/mineToggle.ts）。レシピを読むたびに作り直す（読み直しで、前の押した状態を引き継がない）。
 * 別のレシピへ移る・画面を離れるときは dispose する（送っている間に離れたあとの返事は、移った先に一言だけ出す）。
 * 「⭐ 定番にする」は成功の画面の中なので、CookSection が自分で持つ
 */
const wantToggle = shallowRef<MineToggleState | null>(null)
/** 「♡ お気に入り」と数（3-4。docs/screen-design-social.md の 1 節）。作りたいと同じく、レシピを読むたびに作り直し、離れるときに dispose する */
const favoriteToggle = shallowRef<MineToggleState | null>(null)
function dropWantToggle() {
  wantToggle.value?.dispose()
  wantToggle.value = null
  favoriteToggle.value?.dispose()
  favoriteToggle.value = null
}

// 返事が来たとき「いま開いているレシピの番号と同じか」を確かめるための番号。
// 番号を変えて続けて開いたとき、前のレシピの内容を別のレシピの画面に入れない
let loadId = 0
let alive = true
// 詳細の読み込み中に「写真が変わった」の合図が来た：読めたあとに、もう一度写真を確かめる（返事が合図の前の中身かもしれない）。
// watch(immediate) の読み込みより前に置く
let photoPending = false
// 写真の台帳（photoLedger.ts。photo-design.md の 5.4）：出す写真は、送った順がいちばん後の、成功した返事のもの
const photos = createPhotoLedger()
// 読み直しごとの札（押すたびに作る。2 回押しを弾く）。別のレシピへ移ったとき（番号が変わったとき）は null に戻す
// （古い読み直しが残っていても、戻った先の「もう一度読み込む」を弾かないため）。watch(immediate) が先に動くので、ここに置く
let retryToken: object | null = null
// 確認の枠を閉じる操作をした時点の控え（「やめる」・Esc のとき、または「削除する」を押したとき＝403 で閉じる場合）。
// 閉じたとき、この控えで「印が枠の中にあり、そのあと別の場所を押していない」ときだけ、元の「削除する」へ戻す（focus.ts）。
// 開いたときにすぐ読み込み（load）が動くので、load より前に置く
let closeTicket: FocusTicket | null = null
// 変わったものの台帳の読み手（docs/change-ledger.md の 5.2 節）。鍵は読めた中身から決める（親・元は読むまで分からない）。
// 読み込み（load）が始めと終わりを知らせるので、watch(immediate) の読み込みより前に置く
const reader = useChangeReread({
  cs,
  keys: () => (recipe.value ? screenKeys({ screen: 'detail', recipe: famOf(recipe.value) }) : []),
  reread: quietReload,
})
onBeforeUnmount(() => {
  alive = false
  loadId++
  dropWantToggle()
})

async function load() {
  const id = ++loadId
  const wanted = idParam.value
  recipe.value = null
  dropWantToggle()
  freshChildCount.value = null
  knownChildCount.value = null
  topRowKept.value = false
  closeTicket = null // 開き直しで枠が閉じるときは、印を動かさない
  confirming.value = false
  deleting.value = false
  banner.value = ''
  photoPending = false // このあと出す GET は合図より新しい
  reader.started() // 台帳の合図も同じ（ためた鍵を捨てる・前の静かな読み直しは使わない）
  // 番号として読めないもの（abc・0・符号つき・桁あふれ）は、サーバーに聞かずに「見つからない」（編集の画面と同じ判定）
  if (parseRecipeId(wanted) === null) {
    phase.value = 'notfound'
    reader.loaded(false)
    return
  }
  phase.value = 'loading'
  try {
    // ログインの取り直し（開き直したあと）を待ってから、札を付けて読む（作者の failReasons・本人の myLast を受け取るため。
    // 札がなければ Authorization は付かない＝今までどおり。札が切れていれば 401 → session が取り直して 1 回やり直す）
    await cs.session.whenReady()
    if (!alive || id !== loadId || wanted !== idParam.value) return
    const viewerId = cs.session.state.user?.id ?? null
    const seq0 = cs.session.state.logoutSeq // 読み始めた時点の明示のログアウトの通し番号（ログアウトを押したあとの札切れに「ログインしてください」を出さない）
    let res: { data: DetailReply }
    let readAs = viewerId
    const photoStamp = photos.stamp()
    // 付け外しの最初の状態のための番号（GET を送る直前。このあとに終わった付け外しの結果は、この GET の中身より正しい。mineToggle.ts の judgeToggleStart）
    // 札なしで読み直す 2 本目の GET（下）でも、この番号のまま使う：2 本目は 1 本目よりあとに送るので、この番号で比べると「自分の操作の結果を使う」側に
    // 寄るだけで、その結果は操作の直後のサーバーの中身と同じ（2026-11-28、再レビュー 1 回目の F10：取り直しの 1 行は、確かめられる形でなかったので外した）
    const loadedAt = toggleStamp(cs)
    try {
      res = await cs.session.call<DetailReply>('GET', `/api/recipes/${wanted}`, { auth: true })
    } catch (e) {
      // 取り直しもだめだった（別のタブでログアウトした、など。session はログアウトの状態になっている）、
      // または取り直しが通信切れ・500 で確かめられなかった（レビュー指摘 10。前は札なしで開けていた詳細が、開けなくならないように）：
      // 詳細はログインなしでも読めるので、札なしで読み直す。サーバーが断った返事（404 など）は、そのまま扱う
      // 詳細の GET そのものの通信切れは、今までどおり「読み込めませんでした」（取り直しの失敗だけを見分ける）
      if (!(e instanceof SessionExpiredError) && !(e instanceof RefreshUnavailableError)) throw e
      readAs = null
      res = await cs.session.call<DetailReply>('GET', `/api/recipes/${wanted}`)
      if (alive && id === loadId && wanted === idParam.value) {
        // 自分向けの欄が出ない理由を黙らない：札が切れた＝ログインし直し、確かめられなかった＝通信を確かめて開き直す
        if (e instanceof SessionExpiredError) {
          if (viewerId !== null && cs.session.state.user === null && !inLogoutWindow(seq0, cs.session.state)) cs.flash.show('もう一度ログインしてください', 'notice')
        } else cs.flash.show(DETAIL_MINE_UNSURE, 'notice')
      }
    }
    const { data } = res
    // 読めた返事の写真は、このあと返事を捨てる場合も、まず台帳に入れる（photo-design.md の 5.4）
    if (data?.recipe) photos.learn(data.recipe.id, photoStamp, data.recipe.photo ?? null)
    if (!alive || id !== loadId || wanted !== idParam.value) return // 古い返事は捨てる
    // 読んでいる間に人が変わった（ログアウト・別の人のログイン）：前の人向けの欄は使わない
    if ((cs.session.state.user?.id ?? null) !== readAs) readAs = null
    applyDetail(data, readAs, loadedAt, false)
    phase.value = 'ready'
    reader.loaded(true)
    if (photoPending) {
      photoPending = false
      photoRetry.start(data.recipe.id)
    }
  } catch (e) {
    if (!alive || id !== loadId || wanted !== idParam.value) return
    phase.value = e instanceof ApiError && e.status === 404 ? 'notfound' : 'error'
    reader.loaded(false)
  }
}

/**
 * 読めた詳細の返事を画面に入れる（読み込みと静かな読み直しで同じ）。readAs＝その人向けの欄を使う人（使わないなら null）。
 * quiet（静かな読み直し）のときは、作りたい・♡ の部品を、送っていない・一言を出していないときだけ作り直す
 * （送っている最中・帯を出している部品は、そのまま残す。docs/change-ledger.md の 6 節）
 */
function applyDetail(data: DetailReply, readAs: number | null, loadedAt: number, quiet: boolean) {
  const c = data.cookers
  cookExtras.value = {
    // 形が外れた値（整数でない・負）は「なし」として扱い、画面を壊さない（arrange の validArrange と同じ考え方）
    cookers: typeof c === 'number' && Number.isInteger(c) && c >= 0 ? c : null,
    failReasons: readAs !== null ? data.failReasons : undefined,
    myLast: readAs !== null ? data.myLast : undefined,
    myStaple: readAs !== null ? data.myStaple : undefined,
    viewerId: readAs,
    loadedAt,
  }
  // 最初の状態は、詳細の myWant がちょうど true のときだけ「押している」（false・null・文字・数・配列・キーなしは「押していない」）。
  // 詳細を読んだ人がいまもログインしている人のときだけ使う（readAs が null なら使わない）
  if (!quiet || (wantToggle.value && refreshable(wantToggle.value))) {
    wantToggle.value?.dispose()
    wantToggle.value = createMineToggle({
      cs,
      recipeId: data.recipe.id,
      title: data.recipe.title,
      kind: 'want',
      viewerId: readAs,
      loadedOn: readAs !== null && data.myWant === true,
      loadedAt,
      readerToken: reader.token,
    })
  }
  // ♡：最初の状態は favoritedByMe がちょうど true のときだけ。数は favorites（形が外れた値は出さない。204 のあとに読み直す）
  if (!quiet || (favoriteToggle.value && refreshable(favoriteToggle.value))) {
    favoriteToggle.value?.dispose()
    favoriteToggle.value = createMineToggle({
      cs,
      recipeId: data.recipe.id,
      title: data.recipe.title,
      kind: 'favorite',
      viewerId: readAs,
      loadedOn: readAs !== null && data.favoritedByMe === true,
      loadedAt,
      count: { initial: data.favorites },
      readerToken: reader.token,
    })
  }
  recipe.value = { ...data.recipe, photo: photos.latest(data.recipe.id, data.recipe.photo ?? null) as Recipe['photo'] }
  // 静かな読み直しで子の数が分かった：削除の確認の枠が閉じていれば、次に開いたときの「開いた時点の数」にする（開いている枠の数は、
  // 枠を開いたときの読み直しのまま＝件数の行を増減させない。2026-11-30、再レビュー 1 回目の S3）
  if (quiet && !confirming.value) {
    const n = validArrange(data.recipe.arrange)?.childCount
    if (typeof n === 'number') knownChildCount.value = n
  }
}

// ---- 変わったものの台帳（docs/change-ledger.md の 5.2 節・6 節） ----
/** 詳細のレシピの家族の位置（台帳の鍵にだけ使う。読み方は編集・アレンジの投稿と同じ changeKeys.ts の famFromDetail） */
function famOf(r: Recipe): Fam {
  return famFromDetail(r) ?? { id: r.id, parent: null, root: r.id }
}
/**
 * 静かな読み直し 1 回（5.2 節）。帯・「読み込んでいます」を出さず、印を動かさない。確認の枠・帯・送っている最中の部品・書きかけは触らない。
 * 札切れ・確かめられないときは札なしで読み直し、その人向けの欄は使わない（一言も出さない）。404 は削除の合図
 */
async function quietReload(seq: number): Promise<'done' | 'failed'> {
  const r = recipe.value
  if (!alive || !r || phase.value !== 'ready') return 'done'
  const myLoad = loadId
  const rid = r.id
  let readAs = cs.session.state.user?.id ?? null
  const photoStamp = photos.stamp()
  const loadedAt = toggleStamp(cs)
  let data: DetailReply
  try {
    try {
      data = (await cs.session.call<DetailReply>('GET', `/api/recipes/${rid}`, { auth: true })).data
    } catch (e) {
      // 札を確かめられない（取り直しの通信切れ・500。人はログインのまま）：札なしで読むと、その人向けの欄（押した状態・前回の一言・
      // 失敗の理由のまとめ）が一言なしで消えるので、今の表示を保ってやり直す（2026-11-30、再レビュー 1 回目の R2）。
      // 札切れ（もうログインしていない）は、札なしで読んで反映する（その人向けの欄は出さない）
      if (e instanceof RefreshUnavailableError) return 'failed'
      if (!(e instanceof SessionExpiredError)) throw e
      readAs = null
      data = (await cs.session.call<DetailReply>('GET', `/api/recipes/${rid}`)).data
    }
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) return 'failed'
    if (alive && myLoad === loadId) announceGone(rid)
    return 'done'
  }
  if (data?.recipe?.id === rid) photos.learn(rid, photoStamp, data.recipe.photo ?? null)
  if (!alive || myLoad !== loadId || recipe.value?.id !== rid) return 'done'
  if (data?.recipe?.id !== rid) return 'failed'
  if (!reader.accept(seq)) return 'done' // あとに送った読み直しが、もう使われた
  if ((cs.session.state.user?.id ?? null) !== readAs) readAs = null
  applyDetail(data, readAs, loadedAt, true)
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
const notFoundBox = ref<HTMLElement | null>(null)
const errorBox = ref<HTMLElement | null>(null)
const confirmBox = ref<HTMLElement | null>(null)
const openDeleteBtn = ref<HTMLButtonElement | null>(null)
/** 「もう一度読み込む」：押したボタンは読み込むと消えるので、読めたら見出し・見つからなければ「← 一覧へ」・また失敗なら出し直したボタンへ */
async function retry() {
  if (retryToken !== null) return
  const mine = {}
  retryToken = mine
  let stolen = false // 読み直しの間に札を外された（別のレシピへ移った・別の読み直しに取られた）なら、終わっても印を動かさない
  const startedFor = idParam.value // 読み直しの間に別のレシピへ移っていたら、新しい画面の見出しに印を移さない
  // 押した時点の控え（待っている間に別の場所をクリックしていたら、終わっても印を奪わない）
  const ticket = takeFocusTicket()
  try {
    await load()
  } finally {
    stolen = retryToken !== mine
    if (!stolen) retryToken = null
  }
  await nextTick()
  if (stolen || startedFor !== idParam.value) return
  focusAfter(ticket, heading.value ?? notFoundBox.value?.querySelector('a') ?? errorBox.value?.querySelector('button') ?? null)
}
// 確認の枠を開いたら枠の中の最初のボタンへ、閉じたら元の「削除する」へ印を移す（押したボタンが消えると、印がページの先頭へ飛ぶため）
watch(confirming, async (open) => {
  const ticket = closeTicket
  closeTicket = null
  await nextTick()
  if (open) focusQuietly(confirmBox.value?.querySelector('button'))
  else if (ticket) focusAfter(ticket, openDeleteBtn.value)
})
function openConfirm() {
  // 枠を開いた時点の件数：前の読み直しで分かった数があればそれ、なければ詳細を読んだときの値。
  // これが 1 以上なら件数の行をボタンの上に出し、以後（閉じて開き直しても）行を増減させない
  openedChildCount.value = knownChildCount.value ?? arrange.value?.childCount ?? 0
  if (openedChildCount.value >= 1) topRowKept.value = true
  confirming.value = true
  freshChildCount.value = null // 今回の読み直しの前だけ戻す（失敗しても、開いた時点の数は残る）
  void refreshChildCount()
}
/**
 * 削除の確認の枠を開いたとき、詳細を静かに 1 回読み直して「N 件のアレンジが残ります」の数を新しくする
 * （開いている間に別の人がアレンジすると、読み込んだときの数が古くなるため）。枠はすぐ開いたまま・印は動かさない。
 * 失敗しても帯は出さず、今の数のまま。返事が届いたとき、同じレシピ・枠がまだ開いている・同じ人でなければ何もしない
 */
let refreshSeq = 0 // 読み直しの番号（呼ばれるたびに数える。返事が来たとき最新の番号のものだけ使う）
async function refreshChildCount() {
  const r = recipe.value
  if (!r) return
  const mySeq = ++refreshSeq
  const myLoad = loadId
  const wanted = idParam.value
  const userId = cs.session.state.user?.id
  try {
    const { data } = await cs.session.call<{ recipe: Recipe }>('GET', `/api/recipes/${r.id}`)
    if (!alive || mySeq !== refreshSeq || myLoad !== loadId || wanted !== idParam.value || !confirming.value) return
    if (recipe.value?.id !== r.id || cs.session.state.user?.id !== userId) return
    const n = data?.recipe?.id === r.id ? data.recipe.arrange?.childCount : undefined
    if (typeof n === 'number' && Number.isFinite(n) && n >= 0) {
      freshChildCount.value = n
      knownChildCount.value = n // 閉じて開き直したとき、開いた時点の数にする
    }
  } catch {
    // 札切れ：読み直しが札切れ（SessionExpiredError）でも、いまの数のまま（黙って枠を壊さない。帯も出さない。ログイン画面へも動かさない。削除そのものは送っていない）
    // 読み直せなくても、いまの数のまま
  }
}
function closeConfirm() {
  if (deleting.value) return // 送っている間は閉じない（押せない見た目と同じ）
  closeTicket = takeFocusTicket(confirmBox.value)
  confirming.value = false
}

// ---- 削除 ----
const isOwner = computed(() => !!recipe.value && cs.session.state.user?.id === recipe.value.author.id)

// レシピが削除されたと分かったら、全画面に知らせる。削除を送っている間に画面を離れて、同じレシピをまた開き直していた場合
// （別の詳細の画面）でも、消えたレシピを出したままにせず、読み直して「見つかりませんでした」にする
function announceGone(id: number) {
  // 番号は一覧に積む（続けて 2 件届いても、片方を取りこぼさない）。古いものは捨てる
  cs.gone.ids.push(id)
  if (cs.gone.ids.length > 50) cs.gone.ids.splice(0, cs.gone.ids.length - 50)
  cs.gone.n++
}
// ---- 写真（3-5。photo-design.md の 5 節） ----
function setPhoto(photo: Photo | null) {
  if (!recipe.value) return
  photos.learn(recipe.value.id, photos.stamp(), photo) // 結果が分かった時点の番号：これより前に送った読み直しは負ける（PG2）
  recipe.value.photo = photo
}
/** 押した時点の画面を控える。返事が届いたとき「まだこの画面か」を確かめる関数を返す */
function takeScreen() {
  const myLoad = loadId
  return () => alive && myLoad === loadId
}
/** その番号のレシピを「削除された」と知らせる関数（押した時点の番号を持つ） */
const goneAnnouncer = (id: number) => () => announceGone(id)

// 「写真が変わったかもしれない」の合図（5.4）：開いている同じレシピなら、写真だけを読み直す（材料・手順・写真の欄の状態は変えない）
let seenPhoto = cs.photoSignal.total
watch(
  () => cs.photoSignal.n,
  () => {
    const { ids, lost } = freshSignalIds(cs.photoSignal, seenPhoto)
    seenPhoto = cs.photoSignal.total
    if (!lost && !ids.some((id) => String(id) === idParam.value)) return
    if (recipe.value) photoRetry.start(recipe.value.id)
    else photoPending = true
  },
)
async function rereadPhoto(id: number): Promise<'done' | 'failed'> {
  if (!alive || recipe.value?.id !== id) return 'done' // PG3：別のレシピへ移った・離れた（やり直しもしない）
  const stamp = photos.stamp()
  const myLoad = loadId
  try {
    // 札なしで読む（写真はだれにでも同じ。札切れでログイン画面へ動かさない）
    const { data } = await cs.session.call<{ recipe?: Recipe }>('GET', `/api/recipes/${id}`)
    if (!alive || recipe.value?.id !== id) return 'done'
    if (data?.recipe?.id !== id) return 'failed'
    const photo = data.recipe.photo ?? null
    if (photos.learn(id, stamp, photo)) recipe.value.photo = photo // PG1。古ければ捨てる（PG2）
    return 'done'
  } catch (e) {
    // 今の表示のまま（PG5。少しあとにやり直す）。404 は削除の合図（PG4）で、やり直さない
    if (!(e instanceof ApiError && e.status === 404)) return 'failed'
    if (alive && myLoad === loadId) announceGone(id)
    return 'done'
  }
}
const photoRetry = createPhotoRetry(rereadPhoto)
onBeforeUnmount(() => photoRetry.dispose())

watch(
  () => cs.gone.n,
  (now, before) => {
    // 削除を送った本人の画面は、このあと一覧へ移る（または自分で扱う）ので読み直さない
    if (deleting.value) return
    // 今回の合図で増えた番号だけを見る。表示中だけでなく、読み込み中の番号とも比べる
    // （読み込みの返事が、削除の前の内容で届いて、消えたレシピが出るのを防ぐ。load() は古い返事を捨てる）
    const fresh = cs.gone.ids.slice(-(now - before))
    if (fresh.some((id) => String(id) === idParam.value)) void load()
  },
)

async function remove() {
  const r = recipe.value
  if (!r || deleting.value) return // 2 回押し
  deleting.value = true
  banner.value = ''
  // 403 で枠が閉じるときのための控え（押した時点で印が枠の中にあったか）
  closeTicket = takeFocusTicket(confirmBox.value)
  // 送っている間に、別の画面（一覧・別のレシピ・投稿など）へ移ることがある。
  // 返事が来たとき「まだこの画面か」を確かめ、ちがえば、移動・赤の帯など画面を動かすことはしない
  const myLoad = loadId
  const same = () => alive && myLoad === loadId
  const seq0 = cs.session.state.logoutSeq // 押した時点の明示のログアウトの通し番号（ログアウトを押したあとの窓の札切れを、本物の札切れと見分ける）
  // 台帳の道（押した時点の詳細の家族の位置）。一覧への合図の番号（子の数が変わったかもしれない親）は、親が削除済みなら付けない
  // （一覧に出ないため。screen-design-arrange.md 9 節の「合図の番号」）ので、そのときは親を外す（削除済みの親を映す画面もない）
  const a = arrange.value
  const fam = famOf(r)
  const road = { road: 'deleteRecipe', recipe: a?.parentDeleted ? { ...fam, parent: null } : fam } as const
  // 台帳の合図（一覧・親と元の詳細・子の詳細のアレンジ元・家系図・マイ記録）。削除の合図（announceGone）と同じ瞬間に出す
  // （一覧が 2 つの合図をまとめて受け、読み進めた分から消えた行を外すため。前の notifyList と同じ順。2026-11-30、一覧のテスト 43 件で分かった）。
  // この画面がまだあるなら、この画面は合図を受けない（このあと一覧へ移る）。emitChange を呼んでよい所（src/change-ledger-static.test.ts）
  const owner = () => (same() ? reader.token : null)
  // 5 秒・15 秒の出し直しには当てた読み手が付かない（emitChange の決まり。write と同じ＝再レビュー 1 回目の R1）
  const signal = (outcome: 'changed' | 'unsure', e?: unknown) => emitChange(cs, roadKeys(road), outcome, e, owner())
  try {
    // 台帳を通して送る（合図は上の signal で出す＝manual）
    await write(cs, road, 'DELETE', `/api/recipes/${r.id}`, { auth: true }, owner, 'manual')
    signal('changed')
    announceGone(r.id)
    if (same()) {
      cs.flash.show('削除しました', 'done', { navigating: true })
      await router.push('/')
    } else {
      cs.flash.show('削除しました', 'done') // いま開いている画面の上に出す（引き戻さない）
    }
  } catch (e) {
    // 結果が分からない（済んでいたかもしれない）：台帳の合図（一覧の読み直し。時間切れなら 5 秒・15 秒にも）。確かな失敗・札切れは出さない
    if (outcomeOf({ ok: false, error: e }) === 'unsure') signal('unsure', e)
    if (e instanceof SessionExpiredError) {
      if (inLogoutWindow(seq0, cs.session.state)) {
        // ログアウトを押したあとの窓（まだだれもログインし直していない）に届いた札切れ：ログイン画面へ動かさず、一言も出さない（削除は送られていない。人は、ログアウトしたと分かっている）
      } else if (same()) await cs.goLogin()
      else if (cs.session.state.user) cs.flash.show('ログインが切りかわったため、削除は送られませんでした。もう一度お試しください', 'error')
      else cs.flash.show('もう一度ログインしてください', 'notice')
    } else if (e instanceof ApiError && e.status === 404) {
      // 別のタブで先に削除されていた：削除が成功したときと同じ扱い
      signal('changed')
      announceGone(r.id)
      if (same()) {
        cs.flash.show('すでに削除されています', 'notice', { navigating: true })
        await router.push('/')
      } else {
        cs.flash.show('すでに削除されています', 'notice')
      }
    } else if (!same()) {
      // 別の画面にいる：その画面に、前の画面の失敗を出さない。失敗は知らせだけ出す
      if (e instanceof ApiError && e.status === 403) cs.flash.show(`「${r.title}」は削除できません`, 'error') // 何度やっても失敗するので「もう一度」とは言わない
      else if (isUncertain(e)) {
        // 通信切れ・時間切れ・5xx・読めない返事（サーバーが断ったと確かでないもの全部）：サーバーでは削除が済んでいて、返事だけが消えたことがある。「失敗しました」とは言わず、
        // 一覧で確かめてもらう（一覧の読み直しは台帳が頼んだ。済んでいたなら一覧から消える。時間切れなら少しあとにも）
        cs.flash.show(`「${r.title}」は削除できたか確かめられませんでした。一覧で確かめてください`, 'error')
      } else cs.flash.show(`「${r.title}」の削除に失敗しました。もう一度お試しください`, 'error')
    } else if (e instanceof ApiError && e.status === 403) {
      confirming.value = false
      banner.value = 'このレシピは削除できません'
    } else if (isUncertain(e)) {
      // 通信切れ・時間切れ・5xx・読めない返事（サーバーが断ったと確かでないもの全部。U11）：削除が済んでいて返事だけが消えたことがあるので、
      // 「できませんでした」と言い切らない。レシピは詳細に残し、もう一度「削除する」を押せる（済んでいれば 404 で「すでに削除されています」）
      banner.value = DELETE_UNSURE // 済んでいたなら一覧から消えるよう、一覧の読み直しは台帳が頼んだ（時間切れなら少しあとにも）
    } else {
      // サーバーが断ったと確かな失敗（403 以外の 4xx）：レシピは詳細に残し、もう一度「削除する」を押せる
      banner.value = '削除できませんでした。もう一度お試しください'
    }
  } finally {
    if (same()) deleting.value = false
  }
}

// 作者名のあとに続く「／○ 分／○ 人分」（作者名は、ユーザーの画面へのリンクにするので別に出す。3-6）
const metaRest = computed(() => {
  const r = recipe.value
  if (!r) return ''
  const parts: string[] = []
  if (r.cookingMinutes != null) parts.push(`${r.cookingMinutes} 分`)
  if (r.servings != null) parts.push(`${r.servings} 人分`)
  return parts.map((p) => `／${p}`).join('')
})
/** 作者の名前を /users/{id} へのリンクにする番号（1 以上の整数でなければ null＝リンクにしない。何もない道を指さない） */
const authorLinkId = computed(() => {
  const id = (recipe.value?.author as { id?: unknown } | undefined)?.id
  return typeof id === 'number' && Number.isSafeInteger(id) && id >= 1 ? id : null
})
const edited = computed(() => !!recipe.value && recipe.value.updatedAt !== recipe.value.createdAt)

// ---- 作ってみた（3-1）：前回の一言・自分のメモ（本人にだけ。screen-design-stage3.md 2 節の 2） ----
/** 詳細を読んだ人が、いまもログインしている人か（ログアウト・別の人のあとに、前の人の欄を出さない） */
const isCookViewer = computed(() => cookExtras.value.viewerId !== null && cs.session.state.user?.id === cookExtras.value.viewerId)
/** myLast の形を確かめる（外れた値は「なし」。理由は知っているコードだけ） */
const myLast = computed(() => {
  const m = cookExtras.value.myLast
  if (!isCookViewer.value || !m || typeof m !== 'object' || Array.isArray(m)) return null
  const x = m as Record<string, unknown>
  if (x.result !== 'good' && x.result !== 'fail') return null
  const reasons = Array.isArray(x.reasons) ? COOK_REASONS.filter((c) => (x.reasons as unknown[]).includes(c)) : []
  // id：いまの記録（預かりのコツを、どの記録の成功の画面で戻すか。2026-11-21 に決定＝α の A）。読めなければ null
  const id = typeof x.id === 'number' && Number.isInteger(x.id) && x.id >= 1 ? x.id : null
  return { id, result: x.result, reasons, note: typeof x.note === 'string' ? x.note : '' }
})
/** 「前回は水分・火加減が気になりました」：前回が失敗で、知っている理由が 1 つ以上あるときだけ（F5：理由の名前だけ） */
const cookLast = computed(() => {
  const m = myLast.value
  return m && m.result === 'fail' && m.reasons.length > 0 ? lastLine(m.reasons.map((c) => REASON_NAMES[c])) : null
})
const cookNote = computed(() => (myLast.value && myLast.value.note !== '' ? myLast.value.note : null))

// ---- アレンジの入口（screen-design-arrange.md 2 節・8.1 節）。値は API の arrange のまま出す（画面で数えない） ----
// 形が外れた arrange（parentRecipeId・childCount などが想定外）は、arrange なし（今までの形）として扱う（リンク先に abc を入れない）
const isCount = (x: unknown) => typeof x === 'number' && Number.isInteger(x) && x >= 0
const isCountOrNull = (x: unknown) => x === null || isCount(x)
function validArrange(a: unknown): Arrange | null {
  if (!a || typeof a !== 'object') return null
  const x = a as Record<string, unknown>
  const p = x.parentRecipeId
  const parentOk = p === null || (typeof p === 'number' && Number.isInteger(p) && p >= 1)
  if (!parentOk || !isCount(x.childCount) || !isCountOrNull(x.familySize) || !isCountOrNull(x.familyAuthorCount)) return null
  return a as Arrange
}
const arrange = computed(() => validArrange(recipe.value?.arrange))
/** リベンジ版の印（3-2）：詳細は kind がちょうど "revenge" のときだけ「🔁 リベンジ版」（"arrange" の詳細には今までどおり印を足さない。2.1 節「リベンジの印」） */
const isRevenge = computed(() => kindOf(arrange.value?.kind) === 'revenge')
/** 子（親がいるレシピ）か。親が削除済みでも子 */
const isChild = computed(() => arrange.value?.parentRecipeId != null)
/** 親が削除済み（または、タイトルが分からない）なら、リンクなしの「削除されたレシピ」 */
const parentGone = computed(() => !!arrange.value && (arrange.value.parentDeleted || arrange.value.parentTitle == null))
/** 元のレシピの家族の件数（2 以上のときだけ「🌳 家系図（N 件）」）。子は件数がない（null）ので、いつも「🌳 家系図を見る」 */
const familySize = computed(() => (!isChild.value && arrange.value?.familySize != null && arrange.value.familySize >= 2 ? arrange.value.familySize : null))
/** 「N 人がアレンジしました」：元の作者本人がログイン中のときだけ（他人・ログインなしには出さない） */
const arrangeAuthors = computed(() => {
  const n = arrange.value?.familyAuthorCount
  return isOwner.value && n != null && n >= 1 ? n : null
})
/**
 * 削除の確認の枠の件数の文言。
 * - ボタンの上の行：枠を開いた時点の件数が 1 以上のときだけ出す。読み直しで数が変わっても、同じ行の文字だけ書き換える
 *   （行は増減しない＝ボタンが動かない）。0 件になったら「アレンジは残りません」にする（行は消さない）
 * - ボタンの下の入れ物：開いた時点で 0 件で、読み直しで 1 件以上に変わったときだけ、同じ文言を出す
 *   （上に足すと、ボタンが動いて誤タップになるため）
 */
const KEPT_TAIL = '（家系図には「削除されたレシピ」と出ます）'
// 件数の行の高さを決めるための、いちばん長い版の文言（見えない。桁が増えても行数が変わらないよう、5 桁にしておく）
const KEPT_GHOST = `99999 件のアレンジが残ります${KEPT_TAIL}`
const currentChildCount = computed(() => freshChildCount.value ?? openedChildCount.value)
const keptTopText = computed(() => {
  if (!topRowKept.value) return null
  const n = currentChildCount.value
  return n >= 1 ? `${n} 件のアレンジが残ります${KEPT_TAIL}` : `アレンジは残りません${KEPT_TAIL}`
})
const keptBottomText = computed(() => (!topRowKept.value && currentChildCount.value >= 1 ? `${currentChildCount.value} 件のアレンジが残ります${KEPT_TAIL}` : ''))
</script>

<template>
  <div v-if="phase === 'loading'">
    <RouterLink to="/">← 一覧へ</RouterLink>
    <p class="muted">読み込んでいます…</p>
  </div>

  <div v-else-if="phase === 'notfound'" ref="notFoundBox">
    <p class="banner banner-notice">このレシピは見つかりませんでした</p>
    <RouterLink to="/">← 一覧へ</RouterLink>
  </div>

  <div v-else-if="phase === 'error'" ref="errorBox">
    <RouterLink to="/">← 一覧へ</RouterLink>
    <p class="banner banner-error" role="alert">読み込めませんでした</p>
    <button type="button" class="btn btn-block" @click="retry">もう一度読み込む</button>
  </div>

  <article v-else-if="recipe">
    <RouterLink to="/">← 一覧へ</RouterLink>
    <!-- tabindex="-1"：「もう一度読み込む」が消えたあと、印をここへ移せるように（Tab の順には入れない） -->
    <h1 ref="heading" tabindex="-1">{{ recipe.title }}</h1>
    <!-- 写真（3-5）：タイトルの下。だれにでも見える。作者の操作は、その下の欄 -->
    <RecipePhoto :photo="recipe.photo" :title="recipe.title" />
    <!-- 作者の写真の欄：レシピと人ごとに作り直す（別のレシピ・別の人の選んだ写真や状態を混ぜない） -->
    <PhotoSection
      v-if="isOwner"
      :key="`${recipe.id}:${cs.session.state.user?.id}`"
      :recipe-id="recipe.id"
      :title="recipe.title"
      :has-photo="validPhoto(recipe.photo) !== null"
      :set-photo="setPhoto"
      :take-screen="takeScreen"
      :announce-gone="goneAnnouncer(recipe.id)"
    />
    <p class="muted">
      <RouterLink v-if="authorLinkId !== null" :to="`/users/${authorLinkId}`" class="author-link"><UserText tag="span" :text="recipe.author.displayName" /></RouterLink>
      <UserText v-else tag="span" :text="recipe.author.displayName" />{{ metaRest }}
    </p>
    <p class="muted">
      投稿日 {{ localDate(recipe.createdAt) }}<template v-if="edited">／更新日 {{ localDate(recipe.updatedAt) }}</template>
    </p>
    <!-- 上の段（3-3）：「📌 作りたい」。本文より上・「作ってみた」の欄の外。ログインなしでも出す（押すとログイン画面へ） -->
    <div v-if="wantToggle" class="detail-top-actions">
      <MineToggle kind="want" :toggle="wantToggle" />
      <MineToggle v-if="favoriteToggle" kind="favorite" :toggle="favoriteToggle" />
    </div>
    <!-- 元の作者本人にだけ。通知で急かさない（開いたとき静かに出るだけ）ので、赤の alert にはしない -->
    <p v-if="arrangeAuthors !== null" class="arrange-band" role="status">{{ arrangeAuthors }} 人がアレンジしました</p>
    <!-- 前回の一言：静かに 1 行（強調・色の帯・role にしない）。メモは本人にだけ、閉じた折りたたみで -->
    <p v-if="cookLast !== null" data-testid="cook-last" class="muted">{{ cookLast }}</p>
    <details v-if="cookNote !== null" data-testid="cook-note" class="cook-note-box">
      <summary>自分のメモ</summary>
      <UserText :text="cookNote" />
    </details>
    <p v-if="banner" class="banner banner-error" role="alert">{{ banner }}</p>
    <!-- リベンジ版の印（青紫。色だけに頼らず文字の印。入口は作らない＝印だけ。2026-11-22 にユーザーが決定） -->
    <p v-if="isRevenge"><span data-testid="kind-mark" class="kind-revenge">{{ KIND_REVENGE_MARK }}</span></p>
    <p v-if="isChild" class="arrange-from">
      <template v-if="parentGone">アレンジ元：削除されたレシピ</template>
      <template v-else>アレンジ元：<RouterLink :to="`/recipes/${arrange!.parentRecipeId}`">{{ arrange!.parentTitle }}</RouterLink></template>
      <RouterLink :to="`/recipes/${recipe.id}/diff`" class="btn arrange-diff">🔍 差分を見る</RouterLink>
    </p>
    <!-- 入れた改行を、表示でも改行のまま見せる -->
    <UserText v-if="recipe.description" :text="recipe.description" />

    <h2>材料</h2>
    <ul class="ingredients">
      <li v-for="(ing, i) in recipe.ingredients" :key="i">
        <span>{{ ing.name }}</span>
        <span v-if="ing.amount" class="muted">{{ ing.amount }}</span>
      </li>
    </ul>

    <h2>手順</h2>
    <ol>
      <UserText v-for="(s, i) in recipe.steps" :key="i" tag="li" :text="s" />
    </ol>

    <!-- アレンジの入口：ログインなしでも出す（押すとログイン画面へ移り、ログイン後にここへ戻る） -->
    <div class="arrange-actions">
      <RouterLink :to="{ path: '/recipes/new', query: { parent: String(recipe.id) } }" class="btn btn-block btn-arrange">🌱 アレンジして作る</RouterLink>
      <RouterLink v-if="isChild" :to="`/recipes/${recipe.id}/family`" class="btn btn-block">🌳 家系図を見る</RouterLink>
      <RouterLink v-else-if="familySize !== null" :to="`/recipes/${recipe.id}/family`" class="btn btn-block">🌳 家系図（{{ familySize }} 件）</RouterLink>
    </div>

    <!-- 作ってみた（3-1）：本文の下。作る前のボタン（📌）とは混ぜない（要件定義書 3.5） -->
    <CookSection
      :key="recipe.id"
      :recipe="recipe"
      :cookers="cookExtras.cookers"
      :fail-reasons="cookExtras.failReasons"
      :viewer-id="cookExtras.viewerId"
      :my-last-id="myLast?.id ?? null"
      :my-staple="cookExtras.myStaple === true"
      :loaded-at="cookExtras.loadedAt"
      :reader-token="reader.token"
    />
    <!-- みんなのコツ（3-2）：「作ってみた」の下。レシピごとに作り直す（別のレシピの返事を混ぜない） -->
    <!-- コツを送った・なるほど・消すのあとの読み直しは、台帳の合図で欄が自分でする（docs/change-ledger.md の 6 節） -->
    <TipsSection :key="recipe.id" :recipe="recipe" />
    <!-- コメント（3-4）：「みんなのコツ」の下。レシピごとに作り直す（別のレシピの返事を混ぜない） -->
    <CommentsSection :key="recipe.id" :recipe="recipe" />
    <!-- 届いたこと（作者本人だけ。見出し「作ってくれた人」。0 件・作者でない人・ログインなしには出さない） -->
    <ReceivedSection :key="recipe.id" :recipe="recipe" />

    <template v-if="isOwner">
      <!-- 送っている間のボタンは disabled にせず aria-disabled（disabled にすると印がページの先頭へ飛ぶ）。押しても何もしない -->
      <div v-if="confirming" ref="confirmBox" class="confirm" role="group" aria-label="削除の確認" @keydown.esc="closeConfirm">
        <p><strong>このレシピを削除しますか？</strong></p>
        <p>削除すると元に戻せません。</p>
        <!-- 件数の行（ボタンの上）：開いた時点で 1 以上のときだけ。読み込み直しで数が変わっても、行は作り直さず文字だけ変える -->
        <p v-if="keptTopText !== null" class="arrange-kept arrange-kept-top" role="status" :data-ghost="KEPT_GHOST"><span>{{ keptTopText }}</span></p>
        <button type="button" class="btn btn-danger btn-block" :aria-disabled="deleting ? 'true' : undefined" @click="remove">{{ deleting ? '削除しています…' : '削除する' }}</button>
        <button type="button" class="btn btn-block" :aria-disabled="deleting ? 'true' : undefined" @click="closeConfirm">やめる</button>
        <!-- ボタンの下の入れ物：いつも置く。開いた時点で 0 件だったのが読み直しで増えたときだけ、ここに出す（上に足すとボタンが動く） -->
        <p class="arrange-kept" role="status">{{ keptBottomText }}</p>
      </div>
      <div v-else class="actions">
        <RouterLink :to="`/recipes/${recipe.id}/edit`" class="btn btn-primary">編集する</RouterLink>
        <button ref="openDeleteBtn" type="button" class="btn" @click="openConfirm">削除する</button>
      </div>
    </template>
  </article>
</template>
