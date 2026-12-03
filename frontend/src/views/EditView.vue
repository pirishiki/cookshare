<script setup lang="ts">
// 編集（画面設計書 1 節・2.4 節・5 節）：開いたときに詳細を読み、作者だけが直せる。読んだ version を持って保存する。
// 409（同時編集）：入力は消さず、食いちがいの画面（ConflictPanel）で「自分の入力で保存する」か「先に保存された内容を使う」を選んでもらう（黙って上書きしない）
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { focusAfter, moveFocusToSubmit, takeFocusTicket } from '../focus'
import { RouterLink, isNavigationFailure, useRoute, useRouter } from 'vue-router'
import { useCookShare, useStash } from '../context'
import { op } from '../stashOps'
import { ApiError, NetworkError, SessionExpiredError } from '../session'
import { inLogoutWindow } from '../tipsLoadGuard'
import { DRAFT_MISMATCH, DRAFT_UNREADABLE, PENDING_NOT_STORED, PENDING_RESTORED } from '../draft'
import type { PendingEdit } from '../draft'
import { checkRecipe, formFingerprint, sameRecipe } from '../validate'
import type { RecipeBody, RecipeForm } from '../validate'
import { emptyForm, formFromRecipe, fromPlain, plainForm, readDraftForm } from '../recipeForm'
import type { RecipeDetail } from '../recipeForm'
import { CANNOT_EDIT, DELETED_WHILE_EDITING, DIFFERENT_NOTICE, describeFailure, isUncertain, leftSaveMessage, noErrors } from '../saveError'
import type { FormBanner } from '../saveError'
import { useErrorsOnEdit } from '../errorsOnEdit'
import { emitChange, write } from '../changeLedger'
import { famFromDetail, roadKeys, type Fam } from '../changeKeys'
import { parseRecipeId } from '../recipeId'
import { useLeaveGuard } from '../leaveGuard'
import { editFailureOf, planEditDeleted, planEditDraft, planEditForm, planEditHide, planEditLogin, planEditLoginStayed, planEditPending, planEditReply, planEditRepost } from '../editPlan'
import { planUndoSending } from '../postPlan'
import RecipeFields from '../components/RecipeFields.vue'
import LeaveConfirm from '../components/LeaveConfirm.vue'
import ConflictPanel from '../components/ConflictPanel.vue'
import { fieldLines, filledFields } from '../conflictDiff'

const cs = useCookShare()
/** 預かりの画面の口（stash.ts。この画面が外れたら、ほかの画面がその枠の中身を変えていないときだけ後始末を書く。書くのは run に依頼書を渡すときだけ） */
const st = useStash()
const route = useRoute()
const router = useRouter()

const idParam = computed(() => route.params.id)
const phase = ref<'loading' | 'ready' | 'notfound' | 'error'>('loading')
const form = reactive(emptyForm())
const errors = ref(noErrors())
// 出した赤い理由は、その欄を直したら消す（押し直すまで残さない。errorsOnEdit.ts）
useErrorsOnEdit(form, errors)
const banner = ref<FormBanner>(null)
const sending = ref(false)
/** 保存しようとしたら（または開いている間に）削除されていた。入力は残し、「新しいレシピとして投稿し直す」を出す */
const deleted = ref(false)
/** 409 のときの「先に保存された内容（いまの詳細）」。あるあいだ、食いちがいの画面を出す */
const conflict = ref<RecipeDetail | null>(null)
/** 「先に保存された内容を使う」を押したあとも残してある、自分の入力（「自分の入力を見る」で見られる） */
const kept = ref<RecipeForm | null>(null)
const showKept = ref(false)
/** 「新しいレシピとして投稿し直す」を押して、開くまでの間（2 回押しを止める） */
const reposting = ref(false)
const theirsForm = computed(() => (conflict.value ? formFromRecipe(conflict.value) : null))
const mineForm = computed(() => plainForm(form))
const conflictBox = ref<HTMLElement | null>(null)
// 押したボタンが消えたあと、印（フォーカス）を移す先
const repostBtn = ref<HTMLElement | null>(null)
const keptBtn = ref<HTMLElement | null>(null)
/** 保存を送っている間に、削除の合図が来た（返事が別の失敗でも、送り終えたあとに「削除されました」にする） */
let goneDuringSend = false
/**
 * 結果が分からない失敗になった保存で送った中身（直近のもの）。押し直したときの 409 の「先に保存された内容」がこれと同じなら、
 * 別の場所の変更ではなく自分の前の送信が保存されていたので、「前の送信がすでに保存されていました…」の一言を出す（U3 の編集版）
 */
let unsureBody: RecipeBody | null = null

// 読んだレシピの番号・version と、読んだ内容（「変えたか」を比べる元）
let recipeId = 0
let version = 0
let baseline = ''
// 入力の持ち主（ログインの期限切れで預けるとき、この人の id を一緒に預ける）
let ownerId: number | null = null
/** 読んだレシピの家族の位置（台帳の鍵：家系図の題を古くしない。docs/change-ledger.md の 3 節 editRecipe）。読めなければ自分だけの家族 */
let loadedFam: Fam | null = null
/**
 * 結果が分からない失敗のあと、いまの入力を編集の預かり（st.edit。レシピごとに 1 つ。U13）に預けているときの「預けた時刻」。
 * null なら預けていない。何度失敗しても最初に預けた時刻のまま保つ。
 * 編集の預かりには期限がない（読んだときの version で送るので、古ければ 409 の画面になる）。時刻は記録として持つだけ
 */
let heldSince: number | null = null
/** 預かりに入れる version：結果が分からなかった保存で送った version（読んだときの version。開き直しても新しく読んだ version に進めない） */
let heldVersion = 0
/** 預かりに入れる「結果が分からなかった保存で送った中身」（開き直したあとの 409 でも、前の送信が保存されていたと分かるように） */
let heldSentBody: RecipeBody | null = null
/** 預かりが U3 の引き継ぎ（前の送信がすでに保存されていて、中身がちがう）か。直して書き直しても、この印は保つ */
let heldAlreadySaved = false
/** 預かりから入力を戻したときの帯（「前に書いていた内容を戻しました」と「預かりを捨てる」。2.4 節 ⑩）を出しているか */
const restoredNotice = ref(false)
/** 読み込んだ内容と version（「預かりを捨てる」で戻す先） */
let loadedValues: RecipeForm | null = null
let loadedVersion = 0

/**
 * 「預かりを捨てる」（2.4 節 ⑩）：入力を読み込んだ内容に戻し、預かり（送った中身などの持ち物も）を空にして、帯を消す。
 * 戻したあとは読み込んだ内容と同じなので、離れても確認は出ない。預かりが空なので、直してから離れる確認は「入力が消えます」側になる。
 * 1 回目で帯ごと消えるので、続けて押しても 2 回目は何もしない
 */
async function discardPending() {
  if (!restoredNotice.value || sending.value || !loadedValues) return
  // 押したボタンが消えるので、印を見出しへ移す（押した時点で印がボタンにあったときだけ。focus.ts）
  const ticket = takeFocusTicket()
  restoredNotice.value = false
  dropPendingEdit(recipeId)
  unsureBody = null
  version = loadedVersion
  Object.assign(form, fromPlain(loadedValues))
  errors.value = noErrors()
  banner.value = null
  await nextTick()
  focusAfter(ticket, heading.value)
}

/** いまの入力を、このレシピの編集の預かりに書く */
function writePendingEdit(id: number, ver: number) {
  if (ownerId === null) return
  if (heldSince === null) heldSince = cs.now()
  heldVersion = ver
  const stored = st.run(op.editSave({
    userId: ownerId,
    recipeId: id,
    version: ver,
    savedAt: heldSince,
    form: plainForm(form),
    ...(heldSentBody ? { sentBody: heldSentBody } : {}),
    ...(heldAlreadySaved ? { alreadySaved: true } : {}),
  }))
  // sessionStorage に書けず、この画面のメモリにしか預けられなかった：「預かってあります」と黙って思わせない
  if (!stored) cs.flash.show(PENDING_NOT_STORED, 'error')
}
/** 預かりを空にする（成功・404・403、「先に保存された内容を使う」で自分の入力を破棄したとき、削除の合図） */
function dropPendingEdit(id: number) {
  st.run(op.editRemove(id))
  if (id === recipeId) {
    heldSince = null
    heldSentBody = null
    heldAlreadySaved = false
    // 預かりがなくなったので、「預かりを捨てる」の帯も消す
    restoredNotice.value = false
  }
}
/** いまの入力を預かってあるか（離れる確認の文言を「入力は預かってあります」にするか。U15）。メモリだけのときは「消えます」側に倒す */
const isHeld = () => heldSince !== null && st.edit.persisted() && st.edit.get(recipeId) !== null
/** 送った中身として読めるか（比べる sameRecipe が壊れた値で止まらないよう、形だけ確かめる） */
const asBody = (x: unknown): RecipeBody | null =>
  x && typeof x === 'object' && typeof (x as any).title === 'string' && Array.isArray((x as any).ingredients) && Array.isArray((x as any).steps)
    ? (x as RecipeBody)
    : null
/**
 * 預かりの 1 件を読む。形が合わなければ null（userId・version・入力の形を確かめる）。
 * savedAt は期限に使わないので、読めなくても戻す（いまの時刻を入れる。戻せない理由にしない）。
 * U3 の引き継ぎ（alreadySaved）は version を使わない（開いたときに読んだ version で送る）ので、version がなくても読む
 */
function readPendingEdit(
  x: unknown,
): { userId: number; version: number; savedAt: number; form: RecipeForm; sentBody: RecipeBody | null; alreadySaved: boolean } | null {
  if (!x || typeof x !== 'object') return null
  const o = x as Record<string, unknown>
  const f = readDraftForm(o.form)
  const alreadySaved = o.alreadySaved === true
  if (typeof o.userId !== 'number' || (!alreadySaved && typeof o.version !== 'number') || !f) return null
  const savedAt = typeof o.savedAt === 'number' && Number.isFinite(o.savedAt) ? o.savedAt : cs.now()
  return { userId: o.userId, version: typeof o.version === 'number' ? o.version : 0, savedAt, form: f, sentBody: asBody(o.sentBody), alreadySaved }
}
/** 預かりの持ち主（形がこわれていても、持ち主だけは読めることがある。読めなければ null） */
const pendingOwner = (x: unknown) => (x && typeof x === 'object' && typeof (x as any).userId === 'number' ? ((x as any).userId as number) : null)

// 返事が来たとき「いま開いているレシピの読み込みと同じか」を確かめる番号。
// 番号を変えて続けて開いたとき、前のレシピの内容を別のレシピの画面に入れたり、別のレシピへ保存したりしない
let loadId = 0
let alive = true
onBeforeUnmount(() => {
  alive = false
  loadId++
  // 「投稿し直す」で預けたのに、投稿画面以外へ移った（待っている間に別の移動を選んだ）：預かりを捨てる（あとの投稿画面に急に出さない）
  // （投稿画面へ移るとき・札が切れてログイン画面へ移るときは、預かりを残す）
  const dest = router.currentRoute.value.path
  if (planEditRepost({ reposting: reposting.value, navFailed: false, leftTo: dest === '/recipes/new' ? 'new' : dest === '/login' ? 'login' : 'other' })) st.run(op.draftClear())
  window.removeEventListener('pagehide', stashOnHide)
  document.removeEventListener('visibilitychange', onVisibilityChange)
})

// ---------------------------------------------------------------- タブが隠れたとき・閉じるときの預かり（screen-design.md の 2.4 節「タブが隠れたとき・閉じるときの書きかけの預かり」）
// 再読み込み・タブを閉じるときは pagehide、スマホで OS がタブを殺すときは pagehide が来ないことがあるので、隠れた時点でも書く（投稿画面と同じ）
/** いまの入力が、読んだ内容のままか（離れる確認の基準と同じ。預かりから戻した画面でも、読んだ内容と比べる） */
const asLoaded = () => loadedValues !== null && formFingerprint(plainForm(form)) === formFingerprint(loadedValues)
/** いまの預かりが、まだ送っていない書きかけか（送った中身も、U3 の引き継ぎの印もない） */
const heldUnsent = () => heldSince !== null && heldSentBody === null && !heldAlreadySaved
/** 送っている間の控え（送ったレシピ・version・中身・送る前の預かり）。確かな失敗・札切れのとき、送る前の預かりに戻す */
let inFlight: {
  id: number
  version: number
  form: RecipeForm
  body: RecipeBody
  at: number
  pre: unknown
  since: number | null
  sentBody: RecipeBody | null
  heldVer: number
  wrote: boolean
  /** 送った人・送った時点の U3 の引き継ぎの印（離れたあとの後始末で、この画面の値は別のレシピのものに変わることがある） */
  owner: number | null
  alreadySaved: boolean
} | null = null
function stashOnHide() {
  // どうするかは planEditHide（editPlan.ts）が決める
  const now = cs.session.state.user?.id ?? null
  const plan = planEditHide({
    owned: ownerId !== null,
    ready: phase.value === 'ready',
    deleted: deleted.value,
    otherUser: now !== null && now !== ownerId,
    sending: sending.value,
    held: heldSince !== null,
    asLoaded: asLoaded(),
  })
  if (plan === 'whileSending') stashWhileSending()
  // 預けていなければ、送った中身は付けない（送っていない書きかけ）
  else if (plan === 'write') writePendingEdit(recipeId, heldSince === null ? version : heldVersion)
}
/** 送っている間に隠れた・閉じる：送った中身つき（届いたかもしれない）で書く。期限はないので、時刻は前の預かりのまま・なければ送った時刻 */
function stashWhileSending() {
  const f = inFlight
  if (!f || ownerId === null) return
  if (f.id === recipeId) {
    heldSince = f.since ?? f.at
    heldVersion = f.version
    heldSentBody = f.body
  }
  const stored = st.run(op.editSave({
    userId: ownerId,
    recipeId: f.id,
    version: f.version,
    savedAt: f.since ?? f.at,
    form: f.form,
    sentBody: f.body,
    ...(heldAlreadySaved ? { alreadySaved: true } : {}),
  }))
  f.wrote = true
  if (!stored) cs.flash.show(PENDING_NOT_STORED, 'error')
}
/**
 * 送っている間に書いた預かりを、送る前に戻す（確かな失敗・札切れ：この送信はサーバーに記録されていない）。
 * keepUnsent：送る前の預かりがなくても外さず、送った中身を付けない「送っていない書きかけ」として残す（離れた画面の入力の唯一の置き場。planEditReply の M1）
 */
function undoSendingStash(keepUnsent: boolean) {
  const f = inFlight
  if (!f) return
  // どう戻すかは planUndoSending（postPlan.ts。投稿と同じ決まり）が決める。離れた画面のときは、新しく開いた画面が直した預かりを書きかえない（受付 stash.ts が守る）
  const plan = planUndoSending({ wrote: f.wrote, hasPre: !!f.pre && typeof f.pre === 'object', keepUnsent, owned: f.owner !== null })
  if (plan === 'none') return
  // 送る前の預かりは、置き場にあったままの形で戻す（形を整えて書き直さない）
  if (plan === 'restorePre') st.run(op.editSave(f.pre as PendingEdit))
  else if (plan === 'writeUnsent' && f.owner !== null) {
    const stored = st.run(op.editSave({ userId: f.owner, recipeId: f.id, version: f.version, savedAt: f.at, form: f.form, ...(f.alreadySaved ? { alreadySaved: true } : {}) }))
    if (!stored) cs.flash.show(PENDING_NOT_STORED, 'error')
  } else if (plan === 'remove') st.run(op.editRemove(f.id))
  if (f.id === recipeId) {
    heldSince = f.since
    heldSentBody = f.sentBody
    heldVersion = f.heldVer
  }
}
const onVisibilityChange = () => {
  if (document.visibilityState === 'hidden') stashOnHide()
}
window.addEventListener('pagehide', stashOnHide)
document.addEventListener('visibilitychange', onVisibilityChange)

// 印（フォーカス）が行き場を失わないように使う（focus.ts）
const formEl = ref<HTMLFormElement | null>(null)
const submitBtn = ref<HTMLButtonElement | null>(null)
const heading = ref<HTMLElement | null>(null)
/** 「もう一度読み込む」：押したボタンは読み込むと消えるので、読めたら見出しへ、見つからなければ「← 一覧へ」へ印を移す */
// 読み直しごとの札（押すたびに作る。2 回押しを弾く）。別のレシピへ移ったとき（番号が変わったとき）は null に戻す
// （古い読み直しが残っていても、戻った先の「もう一度読み込む」を弾かないため）
let retryToken: object | null = null
async function retry() {
  if (retryToken !== null) return
  const mine = {}
  retryToken = mine
  let stolen = false // 読み直しの間に札を外された（別のレシピへ移った・別の読み直しに取られた）なら、終わっても印を動かさない
  const startedFor = idParam.value // 読み直しの間に別のレシピへ移っていたら、新しい画面の見出しに印を移さない
  // 押した時点の控え（待っている間に別の場所をクリックしていたら、終わっても印を奪わない。focus.ts）
  const ticket = takeFocusTicket()
  try {
    await load()
  } finally {
    stolen = retryToken !== mine
    if (!stolen) retryToken = null
  }
  await nextTick()
  if (stolen || startedFor !== idParam.value) return
  // また失敗したときは、出し直した「もう一度読み込む」へ
  focusAfter(ticket,heading.value ?? notFoundBox.value?.querySelector('a') ?? errorBox.value?.querySelector('button') ?? null)
}
const notFoundBox = ref<HTMLElement | null>(null)
const errorBox = ref<HTMLElement | null>(null)

// 編集画面は開いた時点で入力が入っているので、「読み込んだ内容から変えたか」で判定する
// 「先に保存された内容を使う」のあとも、自分の入力を残してあるあいだは「入力がある」と見なす（離れるときに確認を出す）
const dirty = () => phase.value === 'ready' && (formFingerprint(plainForm(form)) !== baseline || kept.value !== null)
// 投稿し直すの移動（/recipes/new へ。待っている間に札が切れたときの /login も）は、入力を引き継ぐ・預けてあるので確認を出さない
// （期限切れの移動は確認を出さない決まり。ログインし直すと投稿画面に戻る）。それ以外の移動は、待っている間も確認を出す
const leave = useLeaveGuard(dirty, (to) => reposting.value && (to.path === '/recipes/new' || to.path === '/login'))

const backTo = computed(() => (parseRecipeId(idParam.value) === null ? '/' : `/recipes/${parseRecipeId(idParam.value)}`))

async function load() {
  const my = ++loadId
  sending.value = false
  deleted.value = false
  conflict.value = null
  kept.value = null
  showKept.value = false
  reposting.value = false
  goneDuringSend = false
  unsureBody = null
  heldSince = null
  heldSentBody = null
  heldAlreadySaved = false
  restoredNotice.value = false
  loadedValues = null
  banner.value = null
  errors.value = noErrors()
  leave.hold()
  const id = parseRecipeId(idParam.value)
  // 番号として読めないもの（abc・0・符号つき）は、サーバーに聞かずに「見つからない」（詳細と同じ判定）
  if (id === null) {
    phase.value = 'notfound'
    return
  }
  phase.value = 'loading'
  try {
    const { data } = await cs.session.call<{ recipe: RecipeDetail }>('GET', `/api/recipes/${id}`)
    if (!alive || my !== loadId) return // 古い返事は捨てる
    const r = data.recipe
    const me = cs.session.state.user
    if (!me) {
      // 読んでいる間にログアウトした（またはログインが切れた）：作者でないのではないので「編集できません」とは言わない。
      // 何も出さずに詳細へ戻る（「← 戻る」と同じ行き先。「読み込んでいます…」のまま止まらないように、ここで移す）
      leave.release()
      await router.replace(`/recipes/${r.id}`)
      return
    }
    if (r.author.id !== me.id) {
      // 作者でない：保存を待たずに伝えて、詳細へ戻る
      cs.flash.show(CANNOT_EDIT, 'error', { navigating: true })
      leave.release()
      await router.replace(`/recipes/${r.id}`)
      return
    }
    recipeId = r.id
    loadedFam = famFromDetail(r)
    version = r.version
    ownerId = me.id
    let values = formFromRecipe(r)
    baseline = formFingerprint(values)
    loadedValues = values
    loadedVersion = r.version
    // U3 の引き継ぎで、開いた時点から食いちがいの画面を出すときの「先に保存された内容」
    let theirsOnOpen: RecipeDetail | null = null
    // ログイン画面へ移る前に預けた、このレシピの直しかけを戻す。預けた人とログイン中の人を、ここでも比べる
    const d = st.draft.peek()
    // ① で直しかけを戻したか（戻したら、② の預かりはその続きとして扱う）
    let restoredDraft = false
    let restoredAlreadySaved = false
    {
      // どうするかは planEditDraft（editPlan.ts）が決める。このレシピの ① があれば、どの場合も空にする
      const present = !!d && d.kind === 'edit' && d.recipeId === r.id
      const saved = d && present ? readDraftForm(d.form) : null
      const plan = planEditDraft({ present, sameUser: !!d && d.userId === me.id, readable: saved !== null && typeof d?.version === 'number' })
      if (plan.action === 'mismatch') {
        cs.flash.show(DRAFT_MISMATCH, 'notice')
      } else if (plan.action === 'restore' && d && saved && typeof d.version === 'number') {
        values = saved
        restoredDraft = true
        restoredAlreadySaved = d.alreadySaved === true
        if (d.alreadySaved === true) {
          // 投稿の送り直しで「前の送信がすでに保存されていて、中身がちがう」と分かって引き継いだ入力（U3）。
          // 409 と同じ 2 択にする：入力欄は自分の入力、いま読んだ内容が「先に保存された内容」。
          // 次に送る version は、比べて見せる内容（いま読んだもの）の version（「自分の入力で保存する」がそれを上書きする）。
          // いま読んだ内容が自分の入力と同じなら、食いちがいはないので、ふつうの編集画面にする
          if (formFingerprint(saved) !== baseline) theirsOnOpen = r
        } else {
          // 預けたときに読んでいた version で送る（ログイン画面にいる間に別の場所で直されていたら 409 になり、黙って上書きしない）
          version = d.version
        }
      } else if (plan.action === 'unreadable') {
        // 同じ人の預かりなのに読めない（形がちがう・version がない）：黙って捨てず、戻せなかったと伝える
        cs.flash.show(DRAFT_UNREADABLE, 'notice')
      }
      if (plan.clear) st.run(op.draftClear())
    }
    // ② 結果が分からない失敗のあとの、このレシピの編集の預かり（U13）。期限はなく、何日たっても・時計が戻っていても戻す。
    // - 別の人のもの → 戻さず捨て、「戻しませんでした」
    // - ① で直しかけを戻した → 入力は ① のもの（預けたあと札が切れてログインし直した＝その続き）。預かりは ① の入力で続ける
    // - そうでなければ → 入力を戻し、読んだときの version で送る（古ければ 409 の画面＝黙って上書きしない）。「前に書いていた内容を戻しました」
    //   ただし、預かりの入力がいま読んだ内容と同じ（前の送信が保存済み）なら、戻すものがないので預かりを空にする
    //   （いま読んだ内容と version で開く。期限がないので、残すと戻り続けるため）
    // - U3 の引き継ぎ（alreadySaved）→ 入力を戻し、いま読んだ内容を「先に保存された内容」として 2 択で見せる。送る version はいま読んだもの
    const raw = st.edit.get(r.id)
    const pe = raw !== null ? readPendingEdit(raw) : null
    // どうするかは planEditPending（editPlan.ts）が決める
    const pendingPlan = planEditPending({
      present: raw !== null && !restoredAlreadySaved,
      otherOwner: pendingOwner(raw) !== null && pendingOwner(raw) !== me.id,
      readable: pe !== null,
      restoredDraft,
      sameAsLoaded: pe !== null && formFingerprint(pe.form) === baseline,
      alreadySaved: pe?.alreadySaved === true,
    })
    if (pendingPlan !== 'none') {
      if (pendingPlan === 'mismatch') {
        st.run(op.editRemove(r.id))
        cs.flash.show(DRAFT_MISMATCH, 'notice')
      } else if (pendingPlan === 'unreadable' || !pe) {
        // 同じ人の預かりなのに読めない：黙って捨てず、戻せなかったと伝える
        st.run(op.editRemove(r.id))
        cs.flash.show(DRAFT_UNREADABLE, 'notice')
      } else if (pendingPlan === 'continue') {
        heldSince = pe.savedAt
        heldVersion = version
        heldSentBody = pe.sentBody
        heldAlreadySaved = pe.alreadySaved
        unsureBody = pe.sentBody
      } else if (pendingPlan === 'drop') {
        // 保存済みの内容と同じ：戻さず、預かりを空にする
        st.run(op.editRemove(r.id))
      } else if (pendingPlan === 'restoreAlreadySaved') {
        values = pe.form
        theirsOnOpen = r
        heldSince = pe.savedAt
        heldVersion = r.version
        heldAlreadySaved = true
        cs.flash.show(DIFFERENT_NOTICE, 'notice')
      } else {
        values = pe.form
        version = pe.version
        heldSince = pe.savedAt
        heldVersion = pe.version
        heldSentBody = pe.sentBody
        // 開き直したあとの 409 でも、先に保存された内容が前に送った中身と同じなら「前の送信がすでに保存されていました」を出す
        unsureBody = pe.sentBody
        // 「前に書いていた内容を戻しました」は、この画面の帯に「預かりを捨てる」と一緒に出す（2.4 節 ⑩）
        restoredNotice.value = true
      }
    }
    // 置き場の中身が壊れていて捨てた（全体）：黙らずに伝える
    if (st.edit.takeBroken() || st.draft.takeBroken()) cs.flash.show(DRAFT_UNREADABLE, 'notice')
    Object.assign(form, fromPlain(values))
    conflict.value = theirsOnOpen
    phase.value = 'ready'
    // ① の続きのとき：預かりの中身を ① の入力（新しいほう）に合わせる
    if (restoredDraft && heldSince !== null) writePendingEdit(r.id, heldVersion)
  } catch (e) {
    if (!alive || my !== loadId) return
    // 開いたら削除されていた：ログイン画面へ移る前に預けた直しかけがあれば、入力を残して「削除されました」を出す
    if (e instanceof ApiError && e.status === 404 && restoreForDeleted(id)) return
    phase.value = e instanceof ApiError && e.status === 404 ? 'notfound' : 'error'
  }
}

/** 読み込みが 404 のとき、預かった直しかけを戻して「このレシピは削除されました」の状態にする。戻したら true */
function restoreForDeleted(id: number): boolean {
  const me = cs.session.state.user
  if (!me) return false
  // どうするかは planEditDeleted（editPlan.ts）が決める。結果が分からない失敗のあとの編集の預かり（U13）も見る。
  // 404 なので預かりは空にするが、入力は黙って消さず画面に残す。① があれば ① を戻す（新しいほう）
  const raw = st.edit.get(id)
  const pe = raw !== null ? readPendingEdit(raw) : null
  const d = st.draft.peek()
  const draft = d && d.kind === 'edit' && d.recipeId === id ? d : null
  const draftForm = draft ? readDraftForm(draft.form) : null
  const owner = pendingOwner(raw)
  const plan = planEditDeleted({
    pending: raw === null ? null : { owner: owner === null ? 'unknown' : owner === me.id ? 'same' : 'other', readable: pe !== null },
    draft: draft ? { sameUser: draft.userId === me.id, readable: draftForm !== null } : null,
  })
  if (plan.dropPending) st.run(op.editRemove(id))
  if (plan.clearDraft) st.run(op.draftClear())
  if (plan.notice === 'mismatch') cs.flash.show(DRAFT_MISMATCH, 'notice')
  else if (plan.notice === 'unreadable') cs.flash.show(DRAFT_UNREADABLE, 'notice')
  if (plan.show === 'draft' && draft && draftForm) showDeleted(id, typeof draft.version === 'number' ? draft.version : 0, me.id, draftForm)
  else if (plan.show === 'pending' && pe) showDeleted(id, pe.version, me.id, pe.form)
  return plan.show !== 'none'
}
/** 預かった入力を画面に入れて、「このレシピは削除されました」の状態にする */
function showDeleted(id: number, ver: number, owner: number, saved: RecipeForm) {
  recipeId = id
  version = ver
  ownerId = owner
  baseline = '' // 預かった入力は「変えた」扱い（離れるとき確認を出す）
  Object.assign(form, fromPlain(saved))
  deleted.value = true
  banner.value = { kind: 'error', lines: [DELETED_WHILE_EDITING] }
  phase.value = 'ready'
}
watch(
  idParam,
  () => {
    retryToken = null // 番号が変わった：前の読み直しの札は、もう効かせない
    void load()
  },
  { immediate: true },
)

// 預けているあいだに入力を直したら、預かりも直す（直したあとで再読み込みしても、直した入力が戻るように）。
// version は預けたときのまま（heldVersion）
watch(
  form,
  () => {
    // どうするかは planEditForm（editPlan.ts）が決める（送っていない書きかけを読んだ内容に戻したら空にする。2.4 節）
    const plan = planEditForm({ held: heldSince !== null, sending: sending.value, ready: phase.value === 'ready', deleted: deleted.value, heldUnsent: heldUnsent(), asLoaded: asLoaded() })
    if (plan === 'drop') dropPendingEdit(recipeId)
    else if (plan === 'write') writePendingEdit(recipeId, heldVersion)
  },
  { deep: true },
)

// 削除の合図（詳細の画面で削除が成功・404 になった）。開いているレシピなら、読み直して「見つかりませんでした」にする。
// ただし、直しかけの入力があるときは、読み直すと入力が黙って消えるので、画面に残して「削除されました」と出す
watch(
  () => cs.gone.n,
  (now, before) => {
    const id = parseRecipeId(idParam.value)
    const fresh = cs.gone.ids.slice(-(now - before))
    if (id === null || !fresh.includes(id)) return
    if (sending.value) {
      // 保存を送っている間：その返事（404）が「削除されました」を出す。返事が通信切れなどでも、送り終えたあとに同じ状態にする
      goneDuringSend = true
      return
    }
    if (dirty()) {
      void markDeleted()
    } else {
      void load()
    }
  },
)

/** 「このレシピは削除されました」の状態にする（入力は残す）。食いちがいの画面が出ていたら閉じる（削除済みの内容に切りかえさせない） */
async function markDeleted() {
  // 押していたボタンが「新しいレシピとして投稿し直す」に入れかわるので、印をそこへ移す
  const ticket = takeFocusTicket()
  // 保存が 404 のときと同じく、預かりは空にする（削除済みのレシピの預かりは、戻す先がない）。
  // 入力は画面に残っていて、「新しいレシピとして投稿し直す」で引き継げる。離れる確認は「入力が消えます」になる
  dropPendingEdit(recipeId)
  conflict.value = null
  deleted.value = true
  banner.value = { kind: 'error', lines: [DELETED_WHILE_EDITING] }
  await nextTick()
  focusAfter(ticket, repostBtn.value)
}

/** 保存が済んだあとの動き（成功の返事のときも、409 で先に保存された内容が自分の送った内容と同じだったときも同じ） */
async function afterSaved(id: number, title: string, same: () => boolean) {
  // 一覧・詳細への合図は、台帳（write）が出す（docs/change-ledger.md の 3 節 editRecipe）
  // どうするかは planEditReply（editPlan.ts）が決める
  const plan = planEditReply({ outcome: 'ok', alive: same(), pendingExists: st.edit.get(id) !== null, owned: ownerId !== null, hiddenOnly: false })
  // 保存できた：このレシピの預かりは空にする（次に編集画面を開いたとき、前の入力が戻らない）
  if (plan.drop === 'key') dropPendingEdit(id)
  // 送っている間に離れた古い画面：新しく開いた画面がそれを戻して直していたら、その直しを消さない（送ると 409 になり、黙って上書きしない）。
  // 比べるのは受付（stash.ts）：この画面は離れているので、ほかの画面がその枠の中身を変えていないときだけ空になる（screen-design.md の 2.4 節）
  // （前はここで送った中身と比べていた。比べ方を 1 か所にした）
  else if (plan.drop === 'ifUnchanged') st.run(op.editRemove(id))
  if (!same()) {
    // 送っている間に別の画面へ移った：引き戻さず、いまの画面の上に知らせだけ出す
    cs.flash.show(`「${title}」を保存しました`, 'done')
    return
  }
  leave.release()
  const nav = await router.replace(`/recipes/${id}`)
  if (isNavigationFailure(nav) && same()) leave.hold()
}

/**
 * 保存：fromPanel は食いちがいの画面の「自分の入力で保存する」から呼ぶとき。
 * 食いちがいの画面・「削除されました」が出ているあいだは、Enter で送っても何もしない（その画面のボタンで選んでもらう）
 */
async function save(fromPanel = false) {
  if (sending.value || phase.value !== 'ready') return // 2 回押し
  if (!fromPanel && (conflict.value || deleted.value)) return
  const { body, errors: found, ok } = checkRecipe(plainForm(form))
  errors.value = found
  banner.value = null
  if (!ok) {
    // 食いちがいの画面から押したときは、理由が下の欄にしか出ないと「押しても何もしない」に見える。画面の上にも一言出す
    if (fromPanel) banner.value = { kind: 'error', lines: ['入力にまちがいがあります。下の欄を直してから、もう一度押してください'] }
    return
  }
  moveFocusToSubmit(formEl.value, submitBtn.value)
  // 押した時点の印の控え（押したボタンが消えたあと、決めた場所へ移すため）
  const ticket = takeFocusTicket()
  goneDuringSend = false
  sending.value = true
  // 保存を送ったら「預かりを捨てる」の帯は消す（送ったあとに捨てると、409 の画面と読み込んだ内容が食いちがうため。
  // 預かりは結果が出るまで残り、成功・404・403 で空になる）
  restoredNotice.value = false
  const myLoad = loadId
  const same = () => alive && myLoad === loadId
  const id = recipeId
  const sentVersion = version
  // 送った時点の中身と持ち主・預けた時刻（送っている間に別の画面へ移ると、この画面の値が別のレシピのものに変わることがあるため控える）
  const sentForm = plainForm(form)
  const sentOwner = ownerId
  const seq0 = cs.session.state.logoutSeq // 送った時点の明示のログアウトの通し番号（ログアウトを押したあとの窓の札切れを、本物の札切れと見分ける）
  const sentHeldSince = heldSince
  const sentAlreadySaved = heldAlreadySaved
  // 送っている間に隠れた・閉じるときのための控え（2.4 節）。送る前の預かりも控え、確かな失敗・札切れのときはそれに戻す
  const flight = {
    id,
    version: sentVersion,
    form: sentForm,
    body, // 送った中身（結果が分からない失敗の預かりの sentBody と同じ形）
    at: cs.now(),
    pre: st.edit.get(id),
    since: heldSince,
    sentBody: heldSentBody,
    heldVer: heldVersion,
    wrote: false,
    owner: ownerId,
    alreadySaved: heldAlreadySaved,
  }
  inFlight = flight
  // 台帳の道（送った時点の家族の位置で決める。送っている間に別のレシピを開き直しても、送ったレシピの鍵で合図する）
  const road = { road: 'editRecipe', recipe: loadedFam ?? { id, parent: null, root: id } } as const
  try {
    // 台帳を通して送る：成功・404・結果が分からないとき、一覧と詳細（このレシピ・子から見たアレンジ元）・家系図・マイ記録に合図が出る。
    // この画面は読み手ではないので、当てる読み手はない（成功なら詳細へ移り、移った詳細の GET は合図より新しい）
    const res = await write<{ recipe: RecipeDetail }>(cs, road, 'PUT', `/api/recipes/${id}`, { auth: true, body: { ...body, version: sentVersion } })
    // 2xx でも、返事が「このレシピ」でない（途中の機械が別の JSON を返した、など）：保存できたか分からない失敗として扱う
    // （「保存しました」と言って、実は届いていなかった、にしない）
    if (res.data?.recipe?.id !== id) throw new NetworkError('サーバーの返事を読めませんでした')
    await afterSaved(id, body.title, same)
  } catch (e) {
    // 409 でも、先に保存された内容が自分の送った内容と同じなら成功（返事だけが消えて送り直したとき、自分の保存で version が進んでいる）
    const theirs409 = e instanceof ApiError && e.status === 409 ? (e.body?.recipe as RecipeDetail | undefined) : undefined
    if (theirs409 && theirs409.id === id && sameRecipe(body, theirs409)) {
      // write から見ると 409（変わっていない）だが、前の送信で保存されていた：成功と同じ合図を出す（emitChange を呼んでよい所。
      // src/change-ledger-static.test.ts の EMIT_ALLOWED）。前の送信の合図より後に、ほかの画面が古い中身を読んでいることがあるため
      emitChange(cs, roadKeys(road), 'changed')
      await afterSaved(id, body.title, same)
      return
    }
    // どうするかは planEditReply（editPlan.ts）が決める
    const outcome = editFailureOf(e)
    const plan = planEditReply({ outcome, alive: same(), pendingExists: st.edit.get(id) !== null, owned: (same() ? ownerId : sentOwner) !== null, hiddenOnly: flight.wrote && flight.pre === null })
    // 確かな失敗・札切れ：送っている間に隠れて書いた預かりを、送る前の状態に戻す（この送信はサーバーに記録されていない。2.4 節）
    if (plan.undoHide) undoSendingStash(plan.keepUnsent)
    if (!same()) {
      // 送っている間に別の画面へ移った：通信切れ・5xx は保存が済んでいることがあるので「確かめられませんでした」と言い分ける。
      // 一覧・詳細の読み直しは台帳が頼む（済んでいたなら、直したタイトルが出る。時間切れなら 5 秒・15 秒にも）
      if (plan.write && sentOwner !== null) {
        // 入力も預ける（開き直すと戻る。U13）。この画面の値（別のレシピに変わっていることがある）は使わず、送った時点の控えで書く。
        // このレシピの預かりがもうあれば書きかえない（新しく開いた画面がそれを戻して直していたら、古い中身で上書きしない＝計画が決める）。
        // sentOwner !== null は型のための確かめ（計画の owned も同じ値で決めている）
        const stored = st.run(op.editSave({
          userId: sentOwner,
          recipeId: id,
          version: sentVersion,
          savedAt: sentHeldSince ?? cs.now(),
          form: sentForm,
          sentBody: body,
          ...(sentAlreadySaved ? { alreadySaved: true } : {}),
        }))
        if (!stored) cs.flash.show(PENDING_NOT_STORED, 'error')
      } else if (plan.drop === 'key') {
        st.run(op.editRemove(id)) // 編集できないと確か：預かりは空にする（U13）
      }
      // 404：預かりは外さない。この画面の入力は、もう預かりにしか残っていない
      // （次に編集画面を開くと、読み込みが 404 になり、入力を戻して「このレシピは削除されました」を出し、そこで空にする）
      cs.flash.show(leftSaveMessage(e, body.title, 'edit'), 'error')
      return
    }
    if (plan.login) {
      // 取り直しもだめ：直しかけと、読んだ version を預けて、ログイン画面へ（確認は出さない）。
      // sessionStorage に書けなかったら（メモリだけ）、画面を閉じると消えることを伝える（ログイン画面と戻った画面まで出す）
      // ログアウトを押したあとの窓に届いた札切れ（byLogout）は、ログイン画面へ動かさない（ヘッダーが、ログアウトの通信のあとに一覧へ移す）。
      // 入力の預かりと、確認なしで移れる状態（release）はそのまま。ここに戻す（hold・預かりを空にする）こともしない（入力は預かりにだけ残る）
      const byLogout = inLogoutWindow(seq0, cs.session.state)
      // どうするかは planEditLogin・planEditLoginStayed（editPlan.ts）が決める
      if (planEditLogin({ owned: ownerId !== null }).save && ownerId !== null && !st.run(op.draftSave({ userId: ownerId, kind: 'edit', recipeId: id, version: sentVersion, form: plainForm(form) }))) {
        cs.flash.show(PENDING_NOT_STORED, 'error', { navigating: true, navs: byLogout ? 1 : 2 })
      }
      leave.release()
      const path = route.path
      if (!byLogout) await cs.goLogin()
      const stayed = same() && route.path === path
      if (!byLogout && stayed) leave.hold()
      if (planEditLoginStayed({ byLogout, stayed })) st.run(op.draftClear())
    } else if (outcome === 'forbidden') {
      if (plan.drop === 'key') dropPendingEdit(id) // 編集できない：預かりは空にする（U13）
      cs.flash.show(CANNOT_EDIT, 'error', { navigating: true })
      leave.release()
      await router.replace(`/recipes/${id}`)
    } else if (outcome === 'gone') {
      // 先に削除されていた：入力は画面に残す（「見つかりませんでした」のページに切りかえない）。預かりは空にする（U13）
      if (plan.drop === 'key') dropPendingEdit(id) // 一覧への合図は台帳が出す（404 も「変わった」）
      conflict.value = null
      deleted.value = true
      banner.value = { kind: 'error', lines: [DELETED_WHILE_EDITING] }
      await nextTick()
      focusAfter(ticket, repostBtn.value)
    } else if (e instanceof ApiError && e.status === 409) {
      // 別の場所で先に直されていた：入力は消さず、食いちがいの画面を出す。次に送る version は、返事の（いまの）version
      if (theirs409 && theirs409.id === id && typeof theirs409.version === 'number') {
        version = theirs409.version
        conflict.value = theirs409
        // 先に保存された内容が、結果が分からなかった前の送信と同じ：自分の前の送信が保存されていた。入力（直したもの）は残したまま一言出す
        if (unsureBody && sameRecipe(unsureBody, theirs409)) banner.value = { kind: 'notice', lines: [DIFFERENT_NOTICE] }
        unsureBody = null
        await nextTick()
        // 押したボタンが消えるので、印を食いちがいの画面へ移す
        focusAfter(ticket, conflictBox.value)
      } else {
        // 返事に「いまの詳細」がない（途中の機械の返事など）：比べられないので、入力も version も変えず、理由だけ出す
        banner.value = { kind: 'error', lines: [e.detail || 'ほかの画面で先に変更されました。開き直してください'] }
      }
    } else {
      // 結果が分からない失敗：送った中身を覚えておく（押し直したときの 409 が、自分の前の送信のせいか分かるように）。
      // 入力と、送った version（読んだときの version）も、その場で預ける（再読み込み・開き直しのあとも戻る。U13）。
      // 400 などサーバーが断ったと確かな失敗では預けない
      if (outcome === 'uncertain') {
        unsureBody = body
        heldSentBody = body
        if (plan.write) writePendingEdit(id, sentVersion)
        // 画面にいたままでも、一覧・詳細の読み直しは台帳が頼む（離れたときと同じ。時間切れなら 5 秒・15 秒あとにも。
        // このあと 15 秒以内に一覧へ移ると、サーバーがあとで済ませた直しが一覧に出る。LS53）
      }
      const r = describeFailure(e, 'edit')
      errors.value = r.errors
      banner.value = r.banner
    }
  } finally {
    if (inFlight === flight) inFlight = null
    if (same()) {
      sending.value = false
      // 送っている間に削除の合図が来ていた：返事がどうでも、「削除されました」の状態にする（もう 1 回むだに押させない）
      if (goneDuringSend && !deleted.value) {
        goneDuringSend = false
        await markDeleted()
      }
    }
  }
}

/** 「先に保存された内容を使う」：API は呼ばない。自分の入力は残しておき（「自分の入力を見る」）、画面を先に保存された内容に切りかえる */
async function useTheirs() {
  const theirs = conflict.value
  if (sending.value || !theirs) return
  const ticket = takeFocusTicket()
  // 自分の入力は破棄すると選んだ：預かりも空にする（「入力は預かってあります」と言いながら、別の中身を預けないように）
  dropPendingEdit(recipeId)
  kept.value = plainForm(form)
  showKept.value = false
  Object.assign(form, fromPlain(formFromRecipe(theirs)))
  baseline = formFingerprint(formFromRecipe(theirs))
  version = theirs.version
  conflict.value = null
  errors.value = noErrors()
  banner.value = null
  // 押したボタンが消えるので、印を「自分の入力を見る」へ移す
  await nextTick()
  focusAfter(ticket, keptBtn.value)
}

/** 「新しいレシピとして投稿し直す」：入力を預けて、新しい投稿画面を開く（番号札は投稿画面で新しく作る）。開くまでは 2 回押せない */
async function repost() {
  if (reposting.value || sending.value || ownerId === null) return
  reposting.value = true
  // 開くまでの間は入力欄も押せない（預けたあとに打った字が、引き継がれずに消えないように）。
  // 入力を引き継ぐので、投稿画面へ移るときだけ書きかけの確認を出さない（leave の skip）
  // sessionStorage に書けず、メモリにしか預けられなかった：移った投稿画面までは届くが、閉じると消えることを伝える（黙らない）
  // 前の預かり（別の画面）を移せなかった一言は、移った投稿画面の 1 回だけ残す（navs 1。そこで入力を受け取るので、その先は要らない）
  const notStored = !st.run(op.draftSave({ userId: ownerId, kind: 'new', form: plainForm(form) }, { navs: 1 }))
  // owner：あとで外すときに、前の預かりを移せなかった同じ一言まで外さないため
  if (notStored) cs.flash.show(PENDING_NOT_STORED, 'error', { navigating: true, owner: 'repost' })
  const my = loadId
  let failed = false
  try {
    failed = isNavigationFailure(await router.replace('/recipes/new'))
  } catch {
    failed = true // 移動が例外で終わった：入力欄が押せないまま戻らないようにする
  }
  const stay = failed && alive && my === loadId
  // 移れなかった（別の移動が先に入った、など）：入力はここに残っているので、預かりを捨てる（どうするかは planEditRepost）
  if (planEditRepost({ reposting: true, navFailed: stay, leftTo: null })) st.run(op.draftClear())
  if (stay) {
    // また押せるようにする
    reposting.value = false
    // 預かりを捨てたので、「閉じると消えます」の一言も外す（入力はこの画面に残っている。次の画面へ持ちこさない）
    if (notStored) cs.flash.hide(PENDING_NOT_STORED, 'repost')
  }
}

/** 「やめる」：投稿し直すの移動を待っている間は押せない（別の移動が入ると、その移動が取り消されるため） */
function cancel() {
  if (reposting.value) return
  void router.push(backTo.value)
}
</script>

<template>
  <div v-if="phase === 'loading'">
    <RouterLink :to="backTo">← 戻る</RouterLink>
    <p class="muted">読み込んでいます…</p>
  </div>

  <div v-else-if="phase === 'notfound'" ref="notFoundBox">
    <p class="banner banner-notice">このレシピは見つかりませんでした</p>
    <RouterLink to="/">← 一覧へ</RouterLink>
  </div>

  <div v-else-if="phase === 'error'" ref="errorBox">
    <RouterLink :to="backTo">← 戻る</RouterLink>
    <p class="banner banner-error" role="alert">読み込めませんでした</p>
    <button type="button" class="btn btn-block" @click="retry">もう一度読み込む</button>
  </div>

  <template v-else>
    <!-- 投稿し直すの移動を待っている間は、リンクにしない（別の移動が入ると、その移動が取り消されるため） -->
    <RouterLink v-if="!reposting" :to="backTo">← 戻る</RouterLink>
    <span v-else class="muted">← 戻る</span>
    <!-- tabindex="-1"：「もう一度読み込む」が消えたあと、印をここへ移せるように（Tab の順には入れない） -->
    <h1 ref="heading" tabindex="-1">レシピを編集する</h1>
    <!-- 預かりから入力を戻したとき（2.4 節 ⑩）。「預かりを捨てる」は高さ 44px の .btn -->
    <div v-if="restoredNotice" class="banner banner-notice" role="status">
      <p class="banner-line">{{ PENDING_RESTORED }}</p>
      <button type="button" class="btn" @click="discardPending">預かりを捨てる</button>
    </div>
    <!-- 409 のあいだの失敗・入力のまちがいは、食いちがいの画面のボタンの近く（上）に出す（フォームの下だけだと、見ている範囲に入らない） -->
    <div v-if="banner && conflict" class="banner" :class="`banner-${banner.kind}`" :role="banner.kind === 'error' ? 'alert' : 'status'">
      <p v-for="(line, i) in banner.lines" :key="i" class="banner-line">{{ line }}</p>
    </div>
    <!-- 409：食いちがいの画面。入力欄はこの下に残っていて、消えていない -->
    <div v-if="conflict && theirsForm" ref="conflictBox" tabindex="-1">
      <ConflictPanel :mine="mineForm" :theirs="theirsForm" :sending="sending" @save-mine="save(true)" @use-theirs="useTheirs" />
    </div>
    <!-- 「先に保存された内容を使う」のあとも、自分の入力を見られる -->
    <div v-if="kept" class="kept">
      <button ref="keptBtn" type="button" class="btn-link" :aria-expanded="showKept ? 'true' : 'false'" @click="showKept = !showKept">自分の入力を見る</button>
      <!-- 全部の欄が空のとき（409 の画面で入力を消してから「先に保存された内容を使う」を押した場合）。押しても何も出ないように見えないように -->
      <p v-if="showKept && !filledFields(kept).length" class="conflict-note">入力はありませんでした</p>
      <dl v-if="showKept" class="conflict-all">
        <template v-for="f in filledFields(kept)" :key="f.key">
          <dt>{{ f.label }}</dt>
          <dd>
            <ul class="conflict-lines" :role="f.key === 'steps' ? 'list' : undefined" :class="{ 'conflict-steps': f.key === 'steps' }"><li v-for="(l, i) in fieldLines(kept, f.key)" :key="i">{{ l }}</li></ul>
          </dd>
        </template>
      </dl>
    </div>
    <form ref="formEl" class="form recipe-form" novalidate @submit.prevent="save()">
      <div v-if="banner && !conflict" class="banner" :class="`banner-${banner.kind}`" :role="banner.kind === 'error' ? 'alert' : 'status'">
        <p v-for="(line, i) in banner.lines" :key="i" class="banner-line">{{ line }}</p>
      </div>
      <RecipeFields :form="form" :errors="errors" :disabled="sending || reposting" id-prefix="edit" />
      <div class="form-actions">
        <!-- 送っている間は disabled にせず aria-disabled（disabled にすると印がページの先頭へ飛ぶ）。2 回押しは save() の sending で止める -->
        <!-- 食いちがいの画面・「削除されました」のあいだは、保存する代わりに、その画面のボタンで選んでもらう -->
        <button v-if="deleted" ref="repostBtn" type="button" class="btn btn-primary btn-block" :aria-disabled="reposting ? 'true' : undefined" @click="repost">{{ reposting ? '投稿画面を開いています…' : '新しいレシピとして投稿し直す' }}</button>
        <button v-else-if="!conflict" ref="submitBtn" type="submit" class="btn btn-primary btn-block" :aria-disabled="sending ? 'true' : undefined">{{ sending ? '送っています…' : '保存する' }}</button>
        <button type="button" class="btn btn-block" :aria-disabled="reposting ? 'true' : undefined" @click="cancel">やめる</button>
      </div>
    </form>
  </template>
  <LeaveConfirm v-if="leave.asking.value" :kept="isHeld()" @leave="leave.leave" @stay="leave.stay" />
</template>
