<script setup lang="ts">
// マイ記録（`/me`）の 1 つのタブの中身：「自分の定番」か「作りたい」の一覧（第 3 段階 3-3 の ②-1。決まりの本体は docs/screen-design-stage3.md の 2.2 節
// 「マイ記録の『自分の定番』『作りたい』（`/me`）」）。名前（文言・data-testid・role）の一覧の本体は src/testing/mineScenes.ts の「`/me` 側」の節。
// 文言は mineText.ts の関数・定数が返す文だけを使う。一覧・一言の全マスの表は src/mine-list-matrix.test.ts・src/mine-remove-matrix.test.ts。
//
// タブごとに部品を 1 つずつ作り、一覧の状態（行・続き・失敗・一言・送っている印）をこの部品の中に持つ（グローバルに置かない）。
//  - もう一方のタブの返事は、そのタブの部品の状態にだけ入る（見えているタブに混ざらない）。見えていないタブは v-show で隠すだけで、状態を捨てない。
//  - 画面を離れる（別の画面へ移る・A→B→A で戻る）と部品が外れ、状態は捨てる（戻った画面は新しい部品）。
//  - 人が変わったら、前の人の行・一言を捨てる（読み直しの返事が届くまで出さない）。
// 返事が来たときの確かめ（C2）は src/tipsLoadGuard.ts の judgeReply だけが決める（要件定義書 6 節。読み込みの種類ごとに別々に書かない）。ここは理由ごとの動きだけを書く。
import { computed, nextTick, onBeforeUnmount, reactive, ref, toRaw, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { useCookShare } from '../context'
import { ApiError, SessionExpiredError } from '../session'
import { isLimitError } from '../saveError'
import { focusAfter, focusLost, focusQuietly, takeFocusTicket, type FocusTicket } from '../focus'
import { judgeExpiry, judgeReply, takeLoadTicket, type LoadNow, type LoadTicket } from '../tipsLoadGuard'
import { localDate } from '../format'
import UserText from './UserText.vue'
import {
  MINE_MORE,
  MINE_MORE_FAIL,
  MINE_NOTE_MS,
  MINE_RECIPE_GONE,
  MINE_RELOAD,
  MINE_REMOVE,
  MINE_RESTORE,
  MINE_RESTORE_UNSURE,
  MINE_RETRY,
  kindOfTab,
  mineAddedOn,
  mineEmpty,
  mineLeftMessage,
  mineLoadFail,
  mineRemoved,
  mineUnsure,
  type MineTab,
} from '../mineText'

const props = defineProps<{
  tab: MineTab
  /** いま見せているタブか。初めて見せたときに一覧を読む（見せていないタブは読まない） */
  active: boolean
}>()

const cs = useCookShare()
const tab = props.tab
const kind = kindOfTab(tab)
const me = () => cs.session.state.user?.id ?? null
let alive = true

const panelId = `mine-panel-${tab}`
const rootEl = ref<HTMLElement | null>(null)

// ---------------------------------------------------------------- 状態
type Row = { id: number; title: string; author: string; addedAt: string }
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
const loadNow = (): LoadNow => ({ alive, listGen, successSeq, user: me(), logoutSeq: cs.session.state.logoutSeq })

// ---------------------------------------------------------------- 返事の形（読めない返事を「0 件」に見せない）
const isPosInt = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 1
class Unreadable extends Error {}
function readPage(data: unknown): { items: Row[]; nextBefore: string | null } {
  if (!data || typeof data !== 'object') throw new Unreadable()
  const d = data as Record<string, unknown>
  if (!Array.isArray(d.items) || !(d.nextBefore === null || typeof d.nextBefore === 'string')) throw new Unreadable()
  // 同じ番号が 2 回あっても 1 つにまとめる
  const seen = new Set<number>()
  const items: Row[] = []
  for (const x of d.items as unknown[]) {
    const o = x as Record<string, unknown> | null
    if (!o || typeof o !== 'object' || !isPosInt(o.id) || typeof o.title !== 'string' || typeof o.authorDisplayName !== 'string' || typeof o.addedAt !== 'string') {
      throw new Unreadable()
    }
    if (seen.has(o.id)) continue
    seen.add(o.id)
    items.push({ id: o.id, title: o.title, author: o.authorDisplayName, addedAt: o.addedAt })
  }
  return { items, nextBefore: d.nextBefore }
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
  const { data } = await cs.session.call('GET', `/api/me/${tab}${q}`, { auth: true })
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
async function loadHead(focusTicket?: FocusTicket) {
  const gen = ++listGen
  const myHead = ++latestHead
  listUser = me()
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
      rows.value = [] // 読めなかった一覧を、古いまま出し続けない（古い並びを新しいと誤解させない）
      nextBefore.value = null
      phase.value = 'error'
    } else if (v === 'redo') after = 'redo' // 失敗の返事も、成功のあとに届いたものは使わない（行を消さず、読み直し直す）
  } finally {
    // 読んでいる間の印は、いちばん新しい先頭からの読み込みの終わりに必ず戻す（世代が人の変化で進んでも、戻し忘れない）
    if (myHead === latestHead) headLoading.value = false
    if (alive && gen === listGen) {
      if (after === 'expired') void cs.goLogin() // 戻る先は、いまの /me?tab=…（goLogin が fullPath を使う）
      else if (after === 'redo') void loadHead(focusTicket)
    }
  }
  if (focusTicket && alive && gen === listGen) await settleFocus(focusTicket)
}

/** 初めて見せたときに読む */
function start() {
  if (started.value) return
  started.value = true
  void loadHead()
}
watch(() => props.active, (a) => a && start(), { immediate: true })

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
  let after: 'none' | 'expired' | 'redo' = 'none'
  try {
    const page = await fetchPage(before)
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

// ---------------------------------------------------------------- 外す・戻すの失敗の行き先
/**
 * 外す・戻すの失敗の返事（SessionExpiredError を含む）を、どう扱うか決める：
 *  - ignore：人が変わった（成功も失敗も、いまの画面に混ぜない）・離れたあとの札切れ（ログイン画面へ動かさず、一言も出さない）
 *  - login：札を取り直せない（ログイン画面へ。ログイン後に自動では外さない・戻さない）
 *  - その他：here＝いまの画面に出す・left＝別の画面へ移ったあと（移った先に一言）。what は 404・429・結果が分からない
 */
type Failure = 'ignore' | 'login' | { here: boolean; what: 'gone' | 'limit' | 'unsure'; detail: string }
function judgeFailure(e: unknown, ticket: LoadTicket): Failure {
  if (e instanceof SessionExpiredError) {
    // 札切れの行き先は judgeExpiry だけが決める（要求を出した時点の人・明示のログアウトの通し番号と、いまの値を比べる）：
    //  ignore＝ログアウトを押したあと（窓の中でも）・取り直しの間に別の人がログインした：前の人の操作。いまの画面に混ぜない
    //  login＝本物の札切れ（取り直しもだめ）。離れたあとはログイン画面へ動かさず、一言も出さない
    //  unsure＝同じ人がまだログイン中（別のタブで取り直された）：この操作は送れたか分からない。下の「結果が分からない」と同じ扱い
    const x = judgeExpiry(ticket, loadNow())
    if (x === 'ignore') return 'ignore'
    if (x === 'login') return alive ? 'login' : 'ignore'
  } else if (judgeReply(ticket, loadNow()) === 'userChanged') return 'ignore'
  const here = alive
  if (e instanceof ApiError && e.status === 404) return { here, what: 'gone', detail: '' }
  if (isLimitError(e)) return { here, what: 'limit', detail: e.detail }
  return { here, what: 'unsure', detail: '' }
}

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
    await cs.session.call('DELETE', `/api/recipes/${row.id}/${kind}`, { auth: true })
    // 離れた・人が変わったあとの成功は、いまの画面に混ぜない（離れた先にも一言を出さない。反映は消えない）
    if (judgeReply(ticket, loadNow()) !== 'use') return
    await dropRow(row, mineRemoved(kind, row.title), true, focusTicket)
  } catch (e) {
    const f = judgeFailure(e, ticket)
    if (f === 'ignore') return
    if (f === 'login') {
      await cs.goLogin()
      return
    }
    if (!f.here) {
      cs.flash.show(f.what === 'limit' ? f.detail : mineLeftMessage(f.what === 'gone' ? 'gone' : 'unsure', kind, row.title), 'error')
    } else if (f.what === 'gone') {
      // レシピが消えていた：行を外して一言（戻すは出さない）。404 も「成功が確定した」に数える（古い一覧の返事を捨てて読み直し直す）
      await dropRow(row, MINE_RECIPE_GONE, false, focusTicket)
    } else {
      // 結果が分からない：行は残し（外れたか分からない）、行の中に一言。そのまま押し直せる
      rowMsg.value[row.id] = f.what === 'limit' ? f.detail : mineUnsure(kind, false)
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
    await cs.session.call('PUT', `/api/recipes/${id}/${kind}`, { auth: true })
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
    if (!f.here) {
      cs.flash.show(f.what === 'limit' ? f.detail : mineLeftMessage(f.what === 'gone' ? 'gone' : 'unsure', kind, note.title), 'error')
    } else if (f.what === 'gone') {
      // 外したレシピが、戻す前に消された：「外しました」の文を置きかえ、戻すは消す
      setNote({ id, title: note.title, base: MINE_RECIPE_GONE, restorable: false })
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
    role="tabpanel"
    tabindex="-1"
    :aria-labelledby="`mine-tab-${tab}`"
    :aria-busy="phase === 'loading' && started ? 'true' : undefined"
    class="mine-panel"
  >
    <template v-if="started">
      <template v-if="phase === 'error'">
        <p class="banner banner-notice">{{ mineLoadFail(tab) }}</p>
        <button type="button" class="btn btn-block" @click="reloadHead">{{ MINE_RETRY }}</button>
      </template>
      <template v-else-if="phase === 'ready'">
        <p v-if="rows.length === 0" class="muted">{{ mineEmpty(tab) }}</p>
        <ul v-else class="mine-list">
          <li v-for="r in rows" :key="r.id" :data-testid="`mine-row-${tab}-${r.id}`" class="mine-row">
            <RouterLink :to="`/recipes/${r.id}`" class="mine-title"><UserText tag="span" :data-testid="`mine-title-${tab}-${r.id}`" :text="r.title" /></RouterLink>
            <UserText tag="span" class="muted" :data-testid="`mine-author-${tab}-${r.id}`" :text="r.author" />
            <span class="muted">{{ dateOf(r.addedAt) }}</span>
            <!-- 送っている間は disabled にせず aria-disabled（disabled にすると印がページの先頭へ飛ぶ）。押しても何もしない -->
            <button type="button" class="btn" :aria-disabled="sendingOf(r.id) !== null ? 'true' : undefined" @click="remove(r)">{{ MINE_REMOVE }}</button>
            <p v-if="rowMsg[r.id]" class="banner banner-error mine-row-msg" role="alert">{{ rowMsg[r.id] }}</p>
          </li>
        </ul>
        <template v-if="moreFailed">
          <p class="banner banner-notice">{{ MINE_MORE_FAIL }}</p>
          <button type="button" class="btn btn-block" @click="more">{{ MINE_RETRY }}</button>
        </template>
        <button v-else-if="nextBefore !== null" type="button" class="btn btn-block" :aria-disabled="moreLoading || headLoading ? 'true' : undefined" @click="more">
          {{ MINE_MORE }}
        </button>
        <!-- 一覧の下に、読めているときはいつでも（0 件でも）：先頭から読み直す。読んでいる間は aria-disabled -->
        <button type="button" class="btn btn-block" :aria-disabled="headLoading ? 'true' : undefined" @click="reloadHead">{{ MINE_RELOAD }}</button>
      </template>
      <!-- 外したあとの一言：レシピごとに別々（外した行が続いても、先の「戻す」をあとの一言で消さない） -->
      <div v-for="n in notes" :key="n.id" :data-testid="`mine-note-${tab}-${n.id}`" class="banner banner-notice mine-note" role="status">
        <UserText tag="span" :text="n.base" />
        <span v-if="n.extra"> {{ n.extra }}</span>
        <button v-if="n.restorable" type="button" class="btn" :aria-disabled="sendingOf(n.id) !== null ? 'true' : undefined" @click="restore(n.id)">{{ MINE_RESTORE }}</button>
      </div>
    </template>
  </div>
</template>
