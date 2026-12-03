<script setup lang="ts">
// みんなのコツ（第 3 段階 3-2。docs/screen-design-stage3.md の 2 節の 5・2.1 節・6 節の SC82〜SC90）。
// 名前（文言・data-testid・role）の一覧の本体は src/testing/tipsScenes.ts の先頭のコメント。文言は tipText.ts の関数が返す文だけを使う。
// 「なるほど」の出来事 × 結果 × 状況 × 対象 の全マスは src/tips-matrix.test.ts（設計書の 2.1 節の表と 1 マスずつ突き合わせてある）。
// 返事が来たときの確かめ（C2）：まだこの画面か（alive）・同じ人か・同じ一覧か（listGen）・要求のあとに成功が確定したか（successSeq）。
// この 4 つの確かめは src/tipsLoadGuard.ts の judgeReply だけが決める（2026-11-23 にユーザーが B で決定）。ここは理由ごとの動きだけを書く。
// 部品は詳細の recipe.id ごとに作り直される（DetailView の :key）ので、別のレシピへ移る（A→B→A）と古い部品は外れ、alive が偽になる。
import { nextTick, onBeforeUnmount, reactive, ref, toRaw, watch } from 'vue'
import { useCookShare } from '../context'
import { ApiError, SessionExpiredError } from '../session'
import { focusAfter, takeFocusTicket, type FocusTicket } from '../focus'
import { judgeExpiry, judgeReply, takeLoadTicket, type LoadNow, type LoadTicket } from '../tipsLoadGuard'
import { useListReread, write } from '../changeLedger'
import UserText from './UserText.vue'
import { RouterLink } from 'vue-router'
import { MINE_LOADING } from '../mineText'
import {
  TIPS_HEADING,
  TIPS_EMPTY,
  TIPS_LOAD_FAIL,
  TIPS_RETRY,
  TIPS_MORE,
  TIPS_MORE_FAIL,
  TIPS_RELOAD,
  deleteLeftMessage,
  TIPS_RECIPE_GONE,
  TIP_ROW_GONE,
  THANKS_CHECK_FAIL,
  thanksButtonName,
  thanksUnsure,
  nextThanksCount,
  TIP_DELETE,
  TIP_DELETED,
  TIP_ALREADY_GONE,
  TIP_DELETE_UNSURE,
  thanksLeftMessage,
  type ThanksLeftKind,
} from '../tipText'

const props = defineProps<{
  recipe: { id: number; title: string }
}>()

const cs = useCookShare()
const rid = props.recipe.id
const title = props.recipe.title
const me = () => cs.session.state.user?.id ?? null
let alive = true
onBeforeUnmount(() => {
  alive = false
})
const uid = Math.random().toString(36).slice(2, 8)
const headingId = `tips-heading-${uid}`

/**
 * 1 行。thanks・thankedByMe はサーバーの返事で確かになった値（送っている間は変えない）。
 * 送っている印は行に持たない（下の thanksSending・deletingIds。読み直すと行は作り直されるため）
 */
type Row = {
  id: number
  authorName: string
  /** 作者の名前を /users/{id} へのリンクにする番号（3-6。1 以上の整数でなければ null＝リンクにしない） */
  authorId: number | null
  body: string
  thanks: number
  thankedByMe: boolean
  mine: boolean
  /** 自分の行のコツの記録の番号（消す道に使う。api-design-stage3.md の 4 節「一覧」）。他人の行・読めないときは null */
  cookId: number | null
  /** なるほどの 404 で、読み直したらコツだけ消えていた：この行は「このコツは削除されました」の 1 行（数・ボタンなし） */
  gone: boolean
}
type Page = { items: Row[]; nextBefore: string | null }

/**
 * 送っている印（2026-11-23。最初のレビューの必須 1）：行ではなくコツの番号ごとに持つ。送っている間に一覧を読み直しても
 * （「先頭から読み直す」・コツを送ったあとの読み直し）、読み直したあとの同じ番号の行が押せないまま・押した向きで見え、
 * あとから届いた返事も同じ番号の行へ当たる（行に持つと、読み直しで印と返事の行き先が消え、成功が捨てられていた）。
 * 送った人の番号も持ち、いまの人とちがえば印を見せない（人が変わったあと、前の人の送信で新しい人のボタンを押せなくしない）
 */
type Sending = { putting: boolean; userId: number }
const thanksSending = reactive(new Map<number, Sending>())
/** 「消す」を送っている印：コツの番号 → 送った人の番号 */
const deletingIds = reactive(new Map<number, { userId: number }>())
/** その行の「なるほど」を、いまの人が送っている向き（付ける＝true・外す＝false。送っていなければ null） */
const sendingOf = (r: Row): boolean | null => {
  const s = thanksSending.get(r.id)
  return s && s.userId === me() ? s.putting : null
}
const isDeleting = (r: Row) => deletingIds.get(r.id)?.userId === me()

const phase = ref<'loading' | 'ready' | 'error' | 'recipeGone'>('loading')
const rows = ref<Row[]>([])
const nextBefore = ref<string | null>(null)
const moreLoading = ref(false)
const moreFailed = ref(false)
/** 欄の中の失敗の帯（role="alert"）。なるほど・消すの失敗だけ。次の操作を始めたら消す */
const alertText = ref('')
/** 一言を出した行のコツの番号（null＝行に結びつかない一言） */
let alertTip: number | null = null
/** 読めた一覧（phase が ready）に、一言を出した行がない（読めていない間は、行の有無が分からないので「ない」としない） */
const alertRowMissing = () => alertTip !== null && phase.value === 'ready' && !rows.value.some((r) => r.id === alertTip)
/**
 * 一言を出す・消す。行に結びつく一言は、読めた一覧にその行がなければ出さない。行がないと分かった一言は、その場で捨てる
 * （隠すだけにすると、「もっと見る」で行が戻ったときに古い一言が生き返る。2026-11-30、再レビュー 3 回目の R-1）。
 * 行がないのに「付けられたか分かりません（もう一度押せます）」と出すと、言葉が事実と食いちがう（再レビュー 2 回目の推奨 2）。
 * 捨てる所は 2 つだけ：一言を出すとき（読み直しが返事より先）と、先頭から読めたとき（読み直しが返事よりあと）
 */
const setAlert = (text: string, tipId: number | null) => {
  alertText.value = text
  alertTip = text === '' ? null : tipId
  if (alertRowMissing()) dropMissingAlert()
}
function dropMissingAlert() {
  if (!alertRowMissing()) return
  alertText.value = ''
  alertTip = null
}

const sectionEl = ref<HTMLElement | null>(null)
const headingEl = ref<HTMLElement | null>(null)
const goneBox = ref<HTMLElement | null>(null)

// ---------------------------------------------------------------- 返事の形（読めない返事を「0 件」に見せない）
const isPosInt = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 1
const isCount = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0
class Unreadable extends Error {}
function readRow(x: unknown): Row {
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw new Unreadable()
  const o = x as Record<string, unknown>
  const au = o.author as Record<string, unknown> | null
  if (!isPosInt(o.id) || !au || typeof au !== 'object' || typeof au.displayName !== 'string' || typeof o.body !== 'string') throw new Unreadable()
  if (!isCount(o.thanks) || typeof o.thankedByMe !== 'boolean' || typeof o.mine !== 'boolean') throw new Unreadable()
  return {
    id: o.id,
    authorName: au.displayName,
    authorId: isPosInt(au.id) ? au.id : null,
    body: o.body,
    thanks: o.thanks,
    thankedByMe: o.thankedByMe,
    mine: o.mine,
    // cookId は自分の行にだけ付く。読めない値なら null（「消す」を出さない＝押しても何もしないボタンを作らない）
    cookId: o.mine && isPosInt(o.cookId) ? o.cookId : null,
    gone: false,
  }
}
function readPage(data: unknown): Page {
  if (!data || typeof data !== 'object') throw new Unreadable()
  const d = data as Record<string, unknown>
  if (!Array.isArray(d.items) || !(d.nextBefore === null || typeof d.nextBefore === 'string')) throw new Unreadable()
  // 同じページの中に同じ番号が 2 回あっても 1 つにまとめる
  const seen = new Set<number>()
  const items: Row[] = []
  for (const it of d.items.map(readRow)) {
    if (seen.has(it.id)) continue
    seen.add(it.id)
    items.push(it)
  }
  return { items, nextBefore: d.nextBefore }
}
/** 1 ページを読む。札があれば付ける（なければ付かない＝ログインなしでも読める）。401 は session が 1 回だけ取り直してやり直す */
async function fetchPage(before: string | null): Promise<Page> {
  const q = before === null ? '' : `?before=${encodeURIComponent(before)}`
  const { data } = await cs.session.call('GET', `/api/recipes/${rid}/tips${q}`, { auth: true })
  return readPage(data)
}

// ---------------------------------------------------------------- 先頭から読む
/** 先頭から読み直すたびに増やす。古い一覧への返事（続き・なるほど・消す）を、いまの一覧に混ぜない */
let listGen = 0
/** いまの一覧（読んでいる途中のものも）を、だれとして読んだか。人が変わったら先頭から読み直す（2.1 節「人が変わったとき」） */
let listUser: number | null = me()
/** 先頭から読んでいる間（「先頭から読み直す」を押せなくする。画面に出すので ref） */
const headLoading = ref(false)
/**
 * なるほど・消すの成功の通し番号（2026-11-23。再レビューの必須 1。ユーザーが A で決定。決まりの本体は screen-design-stage3.md の 2.1 節
 * 「読み直しの返事と、なるほど・消すの成功の順番」）。成功（なるほどの 204・コツだけ消えていた 404、消すの 204・404）を画面に当てるたびに増やす。
 * 読み直し（先頭から・続き）は、要求を出した時点の番号を控え、返事が届いた時点の番号とちがえば、その返事（成功より古い中身かもしれない）を
 * 使わずに捨て、先頭から読み直し直す。読み直し直すのは返事 1 つにつき 1 回（いくつ成功が重なっても 1 本に畳む）
 */
let successSeq = 0
const confirmSuccess = () => {
  successSeq++
}
/**
 * 札の確かめに使う「いまの値」（遅れた返事の判定は tipsLoadGuard.ts の judgeReply だけが決める。ユーザー決定 B）。
 * more・judge・action は judgeReply に expired を渡さない（札切れでログアウトになると now.user〈null〉が札の人とちがうので userChanged になり、
 * 混ぜずに、watch(me) か head の finally が先頭から読み直す）
 */
const loadNow = (): LoadNow => ({ alive, listGen, successSeq, user: me(), logoutSeq: cs.session.state.logoutSeq })
/** いちばん新しく始めた先頭からの読み込みの番号。headLoading を戻すのは、この読み込みの終わりだけ（世代が欄の置きかえで進んでも、必ず戻す） */
let latestHead = 0

/**
 * 先頭から読む（開いたとき・「もう一度読む」・人が変わった・コツを送った・403 のあと・読み直し直し）。focusTo は、読み終えたあとの印の行き先（C3）
 */
async function loadHead(opts: { ticket?: FocusTicket; focusTo?: () => HTMLElement | null; quiet?: boolean } = {}): Promise<'done' | 'failed'> {
  // quiet：台帳の合図による静かな読み直し（docs/change-ledger.md の 5.2 節。2026-11-30、再レビュー 1 回目の M2・ユーザー決定 A）。
  // 読めなかったとき（500・通信切れ・読めない返事）は、出している一覧を消さず「読み込めませんでした」にもせず、'failed' を返して 5 秒・10 秒でやり直させる。
  // 札切れ・レシピがない（404）は静かでも今までどおり
  let result: 'done' | 'failed' = 'done'
  const hadMoreFailed = moreFailed.value // 静かな読み直しが失敗したら、「続きを読めませんでした」の一言を元に戻す（黙って消さない。再レビュー 2 回目の S-d）
  const gen = ++listGen
  const myHead = ++latestHead
  listUser = me()
  headLoading.value = true
  moreLoading.value = false
  moreFailed.value = false
  if (phase.value !== 'ready') phase.value = 'loading'
  const ticket = takeLoadTicket('head', loadNow())
  /** 返事のあとにすること：なし・札切れ（人をいまの人に合わせ、読み直しを繰り返さない）・読み直し直し（成功のあとの返事） */
  let after: 'none' | 'expired' | 'redo' = 'none'
  try {
    const page = await fetchPage(null)
    const v = judgeReply(ticket, loadNow())
    if (v === 'use') {
      rows.value = page.items
      nextBefore.value = page.nextBefore
      phase.value = 'ready'
      dropMissingAlert() // 読めた一覧に、一言を出した行がない
    } else if (v === 'redo') after = 'redo'
    // userChanged：前の人の mine・thankedByMe を出さない（下の finally が読み直す）。left・superseded：何もしない
  } catch (e) {
    // 札切れ＝取り直してもだめで、session がログアウトの状態にした（いまの人が null）：読み直しを繰り返さない（読む要求は、最初と取り直しのあとの 2 回だけ）。
    // session は、取り直しの間に別の人がログインしたときも同じ例外を投げる。そのときは札切れにせず「人が変わった」として、その人で先頭から読み直す
    // （2026-11-23 にユーザーが A で決定。再レビュー 3 回目の必須 2）
    const expired = e instanceof SessionExpiredError && me() === null
    const v = judgeReply(ticket, loadNow(), { expired })
    if (v === 'use') {
      if (expired) after = 'expired'
      const gone = e instanceof ApiError && e.status === 404
      if (opts.quiet && !expired && !gone && phase.value === 'ready') {
        result = 'failed' // 静かな読み直しの失敗：いまの一覧のまま（やり直しは台帳の読み手がする）
        moreFailed.value = hadMoreFailed
      } else {
        rows.value = []
        nextBefore.value = null
        // 一覧の 404 は、レシピがない・消えた（コツの欄だけ置きかえる）。ほかは読めない・通信切れ・時間切れ
        phase.value = gone ? 'recipeGone' : 'error'
      }
    } else if (v === 'redo') after = 'redo' // 失敗の返事も、成功のあとに届いたものは使わない（行を消さず、読み直し直す）
  } finally {
    // 読んでいる間の印は、いちばん新しい先頭からの読み込みの終わりに必ず戻す（任意 2：欄の置きかえで世代が進んでも、戻し忘れない）
    if (myHead === latestHead) headLoading.value = false
  }
  // 人が変わった・読み直し直し：もう一度読み、その結果をそのまま返す（捨てると、静かな読み直し直しの失敗でやり直しをしない。
  // 2026-11-30、再レビュー 2 回目の必須 1。src/load-head-static.test.ts が、読み込みの中の `void loadHead(` を止める）。
  // 押した時点の印の控え（opts.ticket）も渡す（「もう一度読む」は読み込み中に消えるので、印を先頭へ落とさない。推奨 4）
  if (alive && gen === listGen) {
    if (after === 'expired') listUser = me()
    else if (me() !== listUser || after === 'redo') return loadHead(opts)
  }
  if (!alive || gen !== listGen) return result
  await nextTick()
  if (opts.ticket) {
    const target = opts.focusTo?.() ?? (phase.value === 'error' ? retryBtn() : phase.value === 'recipeGone' ? goneBox.value : headingEl.value)
    focusAfter(opts.ticket, target)
  }
  return result
}
void loadHead()

// 人が変わった（別の人でログイン・ログアウト）：先頭から読み直す。読んでいる途中なら、その読み込みの終わりに読み直す
watch(me, (id) => {
  if (!alive || id === listUser) return
  // 前の人の行（mine の「消す」・押した状態）を、読み直しの返事が届くまでいまの人に見せない
  // （見せると、前の人の状態で「付ける・外す」の向きが決まり、いまの人の操作が黙って使われない・前の人のコツへの「消す」が空振りする）。
  // 読んでいる途中でも、行は先に空にする（途中の読み込みは、その終わりに人の変化を見て読み直す）
  rows.value = []
  nextBefore.value = null
  moreLoading.value = false
  moreFailed.value = false
  phase.value = 'loading'
  setAlert('', null) // 前の人の帯の一言を、いまの人に見せない（再レビュー 3 回目の R-2。2.1 節「前の人のものは出さない」）
  reader.restart() // 前の人の一覧のやり直しの待ちをやめる（いまの人の一覧は、下で先頭から読む。R-9）
  if (headLoading.value) return
  void loadHead()
})
// 変わったものの台帳の読み手（docs/change-ledger.md の 6 節）。コツを送った（SC90）・なるほど・消すを、ほかの画面・前の画面で送って
// サーバーの中身が変わった（かもしれない）とき、先頭から読み直す（自分の行が出る・置きかえなら文が変わる）。
// 先頭からの読み込み（loadHead）は、前の読み込みの返事を追い越して捨てるので、読み込み中に合図が来ても、すぐ読み直してよい（読み手はいつも表示中）。
// ただし「読み込めませんでした」「レシピがない」の欄は、合図で読み直さない（5.2 節の表：読み込めない画面は「もう一度読む」で読み直す。
// 札切れのあとに読み直しを繰り返さない＝2026-11-23 のユーザー決定 A とも同じ）
// 共通の部品（changeLedger.ts の useListReread）：印の控えを取って静かに読み、失敗なら 5 秒・10 秒でやり直す（M2・再レビュー 2 回目）
const reader = useListReread({
  cs,
  keys: () => [`tips:${rid}`],
  canReread: () => alive && phase.value !== 'error' && phase.value !== 'recipeGone',
  scope: () => sectionEl.value,
  reload: (ticket) => loadHead({ quiet: true, ticket }),
})

const retryBtn = () => sectionEl.value?.querySelector<HTMLElement>('[data-retry]') ?? null
function retryHead() {
  if (headLoading.value) return
  void loadHead({ ticket: takeFocusTicket() })
}
/**
 * 一覧の下の「先頭から読み直す」（2026-11-23 にユーザーが A で決定。2.1 節「読み進め」・SC83）：先頭から読み直し、読み進めた分は閉じる
 * （読み進めている間に「なるほど」が付いて目印より上へ動いたコツを取り戻す）。読んでいる間は押せない（2 回押しは 1 回）。
 * 続きを待っている間に押したら、先頭からの読み直しが勝つ（listGen が進むので、古い続きの返事は混ぜない）。
 * 印：押した時点の控え（ticket）を loadHead に渡す。印が失われたとき（失敗してボタンが消えた）だけ、loadHead の行き先へ移す
 * （失敗なら出し直した「もう一度読む」、成功なら見出し）。ボタンが残って印がそこにあれば、動かさない（focusAfter の決まり）
 */
function reloadHead() {
  if (headLoading.value) return
  void loadHead({ ticket: takeFocusTicket() })
}

// ---------------------------------------------------------------- 続き（もっと見る）
async function more() {
  // 先頭から読み直している間も押せない（2026-11-23 にユーザーが A で決定：読み直しの前の一覧の目印で続きを読むと、コツが抜ける）
  if (headLoading.value || moreLoading.value || nextBefore.value === null || phase.value !== 'ready') return
  const before = nextBefore.value
  const focusTicket = takeFocusTicket()
  const firstNew = rows.value.length
  moreLoading.value = true
  moreFailed.value = false
  const ticket = takeLoadTicket('more', loadNow())
  /** 要求を出したあとに、なるほど・消すの成功が確定した：続きの返事は使わず、先頭から読み直す（必須 1） */
  let redo = false
  try {
    const page = await fetchPage(before)
    const v = judgeReply(ticket, loadNow())
    if (v === 'use') {
      const seen = new Set(rows.value.map((r) => r.id))
      for (const it of page.items) {
        if (seen.has(it.id)) continue // 同じコツの番号が 2 回出たら 1 つ
        seen.add(it.id)
        rows.value.push(it)
      }
      nextBefore.value = page.nextBefore
    } else if (v === 'redo') redo = true
    // userChanged（一覧は人が変わったので読み直している）・left・superseded：混ぜない
  } catch {
    // 札切れ：続きの読み込みが札切れ（SessionExpiredError）になると、session がログアウトの状態にして、いまの人が null になる。すると下の judgeReply は
    // 「人が変わった」（userChanged）を返し、ここでは何も混ぜない。先頭からの読み直しは watch(me) が行う（ログインなしで読み直す。2.1 節の「読み進め」の札切れ）。
    // ログアウトの窓（ログアウトを押したあと）に届いた札切れも同じ
    const v = judgeReply(ticket, loadNow())
    if (v === 'use') moreFailed.value = true // すでに出した行は消さない
    else if (v === 'redo') redo = true
  } finally {
    if (alive && ticket.listGen === listGen) {
      moreLoading.value = false
      // 押した時点の印の控えを渡す（推奨 1：読み直し直しで「もっと見る」が消えたら、loadHead の行き先＝見出しへ）
      if (redo) void loadHead({ ticket: focusTicket })
    }
  }
  // 印：「もっと見る」が消えた（最後のページ）・「もう一度読む」が消えたときは、足した最初の行へ。また失敗なら出し直した「もう一度読む」へ
  await nextTick()
  if (!alive || ticket.listGen !== listGen) return
  const added = rows.value[firstNew]
  focusAfter(focusTicket, moreFailed.value ? retryBtn() : added ? rowEl(added.id) : headingEl.value)
}

// ---------------------------------------------------------------- 印（フォーカス）の行き先（C3）
const rowEl = (id: number) => sectionEl.value?.querySelector<HTMLElement>(`[data-testid="tip-${id}"]`) ?? null
/** 行の中の最初のボタン（なければ行そのもの。行は tabindex="-1"） */
const rowTarget = (id: number) => {
  const el = rowEl(id)
  return el?.querySelector<HTMLElement>('button') ?? el
}
/** 行を外したあとの印の行き先：次の行 → 前の行 → 見出し */
function neighborOf(index: number): () => HTMLElement | null {
  return () => {
    const next = rows.value[index] ?? rows.value[index - 1]
    return next ? rowTarget(next.id) : headingEl.value
  }
}

// ---------------------------------------------------------------- なるほど（PUT 付ける・DELETE 外す。返事は 204）
const shownPressed = (r: Row) => sendingOf(r) ?? r.thankedByMe
const shownCount = (r: Row) => {
  const s = sendingOf(r)
  return s !== null ? nextThanksCount(r.thanks, r.thankedByMe, s) : r.thanks
}

/** なるほどの 404 のあと、コツの一覧を 1 回読み直して、何が消えたかを決める（2026-11-22 にユーザーが A で決定） */
async function judgeGone(tipId: number): Promise<'tipGone' | 'recipeGone' | 'unknown' | 'alive' | 'expired'> {
  try {
    const page = await fetchPage(null)
    return page.items.some((r) => r.id === tipId) ? 'alive' : 'tipGone'
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return 'recipeGone'
    // 判定の読み直しが札切れ：「確かめられなかった」に握りつぶさず、呼んだ側が judgeExpiry で行き先を決める（本物の札切れ＝ログイン画面・窓・別の人＝無視・同じ人が残る＝結果が分からない）
    if (e instanceof SessionExpiredError) return 'expired'
    return 'unknown'
  }
}

async function toggleThanks(row: Row) {
  if (sendingOf(row) !== null || row.gone || row.mine) return // 送っている間（読み直した行も。2 回押しは 1 回目だけ送る）
  const userId = me()
  if (userId === null) {
    // ログインなし：ログイン画面へ（戻る先は同じレシピ）。ログイン後に自動では付けない
    void cs.goLogin()
    return
  }
  const putting = !row.thankedByMe
  const tipId = row.id
  const ticket = takeFocusTicket()
  setAlert('', null)
  const mark: Sending = { putting, userId }
  thanksSending.set(tipId, mark)
  const loadTicket = takeLoadTicket('action', loadNow())
  try {
    // 台帳を通して送る（docs/change-ledger.md の 3 節 toggleThanks）。返事をいまの一覧に当てるとき（judgeReply が use）は、この欄はその合図を受けない
    await write(cs, { road: 'toggleThanks', id: rid }, putting ? 'PUT' : 'DELETE', `/api/tips/${tipId}/thanks`, { auth: true }, () =>
      judgeReply(loadTicket, loadNow()) === 'use' ? reader.token : null,
    )
    // 成功（204）：いまの一覧の同じ番号の行で確定する（読み直していても当てる。必須 1）。nextThanksCount は、読み直しの時点で
    // すでに付いていた・外れていた行の数を変えないので、読み直しが返事の前でもあとでも数がずれない。
    // 離れた・人が変わったあとは何もしない（離れた画面に一言も出さない。2026-11-22 に A で決定）
    if (judgeReply(loadTicket, loadNow()) === 'use') {
      const r = rows.value.find((x) => x.id === tipId)
      if (r) {
        r.thanks = nextThanksCount(r.thanks, r.thankedByMe, putting)
        r.thankedByMe = putting
      }
      // 成功が確定した：いま読み直している返事（成功より古いかもしれない）は使わせない（必須 1。行がなくても数える）
      confirmSuccess()
    }
  } catch (e) {
    await thanksFailed(e, { putting, tipId, ticket, loadTicket })
  } finally {
    // 印を外す（失敗は押す前＝いまの一覧の行の確かな値で見える）。あとから同じ番号に付いた印（新しい人の送信）は外さない
    // reactive の Map は値を包んで返すので、元の印（toRaw）で比べる
    if (toRaw(thanksSending.get(tipId)) === mark) thanksSending.delete(tipId)
  }
}

async function thanksFailed(e: unknown, c: { putting: boolean; tipId: number; ticket: FocusTicket; loadTicket: LoadTicket }) {
  /** いまの一覧の同じ番号の行（読み直していても当てる。必須 1） */
  const rowNow = () => rows.value.find((x) => x.id === c.tipId)
  const left = (kind: ThanksLeftKind) => cs.flash.show(thanksLeftMessage(kind, c.putting, title), 'error')
  if (e instanceof SessionExpiredError) {
    // 取り直しもだめだった（session はログアウトの状態にした）。別の人・同じ人がログインし直していたら、返事は混ぜない（一覧は先頭から読み直している）
    // あえて直接見る（judgeReply を通さない）：札切れのあとに、ほかの人がログインしているかを見る。judgeReply の userChanged
    // （札を取った人と、いまの人がちがう）とは別の意味（ログアウトの状態になったときだけ、ログイン画面へ移る）
    // さらに、ログアウトを押したあと（明示のログアウトの通し番号が進んだ。窓の中でも）の札切れは、ログイン画面へ動かさず一言も出さない
    // （judgeExpiry の ignore）。同じ人がまだログイン中（unsure＝別のタブで取り直された）は、送れたか分からないので、下の「結果が分からない」と同じ扱い
    // （押す前の状態と数に戻し、「分かりません」の一言。ログイン画面へは動かさず、送り直さない。黙って使われない操作にしない）
    const x = judgeExpiry(c.loadTicket, loadNow())
    if (x === 'ignore') return
    if (x === 'login') {
      // 離れた画面の本物の札切れは、動かさず一言も出さない（設計書 2.2 節の作りたい・定番と同じ。移った先の画面を動かさない）
      if (alive) await cs.goLogin() // 戻る先は同じレシピ。ログイン後に自動では付けない
      return
    }
  }
  // 札の判定（tipsLoadGuard.ts）：人が変わった＝成功も失敗も、いまの画面に混ぜない（前の人の一言を出さない）。離れた＝下で種類ごとに
  const v = judgeReply(c.loadTicket, loadNow())
  if (v === 'userChanged') return
  if (e instanceof ApiError && e.status === 403) {
    // 自分のコツへの PUT（画面が mine を出し分けているので、ふつう届かない守り）：その行の mine を真にして読み直す
    if (v === 'left') return
    const r = rowNow()
    if (r) r.mine = true
    await loadHead({ ticket: c.ticket, focusTo: () => rowTarget(c.tipId) })
    return
  }
  if (e instanceof ApiError && e.status === 404) {
    // コツかレシピがない（返事では見分けられない）：一覧を 1 回読み直して判定する
    const judgeTicket = takeLoadTicket('judge', loadNow())
    const verdict = await judgeGone(c.tipId)
    if (verdict === 'expired') {
      // 判定の読み直しが札切れ（なるほどの返事の札切れと同じ行き先。離れた画面で本物の札切れなら、動かさず一言も出さない）
      const x = judgeExpiry(c.loadTicket, loadNow())
      if (x === 'ignore') return
      if (x === 'login') {
        if (alive) await cs.goLogin()
        return
      }
      if (judgeReply(judgeTicket, loadNow()) === 'left') left('unsure')
      else setAlert(thanksUnsure(c.putting), c.tipId) // 同じ人が残る：判定できなかった＝なるほどの結果が分からない（押し直せる）
      return
    }
    const jv = judgeReply(judgeTicket, loadNow())
    if (jv === 'userChanged') return
    if (jv === 'left') {
      left(verdict === 'tipGone' ? 'tipGone' : verdict === 'recipeGone' ? 'recipeGone' : 'unsure')
      return
    }
    if (verdict === 'recipeGone') {
      // レシピごと消えた：コツの欄を「このレシピは削除されました」に置きかえる。古い一覧への返事も、もう混ぜない（世代を進める）。
      // 読み込み中の先頭からの読み込みは、その終わりに headLoading を戻す（latestHead。任意 2）
      listGen++
      rows.value = []
      nextBefore.value = null
      moreLoading.value = false
      moreFailed.value = false
      phase.value = 'recipeGone'
      await nextTick()
      focusAfter(c.ticket, goneBox.value)
    } else if (verdict === 'tipGone') {
      // コツだけ消えた：その行を 1 行に置きかえる（黙って行を消さない）。押したボタンが消えるので、印はその行へ
      // 読み直した一覧にその行がなければ（もう消えたあとの一覧）、行には何もしない
      const r = rowNow()
      if (r) r.gone = true
      confirmSuccess() // コツだけ消えていた 404 の確定も、読み直しの古い返事で行を戻させない
      await nextTick()
      focusAfter(c.ticket, rowEl(c.tipId))
    } else if (verdict === 'unknown') {
      setAlert(THANKS_CHECK_FAIL, c.tipId) // 読み直しも失敗した
    } else {
      setAlert(thanksUnsure(c.putting), c.tipId) // 読み直したらコツがあった（404 と食いちがう）：分からないとして、押し直せるようにする
    }
    return
  }
  // 結果が分からない（通信切れ・時間切れ・読めない返事・code のない 4xx）と、確かな失敗（設計書は分けない）：押す前の状態と数に戻す
  if (v === 'left') {
    left('unsure')
    return
  }
  setAlert(thanksUnsure(c.putting), c.tipId)
}

// ---------------------------------------------------------------- 自分のコツを消す（DELETE /api/cooks/{cookId}/tip。確認の質問はしない）
async function removeTip(row: Row) {
  if (isDeleting(row) || !row.mine || row.cookId === null) return // 送っている間（読み直した行も。2 回押しは 1 回だけ送る）
  const userId = me()
  if (userId === null) {
    void cs.goLogin()
    return
  }
  const tipId = row.id
  const cookId = row.cookId
  const ticket = takeFocusTicket()
  setAlert('', null)
  const mark = { userId }
  deletingIds.set(tipId, mark)
  /**
   * 行を外して一言（成功と、すでに消えていた 404 は、同じ状態に落ち着く）。印は次の行へ。
   * 読み直していても、いまの一覧の同じ番号の行を外す（必須 1：外さないと「コツを消しました」と出るのに行が残る）。行がもうなければ一言だけ
   */
  const drop = async (text: string, kind: 'done' | 'notice') => {
    const i = rows.value.findIndex((r) => r.id === tipId)
    if (i >= 0) rows.value.splice(i, 1)
    confirmSuccess() // 消すの成功・404 の確定：いま読み直している返事（消した行がまだある古い中身かもしれない）は使わせない
    cs.flash.show(text, kind)
    await nextTick()
    focusAfter(ticket, neighborOf(Math.max(i, 0))())
  }
  const loadTicket = takeLoadTicket('action', loadNow())
  try {
    // 台帳を通して送る（3 節 deleteTip）。返事をいまの一覧に当てるときは、この欄はその合図を受けない
    await write(cs, { road: 'deleteTip', id: rid }, 'DELETE', `/api/cooks/${cookId}/tip`, { auth: true }, () =>
      judgeReply(loadTicket, loadNow()) === 'use' ? reader.token : null,
    )
    if (judgeReply(loadTicket, loadNow()) !== 'use') return // 離れた・人が変わった：いまの画面に混ぜない（離れた画面にも成功の一言は出さない）
    await drop(TIP_DELETED, 'done')
  } catch (e) {
    if (e instanceof SessionExpiredError) {
      // あえて直接見る（judgeReply を通さない）：札切れのあとに、ほかの人がいるかを見る（なるほどの返事と同じ。userChanged とは別の意味）
      // ログアウトを押したあとの札切れ（通し番号が進んだ）も、ここで何もしない（judgeExpiry の ignore）
      // 同じ人がまだログイン中（unsure）は、消せたか分からない：下の「結果が分からない」と同じ扱い（行は残り、「もう一度押せます」の一言）
      const x = judgeExpiry(loadTicket, loadNow())
      if (x === 'ignore') return
      if (x === 'login') {
        if (alive) await cs.goLogin() // 離れた画面の本物の札切れは、動かさず一言も出さない（なるほどと同じ）
        return
      }
    }
    const v = judgeReply(loadTicket, loadNow())
    if (v === 'userChanged') return // 人が変わった：いまの画面に混ぜない
    const gone = e instanceof ApiError && e.status === 404
    if (v === 'left') {
      // 離れた画面（2026-11-23 にユーザーが A で決定）：すでに消えていた 404 は一言なし（成功と同じ状態に落ち着く）。
      // 分からない・失敗だけ、移った先に一言（なるほどと同じ考え方）
      if (!gone) cs.flash.show(deleteLeftMessage(title), 'error')
      return
    }
    if (gone) await drop(TIP_ALREADY_GONE, 'notice')
    else setAlert(TIP_DELETE_UNSURE, tipId) // 行を残す（もう一度押せる）
  } finally {
    if (toRaw(deletingIds.get(tipId)) === mark) deletingIds.delete(tipId)
  }
}
</script>

<template>
  <section ref="sectionEl" class="tips-section" data-testid="tips-section" :aria-labelledby="headingId" :aria-busy="phase === 'loading' ? 'true' : undefined">
    <!-- tabindex="-1"：押したボタンが消えたとき（もう一度読む・消す）、印をここへ移せるように（Tab の順には入れない。C3） -->
    <h2 :id="headingId" ref="headingEl" tabindex="-1">{{ TIPS_HEADING }}</h2>
    <p v-if="alertText" class="banner banner-error" role="alert">{{ alertText }}</p>

    <p v-if="phase === 'recipeGone'" ref="goneBox" class="banner banner-notice" tabindex="-1">{{ TIPS_RECIPE_GONE }}</p>
    <template v-else-if="phase === 'error'">
      <p class="banner banner-notice">{{ TIPS_LOAD_FAIL }}</p>
      <button type="button" class="btn btn-block" data-retry @click="retryHead">{{ TIPS_RETRY }}</button>
    </template>
    <template v-else-if="phase === 'ready'">
      <p v-if="rows.length === 0" class="muted">{{ TIPS_EMPTY }}</p>
      <ul v-else class="tips-list">
        <!-- tabindex="-1"：消えたコツの 1 行・外した行の次の行へ、印を移せるように -->
        <li v-for="r in rows" :key="r.id" :data-testid="`tip-${r.id}`" class="tip-row" tabindex="-1">
          <p v-if="r.gone" class="muted">{{ TIP_ROW_GONE }}</p>
          <template v-else>
            <!-- 作者の表示名は、ユーザーの画面（3-6）へのリンク。番号の形が外れていればリンクにしない -->
            <RouterLink v-if="r.authorId !== null" :to="`/users/${r.authorId}`" class="muted author-link"><UserText tag="span" :text="r.authorName" /></RouterLink>
            <UserText v-else :text="r.authorName" class="muted" />
            <!-- ユーザーが書いた文：改行を残し、長い英数字を折り返す（共通の部品。C7） -->
            <UserText :data-testid="`tip-body-${r.id}`" :text="r.body" />
            <div class="tip-actions">
              <template v-if="r.mine">
                <!-- 自分のコツ：なるほどは押せない。数は文字だけ。代わりに「消す」（送っている間は aria-disabled。disabled にすると印が先頭へ飛ぶ） -->
                <span :data-testid="`tip-count-${r.id}`" class="tip-count">{{ thanksButtonName(r.thanks) }}</span>
                <button
                  v-if="r.cookId !== null"
                  type="button"
                  class="btn"
                  :data-testid="`tip-delete-${r.id}`"
                  :aria-disabled="isDeleting(r) ? 'true' : undefined"
                  @click="removeTip(r)"
                >
                  {{ TIP_DELETE }}
                </button>
              </template>
              <!-- 他人のコツ：押しボタン（aria-pressed）。押した状態は 緑の塗り・✓ の字・太字でも分かる（色だけに頼らない。style.css の .tip-thanks） -->
              <button
                v-else
                type="button"
                class="btn tip-thanks"
                :data-testid="`tip-thanks-${r.id}`"
                :aria-pressed="shownPressed(r) ? 'true' : 'false'"
                :aria-disabled="sendingOf(r) !== null ? 'true' : undefined"
                @click="toggleThanks(r)"
              >
                {{ thanksButtonName(shownCount(r)) }}
              </button>
            </div>
          </template>
        </li>
      </ul>
      <template v-if="moreFailed">
        <p class="banner banner-notice">{{ TIPS_MORE_FAIL }}</p>
        <button type="button" class="btn btn-block" data-retry @click="more">{{ TIPS_RETRY }}</button>
      </template>
      <button v-else-if="nextBefore !== null" type="button" class="btn btn-block" data-testid="tips-more" :aria-disabled="moreLoading || headLoading ? 'true' : undefined" @click="more">
        {{ moreLoading || headLoading ? MINE_LOADING : TIPS_MORE }}
      </button>
      <!-- 一覧の下に、いつでも（0 件でも）：先頭から読み直す。読んでいる間は aria-disabled（disabled にすると印が先頭へ飛ぶ） -->
      <button type="button" class="btn btn-block" data-testid="tips-reload" :aria-disabled="headLoading ? 'true' : undefined" @click="reloadHead">
        {{ headLoading ? MINE_LOADING : TIPS_RELOAD }}
      </button>
    </template>
  </section>
</template>
