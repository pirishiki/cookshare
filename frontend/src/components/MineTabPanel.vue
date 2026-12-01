<script setup lang="ts">
// マイ記録（`/me`）の 1 つのタブの中身：「リベンジ待ち」「自分の定番」「作りたい」「物語」の一覧（第 3 段階 3-3 の ②-1・②-2。決まりの本体は docs/screen-design-stage3.md の 2.2 節
// 「マイ記録の『自分の定番』『作りたい』（`/me`）」と 2.3 節）。名前（文言・data-testid・role）の一覧の本体は src/testing/mineScenes.ts の「`/me` 側」の節。
// 文言は mineText.ts の関数・定数が返す文だけを使う。一覧・一言の全マスの表は src/mine-list-matrix.test.ts・src/mine-remove-matrix.test.ts（定番・作りたい）と
// src/mine-revenge-matrix.test.ts・src/mine-dismiss-matrix.test.ts（リベンジ待ち・物語）。
//
// タブごとに部品を 1 つずつ作り、一覧の状態（行・続き・失敗・一言・送っている印）をこの部品の中に持つ（グローバルに置かない）。
//  - もう一方のタブの返事は、そのタブの部品の状態にだけ入る（見えているタブに混ざらない）。見えていないタブは v-show で隠すだけで、状態を捨てない。
//  - 画面を離れる（別の画面へ移る・A→B→A で戻る）と部品が外れ、状態は捨てる（戻った画面は新しい部品）。
//  - 人が変わったら、前の人の行・一言を捨てる（読み直しの返事が届くまで出さない）。
// 返事が来たときの確かめ（C2）は src/tipsLoadGuard.ts の judgeReply だけが決める（要件定義書 6 節。読み込みの種類ごとに別々に書かない）。ここは理由ごとの動きだけを書く。
import { computed, nextTick, onBeforeUnmount, reactive, ref, toRaw, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { useCookShare } from '../context'
import { useListReread, write } from '../changeLedger'
import { ApiError, SessionExpiredError } from '../session'
import { isLimitError } from '../saveError'
import { focusAfter, focusLost, focusQuietly, takeFocusTicket, type FocusTicket } from '../focus'
import { judgeExpiry, judgeReply, takeLoadTicket, type LoadNow, type LoadTicket } from '../tipsLoadGuard'
import { localDate } from '../format'
import { REASON_NAMES, lastLine } from '../cookText'
import UserText from './UserText.vue'
import {
  MINE_DELETED_RECIPE,
  MINE_DISMISS,
  MINE_DISMISS_UNSURE,
  MINE_LOADING,
  MINE_MORE,
  MINE_MORE_FAIL,
  MINE_NOTE_MS,
  MINE_RECIPE_GONE,
  MINE_RECORD_GONE,
  MINE_RELOAD,
  MINE_REMOVE,
  MINE_RESTORE,
  MINE_RESTORE_UNSURE,
  MINE_RETRY,
  MINE_REVENGE,
  MINE_REVENGE_DISABLED_WHY,
  MINE_STORY_DIFF,
  MINE_STORY_DIFF_GONE,
  mineAddedOn,
  mineDismissed,
  mineEmpty,
  mineLeftMessage,
  mineLoadFail,
  mineRemoved,
  mineRevengeDate,
  mineRevengeNote,
  mineStoryFail,
  mineStorySuccess,
  mineUnsure,
  type MineKind,
  type MineTab,
} from '../mineText'
import { FAVORITES_EMPTY, FAVORITES_LOAD_FAIL, FAVORITES_TITLE, favoriteLeftMessage, favoriteRemoved, favoriteUnsure } from '../socialText'

const props = defineProps<{
  /** マイ記録の 4 つのタブか、お気に入りの一覧（3-4。`/me/favorites`。タブの並びには入れない＝S2・S23） */
  tab: MineTab | 'favorites'
  /** いま見せているタブか。初めて見せたときに一覧を読む（見せていないタブは読まない） */
  active: boolean
}>()

const cs = useCookShare()
const tab = props.tab
/** リベンジ待ち（もう気にしない・戻す＝/api/cooks/{記録}/dismiss）・物語（読むだけ）・作りたい／定番／お気に入り（付け外し＝/api/recipes/{レシピ}/{want|staple|favorite}） */
const isRevenge = tab === 'revenge'
const isStories = tab === 'stories'
/** お気に入りの一覧（タブの中身でない。文言は socialText.ts。行の形・外す・戻すは定番・作りたいと同じ） */
const isFavorites = tab === 'favorites'
/** 付け外しの種類（リベンジ待ち・物語には種類がない。付け外しの道・文言は isRevenge で分ける） */
const kind: MineKind | 'favorite' = tab === 'wants' ? 'want' : isFavorites ? 'favorite' : 'staple'
/** 離れた先の一言（種類ごとの文） */
const leftMessage = (reason: 'unsure' | 'gone', title: string): string =>
  isRevenge ? mineLeftMessage(reason, 'revenge', title) : kind === 'favorite' ? favoriteLeftMessage(reason, title) : mineLeftMessage(reason, kind, title)
/** 外す・戻すの道と方法（もう気にしない＝PUT・戻す＝DELETE。定番・作りたい・お気に入りは外す＝DELETE・戻す＝PUT）。番号は行の番号（リベンジ待ちは記録の番号） */
const changePath = (id: number): string => (isRevenge ? `/api/cooks/${id}/dismiss` : `/api/recipes/${id}/${kind}`)
const REMOVE_METHOD = isRevenge ? 'PUT' : 'DELETE'
const RESTORE_METHOD = isRevenge ? 'DELETE' : 'PUT'
/** 文言：外したあとの一言・404（レシピ／記録が消えていた）・外すの結果が分からない（行の中）。リベンジ待ち（②-2）とお気に入り（3-4）は別の文 */
const removedText = (title: string): string => (isRevenge ? mineDismissed(title) : kind === 'favorite' ? favoriteRemoved(title) : mineRemoved(kind, title))
const GONE_TEXT = isRevenge ? MINE_RECORD_GONE : MINE_RECIPE_GONE
const REMOVE_UNSURE = isRevenge ? MINE_DISMISS_UNSURE : kind === 'favorite' ? favoriteUnsure(false) : mineUnsure(kind, false)
/** 0 件・読めないときの文 */
const EMPTY_TEXT = tab === 'favorites' ? FAVORITES_EMPTY : mineEmpty(tab)
const LOAD_FAIL_TEXT = tab === 'favorites' ? FAVORITES_LOAD_FAIL : mineLoadFail(tab)
const me = () => cs.session.state.user?.id ?? null
let alive = true

const panelId = `mine-panel-${tab}`
/**
 * 行のボタン・リンクの aria-describedby の行き先（題の要素の id）。名前が行ごとに同じ（「外す」など）なので、スクリーンリーダーでどのレシピか分かるように、題を指す。
 * 4 つのタブの部品が同じ画面に同時にあるので、タブの名前も入れて、画面の中で 1 つだけにする
 */
const titleId = (id: number): string => `mine-ttl-${tab}-${id}`
/** 外したあとの一言の本文（「戻す」ボタンの aria-describedby の行き先） */
const noteTextId = (id: number): string => `mine-note-text-${tab}-${id}`
const rootEl = ref<HTMLElement | null>(null)

// ---------------------------------------------------------------- 状態
/**
 * 1 行。id＝行の番号（定番・作りたい＝レシピの番号・リベンジ待ち＝cook.id・物語＝goodCook.id）。title＝画面に出す題（レシピが消えていれば「削除されたレシピ」。
 * 写しの題は出さない＝G1）。linked＝題を詳細へのリンクにするか（消えていなければ真）。定番・作りたいはサーバーが消えたレシピを返さないので常に真
 */
type Row = {
  id: number
  recipeId: number
  title: string
  linked: boolean
  /** 作者の表示名・入れた日（定番・作りたいだけ） */
  author: string
  addedAt: string
  /** リベンジ待ち：記録の日付（ISO）・理由の名前・メモ・リベンジ版を作れるか */
  createdAt: string
  reasonNames: string[]
  note: string
  canRevenge: boolean
  /** 物語：成功の日付（ISO）・差分の対象（リベンジ版。消えていれば null） */
  goodAt: string
  diffRecipeId: number | null
}
/**
 * 外したあとの一言（レシピごとに 1 つ）。base＝「「題」を…から外しました」（題はユーザーが書いた文）・「このレシピは削除されました」、
 * extra＝戻すの失敗の一言（「戻せたか分かりません…」・429 の detail）。失敗を重ねても、base に足さずに extra を置きかえる（同じ一言が何回も並ばない）
 */
type Note = { id: number; title: string; base: string; extra: string; restorable: boolean }
type SendingWhat = 'remove' | 'restore'

const started = ref(false)
const phase = ref<'loading' | 'ready' | 'error'>('loading')
const rows = ref<Row[]>([])
const nextBefore = ref<string | null>(null)
const moreLoading = ref(false)
const moreFailed = ref(false)
/** 先頭から読んでいる間（「先頭から読み直す」「もっと見る」を押せなくする） */
const headLoading = ref(false)
const notes = ref<Note[]>([])
/** 行の中の失敗の一言（外すの結果が分からない）。レシピの番号ごと */
const rowMsg = ref<Record<number, string>>({})
/**
 * 送っている印：レシピの番号 → 何を・だれが送っているか。行ではなく番号ごとに持つ：送っている間に一覧を読み直しても、
 * 読み直したあとの同じ番号の行の「外す」が押せないまま（2 本目を送らない）・返事が同じ番号の行へ当たる。
 * 人の番号も持ち、いまの人とちがえば印を見せない（人が変わったあと、前の人の送信で新しい人のボタンを押せなくしない）
 */
const sending = reactive(new Map<number, { what: SendingWhat; userId: number }>())
const sendingOf = (id: number): SendingWhat | null => {
  const s = sending.get(id)
  return s && s.userId === me() ? s.what : null
}

// ---------------------------------------------------------------- 遅れた返事の札（judgeReply に渡す「いまの値」）
/**
 * 先頭から読み直すたびに進める（loadHead の先頭）。古い一覧への返事（続き・読み直し）を、いまの一覧に混ぜない。
 * 人が変わったとき（ログアウト・別の人のログイン）に listGen そのものは進めない：前の人の返事は、返事の札の人（ticket.user）と
 * いまの人（me()）のちがいで見分ける（judgeReply の userChanged）。別の人のログインは、そのあとの loadHead が進める。
 * ログアウトを押したあとの窓に届く札切れの 401 は、ticket.logoutSeq（明示のログアウトの通し番号）で見分ける（judgeReply・judgeExpiry）
 */
let listGen = 0
/** 外す・戻すの成功（204・外すの 404）を画面に当てるたびに進める。読み直しの要求を出したあとに進んだら、その返事（成功より古い中身）は捨てて読み直し直す */
let successSeq = 0
/** いちばん新しく始めた先頭からの読み込みの番号。headLoading を戻すのは、この読み込みの終わりだけ */
let latestHead = 0
/** いまの一覧を、だれとして読んだか。人が変わったら前の人のものを捨てる */
let listUser: number | null = me()
/**
 * この一覧（このタブ）で、続きを読むのに使った目印。続きの返事の目印がここにあるもの（同じ・一巡して戻ってきた）なら、読めない返事として扱う
 * （目印が X → Y → X … と返り、各返事が 0 件でも、自動の続き読みが止まらなくなるのを防ぐ。G10「無限に読まない」）。
 * 先頭から読み直すとき（loadHead）に空にする（新しい一覧は、読んだ目印を忘れる）。人が変わったときは、そのあとの loadHead が空にする
 * （ログアウトだけのあいだは、続きを読む道がない：nextBefore が null・phase が ready でない）
 */
const readCursors = new Set<string>()
const loadNow = (): LoadNow => ({ alive, listGen, successSeq, user: me(), logoutSeq: cs.session.state.logoutSeq })

// ---------------------------------------------------------------- 返事の形（読めない返事を「0 件」に見せない）
const isPosInt = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 1
class Unreadable extends Error {}
const blankRow: Row = { id: 0, recipeId: 0, title: '', linked: true, author: '', addedAt: '', createdAt: '', reasonNames: [], note: '', canRevenge: false, goodAt: '', diffRecipeId: null }
const asObj = (x: unknown): Record<string, unknown> => {
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw new Unreadable()
  return x as Record<string, unknown>
}
const asStr = (x: unknown): string => {
  if (typeof x !== 'string') throw new Unreadable()
  return x
}
/** 失敗の記録（リベンジ待ちの cook・物語の failCook）：番号・理由の名前・メモ（あれば）・日付。知らない理由の名前・形のちがいは読めない返事（0 件に見せない） */
function readFailCook(x: unknown): { id: number; reasonNames: string[]; note: string; createdAt: string } {
  const c = asObj(x)
  if (!isPosInt(c.id) || !Array.isArray(c.reasons)) throw new Unreadable()
  const reasonNames = (c.reasons as unknown[]).map((r) => {
    if (typeof r !== 'string' || !Object.prototype.hasOwnProperty.call(REASON_NAMES, r)) throw new Unreadable()
    return REASON_NAMES[r as keyof typeof REASON_NAMES]
  })
  if (c.note !== undefined && typeof c.note !== 'string') throw new Unreadable()
  return { id: c.id, reasonNames, note: (c.note as string | undefined) ?? '', createdAt: asStr(c.createdAt) }
}
/** レシピの印（recipe.id・recipe.title・recipe.deleted）：消えていれば題は「削除されたレシピ」でリンクなし（写しの題は出さない＝G1） */
function readRecipeRef(x: unknown): { id: number; title: string; linked: boolean } {
  const r = asObj(x)
  if (!isPosInt(r.id) || typeof r.deleted !== 'boolean') throw new Unreadable()
  const title = asStr(r.title)
  return r.deleted ? { id: r.id, title: MINE_DELETED_RECIPE, linked: false } : { id: r.id, title, linked: true }
}
/** 1 行を読む（タブごとの返事の形。api-design-stage3.md の 3 節・5 節）。形が外れていれば Unreadable */
function readRow(x: unknown): Row {
  const o = asObj(x)
  if (isRevenge) {
    const recipe = readRecipeRef(o.recipe)
    const cook = readFailCook(o.cook)
    if (typeof o.canRevenge !== 'boolean') throw new Unreadable()
    return { ...blankRow, id: cook.id, recipeId: recipe.id, title: recipe.title, linked: recipe.linked, createdAt: cook.createdAt, reasonNames: cook.reasonNames, note: cook.note, canRevenge: o.canRevenge }
  }
  if (isStories) {
    const recipe = readRecipeRef(o.recipe)
    const fail = readFailCook(o.failCook)
    const good = asObj(o.goodCook)
    if (!isPosInt(good.id) || !(o.diffRecipeId === null || isPosInt(o.diffRecipeId))) throw new Unreadable()
    return {
      ...blankRow, id: good.id, recipeId: recipe.id, title: recipe.title, linked: recipe.linked,
      createdAt: fail.createdAt, reasonNames: fail.reasonNames, note: fail.note, goodAt: asStr(good.createdAt), diffRecipeId: o.diffRecipeId,
    }
  }
  if (!isPosInt(o.id) || typeof o.title !== 'string' || typeof o.authorDisplayName !== 'string' || typeof o.addedAt !== 'string') throw new Unreadable()
  return { ...blankRow, id: o.id, recipeId: o.id, title: o.title, author: o.authorDisplayName, addedAt: o.addedAt }
}
function readPage(data: unknown): { items: Row[]; nextBefore: string | null } {
  if (!data || typeof data !== 'object') throw new Unreadable()
  const d = data as Record<string, unknown>
  // 続きの目印：定番・作りたいは文字（<秒>-<番号>）、リベンジ待ち・物語は数（記録の番号）。どちらも文字にして、そのまま ?before= に付ける
  const next = d.nextBefore === null ? null : typeof d.nextBefore === 'string' ? d.nextBefore : isPosInt(d.nextBefore) ? String(d.nextBefore) : undefined
  if (!Array.isArray(d.items) || next === undefined) throw new Unreadable()
  // 同じ番号が 2 回あっても 1 つにまとめる
  const seen = new Set<number>()
  const items: Row[] = []
  for (const x of d.items as unknown[]) {
    const row = readRow(x)
    if (seen.has(row.id)) continue
    seen.add(row.id)
    items.push(row)
  }
  return { items, nextBefore: next }
}
/**
 * 一覧にない番号の「外せたか分かりません」（行の中の一言）を捨てる。読み直しで行が一覧から消えたあと、同じ番号がまた読み直しで戻ったとき
 * （付け直した・別のタブで付けた）、前の外す操作の古い一言が出てしまうのを防ぐ（行が出ている間だけ、その行の一言を持つ）
 */
function pruneRowMsg() {
  const live = new Set(rows.value.map((r) => r.id))
  for (const k of Object.keys(rowMsg.value)) {
    if (!live.has(Number(k))) delete rowMsg.value[Number(k)]
  }
}
/** 1 ページを読む（札を付ける。401 は session が 1 回だけ取り直してやり直す） */
async function fetchPage(before: string | null) {
  const q = before === null ? '' : `?before=${encodeURIComponent(before)}`
  const base = isRevenge ? '/api/me/revenge-waiting' : `/api/me/${tab}` // 定番・作りたい・物語（stories）は、タブの名前がそのまま道
  const { data } = await cs.session.call('GET', `${base}${q}`, { auth: true })
  return readPage(data)
}

// ---------------------------------------------------------------- 一言の時計（外したあと 8 秒。レシピごとに別々）
// 時計は setTimeout・clearTimeout だけで書く（テストの偽の時計が止められる）。
// 戻すを送っている間は止め（結果が届いたあとの数え直しで消す）、部品が外れるときは全部止める
const noteTimers = new Map<number, ReturnType<typeof setTimeout>>()
function stopTimer(id: number) {
  const t = noteTimers.get(id)
  if (t === undefined) return
  clearTimeout(t)
  noteTimers.delete(id)
}
function startTimer(id: number) {
  stopTimer(id)
  if (!alive) return
  noteTimers.set(id, setTimeout(() => expireNote(id), MINE_NOTE_MS))
}
function stopAllTimers() {
  for (const id of [...noteTimers.keys()]) stopTimer(id)
}
const noteEl = (id: number) => rootEl.value?.querySelector<HTMLElement>(`[data-testid="mine-note-${tab}-${id}"]`) ?? null
/** 8 秒たった：一言ごと消す。「戻す」に印があったときは、消えたあとに印がページの先頭へ落ちないよう、パネルへ移す（C3） */
function expireNote(id: number) {
  noteTimers.delete(id)
  const el = noteEl(id)
  const hadFocus = !!el && el.contains(document.activeElement)
  notes.value = notes.value.filter((n) => n.id !== id)
  if (hadFocus) {
    void nextTick().then(() => {
      if (alive && focusLost()) focusQuietly(rootEl.value)
    })
  }
}
/** 一言を置く（同じレシピの一言は置きかえ）。8 秒を数え直す */
function setNote(n: Omit<Note, 'extra'> & { extra?: string }) {
  const note: Note = { extra: '', ...n }
  const i = notes.value.findIndex((x) => x.id === n.id)
  if (i >= 0) notes.value.splice(i, 1, note)
  else notes.value.push(note)
  startTimer(n.id)
}
const dropNote = (id: number) => {
  stopTimer(id)
  notes.value = notes.value.filter((n) => n.id !== id)
}

// ---------------------------------------------------------------- 印（フォーカス）の行き先（C3）
/** 押したボタンが消えたとき、印をページの先頭へ落とさず、このタブのパネルへ移す（パネルは tabindex="-1"） */
const settleFocus = async (ticket: FocusTicket) => {
  await nextTick()
  if (alive) focusAfter(ticket, rootEl.value)
}

// ---------------------------------------------------------------- 先頭から読む
/**
 * 先頭から読む（開いたとき・「もう一度読む」・「先頭から読み直す」・戻すのあと・読み直し直し）。
 * focusTicket は、読み終えたあとに印をパネルへ移すための控え（押したボタンが消えるとき）
 */
async function loadHead(focusTicket?: FocusTicket, quiet = false): Promise<'done' | 'failed'> {
  // quiet：台帳の合図による静かな読み直し（docs/change-ledger.md の 5.2 節。2026-11-30、再レビュー 1 回目の M2・ユーザー決定 A）。
  // 読めなかったとき（500・通信切れ・読めない返事）は、出している一覧を消さず「読み込めませんでした」にもせず、'failed' を返して 5 秒・10 秒でやり直させる。
  // 札切れは静かでも今までどおり（ログインが要る画面なので、ログイン画面へ）
  let result: 'done' | 'failed' = 'done'
  const hadMoreFailed = moreFailed.value // 静かな読み直しが失敗したら、「続きを読めませんでした」の一言を元に戻す（黙って消さない。再レビュー 2 回目の S-d）
  const gen = ++listGen
  const myHead = ++latestHead
  listUser = me()
  readCursors.clear() // 新しい一覧：前の一覧で読んだ目印は忘れる
  headLoading.value = true
  moreLoading.value = false
  moreFailed.value = false
  if (phase.value !== 'ready') phase.value = 'loading' // 読めている一覧は、読み直しの間も消さない（失敗したら消す）
  const ticket = takeLoadTicket('head', loadNow())
  /** 返事のあとにすること：なし・札切れ（ログイン画面へ。読み直しを繰り返さない）・読み直し直し（成功のあとに届いた返事は捨てる） */
  let after: 'none' | 'expired' | 'redo' = 'none'
  try {
    const page = await fetchPage(null)
    const v = judgeReply(ticket, loadNow())
    if (v === 'use') {
      rows.value = page.items
      nextBefore.value = page.nextBefore
      phase.value = 'ready'
      pruneRowMsg() // 一覧から消えた行の古い一言を持ちこさない
    } else if (v === 'redo') after = 'redo'
    // userChanged（人が変わった。前の人のものは watch(me) が捨てて読み直す）・left・superseded：混ぜない
  } catch (e) {
    // 札切れ＝取り直してもだめで、session がログアウトの状態にした（いまの人が null）。session は、取り直しの間に別の人がログインしたときも
    // 同じ例外を投げるが、そのときは札切れにせず「人が変わった」として扱う（judgeReply の userChanged）
    const expired = e instanceof SessionExpiredError && me() === null
    const v = judgeReply(ticket, loadNow(), { expired })
    if (v === 'use') {
      if (expired) after = 'expired'
      if (quiet && !expired && phase.value === 'ready') {
        result = 'failed' // 静かな読み直しの失敗：いまの一覧のまま（やり直しは台帳の読み手がする）
        moreFailed.value = hadMoreFailed
      } else {
        rows.value = [] // 読めなかった一覧を、古いまま出し続けない（古い並びを新しいと誤解させない）
        nextBefore.value = null
        phase.value = 'error'
      }
    } else if (v === 'redo') after = 'redo' // 失敗の返事も、成功のあとに届いたものは使わない（行を消さず、読み直し直す）
    else if (v === 'superseded') expiredWhileSuperseded(expired, ticket)
  } finally {
    // 読んでいる間の印は、いちばん新しい先頭からの読み込みの終わりに必ず戻す（世代が人の変化で進んでも、戻し忘れない）
    if (myHead === latestHead) headLoading.value = false
  }
  if (alive && gen === listGen) {
    if (after === 'expired') void cs.goLogin() // 戻る先は、いまの /me?tab=…（goLogin が fullPath を使う）
    // 読み直し直し：もう一度読み、その結果をそのまま返す（捨てると、静かな読み直し直しの失敗でやり直しをしない。
    // 2026-11-30、再レビュー 2 回目の必須 1。src/load-head-static.test.ts が、読み込みの中の `void loadHead(` を止める）
    else if (after === 'redo') return loadHead(focusTicket, quiet)
  }
  if (focusTicket && alive && gen === listGen) await settleFocus(focusTicket)
  return result
}

/**
 * 追い越された読み込みの返事（別の先頭からの読み直しが始まった）が、札切れ（取り直しもだめ）だったとき：
 * 返事の中身は捨てるが、札そのものが使えず、ログアウトの状態になっている。ログインが要る画面なので、ふつうの札切れと同じくログイン画面へ移す
 * （移さないと、タブだけの空の画面になり、理由も出ない。2026-11-27 に、全件外して空 × 札切れ × 戻すの成功が先 のマスで見つけた。決まりの本体は screen-design-stage3.md の 2.1 節「読み進め」の S34）。
 * 明示のログアウトのあと・別の人がログインしたあとは、judgeExpiry が ignore を返すので移さない
 */
function expiredWhileSuperseded(expired: boolean, ticket: LoadTicket) {
  if (expired && alive && judgeExpiry(ticket, loadNow()) === 'login') void cs.goLogin()
}

/** 初めて見せたときに読む */
function start() {
  if (started.value) return
  started.value = true
  void loadHead()
}
watch(() => props.active, (a) => a && start(), { immediate: true })

/**
 * 変わったものの台帳の読み手（docs/change-ledger.md の 6 節。前の mineChanged.ts の合図をここに移した）。
 * このタブの一覧が、ほかの画面・前の画面（A→B→A）の外す・戻す・付け外し・作ってみた・編集・削除で変わった（かもしれない）とき、先頭から読み直す。
 * 最初の読み込みが、その変更より先にサーバーで読まれていると、外した行が残る・付けた行が出ないため。
 * 読み込み中に合図が来ても読み直す（loadHead が世代を進めるので、前の読み込みの返事は捨てられる＝読み手はいつも表示中）。
 * まだ見せていないタブは、見せたときに読むので何もしない。読み込めなかった一覧は「もう一度読み込む」で読み直す（5.2 節）
 */
// 共通の部品（changeLedger.ts の useListReread）：印の控えを取って静かに読み、失敗なら 5 秒・10 秒でやり直す（M2・再レビュー 2 回目）。
// ログアウトしただけなら読み直さない（ログインが要る画面なので、ヘッダーが一覧へ移す。読み直すと、ログアウトの窓で
// 「もう一度ログインしてください」とログイン画面へ動いてしまう。前の合図は人ごとだったので、ログアウト中は出なかった）
const reader = useListReread({
  cs,
  keys: () => [`mine:${tab}`],
  canReread: () => alive && started.value && phase.value !== 'error' && me() !== null,
  scope: () => rootEl.value,
  reload: (ticket) => loadHead(ticket, true),
})

/**
 * 人が変わった（ログアウト・別の人のログイン）：前の人の行・一言・送っている印を、いまの人の画面に出さない。
 * ログアウトしただけなら読み直さない（ログインが要る画面なので、ヘッダーが一覧へ移す。読み直すと「もう一度ログインしてください」が出る）。
 * 別の人がログインしたなら、その人で先頭から読み直す（読み直しの返事が届くまで、前の人の行は出さない）
 */
watch(me, (id) => {
  if (!alive || !started.value || id === listUser) return
  rows.value = []
  nextBefore.value = null
  moreLoading.value = false
  moreFailed.value = false
  notes.value = []
  rowMsg.value = {}
  stopAllTimers()
  phase.value = 'loading'
  listUser = id
  if (id === null) {
    headLoading.value = false
    return
  }
  void loadHead()
})

/** 「もう一度読む」（読めなかったとき）・「先頭から読み直す」。読んでいる間は押せない（2 回押しは 1 回） */
function reloadHead() {
  if (headLoading.value) return
  void loadHead(takeFocusTicket())
}

// ---------------------------------------------------------------- 続き（もっと見る）・続きの失敗のあとの「もう一度読む」
async function more() {
  // 先頭から読み直している間も押せない：読み直しの前の一覧の目印で続きを読むと、読み直した一覧との間で抜けが出る
  if (headLoading.value || moreLoading.value || nextBefore.value === null || phase.value !== 'ready') return
  const before = nextBefore.value
  const focusTicket = takeFocusTicket()
  moreLoading.value = true
  moreFailed.value = false
  const ticket = takeLoadTicket('more', loadNow())
  readCursors.add(before) // いまから読む目印（同じ目印をもう一度読むのは「もう一度読む」の押し直しだけ）
  let after: 'none' | 'expired' | 'redo' = 'none'
  try {
    const page = await fetchPage(before)
    // すでに読んだ目印（いま読んだ目印そのものを含む）がまた返った返事は、読めない返事として扱う：0 件で目印が進まない・一巡する（X → Y → X）まま、
    // 続きを自動で読み続けて、要求が止まらなくなるのを防ぐ
    if (page.nextBefore !== null && readCursors.has(page.nextBefore)) throw new Unreadable()
    const v = judgeReply(ticket, loadNow())
    if (v === 'use') {
      const seen = new Set(rows.value.map((r) => r.id))
      for (const it of page.items) {
        if (seen.has(it.id)) continue // 同じレシピの番号が 2 回出たら 1 つ
        seen.add(it.id)
        rows.value.push(it)
      }
      nextBefore.value = page.nextBefore
      pruneRowMsg()
    } else if (v === 'redo') after = 'redo' // 要求を出したあとに外す・戻すの成功が確定した：古い中身かもしれないので捨てて読み直し直す
  } catch (e) {
    const expired = e instanceof SessionExpiredError && me() === null
    const v = judgeReply(ticket, loadNow(), { expired })
    if (v === 'use') {
      if (expired) after = 'expired'
      else moreFailed.value = true // すでに出した行は消さない
    } else if (v === 'redo') after = 'redo'
    else if (v === 'superseded') expiredWhileSuperseded(expired, ticket)
  } finally {
    // 世代が進んでいたら（先頭から読み直し・人が変わった）、moreLoading はその読み直しが戻した
    if (alive && ticket.listGen === listGen) {
      moreLoading.value = false
      if (after === 'expired') void cs.goLogin()
      else if (after === 'redo') void loadHead(focusTicket)
    }
  }
  // 「もっと見る」が消えた（最後のページ）・「もう一度読む」に替わったときも、印をパネルへ移す
  if (alive && ticket.listGen === listGen && after !== 'redo') await settleFocus(focusTicket)
}

/**
 * 行が 0 件なのに、続き（nextBefore）が残っていて、いま何も読んでいない・失敗してもいない（20 件を全部外した、など）。
 * 「…はありません」の空の文も「もっと見る」も出さず、続きを自動で読む（設計書 2.2 節「読み進め」。G10）。
 * 読んでいる間（moreLoading・headLoading）と、失敗したあと（moreFailed。「もう一度読む」を押すまで）は偽：読み続けない。
 * headLoading を条件に入れるのは、読み直しの途中に真になると、more() が「読み直し中」で何もせず、読み直しが終わっても真のまま変わらないので、
 * 続きを読まなくなる（読み込み中の表示が出たまま止まる）のを防ぐため：読み直しが終わった時点で偽 → 真に変わり、そこで次を読む。
 * 続きの返事がまた 0 件で目印が進んだときは、また真になって次を読む（すでに読んだ目印がまた返る返事は more() が失敗として扱う＝readCursors）
 */
const stuckEmpty = computed(() => phase.value === 'ready' && rows.value.length === 0 && nextBefore.value !== null && !moreLoading.value && !moreFailed.value && !headLoading.value)
watch(stuckEmpty, (stuck) => {
  if (stuck && alive) void more()
})

// ---------------------------------------------------------------- 外す・戻すの失敗の行き先
/**
 * 外す・戻すの失敗の返事（SessionExpiredError を含む）を、どう扱うか決める：
 *  - ignore：人が変わった（成功も失敗も、いまの画面に混ぜない）・離れたあとの札切れ（ログイン画面へ動かさず、一言も出さない）
 *  - login：札を取り直せない（ログイン画面へ。ログイン後に自動では外さない・戻さない）
 *  - userChanged：人が変わった（札切れ以外の返事）。いまの画面に混ぜないが、what で合図を出すかを決める（2026-11-28、再レビュー 2 回目の R5）
 *  - その他：here＝いまの画面に出す・left＝別の画面へ移ったあと（移った先に一言）。what は 404・429・結果が分からない
 */
type What = 'gone' | 'limit' | 'unsure'
type Failure = 'ignore' | 'login' | { userChanged: What } | { here: boolean; what: What; detail: string }
function judgeFailure(e: unknown, ticket: LoadTicket): Failure {
  if (e instanceof SessionExpiredError) {
    // 札切れの行き先は judgeExpiry だけが決める（要求を出した時点の人・明示のログアウトの通し番号と、いまの値を比べる）：
    //  ignore＝ログアウトを押したあと（窓の中でも）・取り直しの間に別の人がログインした：前の人の操作。いまの画面に混ぜない
    //  login＝本物の札切れ（取り直しもだめ）。離れたあとはログイン画面へ動かさず、一言も出さない
    //  unsure＝同じ人がまだログイン中（別のタブで取り直された）：この操作は送れたか分からない。下の「結果が分からない」と同じ扱い
    const x = judgeExpiry(ticket, loadNow())
    if (x === 'ignore') return 'ignore'
    if (x === 'login') return alive ? 'login' : 'ignore'
  } else if (judgeReply(ticket, loadNow()) === 'userChanged') return { userChanged: whatOf(e) }
  return { here: alive, what: whatOf(e), detail: isLimitError(e) ? e.detail : '' }
}
/** 札切れ以外の失敗の種類：404・上限（429）・結果が分からない */
const whatOf = (e: unknown): What => (e instanceof ApiError && e.status === 404 ? 'gone' : isLimitError(e) ? 'limit' : 'unsure')

/**
 * 外す・戻すを台帳を通して送る（docs/change-ledger.md の 3 節 mineRemove・mineRestore）。返事をいまの一覧に当てるとき（judgeReply が use）は、
 * このタブはその合図を受けない（自分で行を外す・読み直す）。離れた・人が変わったときは、同じタブの画面（A→B→A で戻った画面・
 * ログインし直した画面）と詳細が合図で読み直す（前の mineChanged.ts の shouldAnnounce と同じ。上限・札切れは台帳が合図を出さない）
 */
const sendChange = (road: { road: 'mineRemove' | 'mineRestore'; tab: typeof tab; id: number }, method: string, ticket: LoadTicket) =>
  write(cs, road, method as 'PUT' | 'DELETE', changePath(road.id), { auth: true }, () => (judgeReply(ticket, loadNow()) === 'use' ? reader.token : null))

// ---------------------------------------------------------------- 外す
/** 外した行を一覧から外して、一言を置く（外す・外すの 404 の確定）。成功が確定したので、古い一覧の返事は使わせない */
async function dropRow(row: Row, base: string, restorable: boolean, focusTicket: FocusTicket) {
  const i = rows.value.findIndex((r) => r.id === row.id)
  if (i >= 0) rows.value.splice(i, 1)
  successSeq++
  setNote({ id: row.id, title: row.title, base, restorable })
  await settleFocus(focusTicket)
}

async function remove(row: Row) {
  if (sendingOf(row.id) !== null) return // 送っている間（読み直した行も。2 回押しは 1 回目だけ送る）
  const userId = me()
  if (userId === null) {
    void cs.goLogin()
    return
  }
  const mark = { what: 'remove' as const, userId }
  sending.set(row.id, mark)
  delete rowMsg.value[row.id]
  const ticket = takeLoadTicket('action', loadNow())
  const focusTicket = takeFocusTicket()
  try {
    await sendChange({ road: 'mineRemove', tab, id: row.id }, REMOVE_METHOD, ticket)
    // 離れた・人が変わったあとの成功は、いまの画面に混ぜない（離れた先にも一言を出さない。反映は消えない）。
    // 同じタブの画面（A→B→A で戻った画面・同じ画面のままログインし直した画面）と詳細は、台帳の合図で読み直す
    // （離れていなくても出る。2026-11-28、再レビュー 2 回目の R5：ログアウト→同じ人で再ログインした画面は、読み直しが外すより先に読まれると行が残る）
    if (judgeReply(ticket, loadNow()) !== 'use') return
    await dropRow(row, removedText(row.title), true, focusTicket)
  } catch (e) {
    const f = judgeFailure(e, ticket)
    if (f === 'ignore') return
    if (f === 'login') {
      await cs.goLogin()
      return
    }
    // 人が変わったあとの 404・結果が分からない（成功と同じく R5）：戻った画面の読み直しは台帳の合図（write）
    if ('userChanged' in f) return
    if (!f.here) {
      // 404 は「行がない」と確定した・結果が分からないは外れたかもしれない（R7）：戻った画面の読み直しは台帳の合図
      cs.flash.show(f.what === 'limit' ? f.detail : leftMessage(f.what === 'gone' ? 'gone' : 'unsure', row.title), 'error')
    } else if (f.what === 'gone') {
      // レシピ（リベンジ待ちでは記録）が消えていた：行を外して一言（戻すは出さない）。404 も「成功が確定した」に数える（古い一覧の返事を捨てて読み直し直す）
      await dropRow(row, GONE_TEXT, false, focusTicket)
    } else {
      // 結果が分からない：行は残し（外れたか分からない）、行の中に一言。そのまま押し直せる
      rowMsg.value[row.id] = f.what === 'limit' ? f.detail : REMOVE_UNSURE
    }
  } finally {
    // 送っている印を外す。あとから同じ番号に付いた印（新しい人の送信）は外さない（reactive の Map は値を包んで返すので、元の印 toRaw で比べる）
    if (toRaw(sending.get(row.id)) === mark) sending.delete(row.id)
  }
}

// ---------------------------------------------------------------- 戻す
async function restore(id: number) {
  const note = notes.value.find((n) => n.id === id)
  if (!note || !note.restorable || sendingOf(id) !== null) return // 送っている間（2 回押しは 1 回目だけ送る）
  const userId = me()
  if (userId === null) {
    void cs.goLogin()
    return
  }
  const mark = { what: 'restore' as const, userId }
  sending.set(id, mark)
  // 戻すを送っている間（時間切れまで最長 30 秒）は、8 秒がたっても一言を消さない（時計を止める）。結果が届いたら数え直すか、一言ごと消す
  stopTimer(id)
  const ticket = takeLoadTicket('action', loadNow())
  const focusTicket = takeFocusTicket()
  try {
    await sendChange({ road: 'mineRestore', tab, id }, RESTORE_METHOD, ticket)
    // 外す（上）と同じ。戻した行を、戻った画面・ログインし直した画面に出すのは台帳の合図（R5）
    if (judgeReply(ticket, loadNow()) !== 'use') return
    dropNote(id)
    successSeq++
    // 付け直しで日時が新しくなり先頭へ移るので、一覧を先頭から読み直す（読み進めた分は閉じる）
    void loadHead(focusTicket)
    await settleFocus(focusTicket)
  } catch (e) {
    const f = judgeFailure(e, ticket)
    if (f === 'ignore') return
    if (f === 'login') {
      await cs.goLogin()
      return
    }
    if ('userChanged' in f) return // 外す（上）と同じ（R5。読み直しは台帳の合図）
    if (!f.here) {
      // 戻す前に消えていた（戻った画面の先頭の中身も変わっている）・結果が分からない（戻ったかもしれない。R7）：読み直しは台帳の合図
      cs.flash.show(f.what === 'limit' ? f.detail : leftMessage(f.what === 'gone' ? 'gone' : 'unsure', note.title), 'error')
    } else if (f.what === 'gone') {
      // 外したレシピ（リベンジ待ちでは記録）が、戻す前に消された：「外しました」の文を置きかえ、戻すは消す
      setNote({ id, title: note.title, base: GONE_TEXT, restorable: false })
      // 一覧を先頭から読み直す（記録が消えたあとの先頭の中身で置きかえる。同じレシピの別の記録が代わりに出る・別の画面で付けた行が先頭に出る、など。設計書 2.3 節）。
      // ここで successSeq は進めない（進めても変わらない＝等価）：直後の loadHead が listGen を進めるので、これより前に出した古い読み込みの返事は、
      // すべて世代ちがい（superseded）で捨てられ、successSeq の比べ（redo）まで届かない。成功した戻すの 204（上の successSeq++）は、読み直しの要求を出したあとに届く返事を捨てるために要る
      void loadHead(focusTicket)
    } else {
      // 429 は detail をそのまま・結果が分からないは「戻せたか分かりません」。一言は残し、8 秒を数え直す（「戻す」は押し直せる）
      setNote({ id, title: note.title, base: note.base, extra: f.what === 'limit' ? f.detail : MINE_RESTORE_UNSURE, restorable: true })
    }
  } finally {
    if (toRaw(sending.get(id)) === mark) sending.delete(id)
    // 時計を止めたまま終わる出口（離れた・札切れで動かない・人が変わった など）でも、一言が残っているなら 8 秒を数え直す（止めっぱなしにしない）
    if (alive && notes.value.some((n) => n.id === id) && !noteTimers.has(id) && !sending.has(id)) startTimer(id)
  }
}

onBeforeUnmount(() => {
  alive = false
  stopAllTimers()
})

const dateOf = (iso: string) => mineAddedOn(localDate(iso))
</script>

<template>
  <!-- tabindex="-1"：押したボタンが消えたとき（外す・戻す・もう一度読む・もっと見る）、印をここへ移せるように（Tab の順には入れない。C3）。
       見えていないタブは v-show で隠すだけ（状態を捨てない） -->
  <div
    v-show="active"
    :id="panelId"
    ref="rootEl"
    :role="isFavorites ? undefined : 'tabpanel'"
    tabindex="-1"
    :aria-labelledby="isFavorites ? undefined : `mine-tab-${tab}`"
    :aria-label="isFavorites ? FAVORITES_TITLE : undefined"
    :data-testid="isFavorites ? 'favorites-panel' : undefined"
    :aria-busy="phase === 'loading' && started ? 'true' : undefined"
    class="mine-panel"
  >
    <template v-if="started">
      <template v-if="phase === 'error'">
        <p class="banner banner-notice">{{ LOAD_FAIL_TEXT }}</p>
        <button type="button" class="btn btn-block" @click="reloadHead">{{ MINE_RETRY }}</button>
      </template>
      <template v-else-if="phase === 'ready'">
        <!-- 本当に 0 件（続きもない）のときだけ空の文。行が 0 件で続きが残っているときは、空の文を出さず、続きを自動で読む（読んでいる間は読み込み中の表示。失敗したら下の「つづきを読み込めませんでした」） -->
        <p v-if="rows.length === 0 && nextBefore === null" class="muted">{{ EMPTY_TEXT }}</p>
        <p v-else-if="rows.length === 0 && !moreFailed" class="muted" role="status">{{ MINE_LOADING }}</p>
        <ul v-else-if="rows.length > 0" class="mine-list">
          <li v-for="r in rows" :key="r.id" :data-testid="`mine-row-${tab}-${r.id}`" class="mine-row">
            <!-- 題：消えていないレシピは詳細へのリンク。消えたレシピ（リベンジ待ち・物語）は「削除されたレシピ」でリンクにしない（G1） -->
            <RouterLink v-if="r.linked" :to="`/recipes/${r.recipeId}`" class="mine-title"><UserText tag="span" :id="titleId(r.id)" :data-testid="`mine-title-${tab}-${r.id}`" :text="r.title" /></RouterLink>
            <UserText v-else tag="span" class="mine-title" :id="titleId(r.id)" :data-testid="`mine-title-${tab}-${r.id}`" :text="r.title" />
            <!-- 定番・作りたい：作者と入れた日・「外す」 -->
            <template v-if="!isRevenge && !isStories">
              <UserText tag="span" class="muted" :data-testid="`mine-author-${tab}-${r.id}`" :text="r.author" />
              <span class="muted">{{ dateOf(r.addedAt) }}</span>
              <!-- 送っている間は disabled にせず aria-disabled（disabled にすると印がページの先頭へ飛ぶ）。押しても何もしない -->
              <button type="button" class="btn" :aria-describedby="titleId(r.id)" :aria-disabled="sendingOf(r.id) !== null ? 'true' : undefined" @click="remove(r)">{{ MINE_REMOVE }}</button>
            </template>
            <!-- リベンジ待ち：記録の日付・前回の一言（理由があるとき）・前回のメモ（あるとき）・リベンジ版を作る・もう気にしない。催促・数の強調・期限の表示はしない -->
            <template v-else-if="isRevenge">
              <span class="muted">{{ mineRevengeDate(localDate(r.createdAt)) }}</span>
              <span v-if="r.reasonNames.length > 0">{{ lastLine(r.reasonNames) }}</span>
              <UserText v-if="r.note !== ''" tag="p" class="muted" :data-testid="`mine-memo-${tab}-${r.id}`" :text="mineRevengeNote(r.note)" />
              <!-- 元のレシピが消えている行は、リンクにせず aria-disabled のボタン＋押せない理由（aria-describedby）。押しても何も起きない -->
              <RouterLink v-if="r.canRevenge" :to="`/recipes/new?parent=${r.recipeId}&revenge=${r.id}`" class="btn" :aria-describedby="titleId(r.id)">{{ MINE_REVENGE }}</RouterLink>
              <template v-else>
                <button type="button" class="btn" aria-disabled="true" :aria-describedby="`mine-why-${r.id} ${titleId(r.id)}`">{{ MINE_REVENGE }}</button>
                <p :id="`mine-why-${r.id}`" class="muted">{{ MINE_REVENGE_DISABLED_WHY }}</p>
              </template>
              <button type="button" class="btn" :aria-describedby="titleId(r.id)" :aria-disabled="sendingOf(r.id) !== null ? 'true' : undefined" @click="remove(r)">{{ MINE_DISMISS }}</button>
            </template>
            <!-- 物語：失敗 → 直した点 → 成功を 1 行に。読むだけ（ボタンなし。G6） -->
            <template v-else>
              <span class="muted">{{ mineStoryFail(localDate(r.createdAt), r.reasonNames) }}</span>
              <UserText v-if="r.note !== ''" tag="p" class="muted" :data-testid="`mine-memo-${tab}-${r.id}`" :text="r.note" />
              <span class="muted">{{ mineStorySuccess(localDate(r.goodAt)) }}</span>
              <!-- 差分：リベンジ版が消えていればリンクを出さず一言（行は消さない） -->
              <RouterLink v-if="r.diffRecipeId !== null" :to="`/recipes/${r.diffRecipeId}/diff`" :aria-describedby="titleId(r.id)">{{ MINE_STORY_DIFF }}</RouterLink>
              <span v-else class="muted">{{ MINE_STORY_DIFF_GONE }}</span>
            </template>
            <p v-if="rowMsg[r.id]" class="banner banner-error mine-row-msg" role="alert">{{ rowMsg[r.id] }}</p>
          </li>
        </ul>
        <template v-if="moreFailed">
          <p class="banner banner-notice">{{ MINE_MORE_FAIL }}</p>
          <button type="button" class="btn btn-block" @click="more">{{ MINE_RETRY }}</button>
        </template>
        <!-- 行が 0 件で続きが残っているときは「もっと見る」を出さない（上の読み込み中の表示。続きは自動で読む） -->
        <button v-else-if="nextBefore !== null && rows.length > 0" type="button" class="btn btn-block" data-testid="mine-more" :aria-disabled="moreLoading || headLoading ? 'true' : undefined" @click="more">
          {{ moreLoading || headLoading ? MINE_LOADING : MINE_MORE }}
        </button>
        <!-- 一覧の下に、読めているときはいつでも（0 件でも）：先頭から読み直す。読んでいる間は aria-disabled -->
        <button type="button" class="btn btn-block" data-testid="mine-reload" :aria-disabled="headLoading ? 'true' : undefined" @click="reloadHead">{{ headLoading ? MINE_LOADING : MINE_RELOAD }}</button>
      </template>
      <!-- 外したあとの一言：レシピごとに別々（外した行が続いても、先の「戻す」をあとの一言で消さない） -->
      <div v-for="n in notes" :key="n.id" :data-testid="`mine-note-${tab}-${n.id}`" class="banner banner-notice mine-note" role="status">
        <!-- 一言の全体（外した文 + 戻すの失敗の一言）を 1 つの要素にし、「戻す」の aria-describedby が全体を指すようにする（失敗の一言も読み上げに入る） -->
        <span :id="noteTextId(n.id)">
          <UserText tag="span" :text="n.base" />
          <span v-if="n.extra"> {{ n.extra }}</span>
        </span>
        <button v-if="n.restorable" type="button" class="btn" :aria-describedby="noteTextId(n.id)" :aria-disabled="sendingOf(n.id) !== null ? 'true' : undefined" @click="restore(n.id)">{{ MINE_RESTORE }}</button>
      </div>
    </template>
  </div>
</template>
