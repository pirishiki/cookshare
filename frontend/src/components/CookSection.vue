<script setup lang="ts">
// 詳細の「作ってみた」の箇所（第 3 段階 3-1。docs/screen-design-stage3.md の 2 節の 4・7、3 節、6 節の SC1〜SC7・SC10・SC13）。
// 名前（文言・data-testid・role）の一覧の本体は src/testing/cooksScenes.ts の先頭のコメント。
// 送信中の旗・番号札・預かりは、部品の外（cookStore.ts）に置く：離れて戻ってきても 2 回送らない・開き直しても同じ札で送り直せる。
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { useCookShare } from '../context'
import { ApiError, NetworkError, SessionExpiredError } from '../session'
import { isLimitError, isUncertain } from '../saveError'
import { checkCookText, cleanText } from '../validate'
import { COOK_REASONS, type CookReason, type PendingCookSend } from '../cookStore'
import { DRAFT_UNREADABLE, PENDING_NOT_STORED, PENDING_RESTORED } from '../draft'
import { focusAfter, takeFocusTicket } from '../focus'
import {
  COOK_DIFFERENT,
  COOK_GONE,
  COOK_KEPT,
  COOK_PENDING_EXPIRED,
  COOK_REPLAYED,
  REASON_NAMES,
  tipMovedAside,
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
}>()

const cs = useCookShare()
let alive = true
onBeforeUnmount(() => {
  alive = false
  // 送る前に離れる（別の画面へ移る・ログアウトでログイン画面へ・開き直し）：書きかけを黙って預かりに書く（2026-11-20 に決定＝B）
  stashUnsent(true)
  window.removeEventListener('pagehide', onPageHide)
})
// 本物のブラウザの再読み込み・タブを閉じるときは、部品が外れる前に画面が消えるので、pagehide でも書く
const onPageHide = () => stashUnsent(false)
window.addEventListener('pagehide', onPageHide)
// 同じ画面に 2 つ出ることはないが、テストは 2 つの画面（別のタブ）を同時に開くので、ラベルの id は部品ごとに変える
const uid = Math.random().toString(36).slice(2, 8)
const ids = { memo: `cook-memo-${uid}`, tip: `cook-tip-${uid}`, reasons: `cook-reasons-${uid}`, heading: `cook-heading-${uid}` }

const rid = props.recipe.id
const title = props.recipe.title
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
const loadedCookers = props.cookers
const shownCookers = ref<number | null>(props.cookers)
const isCount = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0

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
  return u !== null && cs.cooks.isSending(u, rid)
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
/** 😅 のフォームの書きかけを、預かりの形にする */
const formDraft = (key: string, sent: boolean): PendingCookSend => ({ key, result: 'fail', reasons: [...reasons.value], note: memo.value, sent })
function toggleReason(c: CookReason) {
  reasons.value = pressed(c) ? reasons.value.filter((x) => x !== c) : COOK_REASONS.filter((x) => x === c || reasons.value.includes(x))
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
const tipSending = computed(() => !!panel.value && cs.cooks.isTipSending(panel.value.cookId))

// ---------------------------------------------------------------- 預かり（F3・F6・ログインの期限切れ）
/** 預かりに書いてある札（この画面が預けた・戻した。入力を直したら預かりも直す） */
let heldKey: string | null = null
/** 預かりにコツを書いてあるか（記録の番号） */
let heldTip: number | null = null

/** 記録かレシピが消えた（コツの 404）記録の番号。この記録のコツは、離れるときも書きかけとして預けない（レビュー指摘 3） */
let goneTip: number | null = null

// 預かりの書き直し。sent は false で渡す（預かりの札がすでに「送った」なら、cookStore の put が true のまま保つ）
const sendNow = (): PendingCookSend | null =>
  heldKey ? { key: heldKey, result: 'fail', reasons: [...reasons.value], note: memo.value, sent: false } : null

/** 預かりに書く（sessionStorage に書けなければ、黙らずに伝える） */
function hold(userId: number, part: Parameters<typeof cs.cooks.put>[2], opts: { navigating?: boolean } = {}) {
  const stored = cs.cooks.put(userId, rid, part, cs.now())
  if (!stored) {
    if (opts.navigating) cs.flash.show(PENDING_NOT_STORED, 'error', { navigating: true, navs: 2, owner: 'cook-login' })
    else cs.flash.show(PENDING_NOT_STORED, 'error')
  }
  return stored
}
// 預けているあいだに入力を直したら、預かりも直す（直したあとで開き直しても、直した入力が戻るように）
watch([reasons, memo], () => {
  const u = me()
  const s = sendNow()
  if (u !== null && s && formOpen.value && !sending.value) hold(u, { cook: s })
})
watch(tipText, () => {
  const u = me()
  if (u === null || heldTip === null || panel.value?.cookId !== heldTip || tipSending.value) return
  // 欄を空にしたら、コツの預かりを外す（中身のない預かりで、開き直すと空の成功の画面が出ないように。再レビュー指摘 5）
  if (cleanText(tipText.value) === '') cs.cooks.dropPendingTip(u, rid, heldTip, cs.now())
  else hold(u, { tip: { cookId: heldTip, body: tipText.value } })
})

/** いちばん最近、送るのに成功したコツの文（その文のまま離れたときは、書きかけとして預けない） */
let sentTipBody: string | null = null

/**
 * 送る前に離れるときの書きかけを、預かりに書く（docs/screen-design-stage3.md 3 節の「作ってみたの預かりと送り直し」。SC27〜SC30・SC39〜SC42・SC44〜SC46）。
 * - 書いた人（詳細を読んだ人）の預かりにする。別の人がログインしているときは触らない（ログアウトしただけなら書く＝同じ人が戻れば開き直す）
 * - 😅：理由かメモ（前後の空白・見えない字を除いて）があるときだけ。送っている間は書かない（返事の後始末〔F3・F6〕が受け持つ）
 * - コツ：成功の画面があり、文があり、送っている間でなく、送り終えた文そのままでないときだけ
 */
function stashUnsent(fromUnmount: boolean) {
  // 持ち主は、詳細を読んだ人。札なしで読み直した詳細（札の取り直しが 500 など）では、いまログインしている人（再レビュー指摘 2）
  const owner = props.viewerId ?? lastUser
  if (owner === null) return
  const cur = me()
  // 今は到達しない守り：別の人のログインはログイン画面でしか起きず、そのときこの部品はもう外れている
  // （詳細の上でログインできる作りを足したら、この場面のテストを足す。レビュー指摘 14）
  if (cur !== null && cur !== owner) return
  let stored = true
  if (formOpen.value && !cs.cooks.isSending(owner, rid) && (reasons.value.length > 0 || cleanText(memo.value) !== '')) {
    const key = cs.cooks.keyFor(owner, rid)
    // sent: false＝まだ送っていない書きかけ（期限の判定をしない。すでに送った札なら put が true を保つ）
    stored = cs.cooks.put(owner, rid, { cook: { key, result: 'fail', reasons: [...reasons.value], note: memo.value, sent: false } }, cs.now()) && stored
    // ページが隠れたあと（bfcache で）同じ画面に戻ったときも、直した入力で預かりを書き直し、成功で外せるようにする（レビュー指摘 6b）
    heldKey = key
  }
  const p = panel.value
  if (p && p.kind === 'good' && p.cookId !== goneTip && !cs.cooks.isTipSending(p.cookId) && cleanText(tipText.value) !== '' && tipText.value !== sentTipBody) {
    stored = cs.cooks.put(owner, rid, { tip: { cookId: p.cookId, body: tipText.value } }, cs.now()) && stored
    heldTip = p.cookId
  }
  // sessionStorage に書けなかった（この画面のメモリだけ）：画面の中の移動なら、移った先に伝える（レビュー指摘 8）。
  // pagehide（再読み込み・タブを閉じる）では、もう画面に一言を出せない（メモリの分も消える）
  if (!stored && fromUnmount) cs.flash.show(PENDING_NOT_STORED, 'error', { navigating: true })
}

/**
 * 預かりから戻す（開いたとき・離れたあとの失敗で預かりが増えたとき）。自動では送らない。
 * いま書いている途中のもの（開いているフォーム・成功の画面）は上書きしない
 */
function restore() {
  const u = me()
  // 詳細を読んだ人とちがう人には戻さない。札なしで読み直した詳細（viewerId が null）では、いまログインしている人の預かりを戻す（再レビュー指摘 2）
  if (u === null || (props.viewerId !== null && u !== props.viewerId)) return
  const e = cs.cooks.get(u, rid)
  let wrote = false
  if (e?.cook && !formOpen.value) {
    const c = e.cook
    if (cs.cooks.expired(e, cs.now())) {
      // 6 日を過ぎた・時計が戻った：札は使わない（書いたものは戻す）。前の記録が保存されたかを伝える
      cs.cooks.put(u, rid, { cook: null }, cs.now())
      cs.cooks.dropKey(u, rid, c.key)
      cs.flash.show(COOK_PENDING_EXPIRED, 'notice')
      if (c.result === 'fail') {
        formOpen.value = true
        reasons.value = [...c.reasons]
        memo.value = c.note
        wrote = c.note !== '' || c.reasons.length > 0
      }
    } else {
      cs.cooks.adoptKey(u, rid, c.key)
      if (c.result === 'fail') {
        formOpen.value = true
        reasons.value = [...c.reasons]
        memo.value = c.note
        heldKey = c.key
        wrote = true
      }
    }
  }
  if (e?.tip && cleanText(e.tip.body) === '') {
    // 中身のないコツの預かり（前の版で残ったもの）：開かずに外す（中身のない成功の画面と「戻しました」を出さない。再レビュー指摘 5）
    cs.cooks.dropPendingTip(u, rid, e.tip.cookId, cs.now())
  } else if (e?.tip && !panel.value) {
    panel.value = { kind: 'good', cookId: e.tip.cookId, firstTime: false, prev: null, cookers: null, restored: true }
    tipText.value = e.tip.body
    heldTip = e.tip.cookId
    wrote = true
  }
  if (wrote) cs.flash.show(PENDING_RESTORED, 'notice')
  if (cs.cooks.takeBroken()) cs.flash.show(DRAFT_UNREADABLE, 'notice')
}
restore()
// 送っている間に離れた画面が、あとで失敗して入力を預けた（F6）：いまこの画面を開いていれば、ここで開き直す
watch(
  () => cs.cooks.live.restored,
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
  if (cs.cooks.isSending(userId, rid)) return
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
  const key = cs.cooks.keyFor(userId, rid)
  // 預かりに入れる形（送った時点の入力。メモは打ったままの字）
  const sentInput: PendingCookSend = { key, result, reasons: [...(body.reasons ?? [])], note: result === 'fail' ? memo.value : '', sent: true }
  /** いまの入力（送っている間に直したかもしれない。直した分を失わないよう、預けるときはこちらを使う。レビュー指摘 5） */
  const currentInput = (): PendingCookSend => (result === 'fail' ? { ...sentInput, reasons: [...reasons.value], note: memo.value } : sentInput)
  /** 送っている間に、😅 の理由・メモを直したか */
  const editedSince = () =>
    result === 'fail' && (memo.value !== sentInput.note || reasons.value.length !== sentInput.reasons.length || reasons.value.some((r) => !sentInput.reasons.includes(r)))
  const hasWriting = result === 'fail'
  cs.cooks.setSending(userId, rid, true)
  // 返事が来たとき「まだこの画面か・同じ人か」（ちがえば、成功の画面・数・帯を書かず、一言だけ。SC3）
  const sameUser = () => me() === userId
  const same = () => alive && sameUser()
  const ticket = takeFocusTicket()
  try {
    const { status, data } = await cs.session.call<{ cook?: Record<string, unknown>; cookers?: unknown; firstTime?: unknown }>(
      'POST',
      `/api/recipes/${rid}/cooks`,
      { auth: true, body, headers: { 'Idempotency-Key': key } },
    )
    const cook = data?.cook
    // 2xx でも、記録の番号がない返事は読めない返事（結果が分からない失敗）として扱う
    if (!cook || typeof cook !== 'object' || !Number.isInteger(cook.id) || (cook.id as number) < 1) throw new NetworkError('サーバーの返事を読めませんでした')
    // 成功が確かになった：札と預かりを捨てる（次の押下は新しい札＝「本当にもう 1 回作った」は 2 件になる）。人が変わっていたら預かりに触らない
    cs.cooks.dropKey(userId, rid, key)
    if (sameUser()) cs.cooks.dropPendingCook(userId, rid, key, cs.now())
    if (heldKey === key) heldKey = null
    // F2：同じ札の 2 回目（200）で、記録されていた中身が、いま送った中身とちがう
    const differs = status === 200 && !sameCook(body, cook)
    // Q1（2026-11-20 に決定）：200＝前の送信がすでに記録されていた。中身が同じでも、今回の分は新しく記録していないと伝える
    const replayed = status === 200 && !differs
    // 😅 の入力を、まだ記録されていないものとして残すか：F2 で中身がちがった（Q2）・送っている間に直した（レビュー指摘 5）
    const keepInput = result === 'fail' && (differs || editedSince())
    if (!same()) {
      cs.flash.show(
        differs ? `「${title}」は、${COOK_DIFFERENT}` : replayed ? `「${title}」は、${COOK_REPLAYED}` : cookLeftMessage('ok', title),
        differs || replayed ? 'notice' : 'done',
      )
      // 離れた画面で残すべき入力は、まだ送っていない書きかけとして預ける（新しい札。戻ると開き直す）
      if (keepInput && sameUser()) {
        hold(userId, { cook: { ...currentInput(), key: cs.cooks.keyFor(userId, rid), sent: false } })
        cs.cooks.live.restored++
      } else if (result === 'good' && sameUser() && formWriting()) {
        // 😅 のフォームに書きかけを残したまま 😋 を押して離れた（😋 を送っている間は、離れても書きかけとして書かないため、ここで預ける。
        // 😋 の札は使い終えたので、新しい札の書きかけ。再レビュー指摘 1）
        hold(userId, { cook: formDraft(cs.cooks.keyFor(userId, rid), false) })
        cs.cooks.live.restored++
      }
      return
    }
    if (isCount(data.cookers)) shownCookers.value = data.cookers
    const firstTime = data.firstTime === true
    // 前の画面のコツ欄に、まだ送っていない文があった（戻したコツ欄など）：新しい記録へは移さず、預かりからも外し、文を添えて伝える（レビュー指摘 6a）
    const oldPanel = panel.value
    if (oldPanel && oldPanel.cookId !== (cook.id as number) && cleanText(tipText.value) !== '' && tipText.value !== sentTipBody) {
      cs.cooks.dropPendingTip(userId, rid, oldPanel.cookId, cs.now())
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
    if (differs) cs.flash.show(COOK_DIFFERENT, 'notice')
    else if (replayed) cs.flash.show(COOK_REPLAYED, 'notice')
    // 押したボタン（「記録する」）が消えるときは、成功の画面へ印を移す（C3）
    await nextTick()
    focusAfter(ticket, resultBox.value)
  } catch (e) {
    if (e instanceof SessionExpiredError) {
      // 札が切れた（取り直しもだめ）：入力と番号札を預けて、ログイン画面へ（同じ人が戻れば開き直す。自動では送らない）
      if (cs.session.state.user === null) {
        if (result === 'good' && formWriting()) {
          // 😅 のフォームに書きかけを残したまま 😋 を押して札切れ（再レビュー 2 回目の指摘 1）：😋 は記録されていない（401）ので預けず、
          // 😅 の書きかけを新しい札・「送っていない」で預ける（😋 の入力で置きかえると、ログインして戻っても 😅 が戻らない）
          cs.cooks.dropKey(userId, rid, key)
          hold(userId, { cook: formDraft(cs.cooks.keyFor(userId, rid), false) }, { navigating: alive })
        } else hold(userId, { cook: currentInput() }, { navigating: alive })
      }
      if (alive && cs.session.state.user === null) {
        await cs.goLogin()
        if (cs.router.currentRoute.value.path !== '/login') cs.flash.hide(PENDING_NOT_STORED, 'cook-login')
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
    if (gone) {
      // レシピが消えた・札の記録が消された：この札はもう使えない（次は新しい札）。預かりも外す
      cs.cooks.dropKey(userId, rid, key)
      if (sameUser()) cs.cooks.dropPendingCook(userId, rid, key, cs.now())
      if (heldKey === key) heldKey = null
    }
    if (!same()) {
      // 離れた画面：結果の一言だけ。結果が分からない失敗（F3）と、書いたものがある確かな失敗（F6）は、入力を預けて、戻ったとき開き直す
      // （送っている間に直した理由・メモがあれば、そちらを預ける。レビュー指摘 5）
      const wrote = hasWriting && (reasons.value.length > 0 || cleanText(memo.value) !== '')
      if (sameUser()) {
        if (result === 'good' && formWriting()) {
          // 😅 のフォームに書きかけを残したまま 😋 を押して離れた（再レビュー指摘 1）：書きかけを預ける。
          // 結果が分からない 😋 は同じ札（送り直すと、記録されていた 😋 が返れば Q2 で入力を残す＝2 件にならない）。
          // 確かな失敗はサーバーに札がないので「送っていない」。404 は札が使えないので新しい札
          hold(userId, { cook: formDraft(gone ? cs.cooks.keyFor(userId, rid) : key, uncertain && !gone) })
          cs.cooks.live.restored++
        } else if (!gone && uncertain) {
          hold(userId, { cook: currentInput() })
          cs.cooks.live.restored++
        } else if (!gone && wrote) {
          // 確かな失敗（400・429）：サーバーは札を記録していないので「送っていない」扱い（7 日後に「保存されたか分かりません」と言わない。
          // 書いたものが空なら預けない。再レビュー指摘 4）
          hold(userId, { cook: { ...currentInput(), sent: false } })
          cs.cooks.live.restored++
        } else if (gone && wrote) {
          // レシピが消えた（または札の記録が消された）：札は使えないが、書いたものは新しい札の書きかけとして残す（黙って消さない）
          hold(userId, { cook: { ...currentInput(), key: cs.cooks.keyFor(userId, rid), sent: false } })
        }
      }
      cs.flash.show(cookLeftMessage(uncertain ? 'unsure' : 'fail', title, isLimitError(e) ? e.detail : undefined), 'error')
      return
    }
    if (uncertain) {
      // 結果が分からない失敗：入力と番号札を預ける（開き直しても同じ札で送れる＝2 件にならない。F3）
      hold(userId, { cook: currentInput() })
      heldKey = key
    }
    band.value = describeCookFailure(e, result)
  } finally {
    cs.cooks.setSending(userId, rid, false)
  }
}

/** 記録の失敗の帯（role="alert"）と、欄の下の理由。言い分け：確か＝「できませんでした」、分からない＝「できたか分かりません」 */
function describeCookFailure(e: unknown, result: 'good' | 'fail'): string[] {
  const kept = result === 'fail' ? COOK_KEPT : ''
  if (isLimitError(e)) return [e.detail] // 上限：サーバーの理由をそのまま（「分かりません」を付けない）
  if (e instanceof ApiError && e.status === 404) return [`${COOK_GONE}。${kept}`]
  if (!isUncertain(e) && e instanceof ApiError) {
    const rest: string[] = []
    for (const [k, v] of Object.entries(e.fields ?? {})) {
      // 欄があるもの（😅 のメモ・理由）はその欄の下へ。欄がないもの（番号札・結果など）は捨てずに帯へ
      if (result === 'fail' && k === 'note') memoError.value = String(v)
      else if (result === 'fail' && k === 'reasons') reasonsError.value = String(v)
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
    // ログアウトしていた：書いた文を預けて、ログイン画面へ
    if (props.viewerId !== null) hold(props.viewerId, { tip: { cookId: p.cookId, body: tipText.value } }, { navigating: true })
    void cs.goLogin()
    return
  }
  if (cs.cooks.isTipSending(p.cookId)) return // 2 回押し
  tipError.value = ''
  tipBand.value = null
  tipOk.value = false
  const c = checkCookText(tipText.value, 'tip')
  if (c.error) {
    tipError.value = c.error // 空・長さ・使えない字は、送らずに欄の下へ（サーバーと同じ文言）
    return
  }
  const sent = { cookId: p.cookId, body: tipText.value }
  const sameUser = () => me() === userId
  const same = () => alive && sameUser() && panel.value?.cookId === sent.cookId
  cs.cooks.setTipSending(sent.cookId, true)
  try {
    await cs.session.call('PUT', `/api/cooks/${sent.cookId}/tip`, { auth: true, body: { body: c.value } })
    // 成功：預かりのコツを外す（送った文と、いまの欄の文のどちらか。ページが隠れたあと直して送った場合も、古い文を残さない。レビュー指摘 6b）
    if (sameUser()) cs.cooks.dropPendingTip(userId, rid, sent.cookId, cs.now(), [sent.body, tipText.value])
    if (heldTip === sent.cookId && tipText.value === sent.body) heldTip = null
    if (panel.value?.cookId === sent.cookId) sentTipBody = sent.body
    if (!same()) {
      cs.flash.show(tipLeftMessage('ok', title), 'done')
      // 送っている間に直して離れた：直した文は、まだ送っていない書きかけとして預ける（戻ると開き直す。レビュー指摘 5）
      if (sameUser() && !alive && tipText.value !== sent.body && cleanText(tipText.value) !== '') {
        hold(userId, { tip: { cookId: sent.cookId, body: tipText.value } })
        cs.cooks.live.restored++
      }
      return
    }
    tipOk.value = true
  } catch (e) {
    if (e instanceof SessionExpiredError) {
      if (cs.session.state.user === null)
        hold(userId, { tip: { cookId: sent.cookId, body: cleanText(tipText.value) !== '' ? tipText.value : sent.body } }, { navigating: alive })
      if (alive && cs.session.state.user === null) {
        await cs.goLogin()
        if (cs.router.currentRoute.value.path !== '/login') cs.flash.hide(PENDING_NOT_STORED, 'cook-login')
      } else if (cs.session.state.user) {
        cs.flash.show(`「${title}」のコツは、ログインが切りかわったため送られませんでした`, 'error')
      } else {
        cs.flash.show('もう一度ログインしてください', 'notice')
      }
      return
    }
    const uncertain = isUncertain(e)
    const gone = e instanceof ApiError && e.status === 404
    // いまの欄の文（送っている間に直したかもしれない。直した分を優先して預ける。レビュー指摘 5）
    const latest = { cookId: sent.cookId, body: cleanText(tipText.value) !== '' ? tipText.value : sent.body }
    if (gone) {
      // 記録かレシピが消えた：その記録のコツの預かりは、文に関係なく外す（開き直すたびに消えた記録のコツ欄が戻らないように。レビュー指摘 3）。
      // 欄の文字は画面に残す。離れるときも、この記録のコツは書きかけとして預けない
      if (sameUser()) cs.cooks.dropPendingTip(userId, rid, sent.cookId, cs.now())
      if (heldTip === sent.cookId) heldTip = null
      goneTip = sent.cookId
    }
    if (!same()) {
      // 離れた画面：一言だけ。消えていなければ、書いた文を預けて、戻ったとき開き直す（F6）
      if (sameUser() && !gone) {
        hold(userId, { tip: latest })
        cs.cooks.live.restored++
      }
      cs.flash.show(tipLeftMessage(uncertain ? 'unsure' : 'fail', title, isLimitError(e) ? e.detail : undefined), 'error')
      return
    }
    if (uncertain) {
      // 結果が分からない失敗：書いた文を預ける（開き直しても戻る。置きかえなので、送り直しても 2 つにならない）
      hold(userId, { tip: latest })
      heldTip = sent.cookId
      tipBand.value = [`${TIP_UNSURE}。${COOK_KEPT}`, 'もう一度「コツを送る」を押してください（置きかえなので、重複しません）']
    } else if (isLimitError(e)) {
      tipBand.value = [e.detail]
    } else if (gone) {
      tipBand.value = [TIP_GONE]
    } else {
      const rest: string[] = []
      if (e instanceof ApiError) {
        for (const [k, v] of Object.entries(e.fields ?? {})) {
          if (k === 'body') tipError.value = String(v)
          else rest.push(String(v))
        }
      }
      tipBand.value = [`${TIP_FAIL}。${COOK_KEPT}`, ...rest]
    }
  } finally {
    cs.cooks.setTipSending(sent.cookId, false)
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
        <!-- 押した状態は aria-pressed と、✓ の字・太い枠でも分かるようにする（色だけに頼らない） -->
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
        <textarea :id="ids.memo" v-model="memo" rows="3" :aria-invalid="memoError ? 'true' : undefined"></textarea>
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
            <input :id="ids.tip" v-model="tipText" type="text" :aria-invalid="tipError ? 'true' : undefined" />
            <p v-if="tipError" class="field-error">{{ tipError }}</p>
          </div>
          <button type="button" class="btn" :aria-disabled="tipSending ? 'true' : undefined" @click="sendTip">コツを送る</button>
        </div>
        <p class="muted">コツは公開されます（ほかの人にも見えます）</p>
        <p v-if="tipOk">コツを公開しました</p>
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
