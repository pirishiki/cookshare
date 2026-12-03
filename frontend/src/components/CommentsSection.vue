<script setup lang="ts">
// コメントの欄（3-4。docs/screen-design-social.md の 2 節「一覧」「書く」「書きかけの預かり」・SC119・SC120・SC122）。消すは手順 12。
// 名前（data-testid）の一覧の本体は src/testing/commentsScenes.ts の先頭。文言は socialText.ts と mineText.ts・draft.ts の定数だけを使う。
// 読み方 × 結果 × 状況 × 順番の全マスは src/comment-list-matrix.test.ts、書くの全マスは src/comments-matrix.test.ts
// （設計書の表と 1 マスずつ突き合わせてある）。預かりの計画は commentPlan.ts、当てはめは commentExec.ts（ここで預かりを直接書かない）。
// 返事が来たときの確かめ（C2）は、みんなのコツと同じく src/tipsLoadGuard.ts の judgeReply・judgeExpiry だけが決める。ここは理由ごとの動きだけを書く。
// 部品は詳細の recipe.id ごとに作り直される（DetailView の :key）ので、別のレシピへ移る（A→B→A）と古い部品は外れ、alive が偽になる。
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { useCookShare } from '../context'
import { ApiError, NetworkError, SessionExpiredError } from '../session'
import { focusAfter, takeFocusTicket, type FocusTicket } from '../focus'
import { judgeExpiry, judgeReply, takeLoadTicket, type LoadNow } from '../tipsLoadGuard'
import { localDateTime } from '../format'
import { isUncertain } from '../saveError'
import { checkCommentText, cleanText, cpLen } from '../validate'
// 出した赤い理由は、打って直したら消す（押し直すまで残さない。errorsOnEdit.ts）
import { recheckOnInput, lateError, lateDropped, LATE_DROPPED } from '../errorsOnEdit'
import { planComment, type CommentEventKind, type CommentNow } from '../commentPlan'
import { applyCommentPlan, type CommentExecResult } from '../commentExec'
import { announceCommentDeleted, commentDeleted, commentDeleting, commentInflights, type CommentDone, type CommentInflight } from '../commentInflight'
import { PENDING_NOT_STORED } from '../draft'
import UserText from './UserText.vue'
import { write } from '../changeLedger'
import {
  COMMENTS_HEADING,
  COMMENTS_EMPTY,
  COMMENTS_LOAD_FAIL,
  COMMENTS_RECIPE_GONE,
  COMMENT_LOGIN,
  COMMENT_RESEND,
  COMMENT_SUBMIT,
  COMMENT_UNSURE,
  COMMENT_WRITE_GONE,
  COMMENT_DELETE,
  COMMENT_DELETE_CONFIRM,
  COMMENT_DELETE_NO,
  COMMENT_DELETE_OTHER,
  COMMENT_DELETE_UNSURE,
  COMMENT_DELETE_YES,
  commentDeleteLeftMessage,
  commentDifferent,
  commentLeftMessage,
  commentLength,
} from '../socialText'
import { MINE_MORE, MINE_MORE_FAIL, MINE_RETRY, MINE_RELOAD, MINE_LOADING } from '../mineText'

const props = defineProps<{ recipe: { id: number; title: string } }>()

const cs = useCookShare()
const route = useRoute()
const rid = props.recipe.id
const title = props.recipe.title
const me = () => cs.session.state.user?.id ?? null
let alive = true
onBeforeUnmount(() => {
  alive = false
  // 送る前・送っている間に離れる（別の画面へ移る・ログイン画面へ・開き直し）：書きかけを預かりに書く（決まりの「離れる・隠れる」）
  stash('leave', 'navigating')
  window.removeEventListener('pagehide', onPageHide)
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
// 本物のブラウザの再読み込み・タブを閉じるときは、部品が外れる前に画面が消えるので、pagehide でも書く
const onPageHide = () => stash('pagehide', 'none')
window.addEventListener('pagehide', onPageHide)
// スマホでアプリを切りかえたあと OS がタブを殺すときは pagehide が来ないことがあるので、隠れた時点でも書く（作ってみたと同じ）
const onVisibilityChange = () => {
  if (document.visibilityState === 'hidden') stash('hidden', 'none')
}
document.addEventListener('visibilitychange', onVisibilityChange)
const uid = Math.random().toString(36).slice(2, 8)
const headingId = `comments-heading-${uid}`

/** 1 行。mine は「削除」を出すかに使う（手順 12） */
/** authorId は、作者の名前を /users/{id} へのリンクにするための番号（3-6。1 以上の整数でなければ null＝リンクにしない） */
type Row = { id: number; authorName: string; authorId: number | null; body: string; createdAt: string; mine: boolean }
type Page = { items: Row[]; nextBefore: number | null }

const phase = ref<'loading' | 'ready' | 'error' | 'recipeGone'>('loading')
const rows = ref<Row[]>([])
const nextBefore = ref<number | null>(null)
const moreLoading = ref(false)
const moreFailed = ref(false)

const sectionEl = ref<HTMLElement | null>(null)
const headingEl = ref<HTMLElement | null>(null)
const goneBox = ref<HTMLElement | null>(null)

// ---------------------------------------------------------------- 返事の形（読めない返事を「0 件」に見せない。api-design-stage3.md の 6 節「読む」）
const isPosInt = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 1
class Unreadable extends Error {}
function readRow(x: unknown): Row {
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw new Unreadable()
  const o = x as Record<string, unknown>
  const au = o.author as Record<string, unknown> | null
  if (!isPosInt(o.id) || !au || typeof au !== 'object' || typeof au.displayName !== 'string') throw new Unreadable()
  if (typeof o.body !== 'string' || typeof o.createdAt !== 'string' || typeof o.mine !== 'boolean') throw new Unreadable()
  return { id: o.id, authorName: au.displayName, authorId: isPosInt(au.id) ? au.id : null, body: o.body, createdAt: o.createdAt, mine: o.mine }
}
function readPage(data: unknown): Page {
  if (!data || typeof data !== 'object') throw new Unreadable()
  const d = data as Record<string, unknown>
  // 続きの目印は数（最後の件の番号）か null（コツの文字の目印とちがう）
  if (!Array.isArray(d.items) || !(d.nextBefore === null || isPosInt(d.nextBefore))) throw new Unreadable()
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
async function fetchPage(before: number | null): Promise<Page> {
  const q = before === null ? '' : `?before=${before}`
  const { data } = await cs.session.call('GET', `/api/recipes/${rid}/comments${q}`, { auth: true })
  return readPage(data)
}

// ---------------------------------------------------------------- 先頭から読む
/** 先頭から読み直すたび・欄を置きかえるたびに増やす。古い一覧への返事（続き）を、いまの一覧に混ぜない */
let listGen = 0
/** いまの一覧（読んでいる途中のものも）を、だれとして読んだか。人が変わったら先頭から読み直す */
let listUser: number | null = me()
const headLoading = ref(false)
/**
 * 書く・消すの成功の通し番号（みんなのコツの successSeq と同じ決まり。screen-design-social.md の 2 節「書く・消すの成功と、一覧の読み直しが重なったとき」）。
 * 書く・消すの成功を画面に当てるたびに進める。読み直しの返事は、要求を出した時点の番号とちがえば捨てて読み直し直す（judgeReply の redo）
 */
let successSeq = 0
const confirmSuccess = () => {
  successSeq++
}
const loadNow = (): LoadNow => ({ alive, listGen, successSeq, user: me(), logoutSeq: cs.session.state.logoutSeq })
/** いちばん新しく始めた先頭からの読み込みの番号。headLoading を戻すのは、この読み込みの終わりだけ */
let latestHead = 0

/** 先頭から読む（開いたとき・「もう一度読む」・「先頭から読み直す」・人が変わった・読み直し直し）。ticket は押した時点の印の控え（C3） */
async function loadHead(opts: { ticket?: FocusTicket } = {}) {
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
    } else if (v === 'redo') after = 'redo'
    // userChanged：前の人の mine を出さない（下の finally が読み直す）。left・superseded：何もしない
  } catch (e) {
    // 札切れ＝取り直してもだめで、ログアウトの状態になった（いまの人が null）：読み直しを繰り返さない。
    // 取り直しの間に別の人がログインしたときは札切れにせず「人が変わった」として、その人で先頭から読み直す（みんなのコツと同じ）
    const expired = e instanceof SessionExpiredError && me() === null
    const v = judgeReply(ticket, loadNow(), { expired })
    if (v === 'use') {
      if (expired) after = 'expired'
      rows.value = []
      nextBefore.value = null
      // 一覧の 404 は、レシピが消えた（コメントの欄だけ置きかえる）。ほかは読めない・通信切れ・時間切れ
      phase.value = e instanceof ApiError && e.status === 404 ? 'recipeGone' : 'error'
    } else if (v === 'redo') after = 'redo'
  } finally {
    if (myHead === latestHead) headLoading.value = false
    if (alive && gen === listGen) {
      if (after === 'expired') listUser = me()
      else if (me() !== listUser) void loadHead(opts)
      else if (after === 'redo') void loadHead(opts)
    }
  }
  if (!alive || gen !== listGen) return
  await nextTick()
  if (opts.ticket) {
    const target = phase.value === 'error' ? retryBtn() : phase.value === 'recipeGone' ? goneBox.value : headingEl.value
    focusAfter(opts.ticket, target)
  }
}
void loadHead()

// 人が変わった（別の人でログイン・ログアウト）：先頭から読み直す。前の人の行（mine の「削除」）を、読み直しの返事が届くまで出さない
watch(me, (id) => {
  if (!alive || id === listUser) return
  rows.value = []
  nextBefore.value = null
  moreLoading.value = false
  moreFailed.value = false
  phase.value = 'loading'
  if (headLoading.value) return
  void loadHead()
})

const retryBtn = () => sectionEl.value?.querySelector<HTMLElement>('[data-retry]') ?? null
/** 「もう一度読む」（最初の読み込みの失敗のあと）と「先頭から読み直す」：読んでいる間は押せない（2 回押しは 1 回） */
function reloadHead() {
  if (headLoading.value) return
  void loadHead({ ticket: takeFocusTicket() })
}

// ---------------------------------------------------------------- 続き（もっと見る）
async function more() {
  // 先頭から読み直している間も押せない（読み直しの前の一覧の目印で続きを読むと、コメントが抜ける）
  if (headLoading.value || moreLoading.value || nextBefore.value === null || phase.value !== 'ready') return
  const before = nextBefore.value
  const focusTicket = takeFocusTicket()
  const firstNew = rows.value.length
  moreLoading.value = true
  moreFailed.value = false
  const ticket = takeLoadTicket('more', loadNow())
  /** 要求を出したあとに、書く・消すの成功が確定した：続きの返事は使わず、先頭から読み直す */
  let redo = false
  /** 続きの 404（読んでいる間にレシピが消えた）：欄を置きかえる */
  let gone = false
  try {
    const page = await fetchPage(before)
    const v = judgeReply(ticket, loadNow())
    if (v === 'use') {
      const seen = new Set(rows.value.map((r) => r.id))
      for (const it of page.items) {
        if (seen.has(it.id)) continue // 同じ番号が 2 回出たら 1 つ
        seen.add(it.id)
        rows.value.push(it)
      }
      nextBefore.value = page.nextBefore
    } else if (v === 'redo') redo = true
    // userChanged（watch(me) が読み直している）・left・superseded：混ぜない
  } catch (e) {
    // 札切れは、session がログアウトの状態にして、いまの人が null になる＝judgeReply が userChanged を返し、ここでは何も混ぜない
    // （先頭からの読み直しは watch(me) が行う。みんなのコツと同じ）
    const v = judgeReply(ticket, loadNow())
    if (v === 'use') {
      if (e instanceof ApiError && e.status === 404) gone = true
      else moreFailed.value = true // すでに出した行は消さない
    } else if (v === 'redo') redo = true
  } finally {
    if (alive && ticket.listGen === listGen) {
      moreLoading.value = false
      if (gone) {
        // 欄を置きかえる。古い一覧への返事も、もう混ぜない（世代を進める）
        listGen++
        rows.value = []
        nextBefore.value = null
        phase.value = 'recipeGone'
      } else if (redo) void loadHead({ ticket: focusTicket })
    }
  }
  await nextTick()
  if (!alive || (ticket.listGen !== listGen && !gone)) return
  if (gone) {
    focusAfter(focusTicket, goneBox.value)
    return
  }
  // 印：「もっと見る」が消えた（最後のページ）・「もう一度読む」が消えたときは、足した最初の行へ。また失敗なら出し直した「もう一度読む」へ
  const added = rows.value[firstNew]
  focusAfter(focusTicket, moreFailed.value ? retryBtn() : added ? rowEl(added.id) : headingEl.value)
}

const rowEl = (id: number) => sectionEl.value?.querySelector<HTMLElement>(`[data-testid="comment-${id}"]`) ?? null

// ================================================================ 書く（手順 11。screen-design-social.md の 2 節「書く」「書きかけの預かり」）
const store = cs.comments
const text = ref('')
const fieldError = ref('')
/** 帯（role="alert"）。unsure＝結果が分からない（「もう一度送る」を出す） */
const band = ref<{ lines: string[]; unsure: boolean } | null>(null)
const count = computed(() => commentLength(cpLen(cleanText(text.value))))
// 番号札は、画面に持たない：いつも預かり（store）の札が本体（送る直前に預け、返事の後始末が札を捨てる・新しくする）。
// 画面に写しを持つと、送っている間に離れて戻った画面（S31）などで、古い写しが届いたかもしれない札と食いちがう
/**
 * この画面が送っている（自分で送った・送っている間に離れて戻って引き継いだ＝S31）記録。なければ null。
 * sending は「コメントする」を押せないかを画面に出すための写し
 */
let sendingRec: CommentInflight | null = null
const sending = ref(false)
function setSending(rec: CommentInflight | null) {
  sendingRec = rec
  sending.value = rec !== null
}
/** 欄を書いている人（最後にログインしていた人）。ログアウトしたあとも、預かりの持ち主として残す */
let writer: number | null = me()
/** ログアウトして欄を空にしたか。そのあとの返事の後始末では、ログアウトのときに預けた文を「欄」として比べる（決まりの「軸の意味」） */
let fieldGone = false
let loggedOutField = ''
const fieldNow = () => (fieldGone ? loggedOutField : text.value)

/** 預かりに書けなかったときの伝え方（作ってみたと同じ）：now＝いまの画面・navigating＝移った先・login＝ログイン画面とその先・none＝出せない（pagehide） */
type NotStored = 'now' | 'navigating' | 'login' | 'none'
function reportNotStored(how: NotStored) {
  if (how === 'none') return
  if (how === 'login') cs.flash.show(PENDING_NOT_STORED, 'error', { navigating: true, navs: 2 })
  else if (how === 'navigating') cs.flash.show(PENDING_NOT_STORED, 'error', { navigating: true })
  else cs.flash.show(PENDING_NOT_STORED, 'error')
}

/**
 * 預かりを書く所は、ここだけ：出来事といまの状態を planComment に渡し、返ってきた計画を applyCommentPlan で置き場に当てはめる。
 * owner＝欄を書いた人（置き場の持ち主）。person＝いまログインしている人が、その人と比べてどうか。field＝比べる欄の文。
 * fieldAs は、欄の比べを上書きするときだけ（S32：届いていた本文がちがう 200 は「打ち足した」と同じに扱う）
 */
function run(
  ev: CommentEventKind,
  o: { owner: number; person: CommentNow['person']; field: string; rec: CommentInflight | null; sentBefore?: boolean; how: NotStored; fieldAs?: CommentNow['field'] },
): CommentExecResult {
  const r = store.read(o.owner, rid)
  // 「送った文と同じ」は、送っている間は送った文、送っていないときは預かりの文と比べる（打ったままの字で）
  const compareTo = o.rec ? o.rec.sentBody : r.state === 'entry' ? r.entry.body : null
  const field: CommentNow['field'] = o.fieldAs ?? (cleanText(o.field) === '' ? 'empty' : compareTo !== null && o.field === compareTo ? 'same' : 'more')
  const pending: CommentNow['pending'] = r.state === 'entry' ? (r.entry.sent ? 'sent' : 'unsent') : r.state
  const p = planComment(ev, { sending: o.rec !== null, pending, field, person: o.person })
  const res = applyCommentPlan(store, p, {
    userId: o.owner,
    recipeId: rid,
    // 預かりの札を書き直すときは、預かりにある札を使う（預かりがなければ、計画は新しい札を求める）
    key: r.state === 'entry' ? r.entry.key : null,
    sendingKey: o.rec?.key ?? null,
    sentBefore: o.sentBefore ?? false,
    field: o.field,
    sentBody: o.rec?.sentBody ?? '',
  })
  for (const n of res.notices) {
    if (n === PENDING_NOT_STORED) reportNotStored(o.how)
    else cs.flash.show(n, 'notice')
  }
  return res
}

/** 離れる・ページが隠れる・見えなくなる：いまの欄を預ける（ログアウトのあとは、ログアウトのときに預けてあるので何もしない） */
function stash(ev: 'leave' | 'pagehide' | 'hidden', how: NotStored) {
  const u = me()
  if (u === null || fieldGone) return
  run(ev, { owner: u, person: 'same', field: text.value, rec: sendingRec, how })
}

// 打つ：預かりがあれば、その場で書き直す（ブラウザが落ちても打った分が残る）。送っている間は何もしない（計画が決める）
watch(text, () => {
  const u = me()
  if (u === null || fieldGone) return
  run('type', { owner: u, person: 'same', field: text.value, rec: sendingRec, how: 'now' })
})

/** 開いたとき・ログインしたとき：預かりから欄に戻す（壊れた・別の人のものは捨てて一言） */
function mountEvent(ev: 'open' | 'loginSame' | 'loginOther', u: number) {
  const res = run(ev, { owner: u, person: 'same', field: '', rec: null, how: 'now' })
  if (res.restored) text.value = res.restored.body // 札は預かりに残っている（送るとき預かりの札で送る）
}

/**
 * 送っている間に離れて戻った（A→B→A。S31）：同じ人が送っている最中なら、その記録を引き継ぐ。
 * 返事が来るまで押せない。送った画面の返事の後始末は、この画面の欄で決める（rec.field を差しかえる）。
 * 返事のあと（札は預かりの後始末が決めてある）、成功なら一覧を先頭から読み直して、欄が送った文と同じなら空にする
 */
function adopt(rec: CommentInflight) {
  setSending(rec)
  rec.field = fieldNow
  void rec.done.then((d: CommentDone) => {
    if (!alive || sendingRec !== rec) return
    setSending(null)
    const u = me()
    if (u === null || u !== rec.user) return // 人が変わった：何も混ぜない（ログアウトのときに欄は預けて空にしてある）
    if (!d.ok) return
    if (!d.differs && text.value === rec.sentBody) text.value = ''
    confirmSuccess()
    if (!headLoading.value) void loadHead()
  })
}

{
  const u = me()
  if (u !== null) {
    mountEvent('open', u)
    const rec = commentInflights(cs).get(rid)
    if (rec && rec.user === u) adopt(rec)
  }
}

// 人が変わった（ログアウト・別の人）：前の人の欄は、預かりに書いてから空にする。ログインした人の預かりを読む（決まりの「ログイン」）
watch(me, (id, old) => {
  if (!alive) return
  if (old !== null && !fieldGone) {
    run('leave', { owner: old, person: 'same', field: text.value, rec: sendingRec, how: 'now' })
    loggedOutField = text.value
    fieldGone = true
    text.value = ''
    fieldError.value = ''
    band.value = null
  }
  if (id !== null) {
    // ログインなしで開いた画面（書いた人がまだいない）は、ログインした人が書く人
    const ev = writer === null || id === writer ? 'loginSame' : 'loginOther'
    fieldGone = false
    loggedOutField = ''
    writer = id
    mountEvent(ev, id)
  }
})

/** 書いたコメントを一覧に当てる：先頭に足す（同じ番号は 1 つ）。一覧が読めていないときは先頭から読み直す（S22） */
function addRow(row: Row) {
  // 成功が確定した：いま読み直している返事（成功より古いかもしれない）は使わせない
  confirmSuccess()
  if (phase.value === 'ready') {
    if (!rows.value.some((r) => r.id === row.id)) rows.value.unshift(row)
  } else if (phase.value === 'error' && !headLoading.value) void loadHead()
}

/** 失敗の帯・欄の下の理由（この画面にいる同じ人のときだけ）。確かな失敗は「送れませんでした」と言わず、理由だけ */
function showFailure(kind: 'bad' | 'limit' | 'gone' | 'uncertain', e: unknown, sentBody: string) {
  if (kind === 'uncertain') band.value = { lines: [COMMENT_UNSURE], unsure: true }
  else if (kind === 'gone') band.value = { lines: [COMMENT_WRITE_GONE], unsure: false }
  else if (kind === 'limit') band.value = { lines: [e instanceof ApiError && e.detail ? e.detail : `サーバーでエラーが起きました（429）`], unsure: false }
  else {
    const rest: string[] = []
    if (e instanceof ApiError) {
      for (const [k, v] of Object.entries(e.fields ?? {})) {
        // 欄があるもの（本文）は欄の下へ。欄がないもの（番号札など）は捨てずに帯へ
        // 送っている間も打てるので、理由が届いたときには文が直っていることがある。理由は送った文へのものなので、直していたら、いまの文で確かめ直す（lateError）
        if (k === 'body') {
          fieldError.value = lateError(String(v), sentBody, text.value, checkCommentText)
          // 理由を出さなかったときは、代わりの一言を帯へ（送れなかったのに何も出ない、にしない）
          if (lateDropped(String(v), fieldError.value)) rest.push(LATE_DROPPED)
        } else rest.push(String(v))
      }
      if (Object.keys(e.fields ?? {}).length === 0) rest.push(e.detail || `サーバーでエラーが起きました（${e.status}）`)
    }
    band.value = rest.length > 0 ? { lines: rest, unsure: false } : null
  }
}

/** 失敗の種類（預かりの出来事の名前）。409 は 404 と同じ（S16）。上限は 429。ほかの code のある 4xx は確かな失敗。残りは結果が分からない */
function failureKind(e: unknown): 'bad' | 'limit' | 'gone' | 'uncertain' {
  if (isUncertain(e)) return 'uncertain'
  if (e instanceof ApiError && (e.status === 404 || e.status === 409)) return 'gone'
  if (e instanceof ApiError && e.status === 429) return 'limit'
  return 'bad'
}

async function submit() {
  const userId = me()
  if (userId === null || sendingRec !== null) return // 送っている間（2 回押し・戻った画面）は送らない
  fieldError.value = ''
  const c = checkCommentText(text.value)
  if (c.error) {
    fieldError.value = c.error // 送らずに欄の下へ（サーバーと同じ文）
    return
  }
  // 「もう一度送る」は帯ごと消える：控えを取ってから帯を消し、印を「コメントする」へ（「コメントする」で押したときは、印が残るので動かさない）
  const focusTicket = takeFocusTicket()
  band.value = null
  void nextTick(() => focusAfter(focusTicket, sectionEl.value?.querySelector<HTMLElement>('[data-testid="comment-submit"]') ?? null))
  const sentBody = text.value
  // 送る前の sent（前の送信の結果が分からなかった札なら真）。サーバーが記録しなかった返事のあとは、この値に戻す
  const before = store.read(userId, rid)
  const sentBefore = before.state === 'entry' && before.entry.sent
  // 送る直前に、札と文を預ける（送っている間に閉じても、同じ札で送り直せる）。書けなくても、ここでは伝えない（作ってみたと同じ）
  // 送る札は、預けた札（預かりの札。なければ計画が新しい札を作る）
  const sentKey = run('beforeSend', { owner: userId, person: 'same', field: sentBody, rec: null, how: 'none' }).key ?? store.newKey()
  let resolveDone!: (d: CommentDone) => void
  const rec: CommentInflight = { user: userId, key: sentKey, sentBody, field: fieldNow, done: new Promise((r) => (resolveDone = r)) }
  commentInflights(cs).set(rid, rec)
  setSending(rec)
  const seq0 = cs.session.state.logoutSeq
  let done: CommentDone = { ok: false, differs: false }
  /** いまログインしている人が、送った人と比べてどうか */
  const person = (): CommentNow['person'] => {
    const u = me()
    return u === userId ? 'same' : u === null ? 'loggedOut' : 'other'
  }
  /** 返事の後始末（預かり）。欄は引き継いだ画面のものかもしれない（rec.field） */
  const settle = (ev: CommentEventKind, how: NotStored, fieldAs?: CommentNow['field']) =>
    run(ev, { owner: userId, person: person(), field: rec.field(), rec, sentBefore, how, fieldAs })
  /** この画面が、まだこの送信の画面か（離れていない・同じ人のまま） */
  const here = () => alive && me() === userId
  const end = () => {
    if (commentInflights(cs).get(rid) === rec) commentInflights(cs).delete(rid)
    if (sendingRec === rec) setSending(null)
  }
  try {
    // 台帳を通して送る（docs/change-ledger.md の 3 節 postComment。鍵はないので合図は出ない。戻った画面は commentInflight.ts が引き継ぐ＝LG6）
    const { data } = await write<{ comment?: unknown }>(cs, { road: 'postComment', id: rid }, 'POST', `/api/recipes/${rid}/comments`, {
      auth: true,
      body: { body: c.value },
      headers: { 'Idempotency-Key': sentKey },
    })
    let row: Row
    try {
      row = readRow(data)
    } catch {
      throw new NetworkError('サーバーの返事を読めませんでした') // 2xx でも読めない返事は、結果が分からない
    }
    // S32：同じ札の 200 で、届いていた本文が、いま送った文（前後を取った形）とちがう＝前の文が届いていた。欄の文は送っていない
    const differs = row.body !== c.value
    done = { ok: true, differs }
    settle('ok', 'now', differs ? 'more' : undefined)
    if (differs && person() === 'same') cs.flash.show(commentDifferent(title), 'notice')
    if (!here()) return // 離れた（成功なら一言を出さない）・人が変わった（何も混ぜない）
    if (!differs && text.value === sentBody) text.value = '' // 送っている間に打ち足した文は消さない（S10）
    addRow(row)
  } catch (e) {
    if (e instanceof SessionExpiredError) {
      // 札が切れた（取り直しもだめ）：行き先は judgeExpiry（ログイン画面へ・何もしない・結果が分からないと同じ）
      const v = judgeExpiry({ user: userId, logoutSeq: seq0 }, { user: me(), logoutSeq: cs.session.state.logoutSeq })
      if (v === 'unsure') {
        settle('uncertain', 'now')
        if (here()) showFailure('uncertain', e, sentBody)
        else if (!alive && person() === 'same') cs.flash.show(commentLeftMessage('unsure', title), 'error')
        return
      }
      settle('expired', alive && v === 'login' ? 'login' : 'now')
      if (v === 'ignore') return // ログアウトを押したあと・別の人：何も出さない（預かりは決まりのとおり書いた）
      if (!alive) {
        cs.flash.show(commentLeftMessage('failed', title), 'error') // 離れた画面の札切れは、ログイン画面へ動かさない
        return
      }
      end() // ログイン画面へ移ると部品が外れる：外れるときの預け方を「送っていない」にする
      await cs.goLogin()
      return
    }
    const kind = failureKind(e)
    settle(kind, 'now')
    if (person() !== 'same') return // 人が変わった：何も混ぜない・一言も出さない
    if (!alive) {
      cs.flash.show(commentLeftMessage(kind === 'uncertain' ? 'unsure' : 'failed', title), 'error')
      return
    }
    showFailure(kind, e, sentBody)
  } finally {
    end()
    resolveDone(done)
  }
}

// ================================================================ 消す（手順 12。screen-design-social.md の 2 節「削除」・SC121・S33）
/** 消している最中（アプリ全体で 1 つ：A→B→A で戻った画面でも押せない） */
const deleting = commentDeleting(cs)
const deletedSig = commentDeleted(cs)
/** 確認を開いている行の番号 */
const confirmingId = ref<number | null>(null)
/** 行の中の一言（403・分からない）。人ごと（人が変わったあとに前の人の一言を出さない） */
const rowMsgs = reactive(new Map<number, { user: number; text: string }>())
const isDeleting = (r: Row) => me() !== null && deleting.get(r.id) === me()
const msgOf = (r: Row) => {
  const m = rowMsgs.get(r.id)
  return m && m.user === me() ? m.text : ''
}
const deleteBtnOf = (id: number) => sectionEl.value?.querySelector<HTMLElement>(`[data-testid="comment-delete-${id}"]`) ?? null

/** 「削除」：確認を開く（消している間は何もしない）。前の一言は消す */
async function openConfirm(r: Row) {
  if (!r.mine || isDeleting(r)) return
  rowMsgs.delete(r.id)
  confirmingId.value = r.id
  await nextTick()
  sectionEl.value?.querySelector<HTMLElement>(`[data-testid="comment-confirm-yes-${r.id}"]`)?.focus()
}
/** 「やめる」：閉じて、印を「削除」へ戻す */
async function cancelConfirm(r: Row) {
  const ticket = takeFocusTicket() // 押した「やめる」は確認ごと消える
  confirmingId.value = null
  await nextTick()
  focusAfter(ticket, deleteBtnOf(r.id))
}

/**
 * 消えた行を、この画面の一覧から外す（自分で消した・離れた画面が消した・A→B→A の前の画面が消した）。
 * 成功の通し番号も進める：いま読み直している返事は、消える前の中身かもしれない（読み直し直す）
 */
let seenDeleted = deletedSig.n
watch(
  () => deletedSig.n,
  (n) => {
    const fresh = n - seenDeleted
    seenDeleted = n
    if (!alive || fresh <= 0) return
    confirmSuccess()
    if (fresh > deletedSig.ids.length) {
      // 覚えている数を超えて一度に消えた：どれが消えたか分からないので、先頭から読み直す
      if (!headLoading.value) void loadHead()
      return
    }
    const ids = new Set(deletedSig.ids.slice(-fresh))
    if (rows.value.some((r) => ids.has(r.id))) rows.value = rows.value.filter((r) => !ids.has(r.id))
  },
)

/** 確認の「消す」：DELETE /api/comments/{id}。204・404 は消えた。403・分からないは行を残して一言 */
async function removeComment(r: Row) {
  // 押した「消す」は確認ごと消える：控えは閉じる前に取り、閉じたら、その行の「削除」へ（送っている間も aria-disabled で印を受けられる）
  const focusTicket = takeFocusTicket()
  confirmingId.value = null
  const userId = me()
  if (userId === null || !r.mine || deleting.has(r.id)) return // 2 回押し・戻った画面
  const id = r.id
  deleting.set(id, userId)
  const loadTicket = takeLoadTicket('action', loadNow())
  void nextTick(() => focusAfter(focusTicket, deleteBtnOf(id)))
  /** 消えた（成功・もう消えていた）：アプリ全体に知らせる。この画面にいれば、行を外して印を隣の行（なければ見出し）へ */
  const gone = async () => {
    const i = rows.value.findIndex((x) => x.id === id)
    announceCommentDeleted(cs, id) // 下の watch がこの画面の行も外す
    if (judgeReply(loadTicket, loadNow()) !== 'use') return
    await nextTick()
    const next = rows.value[i] ?? rows.value[i - 1]
    focusAfter(focusTicket, next ? rowEl(next.id) : headingEl.value)
  }
  try {
    // 台帳を通して送る（3 節 deleteComment。鍵はないので合図は出ない。消えた合図は announceCommentDeleted のまま＝LG6）
    await write(cs, { road: 'deleteComment', id: rid }, 'DELETE', `/api/comments/${id}`, { auth: true })
    await gone()
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) {
      await gone() // もう消えている：成功と同じ（エラーを出さない）
      return
    }
    let unsure = isUncertain(e)
    if (e instanceof SessionExpiredError) {
      // 行き先は judgeExpiry（書く・みんなのコツの消すと同じ）。同じ人がまだログイン中なら、消せたか分からない
      const x = judgeExpiry(loadTicket, loadNow())
      if (x === 'ignore') return
      if (x === 'login') {
        if (alive) await cs.goLogin() // 離れた画面の本物の札切れは、動かさず一言も出さない
        return
      }
      unsure = true
    }
    const v = judgeReply(loadTicket, loadNow())
    if (v === 'userChanged') return // 人が変わった：何も出さない
    if (v === 'left') {
      if (unsure) cs.flash.show(commentDeleteLeftMessage(title), 'error') // 離れた画面：分からないときだけ、移った先に一言
      return
    }
    rowMsgs.set(id, { user: userId, text: e instanceof ApiError && e.status === 403 ? COMMENT_DELETE_OTHER : COMMENT_DELETE_UNSURE })
  } finally {
    if (deleting.get(id) === userId) deleting.delete(id)
  }
}

const loginTo = computed(() => ({ path: '/login', query: { redirect: route.fullPath } }))
const loggedIn = computed(() => cs.session.state.user !== null)
const uid2 = Math.random().toString(36).slice(2, 8)
const errorId = `comment-error-${uid2}`
</script>

<template>
  <section ref="sectionEl" class="comments-section" data-testid="comments-section" :aria-labelledby="headingId" :aria-busy="phase === 'loading' ? 'true' : undefined">
    <!-- 見出しは「コメント」だけ（数を出さない＝S3）。tabindex="-1"：押したボタンが消えたとき、印をここへ移せるように（C3） -->
    <h2 :id="headingId" ref="headingEl" tabindex="-1">{{ COMMENTS_HEADING }}</h2>

    <!-- 書く欄：一覧の上。一覧が読めない・欄が置きかわったときも出す（書いた文を見えなくしない） -->
    <div v-if="loggedIn" class="comment-form" data-testid="comment-form">
      <!-- 送っている間も打てる（readonly にしない）。名前は見出しの「コメント」 -->
      <textarea
        v-model="text"
        @input="fieldError = recheckOnInput(fieldError, ($event.target as HTMLTextAreaElement).value, checkCommentText)"
        data-testid="comment-input"
        rows="3"
        :aria-labelledby="headingId"
        :aria-invalid="fieldError ? 'true' : undefined"
        :aria-describedby="fieldError ? errorId : undefined"
      ></textarea>
      <p class="muted" data-testid="comment-count">{{ count }}</p>
      <p v-if="fieldError" :id="errorId" class="field-error" data-testid="comment-error">{{ fieldError }}</p>
      <div v-if="band" class="banner banner-error" role="alert" data-testid="comment-band">
        <p v-for="(l, i) in band.lines" :key="i" class="banner-line">{{ l }}</p>
        <!-- 結果が分からないときだけ：同じ札で送り直す（1 件のまま） -->
        <button v-if="band.unsure" type="button" class="btn" data-testid="comment-resend" :aria-disabled="sending ? 'true' : undefined" @click="submit">
          {{ COMMENT_RESEND }}
        </button>
      </div>
      <!-- 送っている間は aria-disabled（disabled にすると印が先頭へ飛ぶ）。押しても何もしない -->
      <button type="button" class="btn btn-primary btn-block" data-testid="comment-submit" :aria-disabled="sending ? 'true' : undefined" @click="submit">
        {{ COMMENT_SUBMIT }}
      </button>
    </div>
    <RouterLink v-else :to="loginTo" class="btn btn-block" data-testid="comment-login">{{ COMMENT_LOGIN }}</RouterLink>

    <p v-if="phase === 'recipeGone'" ref="goneBox" class="banner banner-notice" data-testid="comments-gone" tabindex="-1">{{ COMMENTS_RECIPE_GONE }}</p>
    <template v-else-if="phase === 'error'">
      <p class="banner banner-notice">{{ COMMENTS_LOAD_FAIL }}</p>
      <button type="button" class="btn btn-block" data-retry :aria-disabled="headLoading ? 'true' : undefined" @click="reloadHead">{{ headLoading ? MINE_LOADING : MINE_RETRY }}</button>
    </template>
    <template v-else-if="phase === 'ready'">
      <p v-if="rows.length === 0" class="muted">{{ COMMENTS_EMPTY }}</p>
      <ul v-else class="comments-list">
        <!-- tabindex="-1"：続きを読んだあと、足した最初の行へ印を移せるように -->
        <li v-for="r in rows" :key="r.id" :data-testid="`comment-${r.id}`" class="comment-row" tabindex="-1">
          <div class="comment-meta muted">
            <!-- 作者の表示名は、ユーザーの画面（3-6）へのリンク。番号の形が外れていればリンクにしない（何もない道を指さない） -->
            <RouterLink v-if="r.authorId !== null" :to="`/users/${r.authorId}`" class="author-link" :data-testid="`comment-author-${r.id}`"><UserText tag="span" :text="r.authorName" /></RouterLink>
            <UserText v-else :data-testid="`comment-author-${r.id}`" :text="r.authorName" />
            <span :data-testid="`comment-date-${r.id}`">{{ localDateTime(r.createdAt) }}</span>
          </div>
          <!-- ユーザーが書いた文：改行を残し、長い英数字を折り返す（共通の部品。C7） -->
          <UserText :data-testid="`comment-body-${r.id}`" :text="r.body" />
          <!-- 自分のコメントにだけ「削除」（作者でも他人のコメントには出さない）。消している間は aria-disabled（印が先頭へ飛ばないように） -->
          <div v-if="r.mine && loggedIn" class="comment-actions">
            <button type="button" class="btn" :data-testid="`comment-delete-${r.id}`" :aria-disabled="isDeleting(r) ? 'true' : undefined" @click="openConfirm(r)">
              {{ COMMENT_DELETE }}
            </button>
          </div>
          <div v-if="confirmingId === r.id" :data-testid="`comment-confirm-${r.id}`" class="comment-confirm" role="group" :aria-label="COMMENT_DELETE_CONFIRM">
            <p>{{ COMMENT_DELETE_CONFIRM }}</p>
            <button type="button" class="btn btn-danger" :data-testid="`comment-confirm-yes-${r.id}`" @click="removeComment(r)">{{ COMMENT_DELETE_YES }}</button>
            <button type="button" class="btn" :data-testid="`comment-confirm-no-${r.id}`" @click="cancelConfirm(r)">{{ COMMENT_DELETE_NO }}</button>
          </div>
          <p v-if="msgOf(r)" :data-testid="`comment-row-msg-${r.id}`" class="banner banner-notice" role="status">{{ msgOf(r) }}</p>
        </li>
      </ul>
      <template v-if="moreFailed">
        <p class="banner banner-notice">{{ MINE_MORE_FAIL }}</p>
        <button type="button" class="btn btn-block" data-retry @click="more">{{ MINE_RETRY }}</button>
      </template>
      <button v-else-if="nextBefore !== null" type="button" class="btn btn-block" data-testid="comments-more" :aria-disabled="moreLoading || headLoading ? 'true' : undefined" @click="more">
        {{ moreLoading || headLoading ? MINE_LOADING : MINE_MORE }}
      </button>
      <!-- 一覧の下に、いつでも（0 件でも）：先頭から読み直す。読んでいる間は aria-disabled（disabled にすると印が先頭へ飛ぶ） -->
      <button type="button" class="btn btn-block" data-testid="comments-reload" :aria-disabled="headLoading ? 'true' : undefined" @click="reloadHead">
        {{ headLoading ? MINE_LOADING : MINE_RELOAD }}
      </button>
    </template>
  </section>
</template>
