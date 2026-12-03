<script setup lang="ts">
// 詳細の「作ってみた」の箇所（第 3 段階 3-1。docs/screen-design-stage3.md の 2 節の 4・7、3 節、6 節の SC1〜SC7・SC10・SC13）。
// 名前（文言・data-testid・role）の一覧の本体は src/testing/cooksScenes.ts の先頭のコメント。
// 送信中の旗・番号札・預かりは、部品の外（cookStore.ts）に置く：離れて戻ってきても 2 回送らない・開き直しても同じ札で送り直せる。
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { useCookShare, useStash } from '../context'
import { ApiError, NetworkError, SessionExpiredError } from '../session'
import { isLimitError, isUncertain } from '../saveError'
import { checkCookText, cleanText } from '../validate'
// 出した赤い理由（メモ・コツ）は、打って直したら消す（押し直すまで残さない。errorsOnEdit.ts）
import { recheckOnInput, lateError } from '../errorsOnEdit'
import { COOK_REASONS, type CookReason } from '../cookStore'
import { planCook, planRestore, planTip, type CookPlan, type FormNow, type TipNow, type TipPlan } from '../cookPlan'
import { applyCookPlan } from '../cookExec'
import { op } from '../stashOps'
import { DRAFT_UNREADABLE, PENDING_NOT_STORED, PENDING_RESTORED } from '../draft'
import { focusAfter, takeFocusTicket } from '../focus'
import MineToggle from './MineToggle.vue'
import { createMineToggle, refreshable } from '../mineToggle'
import { write } from '../changeLedger'
import { inLogoutWindow } from '../tipsLoadGuard'
import {
  COOK_DIFFERENT,
  COOK_GONE,
  COOK_KEPT,
  COOK_PENDING_EXPIRED,
  COOK_REPLAYED,
  REASON_NAMES,
  tipMovedAside,
  tipsOtherRecords,
  TIP_GONE,
  TIP_UNSURE,
  TIP_FAIL,
  cookLeftMessage,
  tipLeftMessage,
} from '../cookText'

const props = defineProps<{
  recipe: { id: number; title: string; author: { id: number; displayName: string } }
  /** 詳細を読んだときの作った人の数（形が外れていたら null） */
  cookers: number | null
  /** 作者本人の返事にだけある失敗の理由のまとめ（形を確かめる前の値） */
  failReasons: unknown
  /** 詳細を読んだ人（札を付けて読んだ人の番号。ログインなしなら null） */
  viewerId: number | null
  /** 詳細を読んだ人の、このレシピの直近の記録の番号（myLast.id。なければ・読めなければ null）。預かりのコツを戻す記録（α の A） */
  myLastId: number | null
  /** 詳細の返事の myStaple がちょうど true だったか（読んだ人がログインしていたときだけ true にして渡す。「⭐ 定番にする」の最初の状態） */
  myStaple: boolean
  /** その詳細の GET を送る直前に取った番号（mineToggle.ts の toggleStamp。GET のあとに終わった ⭐ の結果を、古い中身より先に使う） */
  loadedAt: number
  /**
   * 詳細の台帳の読み手の札（changeLedger.ts の useChangeReread の token）。この画面が作ってみたの結果を自分で出したとき、詳細がその合図を受けないように渡す。
   * 詳細が静かに読み直すと loadedAt が変わる：送っていなければ、作った人の数と ⭐ を新しい中身にする（下の watch）
   */
  readerToken: object | null
}>()

const cs = useCookShare()
/** 預かりの画面の口（stash.ts。この画面が外れたら、ほかの画面がその枠の中身を変えていないときだけ後始末を書く。書くのは run に依頼書を渡すときだけ） */
const st = useStash()
let alive = true
onBeforeUnmount(() => {
  alive = false
  stapleToggle.value.dispose() // 送っている間に離れたあとの返事は、移った先に一言だけ出す
  // 送る前に離れる（別の画面へ移る・ログアウトでログイン画面へ・開き直し）：書きかけを黙って預かりに書く（2026-11-20 に決定＝B）
  stashUnsent(true)
  window.removeEventListener('pagehide', onPageHide)
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
// 本物のブラウザの再読み込み・タブを閉じるときは、部品が外れる前に画面が消えるので、pagehide でも書く
const onPageHide = () => stashUnsent(false)
window.addEventListener('pagehide', onPageHide)
// スマホでは、アプリを切りかえたあと OS がタブを殺すとき pagehide が来ないことがある。隠れた時点でも書いておく
// （PR #39 の見直しレビュー 2-2）。書く中身は pagehide と同じ。同じ札は上書きなので、何回呼ばれても預かりは 1 件のまま
const onVisibilityChange = () => {
  if (document.visibilityState === 'hidden') stashUnsent(false)
}
document.addEventListener('visibilitychange', onVisibilityChange)
// 同じ画面に 2 つ出ることはないが、テストは 2 つの画面（別のタブ）を同時に開くので、ラベルの id は部品ごとに変える
const uid = Math.random().toString(36).slice(2, 8)
const ids = { memo: `cook-memo-${uid}`, tip: `cook-tip-${uid}`, reasons: `cook-reasons-${uid}`, heading: `cook-heading-${uid}` }

const rid = props.recipe.id
const title = props.recipe.title
/**
 * 「⭐ 定番にする」の状態と動き（3-3 の ②-1。src/mineToggle.ts）。成功の画面は、記録 → 失敗 → また成功 などで作り直される箱なので、
 * 状態は箱の中ではなくここ（レシピごとに 1 つ）に持つ（押した結果が、作り直しで最初の状態に戻って食いちがわないように）。
 * 最初の状態は、詳細の myStaple がちょうど true のときだけ「押している」（詳細を読んだ人がいまもログインしている人のときだけ）
 */
const makeStaple = () => createMineToggle({ cs, recipeId: rid, title, kind: 'staple', viewerId: props.viewerId, loadedOn: props.myStaple, loadedAt: props.loadedAt, readerToken: props.readerToken })
const stapleToggle = shallowRef(makeStaple())
/** いまログインしている人の番号 */
const me = () => cs.session.state.user?.id ?? null
/**
 * この画面で最後に見た、ログイン中の人（再レビュー 2 回目の指摘 2）。札なしで読み直した詳細（viewerId が null）で書きかけを残し、
 * ログアウトしてから部品が外れたとき、書きかけの持ち主にする（「ログアウトしただけなら書く」。別の人がログインしていたら触らない）
 */
let lastUser: number | null = me()
watch(
  () => cs.session.state.user?.id ?? null,
  (id) => {
    if (id !== null) lastUser = id
  },
)
/** 詳細を読んだ人と、いまの人が同じか（ちがえば、その人向けの欄＝失敗の理由のまとめを出さない） */
const isViewer = computed(() => props.viewerId !== null && me() === props.viewerId)

// ---------------------------------------------------------------- 数（F4：「12 → 13」の前の数は、詳細を読んだときの cookers）
let loadedCookers = props.cookers
const shownCookers = ref<number | null>(props.cookers)
const isCount = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0
// 詳細が静かに読み直した（docs/change-ledger.md の 6 節）：送っていなければ数を新しい中身にする（送っている最中は、その返事が数を出す）。
// 成功の画面を出している間は「12 → 13」の前の数を変えない。⭐ は、送っていない・一言を出していないときだけ作り直す
watch(
  () => props.loadedAt,
  () => {
    if (sending.value) return
    if (panel.value === null) loadedCookers = props.cookers
    shownCookers.value = props.cookers
    if (refreshable(stapleToggle.value)) {
      stapleToggle.value.dispose()
      stapleToggle.value = makeStaple()
    }
  },
)

// ---------------------------------------------------------------- 失敗の理由のまとめ（作者本人だけ。SC13）
const failRows = computed(() => {
  if (!isViewer.value || props.viewerId !== props.recipe.author.id) return null
  const fr = props.failReasons
  // 形の外れた返事（配列・null・文字）は「なし」。人数は 1 以上の整数だけ（負・小数・文字は出さない）
  if (!fr || typeof fr !== 'object' || Array.isArray(fr)) return null
  const m = fr as Record<string, unknown>
  return COOK_REASONS.filter((c) => typeof m[c] === 'number' && Number.isInteger(m[c]) && (m[c] as number) >= 1).map((c) => ({ code: c, n: m[c] as number }))
})

// ---------------------------------------------------------------- 送っているか（アプリ全体の旗）
const sending = computed(() => {
  const u = me()
  return u !== null && st.cook.isSending(u, rid)
})

// ---------------------------------------------------------------- 😅 のフォーム
const formOpen = ref(false)
const reasons = ref<CookReason[]>([])
const memo = ref('')
const memoError = ref('')
const reasonsError = ref('')
const pressed = (c: CookReason) => reasons.value.includes(c)
/** 😅 のフォームに書きかけがあるか（理由か、前後の空白・見えない字を除いたメモ） */
const formWriting = () => formOpen.value && (reasons.value.length > 0 || cleanText(memo.value) !== '')
function toggleReason(c: CookReason) {
  reasons.value = pressed(c) ? reasons.value.filter((x) => x !== c) : COOK_REASONS.filter((x) => x === c || reasons.value.includes(x))
  // 理由の下の赤い字は、サーバーが断ったときにだけ出る（画面には理由の確かめがない）。選び直したら消す（押し直すまで残さない。errorsOnEdit.ts と同じ決まり）
  reasonsError.value = ''
}

// ---------------------------------------------------------------- 結果の帯（role="alert"）と成功の画面
const band = ref<string[] | null>(null)
type Panel = { kind: 'good' | 'fail'; cookId: number; firstTime: boolean; prev: number | null; cookers: number | null; restored: boolean }
const panel = ref<Panel | null>(null)

// ---------------------------------------------------------------- コツ
const tipText = ref('')
const tipError = ref('')
const tipBand = ref<string[] | null>(null)
const tipOk = ref(false)
const tipSending = computed(() => !!panel.value && st.cook.isTipSending(panel.value.cookId))

// ---------------------------------------------------------------- 預かり（F3・F6・ログインの期限切れ）
/** 預かりに書いてある札（この画面が預けた・戻した。入力を直したら預かりも直す） */
let heldKey: string | null = null
/** 預かりにコツを書いてあるか（記録の番号） */
let heldTip: number | null = null

/** 記録かレシピが消えた（コツの 404）記録の番号。この記録のコツは、離れるときも書きかけとして預けない（レビュー指摘 3） */
let goneTip: number | null = null

/** この画面が送っている記録（札と結果）。離れる・ページが隠れるときの預け方を決めるのに使う */
let inFlight: { key: string; result: 'good' | 'fail' } | null = null
/** いちばん最近、送るのに成功したコツの文（その文のまま離れたときは、書きかけとして預けない） */
let sentTipBody: string | null = null
/**
 * いまの記録：預かりのコツから成功の画面を開き直すのは、この記録の分だけ（2026-11-21 にユーザーが決定＝α の A）。
 * ほかの記録のコツは、restore が文を添えた一言を出して外す（α の残りの A）。分からない（札なしで読んだ詳細など）ときは null＝開かず・外さない。
 * 詳細の myLast と、アプリで記録が確かになった番号（cookStore の lastMade。離れた画面で受けた成功も入る）の新しいほう
 * （送っている間に開いた画面の myLast は古いことがある。再レビュー指摘 5。番号は記録の順に増える）
 */
const currentCook = (u: number): number | null => {
  const n = Math.max(st.cook.lastMade(u, rid) ?? 0, props.myLastId ?? 0)
  return n > 0 ? n : null
}
/** この画面が送っている最中のコツ（記録の番号と文） */
let tipInFlight: { cookId: number; body: string } | null = null

// ---------------------------------------------------------------- 預かりを書く所は、ここだけ（2026-11-20 にユーザーが決定：1 か所にまとめる）
// どうするか（預ける・外す・何もしない）は cookPlan.ts の planCook・planTip が決め、ここはその計画を実行するだけ。
// 出口（入力を直した・離れる・ページが隠れる・送る直前・返事の成功／404／結果が分からない／確かな失敗／札切れ）ごとに書き足さない

/** いまの 😅 のフォーム */
const formNow = (): FormNow => ({ open: formOpen.value, writing: formWriting(), reasons: [...reasons.value], note: memo.value })
/** いまのコツ欄 */
const tipNow = (): TipNow => ({
  cookId: panel.value?.cookId ?? null,
  good: panel.value?.kind === 'good',
  text: tipText.value,
  blank: cleanText(tipText.value) === '',
  sentBody: sentTipBody,
  gone: !!panel.value && panel.value.cookId === goneTip,
  sending: tipSending.value,
})
/**
 * 預かりに書けなかったとき（sessionStorage が満杯など。この画面のメモリだけ）の伝え方：
 * now＝いまの画面に／navigating＝移った先に（離れるとき）／login＝ログイン画面とその先に（札切れ）／none＝出せない（pagehide）
 */
type NotStored = 'now' | 'navigating' | 'login' | 'none'
function reportNotStored(stored: boolean, how: NotStored) {
  if (stored || how === 'none') return
  if (how === 'login') cs.flash.show(PENDING_NOT_STORED, 'error', { navigating: true, navs: 2, owner: 'cook-login' })
  else if (how === 'navigating') cs.flash.show(PENDING_NOT_STORED, 'error', { navigating: true })
  else cs.flash.show(PENDING_NOT_STORED, 'error')
}
/** 記録の計画を実行する。eventKey＝出来事の札（送った札。なければ null） */
function runCook(p: CookPlan, owner: number, eventKey: string | null, how: NotStored): boolean {
  // 計画を預かりの置き場に当てはめる所は cookExec.ts（不変条件の検査は cooks-exec-matrix.test.ts）。ここは、画面の旗と一言だけ
  const r = applyCookPlan(st, p, { owner, rid, eventKey, heldKey, reasons: reasons.value, note: memo.value, now: cs.now() })
  heldKey = r.heldKey
  if (r.attempted) reportNotStored(r.stored, how)
  if (p.reopen) st.cook.live.restored++
  return r.stored
}
/** コツの計画を実行する */
function runTip(p: TipPlan, owner: number, how: NotStored): boolean {
  if (p.drop) st.run(op.cookDropTip(owner, rid, p.drop.cookId, cs.now(), p.drop.bodies))
  // heldTip を外すのは 404（記録かレシピが消えた）のときだけ。欄を空にして外したあとの打ち直しも、その場で預かりに書く（レビュー指摘 4）
  if (p.gone && p.drop !== null && heldTip === p.drop.cookId) heldTip = null // 同じ記録の 404 のときだけ（レビュー指摘 4）
  let stored = true
  if (p.put) {
    stored = st.run(op.cookPut(owner, rid, { tip: p.put }, cs.now()))
    if (p.holdTip) heldTip = p.put.cookId
    reportNotStored(stored, how)
  }
  if (p.reopen) st.cook.live.restored++
  return stored
}

// 預けているあいだに入力を直したら、預かりも直す（直したあとで開き直しても、直した入力が戻るように）
watch([reasons, memo], () => {
  const u = me()
  if (u !== null) runCook(planCook({ kind: 'edit', heldKey, sendingHere: sending.value }, formNow()), u, null, 'now')
})
// コツ：欄を空にしたら外し、直したら書き直す（再レビュー指摘 5）
watch(tipText, () => {
  const u = me()
  if (u !== null) runTip(planTip({ kind: 'edit', heldTip, sending: tipSending.value }, tipNow()), u, 'now')
})

/**
 * 離れる・ページが隠れるときの書きかけを、預かりに書く（docs/screen-design-stage3.md 3 節の「作ってみたの預かりと送り直し」。
 * SC27〜SC30・SC39〜SC42・SC44〜SC46・SC48）。何を書くかは planCook・planTip（cookPlan.ts）が決める：
 * - 書いた人（詳細を読んだ人）の預かりにする。別の人がログインしているときは触らない（ログアウトしただけなら書く＝同じ人が戻れば開き直す）
 * - 😅：理由かメモ（前後の空白・見えない字を除いて）があるときだけ。この画面が送っている間は、送る直前に預けた送った札の預かりを、いまの入力で書き直す（A）
 * - コツ：成功の画面があり、文があり、送り終えた文そのままでないときだけ（送っている間も、いまの文で書き直す＝A）
 */
function stashUnsent(fromUnmount: boolean) {
  // 持ち主は、詳細を読んだ人。札なしで読み直した詳細（札の取り直しが 500 など）では、この画面で最後に見たログイン中の人（再レビュー指摘 2）
  const owner = props.viewerId ?? lastUser
  if (owner === null) return
  const cur = me()
  // 今は到達しない守り：別の人のログインはログイン画面でしか起きず、そのときこの部品はもう外れている
  // （詳細の上でログインできる作りを足したら、この場面のテストを足す。レビュー指摘 14）
  if (cur !== null && cur !== owner) return
  // sessionStorage に書けなかった（この画面のメモリだけ）：画面の中の移動なら、移った先に伝える（レビュー指摘 8）。
  // pagehide（再読み込み・タブを閉じる）では、もう画面に一言を出せない（メモリの分も消える）。
  // 預けた札・コツは heldKey・heldTip になる（ページが隠れたあと bfcache で同じ画面に戻って直しても、預かりが追いつく。レビュー指摘 6b）
  const how: NotStored = fromUnmount ? 'navigating' : 'none'
  runCook(planCook({ kind: 'stash', inFlightHere: inFlight, inFlightElsewhere: st.cook.isSending(owner, rid) }, formNow()), owner, inFlight?.key ?? null, how)
  runTip(planTip({ kind: 'stash' }, tipNow()), owner, how)
}

/**
 * 預かりから戻す（開いたとき・離れたあとの失敗で預かりが増えたとき）。自動では送らない。
 * いま書いている途中のもの（開いているフォーム・成功の画面）は上書きしない
 */
function restore() {
  const u = me()
  // どう戻すかは planRestore（cookPlan.ts）が決める。ここは、いまの状態を渡して、計画を預かりと画面に当てはめるだけ
  // （預かりを書く所を 1 つにする＝チェックリスト C5。2026-11-30、4-1 の C-F6a：前はここで預かりを直接書いていた）
  // 詳細を読んだ人とちがう人には戻さない。札なしで読み直した詳細（viewerId が null）では、いまログインしている人の預かりを戻す（再レビュー指摘 2）
  const userOk = u !== null && (props.viewerId === null || u === props.viewerId)
  const e = u !== null ? st.cook.get(u, rid) : null
  // 記録を送っている間は、いまの記録が決まらない（成功すれば新しい記録になる）：コツは開かず・言わず・外さない。返事のあと、send の finally が開き直させる（再レビュー指摘 5）
  const cookSending = u !== null && st.cook.isSending(u, rid)
  const p = planRestore({
    userOk,
    cook: e?.cook ? { ...e.cook, expired: st.cook.expired(e, cs.now()) } : null,
    formOpen: formOpen.value,
    cookSending,
    tips: Object.entries(e?.tips ?? {}).map(([k, body]) => ({ cookId: Number(k), body, clean: cleanText(body) !== '', sending: st.cook.isTipSending(Number(k)) })),
    current: u === null || cookSending ? null : currentCook(u),
    panelCookId: panel.value?.cookId ?? null,
  })
  if (u === null || !userOk) return
  if (p.cook?.kind === 'expire') {
    // 6 日を過ぎた・時計が戻った：札は使わない（書いたものは戻す）。前の記録が保存されたかを伝える
    st.run(op.cookPut(u, rid, { cook: null }, cs.now()))
    st.cook.dropKey(u, rid, p.cook.key)
    cs.flash.show(COOK_PENDING_EXPIRED, 'notice')
  } else if (p.cook?.kind === 'adopt') st.cook.adoptKey(u, rid, p.cook.key)
  if (p.form) {
    formOpen.value = true
    reasons.value = [...p.form.reasons]
    memo.value = p.form.note
  }
  if (p.holdKey && p.cook) heldKey = p.cook.key
  for (const id of p.dropTips) st.run(op.cookDropTip(u, rid, id, cs.now()))
  // ほかの記録のコツ：一言は 1 つにまとめ、上限で押し出さない（keep。外したあとは、文がこの一言にしか残らない。再レビュー指摘 1）
  if (p.others.length > 0) {
    cs.flash.show(tipsOtherRecords(p.others), 'notice', { keep: true })
    for (const t of p.others) st.run(op.cookDropTip(u, rid, t.cookId, cs.now()))
  }
  if (p.openTip) {
    panel.value = { kind: 'good', cookId: p.openTip.cookId, firstTime: false, prev: null, cookers: null, restored: true }
    tipText.value = p.openTip.body
    heldTip = p.openTip.cookId
  }
  if (p.restored) cs.flash.show(PENDING_RESTORED, 'notice')
  if (st.cook.takeBroken()) cs.flash.show(DRAFT_UNREADABLE, 'notice')
}
restore()
// 送っている間に離れた画面が、あとで失敗して入力を預けた（F6）：いまこの画面を開いていれば、ここで開き直す
watch(
  () => st.cook.live.restored,
  () => {
    if (alive) restore()
  },
)

// ---------------------------------------------------------------- 記録する（😋・😅 の「記録する」）
function pressGood() {
  if (sending.value) return // 送っている間（2 回押し・離れて戻ってきた画面）
  void send('good')
}
function openFail() {
  if (sending.value) return
  if (me() === null) {
    void cs.goLogin()
    return
  }
  formOpen.value = true
}
function record() {
  if (sending.value) return
  void send('fail')
}

/** 送った中身と、返事の記録（同じ番号札の 2 回目なら最初の記録）が同じか（F2） */
function sameCook(sent: { result: string; reasons?: string[]; note?: string }, cook: Record<string, unknown>): boolean {
  const got = Array.isArray(cook.reasons) ? (cook.reasons as unknown[]).filter((x) => typeof x === 'string') : []
  const want = sent.reasons ?? []
  const sameReasons = got.length === want.length && want.every((r) => got.includes(r))
  const note = typeof cook.note === 'string' ? cook.note : ''
  return cook.result === sent.result && sameReasons && note === (sent.note ?? '')
}

async function send(result: 'good' | 'fail') {
  const userId = me()
  if (userId === null) {
    // ログインしていない：札切れと同じ道（ログイン画面へ。戻り先はこの詳細）。何も記録しない
    void cs.goLogin()
    return
  }
  if (st.cook.isSending(userId, rid)) return
  memoError.value = ''
  reasonsError.value = ''
  let body: { result: 'good' | 'fail'; reasons?: CookReason[]; note?: string }
  if (result === 'fail') {
    const c = checkCookText(memo.value, 'note')
    if (c.error) {
      memoError.value = c.error // 画面で先に止める（サーバーと同じ文言）
      return
    }
    body = { result: 'fail', reasons: COOK_REASONS.filter((r) => reasons.value.includes(r)), ...(c.value !== '' ? { note: c.value } : {}) }
  } else {
    body = { result: 'good' }
  }
  band.value = null
  const key = st.cook.keyFor(userId, rid)
  // 送った時点の 😅 の入力（メモは打ったままの字）。送っている間に直したかを見るのに使う
  const sentReasons = [...(body.reasons ?? [])]
  const sentNote = result === 'fail' ? memo.value : ''
  /** 送っている間に、😅 の理由・メモを直したか（直した分は、預けるときに失わない。レビュー指摘 5） */
  const editedSince = () =>
    result === 'fail' && (memo.value !== sentNote || reasons.value.length !== sentReasons.length || reasons.value.some((r) => !sentReasons.includes(r)))
  // この札が、送る前から預かりで「送った」だったか（前の送信の結果が分からない）。札切れのときに、送る前の値へ戻すのに使う（β の A）
  const before = st.cook.get(userId, rid)?.cook
  const sentBefore = !!before && before.key === key && before.sent
  st.cook.setSending(userId, rid, true)
  inFlight = { key, result }
  // 送る直前に、番号札と入力を「送っていない書きかけ」として預ける（送っている間に再読み込み・タブを閉じても、同じ札で送り直せる。
  // 2026-11-20 にユーザーが決定＝A。返事の後始末が外す・「送った」へ書き直す）
  // 書けなかった（sessionStorage が満杯）ことは、ここでは伝えない：送りが成功すれば預かりは要らないので、事実に合わない（レビュー指摘 5）。
  // 失敗したときは、返事の後始末で預け直すときに伝える
  runCook(planCook({ kind: 'beforeSend', key, result }, formNow()), userId, key, 'none')
  // 返事が来たとき「まだこの画面か・同じ人か」（ちがえば、成功の画面・数・帯を書かず、一言だけ。SC3）
  const seq0 = cs.session.state.logoutSeq // 送った時点の明示のログアウトの通し番号（ログアウトを押したあとの窓の札切れを見分ける）
  const sameUser = () => me() === userId
  const same = () => alive && sameUser()
  /** 返事の預かりの後始末（どうするかは planCook が決める。ここだけで預かりを書く） */
  const settle = (outcome: 'ok' | 'uncertain' | 'certain' | 'gone' | 'sessionExpired', keepInput: boolean, how: NotStored) => {
    const stored = runCook(
      planCook(
        { kind: 'reply', key, result, outcome, onScreen: same(), sameUser: sameUser(), loggedOut: cs.session.state.user === null, keepInput, sentBefore },
        formNow(),
      ),
      userId,
      key,
      how,
    )
    // 返事の後始末が済んだ：もう「この画面が送っている」ではない。このあとのログイン画面への移動（札切れ）で部品が外れても、
    // 離れるときの預け（stash の A1）が、いま書いた預かりを「送った」で書き直さない
    if (inFlight?.key === key) inFlight = null
    return stored
  }
  const ticket = takeFocusTicket()
  try {
    // 台帳を通して送る（docs/change-ledger.md の 3 節 postCook）。返事のときまだこの画面・同じ人なら、この画面が数と成功の画面を自分で出すので、
    // 詳細（readerToken）はその合図を受けない。離れていれば、戻った詳細が静かに読み直す
    const { status, data } = await write<{ cook?: Record<string, unknown>; cookers?: unknown; firstTime?: unknown }>(
      cs,
      { road: 'postCook', id: rid },
      'POST',
      `/api/recipes/${rid}/cooks`,
      { auth: true, body, headers: { 'Idempotency-Key': key } },
      () => (same() ? props.readerToken : null),
    )
    const cook = data?.cook
    // 2xx でも、記録の番号がない返事は読めない返事（結果が分からない失敗）として扱う
    if (!cook || typeof cook !== 'object' || !Number.isInteger(cook.id) || (cook.id as number) < 1) throw new NetworkError('サーバーの返事を読めませんでした')
    // F2：同じ札の 2 回目（200）で、記録されていた中身が、いま送った中身とちがう
    const differs = status === 200 && !sameCook(body, cook)
    // Q1（2026-11-20 に決定）：200＝前の送信がすでに記録されていた。中身が同じでも、今回の分は新しく記録していないと伝える
    const replayed = status === 200 && !differs
    // 😅 の入力を、まだ記録されていないものとして残すか：F2 で中身がちがった（Q2）・送っている間に直した（レビュー指摘 5）
    const keepInput = result === 'fail' && (differs || editedSince())
    // 成功が確かになった：札と預かりを捨てる（次の押下は新しい札＝「本当にもう 1 回作った」は 2 件になる）。人が変わっていたら、送った人の預かりを札が同じときだけ外す（B1）。
    // 離れていて残すべき入力（Q2・送っている間に直した・😋 のときの 😅 の書きかけ）は、新しい札の書きかけとして預ける
    // 記録が確かになった：アプリ全体の「いまの記録」を進める（離れた画面で受けても。再レビュー指摘 5）
    st.cook.noteMade(userId, rid, cook.id as number)
    settle('ok', keepInput, 'now')
    if (!same()) {
      cs.flash.show(
        differs ? `「${title}」は、${COOK_DIFFERENT}` : replayed ? `「${title}」は、${COOK_REPLAYED}` : cookLeftMessage('ok', title),
        differs || replayed ? 'notice' : 'done',
        // 内容がちがった・前の送信が記録されていた：離れた先の結果の一言なので、上限で捨てない（赤でないので keep。4-1 の画面の小さい C-F9）
        differs || replayed ? { keep: true } : {},
      )
      // ログアウトしても画面は開いたまま（人が変わった）：記録された 😅 の入力をフォームに残すと、離れるときに書きかけとして預け直され、
      // 同じ人がログインすると記録済みのメモが「戻しました」で出る（再レビュー指摘 1）。記録されたので消す
      if (alive && result === 'fail' && !keepInput) {
        formOpen.value = false
        reasons.value = []
        memo.value = ''
      }
      return
    }
    if (isCount(data.cookers)) shownCookers.value = data.cookers
    const firstTime = data.firstTime === true
    // 前の画面のコツ欄に、まだ送っていない文があった（戻したコツ欄など）：新しい記録へは移さず、預かりからも外し、文を添えて伝える（レビュー指摘 6a）
    const oldPanel = panel.value
    // 欄の文が、いま送っている最中の文そのままなら言わない（届けば保存される。返事の後始末が預かりを外す・書き直す。Opus のレビュー指摘 3）。
    // 送っている間に直していたら、直した文は送られていないので、今までどおり文を添えて伝える（黙って消さない）
    const inFlightSame = !!oldPanel && st.cook.isTipSending(oldPanel.cookId) && tipInFlight?.cookId === oldPanel.cookId && tipInFlight.body === tipText.value
    if (
      oldPanel &&
      oldPanel.cookId !== (cook.id as number) &&
      !inFlightSame &&
      cleanText(tipText.value) !== '' &&
      tipText.value !== sentTipBody
    ) {
      runTip(planTip({ kind: 'movedAside', cookId: oldPanel.cookId }, tipNow()), userId, 'none')
      cs.flash.show(tipMovedAside(tipText.value), 'notice')
    }
    // 成功の画面は、記録された結果（返事の cook.result）に合わせる（送った結果ではない。同じ札の送り直しで、前の 😋 が記録されていたことがある。レビュー指摘 1）
    const kind: 'good' | 'fail' = cook.result === 'good' || cook.result === 'fail' ? cook.result : result
    const after = isCount(data.cookers) ? data.cookers : null
    panel.value = {
      kind,
      cookId: cook.id as number,
      firstTime,
      // 前の数は、詳細を読んだときの数（F4）。後の数が前より大きいときだけ出す（「13 → 13」を出さない。Q3）
      prev: firstTime && loadedCookers !== null && after !== null && after > loadedCookers ? loadedCookers : null,
      cookers: after,
      restored: false,
    }
    heldTip = null
    sentTipBody = null // 新しい記録には、まだコツを送っていない
    tipText.value = ''
    tipOk.value = false
    tipBand.value = null
    tipError.value = ''
    if (result === 'fail' && !keepInput) {
      // 本人だけのメモ・理由は、記録したら消す（次の記録は空から）
      formOpen.value = false
      reasons.value = []
      memo.value = ''
    }
    // 入力が記録されなかった・前の送信だった、を伝える一言：上限で捨てない（4-1 の画面の小さい C-F9）
    if (differs) cs.flash.show(COOK_DIFFERENT, 'notice', { keep: true })
    else if (replayed) cs.flash.show(COOK_REPLAYED, 'notice', { keep: true })
    // 押したボタン（「記録する」）が消えるときは、成功の画面へ印を移す（C3）
    await nextTick()
    focusAfter(ticket, resultBox.value)
  } catch (e) {
    if (e instanceof SessionExpiredError) {
      // 札が切れた（取り直しもだめ）：入力と番号札を預けて、ログイン画面へ（同じ人が戻れば開き直す。自動では送らない）。
      // 😋 のときに 😅 の書きかけがあれば、😋 は記録されていないので、😅 の書きかけを新しい札で（再レビュー 2 回目の指摘 1）。
      // 別の人がログインしているときは触らない
      // ログアウトを押したあとの窓（まだだれもログインし直していない）に届いた札切れは、ログイン画面へ動かさず、一言も出さない
      // （ヘッダーが、ログアウトの通信のあとに行き先へ移す）。ログアウトのあとにだれかがログインし直していれば、窓の外（下の今までの一言）。
      // 入力は、いつもの札切れと同じに預かりへ（同じ人が入り直せば開き直す）。どこへも移らないので、預けられなかったときは「いま」伝える
      const byLogout = inLogoutWindow(seq0, cs.session.state)
      settle('sessionExpired', false, alive && !byLogout ? 'login' : 'now')
      if (byLogout) {
        // 何も出さない・動かさない
      } else if (alive && cs.session.state.user === null) {
        await cs.goLogin()
        if (cs.router.currentRoute.value.path !== '/login') cs.flash.hide(PENDING_NOT_STORED, 'cook-login')
      } else if (cs.session.state.user?.id === userId) {
        // 同じ人がログインし直していた：預かりから開き直すので、もう一度押してもらう（レビュー指摘 6。SC57）
        cs.flash.show(`「${title}」の記録は、ログインし直したため送られませんでした。もう一度押してください`, 'error')
      } else if (cs.session.state.user) {
        // 別の人がログインした：預かりに触らず、一言だけ（どのレシピの記録かを入れる。SC3）
        cs.flash.show(`「${title}」の記録は、ログインが切りかわったため送られませんでした`, 'error')
      } else {
        cs.flash.show('もう一度ログインしてください', 'notice')
      }
      return
    }
    const uncertain = isUncertain(e)
    const gone = e instanceof ApiError && e.status === 404
    // 預かりの後始末（planCook）：404＝札も預かりも捨て、離れていれば書いたものを新しい札で／結果が分からない＝同じ札で預ける（F3）／
    // 確かな失敗＝離れていて書いたものがあれば「送っていない」で預ける（F6・再レビュー指摘 4）。送っている間に直した入力を預ける（レビュー指摘 5）
    // 409（fields.idempotencyKey＝番号札が別の記録で使われた）は、札がもう使えない点で 404 と同じ（同じ札で押し直しても何度でも 409）：
    // 「gone」の計画（札を捨てる・書いたものは新しい札の「送っていない」書きかけ）にする。入力は欄に残り、次の押下は新しい札（R7）
    settle(gone || isKeyConflict(e) ? 'gone' : uncertain ? 'uncertain' : 'certain', false, 'now')
    if (!same()) {
      // 離れた画面：結果の一言だけ
      cs.flash.show(cookLeftMessage(uncertain ? 'unsure' : 'fail', title, isLimitError(e) ? e.detail : undefined), 'error')
      return
    }
    band.value = describeCookFailure(e, result, { note: sentNote, reasons: sentReasons })
  } finally {
    st.cook.setSending(userId, rid, false)
    if (inFlight?.key === key) inFlight = null
    // 離れた画面の返事：送っている間に開いた同じレシピの画面は、いまの記録が決まらないのでコツを開かずにいた。
    // 送り終えたので、いまの記録で開き直させる（成功＝新しい記録・失敗＝前の記録のまま。再レビュー指摘 5）
    if (!same()) st.cook.live.restored++
  }
}

/** 409 で fields.idempotencyKey がある＝番号札が別の記録で使われた（サーバーは何も保存していない。札はもう使えない） */
function isKeyConflict(e: unknown): boolean {
  return e instanceof ApiError && e.status === 409 && e.fields?.idempotencyKey !== undefined
}

/** 記録の失敗の帯（role="alert"）と、欄の下の理由。言い分け：確か＝「できませんでした」、分からない＝「できたか分かりません」 */
function describeCookFailure(e: unknown, result: 'good' | 'fail', sent: { note: string; reasons: CookReason[] }): string[] {
  const kept = result === 'fail' ? COOK_KEPT : ''
  if (isLimitError(e)) return [e.detail] // 上限：サーバーの理由をそのまま（「分かりません」を付けない）
  if (e instanceof ApiError && e.status === 404) return [`${COOK_GONE}。${kept}`]
  if (!isUncertain(e) && e instanceof ApiError) {
    const rest: string[] = []
    for (const [k, v] of Object.entries(e.fields ?? {})) {
      // 欄があるもの（😅 のメモ・理由）はその欄の下へ。欄がないもの（番号札・結果など）は捨てずに帯へ
      // 送っている間もメモ・理由を直せる。届いた理由は送った値へのものなので、直していたら、いまの値で確かめ直す（lateError。理由のボタンは画面に確かめがないので、選び直していたら出さない）
      if (result === 'fail' && k === 'note') memoError.value = lateError(String(v), sent.note, memo.value, (t) => checkCookText(t, 'note'))
      else if (result === 'fail' && k === 'reasons') reasonsError.value = lateError(String(v), [...sent.reasons].sort(), [...reasons.value].sort())
      else rest.push(String(v))
    }
    const lines = [`記録できませんでした。${kept}`, ...rest]
    if (Object.keys(e.fields ?? {}).length === 0) lines.push(e.detail || `サーバーでエラーが起きました（${e.status}）`)
    return lines
  }
  const button = result === 'fail' ? '「記録する」' : '「😋 おいしかった」'
  return [`記録できたか分かりません。${kept}`, `もう一度${button}を押してください（同じ記録として送るので、重複しません）`]
}

// ---------------------------------------------------------------- コツを送る（PUT /api/cooks/{id}/tip。成功は 204）
async function sendTip() {
  const p = panel.value
  if (!p || p.kind !== 'good') return
  const userId = me()
  if (userId === null) {
    // ログアウトしていた：書いた文を預けて（札切れと同じ計画）、ログイン画面へ
    const owner = props.viewerId ?? lastUser
    if (owner !== null) {
      const ev = { kind: 'reply', cookId: p.cookId, outcome: 'sessionExpired', onScreen: true, sameUser: false, loggedOut: true, sentBody: tipText.value } as const
      runTip(planTip(ev, tipNow()), owner, 'login')
    }
    void cs.goLogin()
    return
  }
  if (st.cook.isTipSending(p.cookId)) return // 2 回押し
  tipError.value = ''
  tipBand.value = null
  tipOk.value = false
  const c = checkCookText(tipText.value, 'tip')
  if (c.error) {
    tipError.value = c.error // 空・長さ・使えない字は、送らずに欄の下へ（サーバーと同じ文言）
    return
  }
  const sent = { cookId: p.cookId, body: tipText.value }
  const seq0 = cs.session.state.logoutSeq // 送った時点の明示のログアウトの通し番号（ログアウトを押したあとの窓の札切れを見分ける）
  const sameUser = () => me() === userId
  const same = () => alive && sameUser() && panel.value?.cookId === sent.cookId
  /** 返事の預かりの後始末（どうするかは planTip が決める。ここだけで預かりを書く） */
  const settle = (outcome: 'ok' | 'uncertain' | 'certain' | 'gone' | 'sessionExpired', how: NotStored) =>
    runTip(
      planTip(
        { kind: 'reply', cookId: sent.cookId, outcome, onScreen: same(), sameUser: sameUser(), loggedOut: cs.session.state.user === null, sentBody: sent.body },
        tipNow(),
      ),
      userId,
      how,
    )
  st.cook.setTipSending(sent.cookId, true)
  tipInFlight = sent
  // 送る直前に、その記録のコツの文を預ける（送っている間に閉じても文が残る＝A。成功したら外れる）
  runTip(planTip({ kind: 'beforeSend', cookId: sent.cookId }, tipNow()), userId, 'none') // 書けなくても、ここでは伝えない（記録と同じ）
  try {
    // 台帳を通して送る（docs/change-ledger.md の 3 節 putTip）。当てる読み手はない：この画面のみんなのコツの欄も、離れて戻った欄も、
    // 合図で先頭から読み直す（3-2 の SC90。前は成功のときだけ詳細経由で tipSent を出していた。結果が分からないときも読み直すようになった）
    await write(cs, { road: 'putTip', id: rid }, 'PUT', `/api/cooks/${sent.cookId}/tip`, { auth: true, body: { body: c.value } })
    // 成功：預かりのコツを外す（送った文と、いまの欄の文のどちらか。ページが隠れたあと直して送った場合も、古い文を残さない。レビュー指摘 6b）。
    // 送っている間に直して離れた：直した文は、まだ送っていない書きかけとして預ける（戻ると開き直す。レビュー指摘 5）
    settle('ok', 'now')
    if (heldTip === sent.cookId && tipText.value === sent.body) heldTip = null
    if (panel.value?.cookId === sent.cookId) sentTipBody = sent.body
    if (!same()) {
      cs.flash.show(tipLeftMessage('ok', title), 'done')
      return
    }
    tipOk.value = true
  } catch (e) {
    if (e instanceof SessionExpiredError) {
      // ログアウトを押したあとの窓に届いた札切れ：記録の送りと同じ（動かさない・一言も出さない。入力は預かりへ）
      const byLogout = inLogoutWindow(seq0, cs.session.state)
      settle('sessionExpired', alive && !byLogout ? 'login' : 'now')
      if (byLogout) {
        // 何も出さない・動かさない
      } else if (alive && cs.session.state.user === null) {
        await cs.goLogin()
        if (cs.router.currentRoute.value.path !== '/login') cs.flash.hide(PENDING_NOT_STORED, 'cook-login')
      } else if (cs.session.state.user?.id === userId) {
        cs.flash.show(`「${title}」のコツは、ログインし直したため送られませんでした。もう一度押してください`, 'error')
      } else if (cs.session.state.user) {
        cs.flash.show(`「${title}」のコツは、ログインが切りかわったため送られませんでした`, 'error')
      } else {
        cs.flash.show('もう一度ログインしてください', 'notice')
      }
      return
    }
    const uncertain = isUncertain(e)
    const gone = e instanceof ApiError && e.status === 404
    // 預かりの後始末（planTip）：404＝その記録のコツの預かりを文に関係なく外し、もう預けない（レビュー指摘 3。欄の文字は画面に残す）／
    // 離れた＝いまの文を預けて開き直させる（F6・レビュー指摘 5）／画面にいて結果が分からない＝預ける（置きかえなので 2 つにならない）
    settle(gone ? 'gone' : uncertain ? 'uncertain' : 'certain', 'now')
    if (gone) goneTip = sent.cookId
    if (!same()) {
      // 離れた画面：一言だけ
      cs.flash.show(tipLeftMessage(uncertain ? 'unsure' : 'fail', title, isLimitError(e) ? e.detail : undefined), 'error')
      return
    }
    if (uncertain) {
      tipBand.value = [`${TIP_UNSURE}。${COOK_KEPT}`, 'もう一度「コツを送る」を押してください（置きかえなので、重複しません）']
    } else if (isLimitError(e)) {
      tipBand.value = [e.detail]
    } else if (gone) {
      tipBand.value = [TIP_GONE]
    } else {
      const rest: string[] = []
      if (e instanceof ApiError) {
        for (const [k, v] of Object.entries(e.fields ?? {})) {
          if (k === 'body') tipError.value = lateError(String(v), sent.body, tipText.value, (t) => checkCookText(t, 'tip')) // 送っている間に打ち直していたら、いまの文で確かめ直す
          else rest.push(String(v))
        }
      }
      tipBand.value = [`${TIP_FAIL}。${COOK_KEPT}`, ...rest]
    }
  } finally {
    st.cook.setTipSending(sent.cookId, false)
    if (tipInFlight === sent) tipInFlight = null
  }
}

const resultBox = ref<HTMLElement | null>(null)
const reached = computed(() => `${props.recipe.author.displayName}さんに届きました`)
</script>

<template>
  <section class="cook-section" :aria-labelledby="ids.heading">
    <h2 :id="ids.heading">作ってみた</h2>
    <p v-if="shownCookers !== null" data-testid="cook-count">{{ shownCookers }} 人が作りました</p>
    <!-- 送っている間は disabled にせず aria-disabled（印がページの先頭へ飛ばないように）。押しても何もしない -->
    <div class="cook-buttons">
      <button type="button" class="btn" :aria-disabled="sending ? 'true' : undefined" @click="pressGood"><span aria-hidden="true">😋</span> おいしかった</button>
      <button type="button" class="btn" :aria-disabled="sending ? 'true' : undefined" @click="openFail"><span aria-hidden="true">😅</span> ちょっと失敗</button>
    </div>
    <div v-if="band" class="banner banner-error cook-band" role="alert">
      <p v-for="(l, i) in band" :key="i" class="banner-line">{{ l }}</p>
    </div>

    <div v-if="formOpen" data-testid="cook-fail-form" class="cook-box" role="group" aria-label="失敗の記録">
      <p :id="ids.reasons">気になったところ（いくつでも。選ばなくても記録できます）</p>
      <div class="cook-reasons" role="group" :aria-labelledby="ids.reasons">
        <!-- 押した状態は aria-pressed と、緑の塗り・✓ の字・太字でも分かるようにする（色だけに頼らない） -->
        <button
          v-for="c in COOK_REASONS"
          :key="c"
          type="button"
          class="btn cook-reason"
          :aria-pressed="pressed(c) ? 'true' : 'false'"
          :aria-label="REASON_NAMES[c]"
          @click="toggleReason(c)"
        >
          <span v-if="pressed(c)" aria-hidden="true">✓&nbsp;</span>{{ REASON_NAMES[c] }}
        </button>
      </div>
      <p v-if="reasonsError" class="field-error">{{ reasonsError }}</p>
      <div class="field">
        <label :for="ids.memo">自分だけのメモ（任意）</label>
        <textarea :id="ids.memo" v-model="memo" rows="3" :aria-invalid="memoError ? 'true' : undefined" @input="memoError = recheckOnInput(memoError, ($event.target as HTMLTextAreaElement).value, (v) => checkCookText(v, 'note'))"></textarea>
        <p v-if="memoError" class="field-error">{{ memoError }}</p>
        <p class="muted">自分だけに見えます。ほかの人には見えません</p>
      </div>
      <button type="button" class="btn btn-primary btn-block" :aria-disabled="sending ? 'true' : undefined" @click="record">記録する</button>
    </div>

    <!-- 成功の画面：記録の下にそのまま開く（別の画面に飛ばさない）。tabindex="-1"：押したボタンが消えたとき、印をここへ移す（C3） -->
    <div v-if="panel" ref="resultBox" data-testid="cook-result" role="status" :data-result="panel.kind" class="cook-box" tabindex="-1">
      <template v-if="panel.kind === 'good'">
        <p>{{ reached }}</p>
        <p v-if="panel.firstTime && panel.prev !== null && panel.cookers !== null">作った人 {{ panel.prev }} → {{ panel.cookers }} 人</p>
        <p v-else-if="!panel.firstTime && !panel.restored">もう一度作ったことを記録しました</p>
        <div class="cook-tip-row">
          <div class="field">
            <label :for="ids.tip">うまくいったコツ（任意）</label>
            <input :id="ids.tip" v-model="tipText" type="text" :aria-invalid="tipError ? 'true' : undefined" @input="tipError = recheckOnInput(tipError, ($event.target as HTMLInputElement).value, (v) => checkCookText(v, 'tip'))" />
            <p v-if="tipError" class="field-error">{{ tipError }}</p>
          </div>
          <button type="button" class="btn" :aria-disabled="tipSending ? 'true' : undefined" @click="sendTip">コツを送る</button>
        </div>
        <p class="muted">コツは公開されます（ほかの人にも見えます）</p>
        <p v-if="tipOk">コツを公開しました</p>
        <!-- 定番にする（3-3）：成功（good）の画面にだけ。失敗（fail）の画面・記録する前には出さない -->
        <div class="mine-staple"><MineToggle kind="staple" :toggle="stapleToggle" /></div>
        <RouterLink :to="`/recipes/new?parent=${recipe.id}`" class="btn btn-block btn-arrange"><span aria-hidden="true">🌱</span> 次は変えてみる</RouterLink>
      </template>
      <template v-else>記録しました</template>
    </div>
    <div v-if="tipBand && panel" class="banner banner-error" role="alert">
      <p v-for="(l, i) in tipBand" :key="i" class="banner-line">{{ l }}</p>
    </div>

    <!-- 元の投稿者にだけ：失敗の理由のまとめ（人の名前・一言は出さない。静かに出すだけ） -->
    <div v-if="failRows !== null" data-testid="cook-fail-reasons" class="cook-box">
      <h3>届いたこと</h3>
      <p v-for="row in failRows" :key="row.code" :data-testid="`fail-reason-${row.code}`">{{ REASON_NAMES[row.code] }}が気になった人 {{ row.n }} 人</p>
      <p v-if="failRows.length === 0" class="muted">失敗の理由は、まだ届いていません</p>
    </div>
  </section>
</template>
