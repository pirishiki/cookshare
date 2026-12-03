<script setup lang="ts">
// 投稿（画面設計書 2.4 節・5 節）：番号札（Idempotency-Key）で 2 回押しを防ぎ、書きかけで離れるときは確認する。
// アレンジして作る（screen-design-arrange.md 3 節・8.2 節）：同じ画面の別の開き方。arrange が真のとき、
// URL の ?parent= の親を読んで入力欄に入れ、親の番号・読んだ version・材料と手順の写し（parentCopy）を一緒に送る。
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { RouterLink, isNavigationFailure, useRouter } from 'vue-router'
import { useCookShare, useStash } from '../context'
import { op } from '../stashOps'
import { ApiError, NetworkError, SessionExpiredError } from '../session'
import { inLogoutWindow } from '../tipsLoadGuard'
import {
  DRAFT_MISMATCH,
  DRAFT_UNREADABLE,
  PENDING_EXPIRED,
  PENDING_NOT_STORED,
  PENDING_RESTORED,
  isPendingExpired,
} from '../draft'
import type { ArrangeFields, PendingPost } from '../draft'
import { checkRecipe, formFingerprint, sameRecipe } from '../validate'
import type { RecipeForm } from '../validate'
import { emptyForm, fromPlain, plainForm, readDraftForm } from '../recipeForm'
import type { RecipeDetail } from '../recipeForm'
import { DELETED_NOTICE, DIFFERENT_BLOCKED, DIFFERENT_LEFT, DIFFERENT_NOTICE, describeFailure, isUncertain, leftSaveMessage, noErrors } from '../saveError'
import type { FormBanner } from '../saveError'
import { useErrorsOnEdit } from '../errorsOnEdit'
import { planPostDraft, planPostEdit, planPostHide, planPostLogin, planPostLoginStayed, planPostParent, planPostPending, planPostReply, planPostSync, planNoteSent, planUndoSending, postFailureOf, whileSendingSince, type PostKeyUsed } from '../postPlan'
import { useLeaveGuard } from '../leaveGuard'
import { focusAfter, moveFocusToSubmit, takeFocusTicket } from '../focus'
import type { FocusTicket } from '../focus'
import { parseRecipeId } from '../recipeId'
import { ARRANGE_MSG as M, GEN_LIMIT, PARENT_BODY_FIELDS, REVENGE_MSG, bodyParentFields, readParentDetail, readParentFields, readRevengeDropped, readRevengeOf, screenFieldsOf, screenOf } from '../arrangeForm'
import { KIND_REVENGE_MARK } from '../tipText'
import type { ParentInfo } from '../arrangeForm'
import { emitChange, write } from '../changeLedger'
import { famFromDetail, type Fam } from '../changeKeys'
import RecipeFields from '../components/RecipeFields.vue'
import LeaveConfirm from '../components/LeaveConfirm.vue'

const props = defineProps<{
  /** アレンジして作る画面として開く（URL に ?parent= がある）。親が変わったら、NewEntry がこの画面を作り直す */
  arrange?: boolean
  /** URL の ?parent= の値そのまま（文字・配列・空のこともある。番号として読めなければ「見つかりませんでした」） */
  parentParam?: unknown
  /** URL の ?revenge= の値そのまま（リベンジ版を作る入口。正の整数のときだけ使う。2 つ付いたら配列で来る） */
  revengeParam?: unknown
}>()

const cs = useCookShare()
/** 預かりの画面の口（stash.ts。この画面が外れたら、ほかの画面がその枠の中身を変えていないときだけ後始末を書く。書くのは run に依頼書を渡すときだけ） */
const st = useStash()
const router = useRouter()

// この画面を開いた人（入力の持ち主）。ログインの期限切れで預けるとき、この人の id を一緒に預ける
// （ログインが要る画面なので、開いた時点では必ずログインしている）
const ownerId = cs.session.state.user?.id ?? null

// ---------------------------------------------------------------- アレンジの開き方
const arrangeOpen = props.arrange === true
/** 親の番号（番号として読めなければ null＝見つからない画面） */
const parentId = arrangeOpen ? parseRecipeId(props.parentParam) : null
/**
 * 画面の段階。ふつうの投稿は最初から ready。アレンジは、親を読めるまで loading、
 * 読めない番号・親がない（404）は notfound、通信切れ・500・読めない返事は error
 */
const phase = ref<'loading' | 'error' | 'notfound' | 'ready'>(arrangeOpen ? (parentId === null ? 'notfound' : 'loading') : 'ready')
/** アレンジとして送る画面か（「新しいレシピとして投稿する」で false になり、ふつうの投稿画面になる。URL は変えない＝決めたこと 8） */
const arranging = ref(arrangeOpen && parentId !== null)
/**
 * リベンジ版の投稿が付ける revengeOf（失敗の記録の番号。screen-design-stage3.md の 2.3 節「リベンジ版を作る入口」）。null＝リベンジ版でない。
 * URL の ?revenge= は正の整数のときだけ使い（2 つ付いたら最初の値）、parent がない・読めないときは使わない。
 * 預かりを戻したときは、預かりのとおりにする（親の欄と同じ組）。「新しいレシピとして投稿する」「アレンジ版として投稿する」で外れる
 */
const urlRevenge = parseRecipeId(Array.isArray(props.revengeParam) ? props.revengeParam[0] : props.revengeParam)
const revengeOf = ref<number | null>(arrangeOpen && parentId !== null ? urlRevenge : null)
const RV = REVENGE_MSG
/**
 * 利用者が自分で外したリベンジ版の記録の番号（「アレンジ版として投稿する」「新しいレシピとして投稿する」で revengeOf を外したとき。外していなければ null）。
 * 預かりに持たせ、ログイン画面へ移って URL の ?revenge= が残ったまま戻っても、自分で外したのに「リベンジ版としては開いていません」（G4）を出さない。
 * 読むのは、ログイン画面を経由して戻る預かり（draft）のときだけ。結果が分からない預かり（pending）で戻すときは読まず null のまま（日をあけて開き直した新しい入口に G4 を出す。設計書 2.3 節の G9 の箇条）
 */
const revengeDropped = ref<number | null>(null)
/** 持っている親の情報（番号・読んだ version・写し・タイトル）。4 つはいつもそろって入れかえる（FA5b） */
const parent = ref<ParentInfo | null>(null)
/**
 * 親の家族の位置（台帳の鍵：親の子の数・元の「家系図（N 件）」・家系図。docs/change-ledger.md の 3 節 postRecipe）。
 * 親の詳細を読んだ返事から覚える（預かりから戻した親は読まない決まり＝FA8 なので分からない。成功の返事の元の番号で補う＝LG9）。番号が送る親とちがえば使わない
 */
let parentFam: Fam | null = null
/** 赤の帯の種類：409（親が先に更新）・404（投稿で親が見つからない）・400（親の情報の形のまちがい） */
const arrangeBand = ref<'conflict' | 'notfound' | 'badinfo' | null>(null)
/** 400／404 の fields.revengeOf の赤の帯（null＝出さない・文字＝サーバーの文言。空のこともある）。「アレンジ版として投稿する」で外す */
const revengeBand = ref<string | null>(null)
const revengeBandEl = ref<HTMLElement | null>(null)
/** 409 の返事の parent（親のいまの詳細）。「最新の元に合わせて書き直す」で使う */
let conflictParent: unknown = null
/** 世代の上限の 400 の文言（「投稿する」のすぐ上に出す。決めたこと 2） */
const genLimit = ref<string | null>(null)
/** 「元を読み込み直す」・書き直すための親の読み込みが失敗した一言（赤の帯はそのまま。決めたこと 5・6） */
const reloadFail = ref(false)
/** 置きかえる前の入力（新しいものが先頭）。画面の下の折りたたみに文字で残す（黙って消さない） */
const previous = ref<RecipeForm[]>([])
/** 親を読んでいるか（開く・もう一度読み込む）。「元を読み込み直す」「書き直す」の読み込み中も、それぞれ止める */
const opening = ref(false)
const reloading = ref(false)
const rewriting = ref(false)
/**
 * 預かり（投稿の預かり・ログイン画面へ移るときの預かり）から入力を戻した画面か。
 * 戻した画面では「書いている間に…削除されていました」の帯をどの場合も出さない（決めたこと 12）。
 * また、離れるときはいつも確認を出す（入力は利用者のもの。親のままではない）
 */
let restoredScreen = false
/** 親を読むとき、入力欄を親の中身で上書きしない（預かりの入力を戻したが、親の欄が読めなかった。FA8c） */
let keepInput = false
/** ログイン画面へ移るときの預かり（st.draft）を、親を読めるまで空にしない（読めずに終わったとき、入力が黙って消えないように） */
let draftPending = false
/** 親が見つからず画面を開けなかったが、預かりの入力を「ふつうの投稿」の預かりに移した（一言を出す） */
const handedOver = ref(false)

const form = reactive(emptyForm())
const errors = ref(noErrors())
// 出した赤い理由は、その欄を直したら消す（押し直すまで残さない。errorsOnEdit.ts）
useErrorsOnEdit(form, errors)
const banner = ref<FormBanner>(null)
const sending = ref(false)

// 番号札：画面を開いたときに 1 つ作る（押すたびには作らない）。結果が分からない失敗のあとも、同じ札で送り直す
let key = ''
/**
 * 結果が分からない失敗のあと、いまの番号札を預けている（st.post）ときの「預けた時刻」。null なら預けていない。
 * 同じ番号札で 2 回目・3 回目に失敗しても、最初に預けた時刻のまま保つ（サーバーの番号札の 7 日は、最初の保存から数えるので、
 * 新しい時刻に書きかえると、6 日の期限が実際より遅れて、期限切れの札で 2 件になることがある）
 */
let heldSince: number | null = null
/**
 * いまの番号札の預かりが「送ったことのある」ものか（screen-design.md の 2.4 節「タブが隠れたとき・閉じるときの書きかけの預かり」）。
 * false は、タブが隠れた・閉じるときに預けた、まだその札で送っていない書きかけ（sent: false）。期限の判定をしない。
 * 預けていない（heldSince が null）ときは、いつも true のまま（次に預けるのが結果の分からない失敗なら、そのまま送ったものになる）
 */
let heldSent = true

/**
 * この画面が戻してよい預かりか：URL の ?parent= が同じ画面の預かりだけ（決めたこと 9）。
 * アレンジ画面（?parent=X）は arrangeOf が X のもの（「新しいレシピとして投稿する」のあとの detached も入る）、
 * ふつうの投稿画面は印のないものと detached のもの。判定は arrangeForm.ts の screenOf の 1 か所
 */
const isMine = (x: unknown) => {
  const s = screenOf(x)
  // ふつうの投稿画面は、「新しいレシピとして投稿する」のあとの預かり（親なしの投稿の中身）も戻してよい
  if (parentId === null) return s.target === null || s.detached
  return s.target === parentId
}
/** 戻した預かりが「新しいレシピとして投稿する」のあとのもの（同じ URL でも、親なしの投稿として開く。必須 1） */
let restoredDetached = false
// 番号として読めない ?parent= は、預かりにも触らない（どの親のものとも言えない。見つからない画面だけを出す）
const canRestore = !(arrangeOpen && parentId === null)

// ① ログイン画面へ移る前に預けた入力を戻す（画面設計書 2.4 節）。
// 預けた人とログイン中の人を、ここでも比べる（別のアカウントの入力を、別の人の画面に戻さない）
let restored = false
/** 預かりから読めた親の欄（そろって正しいときだけ。これがあれば親を読まずに開く。FA8） */
let restoredParent: ParentInfo | null = null
const d = canRestore ? st.draft.peek() : null
{
  // どうするかは planPostDraft（postPlan.ts）が決める。ここは、いまの状態を渡して、計画を入力欄と預かりに当てはめるだけ
  const isNew = !!d && d.kind === 'new'
  const saved = d && isNew ? readDraftForm(d.form) : null
  const detached = !!d && screenOf(d).detached
  // アレンジ画面の親の欄（「新しいレシピとして」のあとの預かりは読まない＝親なしで開く）。読めなければ親を読み直す
  const draftParent = d && saved && parentId !== null && !detached ? readParentFields(d, parentId) : null
  const plan = planPostDraft({
    present: isNew,
    owned: ownerId !== null,
    sameUser: !!d && d.userId === ownerId,
    mine: !!d && isMine(d),
    readable: saved !== null,
    keepForParent: parentId !== null && !detached && draftParent === null,
  })
  if (plan.action === 'mismatch') cs.flash.show(DRAFT_MISMATCH, 'notice')
  // 同じ人の預かりなのに読めない（形がちがう）：黙って捨てず、戻せなかったと伝える
  else if (plan.action === 'unreadable') cs.flash.show(DRAFT_UNREADABLE, 'notice')
  else if (plan.action === 'restore' && d && saved) {
    Object.assign(form, fromPlain(saved))
    restored = true
    if (typeof d.idempotencyKey === 'string' && d.idempotencyKey !== '') key = d.idempotencyKey
    // revengeOf も親の欄と同じ組として、預かりのとおりに戻す（URL の revenge より預かりを優先。ない・形がちがう・「新しいレシピとして」のあとは付けない）
    revengeOf.value = parentId !== null && !detached ? readRevengeOf(d) : null
    revengeDropped.value = parentId !== null ? readRevengeDropped(d) : null
    if (detached) restoredDetached = true
    else if (parentId !== null) {
      restoredParent = draftParent
      // 親の欄が読めず、親を読み直すときは、読めるまで預かりを空にしない（親を読めたら openParent が空にする）
      draftPending = restoredParent === null
    }
  }
  // 別の画面の預かり（leave）は、使わず消さない（その画面を開いたときに戻る）
  if (plan.clear) st.run(op.draftClear())
}

// ② 結果が分からない失敗のあとの投稿の預かり（U1〜U10・U14・U16）を戻す。預かりは番号札ごとの一覧。
// 再読み込み・開き直しのあとも、入力と同じ番号札で送れるように。起こりうる組み合わせ：
// - ① で何も戻していない → その人のいちばん新しい預かり（この画面のもの）を戻し、「前に書いていた内容を戻しました」を出す
// - ① で同じ番号札の入力を戻した（預けたあと札が切れてログインし直した）→ 入力は ① のもの（新しいほう）で、札の期限だけ預かりで決める
// - ① で別の入力（「新しいレシピとして投稿し直す」の引き継ぎ＝札なし など）を戻した → 預かりには触らない（U16）
//   （いま開いた入力を優先する。預かりは消さずに残し、次に投稿画面を開いたときに一言つきで戻る＝黙って消さない）
// アレンジ画面では、預かりに親の欄がそろっていれば、親を読まずにその値で開く（親が削除されていても開ける。FA8・FA8b）
let pendingNotice: FormBanner = null
/** 戻した投稿の預かり（親を読めなかったとき「ふつうの投稿」の預かりに移すため） */
let restoredPending: PendingPost | null = null
/** 期限切れで使わない番号札の預かり。親を読めたら外す（それまでは、入力の置き場として残す） */
let expiredKey: string | null = null
if (ownerId !== null && canRestore) {
  // 別の人の預かり：戻さずに捨てる（ログインしたときにも捨てているが、すり抜けた場合のため）
  if (st.run(op.postDiscardOthers())) cs.flash.show(DRAFT_MISMATCH, 'notice')
  const sameKey = restored && key !== '' && st.post.has(key)
  // ① で同じ番号札を戻したときは、その札の預かりを見る。何も戻していないときは、この画面のいちばん新しい預かりを見る
  const p = sameKey ? st.post.find(key) : restored ? null : st.post.newestFor(ownerId, readDraftForm, isMine)
  if (p) {
    const saved = restored ? plainForm(form) : readDraftForm(p.form)
    if (saved) {
      if (!restored) Object.assign(form, fromPlain(saved))
      restoredPending = p
      // ① で入力を戻していないときは、この預かりが「ふつうの投稿に切りかえたあと」かで開き方を決める
      if (!restored) restoredDetached = screenOf(p).detached
      // revengeOf も親の欄と同じ組として、預かりのとおりに戻す（URL の revenge より預かりを優先。ない・形がちがう・「新しいレシピとして」のあとは付けない）
      if (!restored) revengeOf.value = parentId !== null && !restoredDetached ? readRevengeOf(p) : null
      // 結果が分からない預かり（pending）の revengeDropped は読まない（使わない）：自分で外した記録でも、日をあけて同じ記録の入口から開き直したときは、
      // 押した「リベンジ版」が使われなかった（アレンジ版として戻った）ことを G4 で伝える。G4 を黙らせるのは、ログイン画面を経由して戻る預かり（draft。上の ① の復元）だけ。
      // 預かりの書き込みは arrangeForm.ts の screenFieldsOf の 1 か所のまま（pending にも revengeDropped は書かれるが、ここでは読まない）
      // 親の欄は ① のものを先に使い、なければ預かりのもの（期限切れでも、親の欄は預かりのまま使う。決めたこと 10）
      if (parentId !== null && !restoredParent && !restoredDetached) restoredParent = readParentFields(p, parentId)
      // どうするかは planPostPending（postPlan.ts）が決める。
      // まだ送っていない書きかけ（sent: false。タブが隠れた・閉じるときに預けた）は、期限の判定をしない（サーバーに札がないので 2 件にならない。2.4 節）
      const plan = planPostPending({
        found: true,
        readable: true,
        expired: p.sent !== false && isPendingExpired(p.savedAt, cs.now()),
        // アレンジ画面で親の欄が読めず親を読み直すときは、親を読めるまで外さない
        // （親が見つからずに画面を開けないと、入力がこの画面のメモリにしか残らず、閉じると黙って消えるため）
        needParent: parentId !== null && !restoredParent && !restoredDetached,
      })
      if (plan !== 'restore') {
        // 6 日を過ぎた・時計が戻った：サーバーで番号札が切れているかもしれないので使わない（入力は戻したまま）。
        // 番号札は新しく作り、前の投稿が保存されたかを一覧で確かめてもらう（古い札は置き場からも外す。ほかの札の預かりは残す）
        if (plan === 'expiredKeep') expiredKey = p.idempotencyKey
        else {
          st.run(op.postRemove(p.idempotencyKey))
          restoredPending = null
        }
        key = ''
        pendingNotice = { kind: 'notice', lines: [PENDING_EXPIRED] }
      } else {
        key = p.idempotencyKey
        heldSince = p.savedAt
        heldSent = p.sent !== false
        // 預かりから戻した（① の引き継ぎではない）：黙って出さず、一言を付ける（U16）
        if (!restored) cs.flash.show(PENDING_RESTORED, 'notice')
      }
      restored = true
    }
  }
  // 預かりの中身が壊れていた（全体・1 件）：黙って捨てず、戻せなかったと伝える
  if (st.post.takeBroken() || st.draft.takeBroken()) cs.flash.show(DRAFT_UNREADABLE, 'notice')
}
if (!key) key = cs.randomId()
if (pendingNotice) banner.value = pendingNotice
if (arrangeOpen && restored) restoredScreen = true
// 画面の上の 2 つの一言は、画面を開いたとき（預かりの復元のあと）に 1 回だけ決める。あとで revengeOf が変わっても（「アレンジ版として投稿する」「新しいレシピとして投稿する」を押したあと）、
// 変えない：押したあとに、事実でない「リベンジ版としては開いていません」が出ないように（設計書 2.3 節「リベンジ版を作る入口」。2026-11-25 のレビューの指摘 1）
/** URL に revenge があるのに、リベンジ版として開けなかった（読めない・parent がない・預かりがリベンジ版でなかった）：一言を出す（G4） */
// ただし、利用者が自分で外した記録（預かりの revengeDropped）が URL の記録と同じときは出さない（自分で外したのに「開けなかった」と言わない）。
// 外した記録と URL の記録がちがう（別の記録の入口で開いた）ときは、使われなかったことを伝える
const revengeIgnored = props.revengeParam !== undefined && revengeOf.value === null && !(revengeDropped.value !== null && revengeDropped.value === urlRevenge)
/**
 * 預かりに revengeOf があり、URL に別の番号の revenge がある：預かりのまま戻した（番号札の本文を変えない）ことを、
 * 一言で伝える（G9。決め＝A）。URL に revenge がない・読めないとき（下の draftRevengeNoUrl）は、比べる番号がないので「別の」と言わない一言にする。
 * 同じ番号のとき・預かりに revengeOf がないときは出さない（revengeOf が null なら G4 の側。この 2 つは同時に出ない）。
 * ログイン画面へ移るときの預かり・結果が分からないときの預かりの両方で同じ
 */
const draftOtherRevenge = revengeOf.value !== null && urlRevenge !== null && urlRevenge !== revengeOf.value
/** 預かりに revengeOf があり、URL に revenge がない（または読めない）：比べる番号がないので「別の」とは言わず、「リベンジ版として戻しました」（G9。再レビュー 2 回目の推奨 3） */
const draftRevengeNoUrl = revengeOf.value !== null && urlRevenge === null
if (restoredDetached) {
  // 「新しいレシピとして投稿する」のあとの預かり：同じ URL のまま、親なしの投稿として開く（親を読まない。決めたこと 8）
  arranging.value = false
  phase.value = 'ready'
}

/** いまの画面の親の欄（アレンジでなければ null） */
const currentParent = () => (arranging.value ? parent.value : null)
/** いまの画面の状態から作った、預かりに入れる欄（どの画面の預かりか。arrangeForm.ts の screenFieldsOf の 1 か所） */
const currentFields = (): ArrangeFields => screenFieldsOf(parentId, arranging.value, parent.value, revengeOf.value, revengeDropped.value)

/**
 * いまの入力と番号札を、投稿の預かりに書く（結果が分からない失敗の「その場」と、そのあと入力を直したとき）。
 * fields：送った時点の「どの画面か」と親の欄（送っている間に離れたあとの後始末でも、送った中身のまま預ける）
 */
function writePending(k: string, fields: ArrangeFields = currentFields()) {
  if (ownerId === null) return
  if (heldSince === null) heldSince = cs.now()
  const { stored } = st.run(op.postUpsert({
    userId: ownerId,
    idempotencyKey: k,
    savedAt: heldSince,
    form: plainForm(form),
    ...fields,
    // まだ送っていない書きかけだけ印を付ける（いまの札の預かりのときだけ。送った札の後始末で書くときは送ったもの）
    ...(k === key && !heldSent ? { sent: false } : {}),
  }))
  // 上限（5 件）を超えて最も古い書きかけを捨てたときの一言（U14）は、受付（stash.ts の post.upsert）が出す
  // sessionStorage に書けず、この画面のメモリにしか預けられなかった：「預かってあります」と黙って思わせない
  if (!stored) cs.flash.show(PENDING_NOT_STORED, 'error')
}
/** 親の情報が変わったとき（読み直し・書き直し）：預けていれば、預かりの親の欄も新しくする（再読み込みのあと古い親の欄で開かない） */
function syncPending() {
  if (planPostSync({ held: heldSince !== null, sending: sending.value })) writePending(key)
}
/** 番号札を捨てるとき（成功・404）：その札の預かりだけを外す。別の札の預かり（② で残したもの）は消さない */
function dropPending(k: string) {
  st.run(op.postRemove(k))
  if (k === key) {
    heldSince = null
    heldSent = true
  }
}
/**
 * その札で送って、結果が分からない（または 2xx が届いた）：預かりが「送っていない書きかけ」なら、送ったものにする。
 * 期限は送った時刻から数える（それまでサーバーに札はなかった）。2.4 節「タブが隠れたとき・閉じるときの書きかけの預かり」
 */
function noteSent(k: string) {
  if (k === key && heldSince !== null && !heldSent) {
    heldSent = true
    heldSince = cs.now()
  }
  // 送ったものにするかは planNoteSent（postPlan.ts）が決める
  const cur = st.post.find(k)
  if (cur && planNoteSent(cur)) {
    const { sent: _s, ...rest } = cur
    st.run(op.postUpsert({ ...rest, savedAt: cs.now() }))
  }
}
/**
 * タブが隠れた（visibilitychange の hidden）・閉じる（pagehide）：送っていないときの書きかけを預ける（2.4 節の同じ節）。
 * 入力があるとき（変えていない形でない）か、もう預けているときだけ。別の人がログインしているときは触らない。
 * 送っている間は、その送信の後始末に任せる
 */
/**
 * この画面の札を、別の画面がもう使い終えたか（送っている間に離れた古い画面の 2xx。S3）。使い終えていれば、その札はサーバーに届いているので、
 * 預けるなら送ったものとして書く（heldSent を真にする）
 */
function keyUsed(): PostKeyUsed {
  const fp = st.post.usedAs(key)
  if (fp === null) return 'no'
  heldSent = true
  return fp === formFingerprint(plainForm(form)) ? 'same' : 'changed'
}
function stashOnHide() {
  // どうするかは planPostHide（postPlan.ts）が決める
  const now = cs.session.state.user?.id ?? null
  const plan = planPostHide({
    owned: ownerId !== null,
    ready: phase.value === 'ready',
    otherUser: now !== null && now !== ownerId,
    sending: sending.value,
    held: heldSince !== null,
    unchanged: formFingerprint(plainForm(form)) === baseline,
    used: sending.value ? 'no' : keyUsed(),
  })
  if (plan === 'none') return
  if (plan === 'whileSending') return stashWhileSending()
  if (plan === 'writeUnsent') heldSent = false
  writePending(key)
}

/**
 * 送っている間の控え（送った札・送った中身・送った時点の画面の欄・送る前の預かり）。送るたびに作り、返事の後始末のあとで外す。
 * pre：送る直前の、この札の預かり（なければ null）。確かな失敗・札切れのとき、これに戻す
 */
let inFlight: { key: string; form: RecipeForm; fields: ArrangeFields; at: number; pre: PendingPost | null; since: number | null; sent: boolean; wrote: boolean } | null = null
/**
 * 送っている間に隠れた・閉じる：送った札・送った中身で、届いたかもしれない預かりを書く（2.4 節「送っている間に隠れた・閉じるとき」）。
 * 開き直すと同じ札で送り直せる。期限は、前に送って結果が分からなかった札ならその時刻のまま、そうでなければ送った時刻
 */
function stashWhileSending() {
  const f = inFlight
  if (!f || ownerId === null) return
  // 預けた時刻は whileSendingSince（postPlan.ts）が決める
  const since = whileSendingSince(f.pre, f.at)
  const { stored } = st.run(op.postUpsert({ userId: ownerId, idempotencyKey: f.key, savedAt: since, form: f.form, ...f.fields }))
  f.wrote = true
  if (f.key === key) {
    heldSince = since
    heldSent = true
  }
  if (!stored) cs.flash.show(PENDING_NOT_STORED, 'error')
}
/**
 * 送っている間に書いた預かりを、送る前の状態に戻す（確かな失敗・札切れ：この送信はサーバーに記録されていない）。
 * keepUnsent：送る前の預かりがなくても外さず、送った中身を「送っていない書きかけ」として残す（離れた画面の入力の唯一の置き場。planPostReply の M1）
 */
function undoSendingStash(keepUnsent: boolean) {
  const f = inFlight
  if (!f) return
  // どう戻すかは planUndoSending（postPlan.ts）が決める。離れた画面のときは、新しく開いた画面が直した預かりを書きかえない（受付 stash.ts が守る）
  const plan = planUndoSending({ wrote: f.wrote, hasPre: f.pre !== null, keepUnsent, owned: ownerId !== null })
  if (plan === 'none') return
  if (plan === 'restorePre' && f.pre) st.run(op.postUpsert(f.pre))
  else if (plan === 'writeUnsent' && ownerId !== null) {
    const { stored } = st.run(op.postUpsert({ userId: ownerId, idempotencyKey: f.key, savedAt: f.at, form: f.form, ...f.fields, sent: false }))
    if (!stored) cs.flash.show(PENDING_NOT_STORED, 'error')
  } else if (plan === 'remove') st.run(op.postRemove(f.key))
  if (f.key === key) {
    heldSince = f.since
    heldSent = f.sent
  }
}
/**
 * 送っている間に離れた画面の後始末で、その札の預かりを外すとき（planPostReply の ifUnchanged）。新しく開いた画面が同じ札の預かりを戻して直していたら、
 * その直しを消さない（同じ札なので、送ると「中身がちがう」として編集に引き継がれる）。比べるのは受付（stash.ts）：この画面は離れているので、
 * ほかの画面がその枠の中身を変えていないときだけ外れる（screen-design.md の 2.4 節。前はここで送った中身と比べていた。比べ方を 1 か所にした）
 */
function dropPendingIfUnchanged(k: string) {
  st.run(op.postRemove(k))
}
/**
 * U3：前の送信がすでに保存されていて、中身が入力とちがう。入力を、そのレシピの編集の預かりに引き継ぐ（alreadySaved）。
 * ログイン画面へ移るときの預かり（st.draft・1 件だけ）は使わない（札切れで預けた編集の直しかけを上書きして消さないため）。
 * 編集画面は、開いたときに読んだ内容を「先に保存された内容」、入力を「自分の入力」として 2 択で見せる。
 * 送る version は開いたときに読んだ version なので、返事に version がなくても入力は戻る。
 * そのレシピに、結果が分からなかった編集の預かりがすでにあるときは、上書きしない（前の編集の入力が黙って消えるため）。
 * そのときは canHandOff が false（planPostReply が、投稿の入力を投稿の預かりに残す計画にする。呼ぶ側は、どうすればよいかを伝える）。
 * ただし、すでにある預かりが、この引き継ぎと同じ入力の引き継ぎ（移れなかったあと押し直した）なら、書き直してよい
 */
function canHandOff(saved: RecipeDetail, f: RecipeForm): boolean {
  if (ownerId === null) return false
  const cur = st.edit.get(saved.id) as { alreadySaved?: unknown; form?: unknown } | null
  if (cur === null) return true
  const curForm = cur && typeof cur === 'object' ? readDraftForm(cur.form) : null
  return !!cur && cur.alreadySaved === true && !!curForm && formFingerprint(curForm) === formFingerprint(f)
}
/** 引き継ぐ（canHandOff が真のときだけ呼ぶ。どうするかは planPostReply が決める） */
function handOffAlreadySaved(saved: RecipeDetail, f: RecipeForm) {
  if (ownerId === null) return
  const stored = st.run(op.editSave({
    userId: ownerId,
    recipeId: saved.id,
    version: typeof saved.version === 'number' ? saved.version : 0,
    savedAt: cs.now(),
    form: f,
    alreadySaved: true,
  }))
  if (!stored) cs.flash.show(PENDING_NOT_STORED, 'error')
}
/** いまの入力を預かってあるか（離れる確認の文言を「入力は預かってあります」にするか。U15）。メモリだけのときは「消えます」側に倒す */
// 「書き直す」で置きかえる前の入力（折りたたみ）があるときは「消えます」側（預かりは置きかえたあとの中身で、利用者の入力ではない。必須 2）
const isHeld = () => heldSince !== null && previous.value.length === 0 && st.post.persisted() && st.post.has(key)
// 預けているあいだに入力を直したら、預かりも直す（直したあとで再読み込みしても、直した入力が戻るように）
watch(
  form,
  () => {
    // どうするかは planPostEdit（postPlan.ts）が決める（送っていない書きかけを変えていない形に戻したら外す。2.4 節）
    const used = heldSince !== null && !sending.value ? keyUsed() : 'no'
    const plan = planPostEdit({ held: heldSince !== null, sending: sending.value, heldSent, unchanged: formFingerprint(plainForm(form)) === baseline, used })
    if (plan === 'drop') dropPending(key)
    else if (plan === 'write') writePending(key)
  },
  { deep: true },
)

// 「入力があるか」を決める基準。ふつうの投稿は何も入れていない形、アレンジは読んだ親の中身（変えていなければ確認しない。決めたこと 7）
const EMPTY = formFingerprint(plainForm(emptyForm()))
let baseline = EMPTY
const dirty = () => {
  if (phase.value !== 'ready') return false
  // 預かりから戻した入力・置きかえる前の入力（折りたたみ）があるときは、いつも確認する（離れると見られなくなる）
  if (restoredScreen || previous.value.length > 0) return true
  return formFingerprint(plainForm(form)) !== baseline
}
const leave = useLeaveGuard(dirty)

let alive = true
onBeforeUnmount(() => {
  alive = false
  window.removeEventListener('pagehide', stashOnHide)
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
// 再読み込み・タブを閉じるときは、部品が外れる前に画面が消えるので pagehide で書く。スマホでアプリを切りかえたあと
// OS がタブを殺すときは pagehide が来ないことがあるので、隠れた時点でも書く（2.4 節。作ってみたの SC80 と同じ）
const onVisibilityChange = () => {
  if (document.visibilityState === 'hidden') stashOnHide()
}
window.addEventListener('pagehide', stashOnHide)
document.addEventListener('visibilitychange', onVisibilityChange)

// 送っている間も、印（フォーカス）が行き場を失わないように使う（focus.ts）
const formEl = ref<HTMLFormElement | null>(null)
const submitBtn = ref<HTMLButtonElement | null>(null)
const errorBox = ref<HTMLElement | null>(null)
const notFoundBox = ref<HTMLElement | null>(null)
const bandEl = ref<HTMLElement | null>(null)
/** 印の行き先：入力欄の最初（タイトル）。RecipeFields の id は「new-title」 */
const titleInput = () => formEl.value?.querySelector<HTMLElement>('#new-title') ?? null

/** 「← 戻る」「やめる」の行き先：アレンジ画面は親の詳細（親の番号が読めないときは一覧） */
const backTo = computed(() => (parentId === null ? '/' : `/recipes/${parentId}`))
/** 投稿を押せない（送っている・親が決まっていない・親を読み直している）。押せない形は aria-disabled（disabled にしない） */
const blocked = computed(() => sending.value || (arranging.value && (parent.value === null || reloading.value || rewriting.value)))

// ---------------------------------------------------------------- 親を読む
/**
 * 親の詳細を読む頼みごとの番号札。頼むたびに増やし、返事が届いた時点で「最後に頼んだもの」のときだけ使う
 * （別の親へ移った・「新しいレシピとして投稿する」を押した・画面を離れたあとに届いた古い返事で、入力・親の欄を書きかえない）
 */
let reqSeq = 0
/**
 * 親の読み込みの結果。
 * - stale：この返事を使う画面がもうない（画面が外れた・新しい頼みに追い越された・「新しいレシピとして投稿する」で親を外した）。
 *   旗（opening など）は、追い越した側・外した側が持っているので、何もしない
 * - switched：待っている間に人が変わった（ログアウト→「このまま書く」など）。返事は使わないが、旗は呼ぶ側が必ず戻す（ボタンを固めない）
 */
type ParentResult =
  | { kind: 'ok'; info: ParentInfo; form: RecipeForm }
  | { kind: 'notfound' }
  | { kind: 'failed' }
  | { kind: 'stale' }
  | { kind: 'switched' }
/** いまログインしている人が、この画面を開いた人とちがう（ログアウトした・別の人がログインした） */
const userChanged = () => (cs.session.state.user?.id ?? null) !== ownerId
async function fetchParent(): Promise<ParentResult> {
  const my = ++reqSeq
  // 返事が届いた時点で、まだこの頼みごとを使う画面か（人のちがいは別に見る）
  const current = () => alive && my === reqSeq && arranging.value
  try {
    // 親の詳細はログインなしでも読める（札を付けない：札の取り直しを待たず、取り直しの失敗で画面を止めない）
    const { data } = await cs.session.call<{ recipe?: unknown }>('GET', `/api/recipes/${parentId}`)
    if (!current()) return { kind: 'stale' }
    if (userChanged()) return { kind: 'switched' }
    const got = readParentDetail(data?.recipe, parentId as number)
    if (got) parentFam = famFromDetail(data?.recipe)
    // 2xx でも中身が読めない（番号がちがう・version がない）：使わず、読み込めなかった扱い
    return got ? { kind: 'ok', ...got } : { kind: 'failed' }
  } catch (e) {
    if (!current()) return { kind: 'stale' }
    if (userChanged()) return { kind: 'switched' }
    // 404 は本物のサーバーの断り（code あり）のときだけ。code のない 4xx（途中の機械の HTML）は NetworkError になって「読み込めませんでした」
    if (e instanceof ApiError && e.status === 404) return { kind: 'notfound' }
    return { kind: 'failed' }
  }
}

/** 親が見つからず画面を開けなかったが、預かりの入力がある：「ふつうの投稿」の預かりに移す（黙って使われないままにしない） */
function handOverKeptInput() {
  // どうするかは planPostParent（postPlan.ts）が決める
  const plan = planPostParent({ result: 'notfound', draftPending, expiredKey: expiredKey !== null, keepInput, owned: ownerId !== null, restoredPending: restoredPending !== null })
  if (ownerId === null) return
  const f = plainForm(form)
  if (plan.movePendingToPlain && restoredPending) {
    // 番号札・預けた時刻・入力はそのまま。どの画面かの印と親の欄を外す（ふつうの投稿画面 /recipes/new が戻せる形にする）
    const { arrangeOf: _a, detached: _d, parentRecipeId: _r, parentVersion: _v, parentCopy: _c, parentTitle: _t, revengeOf: _rv, revengeDropped: _rd, ...plain } = restoredPending
    // 一覧の末尾（いちばん新しい側）に回す：ほかのふつうの投稿の預かりより先に戻り、「開くと戻ります」が確実に当たるように
    st.run(op.postRemove(plain.idempotencyKey))
    const { stored } = st.run(op.postUpsert({ ...plain, form: f }))
    if (!stored) cs.flash.show(PENDING_NOT_STORED, 'error')
    handedOver.value = true
  }
  if (plan.rewriteDraftAsPlain) {
    // 同じ入力の書きかえなので、先に空にする（別の画面の預かりとして一覧へ移す動き〔推奨 5〕で、写しを 2 つ作らない）
    st.run(op.draftClear())
    if (!st.run(op.draftSave({ userId: ownerId, kind: 'new', idempotencyKey: key, form: f }))) cs.flash.show(PENDING_NOT_STORED, 'error')
    draftPending = false
    handedOver.value = true
  }
}

/** 画面を開くとき・「もう一度読み込む」：親を読んで、入力欄・親の欄・帯を作る。ticket があれば、終わったあと印を移す */
async function openParent(ticket: FocusTicket | null) {
  phase.value = 'loading'
  opening.value = true
  const r = await fetchParent()
  if (r.kind === 'stale') return
  opening.value = false
  if (r.kind === 'switched') {
    // 待っている間に人が変わった：返事は使わず、もう一度読み込める画面にして伝える（押すと、ログインの状態に応じて進む）
    phase.value = 'error'
    cs.flash.show(M.switched, 'error')
    await nextTick()
    // ほかの分岐と同じく、押したボタンが消えたので、出し直した「もう一度読み込む」へ印を移す（body に飛ばさない）
    if (ticket) focusAfter(ticket, errorBox.value?.querySelector<HTMLElement>('button') ?? null)
    return
  }
  if (r.kind === 'ok') {
    parent.value = r.info
    if (!keepInput) {
      Object.assign(form, fromPlain(r.form))
      baseline = formFingerprint(plainForm(form))
    }
    phase.value = 'ready'
    // どうするかは planPostParent（postPlan.ts）が決める：親を読めたので、ログイン画面へ移るときの預かりは入力欄に移し終えた。
    // 期限切れの番号札の預かりも、ここで外す（入力は画面に戻っていて、番号札は新しくした）
    applyParentRead()
    await nextTick()
    if (ticket) focusAfter(ticket, titleInput())
  } else if (r.kind === 'notfound') {
    phase.value = 'notfound'
    handOverKeptInput()
    await nextTick()
    if (ticket) focusAfter(ticket, notFoundBox.value?.querySelector<HTMLElement>('a.btn') ?? null)
  } else {
    phase.value = 'error'
    await nextTick()
    // また失敗したときは、出し直した「もう一度読み込む」へ
    if (ticket) focusAfter(ticket, errorBox.value?.querySelector<HTMLElement>('button') ?? null)
  }
}
function retry() {
  if (opening.value) return // 続けて 2 回押しても、読み込みは 1 回
  // ログアウトしたあと・別の人に変わったあと：読まずに、ログインし直す道へ（ボタンを押しても何も起きない、にしない）
  // 入力欄がまだない画面なので、預かりの入力を戻したとき（keepInput）だけ入力を預ける（空の入力を預けて、親の中身で開けなくしない）
  if (userChanged()) return void goLoginKeeping(currentFields(), keepInput, true)
  void openParent(takeFocusTicket())
}

/**
 * ログインし直す道（札切れ・ログアウトしたあとに押した）：入力と番号札・どの画面かの欄を預けて、ログイン画面へ。
 * この強制的な移動では確認を出さない。sessionStorage に書けなかったら（メモリだけ）、画面を閉じると消えることを伝える。
 * reading：親を読む操作（もう一度読み込む・元を読み込み直す・書き直す）から呼んだか（一言の言い方を変える）。
 *
 * 人の状態ごとの動き（組み合わせ表「人が変わった」）：
 * - だれもログインしていない → 預けるものがあれば預けて、ログイン画面へ
 * - 別の人がログインしている → ログイン画面へ移さず（その人を追い出さない）、預かりにも触らない（前の人の預かりは、
 *   別の人が投稿画面を開いたときに、今までの決まり〈DRAFT_MISMATCH〉で戻さずに捨てて一言を出す）。一言だけ出す
 * - 待っている間に別の人がログインして移れなかった → このとき預けたものだけ外す（入力は画面に残っている）。
 *   前からあった預かり（親を読めるまで残しているログイン画面用の預かり＝draftPending）は消さない（そこにしか入力がないことがある）
 */
async function goLoginKeeping(fields: ArrangeFields, keepForm = true, reading = false, byLogout = false) {
  // どうするかは planPostLogin・planPostLoginStayed（postPlan.ts）が決める
  const plan = planPostLogin({ otherUser: cs.session.state.user !== null, keepForm, owned: ownerId !== null })
  if (!plan.go) {
    // 押した時点では何も読んでいないので、事実どおり「いまの操作はできません」と言う（「読み込んだ内容は使いませんでした」は、待つ間に変わったときだけ）
    if (reading) cs.flash.show(M.blocked, 'error')
    else await cs.goLogin() // 「ログインが切りかわったため、操作は送られませんでした…」を出し、移らない
    return
  }
  const saving = plan.save
  let notStored = false
  if (saving && ownerId !== null && !st.run(op.draftSave({ userId: ownerId, kind: 'new', idempotencyKey: key, form: plainForm(form), ...fields }))) {
    // owner：あとで外すときに、別の出来事（前の預かりを移せなかった）の同じ一言まで外さないため
    cs.flash.show(PENDING_NOT_STORED, 'error', { navigating: true, navs: byLogout ? 1 : 2, owner: 'arrange-login' })
    notStored = true
  }
  leave.release()
  // byLogout：ログアウトを押したあとの窓に届いた札切れ。ログイン画面へ動かさない（ヘッダーが、ログアウトの通信のあとに一覧へ移す）。
  // 入力は預かりにだけ残す（ここに戻す・預かりを空にすることもしない。同じ人が入り直せば開き直す）
  if (byLogout) return
  await cs.goLogin()
  if (alive && router.currentRoute.value.path === '/recipes/new') {
    leave.hold()
    if (planPostLoginStayed({ saved: saving, draftPending })) {
      st.run(op.draftClear())
      // 預けたものを外したので、「預かれませんでした…閉じると消えます」はもう当てはまらない（入力は画面に残っている。持ちこさない）
      // 外すのは自分が出した分だけ（前の預かりの「預かれませんでした」は、別の事実なので残す）
      if (notStored) cs.flash.hide(PENDING_NOT_STORED, 'arrange-login')
    }
  }
}

/** 親が分かった（読めた・預かりの親の欄で開いた）あとの後始末（planPostParent の ok の計画を当てはめる） */
function applyParentRead() {
  const plan = planPostParent({ result: 'ok', draftPending, expiredKey: expiredKey !== null, keepInput, owned: ownerId !== null, restoredPending: restoredPending !== null })
  if (plan.clearDraft) {
    st.run(op.draftClear())
    draftPending = false
  }
  if (plan.dropExpired && expiredKey !== null) {
    st.run(op.postRemove(expiredKey))
    expiredKey = null
    restoredPending = null
  }
  syncPending()
}

if (arranging.value) {
  if (restoredParent) {
    // 預かりの親の欄で開く（親を読まない。読み込みの前に親が削除されても、開けて同じ番号札で送れる。FA8b）
    parent.value = restoredParent
    phase.value = 'ready'
    // 親の家族の位置は分からないまま（親を読まない決まり＝FA8。台帳の鍵は、成功の返事の元の番号で補う。docs/change-ledger.md の LG9）
    // ① の預かりに親の欄がなく、② の同じ番号札の預かりから親の欄が読めたとき：① の預かりはもう画面に移し終えた
    applyParentRead()
  } else {
    // 預かりの入力を戻したが親の欄が読めない（FA8c）：入力は残して、親の欄と帯だけを親から作る
    keepInput = restored
    void openParent(null)
  }
}

// ---------------------------------------------------------------- 帯のボタン
/** 「最新の元に合わせて書き直す」（409）：入力欄と親の欄を、返事の parent（使えなければ親を読み直したもの）にそろって置きかえる */
async function rewrite() {
  // 帯が 409 のときだけ（続けて 2 回押すと、描画の前の 2 回目で、置きかえ済みの入力を「直前の入力」にもう一度積んでしまう）
  if (arrangeBand.value !== 'conflict' || rewriting.value || sending.value || parentId === null) return
  const ticket = takeFocusTicket()
  let got = readParentDetail(conflictParent, parentId)
  if (got) parentFam = famFromDetail(conflictParent) ?? parentFam
  if (!got) {
    // ログアウトしたあと・別の人に変わったあと：読まずに、ログインし直す道へ（入力は預ける）
    if (userChanged()) return void goLoginKeeping(currentFields(), true, true)
    // 409 の返事に parent がない・使えない：親の詳細を読む（決めたこと 6）
    rewriting.value = true
    reloadFail.value = false
    const r = await fetchParent()
    if (r.kind === 'stale') return
    rewriting.value = false
    if (r.kind === 'switched') {
      // 待っている間に人が変わった：返事は使わず（入力も書きかえない）、ボタンは押せる形に戻して伝える
      cs.flash.show(M.switched, 'error')
      return
    }
    if (r.kind === 'notfound') {
      // 親がもう無い：「新しいレシピとして投稿する」だけにする（入力・親の欄はそのまま。決めたこと 5 と同じ）
      arrangeBand.value = 'notfound'
      await nextTick()
      focusAfter(ticket, bandEl.value?.querySelector<HTMLElement>('button') ?? null)
      return
    }
    if (r.kind === 'failed') {
      reloadFail.value = true
      return
    }
    got = { info: r.info, form: r.form }
  }
  // 置きかえる前の入力は、折りたたみに残す（コピーして使える。黙って消さない）
  previous.value = [plainForm(form), ...previous.value]
  parent.value = got.info
  Object.assign(form, fromPlain(got.form))
  baseline = formFingerprint(plainForm(form))
  conflictParent = null
  arrangeBand.value = null
  reloadFail.value = false
  genLimit.value = null
  errors.value = noErrors()
  banner.value = null
  syncPending()
  await nextTick()
  // 赤の帯とボタンが消えるので、印はタイトル欄へ（決めたこと 4）
  focusAfter(ticket, titleInput())
}

/** 「元を読み込み直す」（400）：親をもう一度読み、親の欄（version・写し・タイトル）だけ新しくする。入力は書き換えない */
async function reloadParent() {
  if (arrangeBand.value !== 'badinfo' || reloading.value || sending.value) return
  // ログアウトしたあと・別の人に変わったあと：読まずに、ログインし直す道へ（入力は預ける）
  if (userChanged()) return void goLoginKeeping(currentFields(), true, true)
  const ticket = takeFocusTicket()
  reloading.value = true
  reloadFail.value = false
  const r = await fetchParent()
  if (r.kind === 'stale') return
  reloading.value = false
  if (r.kind === 'switched') {
    // 待っている間に人が変わった：返事は使わず、帯とボタンはそのまま（押せる形に戻す）で伝える
    cs.flash.show(M.switched, 'error')
    return
  }
  if (r.kind === 'ok') {
    parent.value = r.info
    arrangeBand.value = null
    syncPending()
    await nextTick()
    // 帯が消えるので、印はタイトル欄へ
    focusAfter(ticket, titleInput())
  } else if (r.kind === 'notfound') {
    // 親がもう無い：帯を「見つかりませんでした」に切りかえ、ボタンは「新しいレシピとして投稿する」だけ（決めたこと 5）
    arrangeBand.value = 'notfound'
    await nextTick()
    focusAfter(ticket, bandEl.value?.querySelector<HTMLElement>('button') ?? null)
  } else {
    // 失敗：赤の帯とボタンはそのまま、「読み込めませんでした」を一言（もう一度押せる）
    reloadFail.value = true
  }
}

/**
 * 「新しいレシピとして投稿する」：親の欄を外して、ふつうの投稿画面にする。入力は残す。押しただけでは送らない。
 * 番号札は新しくする（親の欄を外した本文は、前の本文と中身がちがうため。frontend-test-contract.md 8 節）
 */
async function postAsNew() {
  // もうふつうの投稿画面なら何もしない（続けて 2 回押したとき、番号札を余分に作り直さない）
  if (sending.value || !arranging.value) return
  const ticket = takeFocusTicket()
  // 読み込み途中の親の返事は、このあと届いても使わない（親の欄・帯を作り直さない）
  reqSeq++
  reloading.value = false
  rewriting.value = false
  // 前の番号札は 400・404 で断られた（サーバーは使い切っていない）ので、その札の預かりは外してよい。入力は画面に残っている
  if (heldSince !== null) dropPending(key)
  arranging.value = false
  parent.value = null
  // 親を外すので revengeOf も外す（親なしの投稿に revengeOf だけが残ると、サーバーが 400 にする）。自分で外した記録の番号は預かりに残す（戻ったときに G4 を出さない）
  if (revengeOf.value !== null) revengeDropped.value = revengeOf.value
  revengeOf.value = null
  revengeBand.value = null
  conflictParent = null
  arrangeBand.value = null
  reloadFail.value = false
  genLimit.value = null
  banner.value = null
  key = cs.randomId()
  heldSince = null
  baseline = EMPTY
  await nextTick()
  // 帯が消えるので、印はタイトル欄へ（決めたこと 4）
  focusAfter(ticket, titleInput())
}

/**
 * 「アレンジ版として投稿する」（revengeOf の 400／404 の帯）：revengeOf だけを外して、そのまま送る。親の欄（parentRecipeId など）と入力は残す。
 * 番号札は新しくする（revengeOf を外した本文は、前の本文と中身がちがうため。postAsNew と同じ）。
 * revengeOf・帯・番号札を外すのは、送ると決まった時点（submit が入力の確認を通ったあと）。入力が足りなくて送れなかったときは、何も外さない
 * （先に外すと、何も送られないのに revengeOf と帯だけが消える。2026-11-25 のレビューの指摘 5）。
 * 「新しいレシピとして投稿する」（postAsNew）は送らず、押した時点で親の欄・revengeOf を外す決まりなので、同じ形の問題はない
 */
async function postAsArrange() {
  if (sending.value || revengeBand.value === null) return
  await submit({ dropRevenge: true })
}

/** 409 の帯の「やめる」・下の「やめる」：アレンジ画面は親の詳細へ（離れる確認の決まりに従う） */
function quit() {
  void router.push(backTo.value)
}

// ---------------------------------------------------------------- 送る
/** dropRevenge：「アレンジ版として投稿する」から呼ぶとき。送ると決まった時点で、revengeOf・帯を外し、番号札を新しくして送る */
async function submit(opts: { dropRevenge?: boolean } = {}) {
  if (sending.value) return // 2 回押し
  // 親が決まっていない・親を読み直している間は送らない（送る中身の親の欄が、あとで届く返事で変わるため。ボタンは aria-disabled）
  if (blocked.value) return
  const { body, errors: found, ok } = checkRecipe(plainForm(form))
  errors.value = found
  banner.value = null
  if (!ok) return // 送れなかった：何も外さない（revengeOf・帯・番号札・いまの一言はそのまま。直してもう一度押せる）
  moveFocusToSubmit(formEl.value, submitBtn.value)
  if (opts.dropRevenge) {
    // 押したボタンのある帯が消えるので、印は「投稿する」へ（帯はフォームの外にあるので moveFocusToSubmit の 1 行目では動かない）
    moveFocusToSubmit(revengeBandEl.value, submitBtn.value)
    // 前の番号札は 400・404 で断られた（サーバーは使い切っていない）ので、その札の預かりは外してよい。入力は画面に残っている
    if (heldSince !== null) dropPending(key)
    if (revengeOf.value !== null) revengeDropped.value = revengeOf.value // 自分で外した記録の番号を預かりに残す（戻ったときに G4 を出さない）
    revengeOf.value = null
    key = cs.randomId()
    heldSince = null
  }
  // 送った時点の親（送っている間は帯のボタンが出ないので変わらないが、離れたあとの後始末でも送った値を使う）
  const sentParent = currentParent()
  // 送った時点の revengeOf（アレンジとして送るときだけ。親がなければ付けない）
  const sentRevenge = sentParent ? revengeOf.value : null
  // 送った時点の「どの画面の預かりか」の欄（離れたあと・札切れで預けるときも、送った時点の画面の形で預ける）
  const sentFields = currentFields()
  const seq0 = cs.session.state.logoutSeq // 送った時点の明示のログアウトの通し番号（ログアウトを押したあとの窓の札切れを、本物の札切れと見分ける）
  arrangeBand.value = null
  genLimit.value = null
  reloadFail.value = false
  revengeBand.value = null
  sending.value = true
  const sentKey = key
  // 送った時点の入力（送っている間は入力欄を押せないので、画面の入力と同じ。離れたあとの後始末で比べるのに使う）
  const sentForm = plainForm(form)
  // 送っている間に隠れた・閉じるときのための控え（2.4 節）。送る前の預かりも控え、確かな失敗・札切れのときはそれに戻す
  const flight = { key: sentKey, form: sentForm, fields: sentFields, at: cs.now(), pre: st.post.find(sentKey), since: heldSince, sent: heldSent, wrote: false }
  inFlight = flight
  // アレンジは、親の番号・読んだ version・写しを、いつも一緒に送る（親が生きていても。写しは入力欄の写しではない）
  // リベンジ版は、親の欄と一緒に revengeOf（失敗の記録の番号）も送る
  const sendBody = sentParent ? { ...body, ...bodyParentFields(sentParent), ...(sentRevenge !== null ? { revengeOf: sentRevenge } : {}) } : body
  // 台帳の道（送った時点の親で決める）。親の家族の位置が分からなければ、親を元とみなす（成功の返事の元の番号で、あとで補う）
  const knownFam = sentParent && parentFam?.id === sentParent.id ? parentFam : null
  const sentFam = sentParent ? (knownFam ?? { id: sentParent.id, parent: null, root: sentParent.id }) : null
  try {
    // 台帳を通して送る：成功・404・結果が分からないとき、一覧（親の子の数）・親と元の詳細・家系図・マイ記録（リベンジ版）に合図が出る。
    // この画面は読み手ではないので、当てる読み手はない
    const res = await write<{ recipe: RecipeDetail & { arrange?: { parentDeleted?: unknown } } }>(
      cs,
      { road: 'postRecipe', parent: sentFam, revenge: sentRevenge !== null },
      'POST',
      '/api/recipes',
      { auth: true, body: sendBody, headers: { 'Idempotency-Key': sentKey } },
    )
    const saved = res.data?.recipe
    // 2xx でも、返事にできたレシピがない（途中の機械が別の JSON を返した、など）：保存できたか分からない失敗として扱う（下の catch）
    if (!saved || typeof saved.id !== 'number') throw new NetworkError('サーバーの返事を読めませんでした')
    // 一覧・詳細の読み直しは台帳が頼んだ（アレンジなら親の番号つき。200 の再送でも）。親の家族の位置が分からないまま送ったときは、
    // できた子の元の番号（親と同じ家族）で、元の「家系図（N 件）」と家系図に合図を足す（emitChange を呼んでよい所。src/change-ledger-static.test.ts）
    const savedRoot = famFromDetail(saved)?.root
    if (sentFam && !knownFam && savedRoot !== undefined && savedRoot !== sentFam.root) emitChange(cs, [`famcount:${savedRoot}`, `family:${savedRoot}`], 'changed')
    const differs = res.status === 200 && !sameRecipe(body, saved)
    // 書いている間に親が削除されていた：201（この送信で作られた）で parentDeleted が真のときだけ。
    // 200（同じ番号札の再送）・預かりを戻した画面では出さない（親が生きているうちに保存されたかもしれず、「書いている間に」が嘘になる）
    const deletedWhileWriting = sentParent !== null && res.status === 201 && saved.arrange?.parentDeleted === true && !restoredScreen
    // 預かりをどうするかは planPostReply（postPlan.ts）が決める。ここは計画を当てはめ、画面の一言・移動をするだけ
    const plan = planPostReply({ outcome: differs ? 'okDiffers' : 'ok', alive, canHandOff: differs && canHandOff(saved, sentForm), pendingExists: st.post.has(sentKey), hiddenOnly: flight.wrote && flight.pre === null })
    // 2xx が届いた：この札はサーバーに届いている。送っていない書きかけの預かりなら、送ったものにする（2.4 節）
    if (plan.noteSent) noteSent(sentKey)
    // 札を使い終えた：同じ札の預かりを戻して開いているほかの画面が、投稿済みの入力を書き戻さないように覚える（メモリだけ。S3）
    st.post.markUsed(sentKey, formFingerprint(sentForm))
    // 前の送信がすでに保存されていて、中身が送った入力とちがう（U3）：直した入力は、そのレシピの編集の預かりに引き継ぐ（黙って捨てない）
    if (plan.handOff) handOffAlreadySaved(saved, sentForm)
    // 中身がちがうのに引き継げない（そのレシピに前の編集の預かりがある）：編集の預かりは上書きせず、この入力は投稿の預かり（同じ番号札）に残す
    if (plan.write) writePending(sentKey, sentFields)
    if (!alive) {
      // 送っている間に別の画面へ移った：引き戻さず、いまの画面の上に知らせだけ出す（橙の帯は、離れた画面には出さない）。
      // 中身がちがう（U3）ときは「投稿しました」とは言わない（送った内容は保存されていない）
      // 離れた先の結果の一言：上限で捨てない（keep。赤でないので。4-1 の画面の小さい C-F9）
      if (differs) cs.flash.show(`「${saved.title}」は、${plan.handOff ? DIFFERENT_LEFT : DIFFERENT_BLOCKED}`, 'notice', { keep: true })
      else cs.flash.show(`「${body.title}」を投稿しました`, 'done')
      // 番号札は使い終えたので、預かりも外す（新しく開いた画面が同じ札で直していたら、その直しは消さない）
      if (plan.drop === 'ifUnchanged') dropPendingIfUnchanged(sentKey)
      return
    }
    if (differs && !plan.handOff) {
      // 編集の書きかけを先に片づけてもらう
      banner.value = { kind: 'notice', lines: [DIFFERENT_BLOCKED] }
      return
    }
    leave.release()
    let nav
    if (differs) {
      // 前の送信がすでに保存されていて、中身が入力とちがう（U3）：入力は捨てず、保存済みのレシピの編集画面に引き継ぐ（上で預けた）。
      // 編集画面は、入力欄を自分の入力にし、保存されていた内容を 409 と同じ 2 択で見せる
      cs.flash.show(DIFFERENT_NOTICE, 'notice', { navigating: true })
      nav = await router.replace(`/recipes/${saved.id}/edit`)
    } else {
      // できた子の詳細の上に、橙の帯を出す（移った先に出すので navigating）
      if (deletedWhileWriting) cs.flash.show(M.deletedWhileWriting, 'arrange', { navigating: true, owner: 'arrange-deleted' })
      nav = await router.replace(`/recipes/${saved.id}`)
    }
    // 成功した分は、移れたかどうかに関わらず預かりから外す（U14「成功した分だけ外す」）。
    // 同じ札で押し直しても、サーバーは前の保存を返すだけなので 2 件にはならない。
    // 中身がちがう（U3）ときの入力は、上で編集の預かりに引き継いであるので、移れなくても消えない
    if (plan.drop === 'key') dropPending(sentKey)
    if (isNavigationFailure(nav)) {
      // 移れなかった（別の移動が先に入った、など）：入力が残っているのに、確認なしで離れられる状態にしない
      if (alive) leave.hold()
      // 子の詳細に出すはずだった橙の知らせは外す（このあと別の画面へ移ったとき、その画面に持ちこさない。推奨 2）
      if (deletedWhileWriting) cs.flash.hide(M.deletedWhileWriting, 'arrange-deleted')
      // 何も出ずに終わらせない：保存できたことを伝える（中身がちがうときは、上の「前の送信がすでに保存されていました…」が出ている）
      if (!differs) cs.flash.show(`「${body.title}」を投稿しました`, 'done')
    }
  } catch (e) {
    const fields: Record<string, string> = e instanceof ApiError ? { ...(e.fields ?? {}) } : {}
    // 返事の分け方は postFailureOf（postPlan.ts）。revengeOf の断り（400・404）・親が見つからない 404 は、番号札の 404 とは取りちがえない（fields で見分ける）
    const { outcome, revengeRefused, parentMissing } = postFailureOf(e, { revenge: sentRevenge !== null, parent: sentParent !== null })
    const plan = planPostReply({ outcome, alive, canHandOff: false, pendingExists: st.post.has(sentKey), hiddenOnly: flight.wrote && flight.pre === null })
    // 結果が分からない：この札はサーバーに届いたかもしれない。送っていない書きかけの預かりなら、送ったものにする（期限は送った時刻から。2.4 節）
    if (plan.noteSent) noteSent(sentKey)
    // 確かな失敗・札切れ：送っている間に隠れて書いた預かりを、送る前の状態に戻す（この送信はサーバーに記録されていない。2.4 節）
    if (plan.undoHide) undoSendingStash(plan.keepUnsent)
    // 結果が分からない失敗：入力・番号札・預けた時刻（アレンジなら親の欄も）を預ける（再読み込み・開き直しのあとも同じ札で送れる）。
    // 離れていて、同じ札の預かりがもうあれば書きかえない（新しく開いた画面がそれを戻して直していたら、古い中身で上書きしない）
    if (plan.write) writePending(sentKey, sentFields)
    if (!alive) {
      // 送っている間に別の画面へ移った（「移る」を選んだ）。結果だけは黙らずに伝える。
      // 通信切れ・5xx は保存が済んでいることがあるので「確かめられませんでした」と言い、いまの一覧も読み直させる
      // （「一覧で確かめて」と言ったとき、開いている一覧が古いままにならないように）
      // 一覧の読み直しは台帳が頼んだ（アレンジなら親の番号つき：作られたかもしれず、親の子の数が変わったかもしれないため）
      // 404（番号札のレシピが削除されていた）：預かりは外さない。この画面の入力は、もう預かりにしか残っていない
      // （次に投稿画面を開くと戻り、送ると 404 で新しい番号札に変わる＝黙って消さない）
      // 失敗は赤のまま、結果の知らせだけを出す。アレンジの 409 の帯・ボタンは、離れた別の画面には出さない（決めたこと 17）
      cs.flash.show(leftSaveMessage(e, body.title, 'new'), 'error')
      return
    }
    // 400 などサーバーが断ったと確かな失敗では預けない（札は使い切られず、入力も画面に残っている）。
    // 画面にいたままでも、一覧・詳細の読み直しは台帳が頼む（離れたときと同じ。時間切れなら 5 秒・15 秒あとにも。LS53）
    if (plan.login) {
      // 取り直しもだめ：入力と番号札（アレンジなら親の欄も）を預けて、ログイン画面へ（この強制的な移動では確認を出さない）
      await goLoginKeeping(sentFields, true, false, inLogoutWindow(seq0, cs.session.state))
    } else if (revengeRefused) {
      // revengeOf が断られた（400＝その記録がいまの親の失敗の記録でない・形のまちがい／404＝その記録が削除された・他人の記録）：
      // サーバーの文言をそのまま、赤の帯に出す。入力は消さず、revengeOf も付けたまま（「アレンジ版として投稿する」を押すまで）。
      // 404 でも「番号札のレシピが削除された」（下の 404）とは取りちがえない（fields.revengeOf で見分ける）
      revengeBand.value = fields.revengeOf ?? ''
    } else if (sentParent !== null && e instanceof ApiError && e.status === 409) {
      // 親が先に更新された：入力は消さない。黙って最新の親で送り直さない（差分が事実とずれるため）。2 つのボタンで選んでもらう
      conflictParent = e.body && typeof e.body === 'object' ? (e.body as { parent?: unknown }).parent : null
      arrangeBand.value = 'conflict'
    } else if (parentMissing) {
      // 親が見つからない（番号が使われたことがない・削除済みで写しなし）：入力は消さず、「新しいレシピとして投稿する」を出す
      arrangeBand.value = 'notfound'
    } else if (outcome === 'gone') {
      // 同じ番号札のレシピが削除されていた：新しい番号札に変え、自動では送らない（古い札の預かりも捨てる）
      if (plan.drop === 'key') dropPending(sentKey)
      if (plan.newKey) key = cs.randomId()
      banner.value = { kind: 'notice', lines: [DELETED_NOTICE] }
    } else if (sentParent !== null && e instanceof ApiError && e.status === 400 && PARENT_BODY_FIELDS.some((k) => k in fields)) {
      // 親の欄の 400。世代の上限と形のまちがいは、どちらも fields.parentRecipeId に載るので、文言で見分ける（決めたこと 1）
      if (fields.parentRecipeId === GEN_LIMIT) {
        genLimit.value = GEN_LIMIT
        delete fields.parentRecipeId
      }
      const badParent = PARENT_BODY_FIELDS.some((k) => k in fields)
      for (const k of PARENT_BODY_FIELDS) delete fields[k]
      if (badParent) arrangeBand.value = 'badinfo'
      // 親の欄でない理由（タイトルなど）が一緒に来たときは、今までどおり欄の下・帯に出す（黙って捨てない）
      if (Object.keys(fields).length > 0) {
        const r = describeFailure(new ApiError(e.status, e.code, e.detail, fields, e.body), 'new')
        errors.value = r.errors
        banner.value = r.banner
      }
    } else {
      const r = describeFailure(e, 'new')
      errors.value = r.errors
      banner.value = r.banner
    }
  } finally {
    if (alive) sending.value = false
    if (inFlight === flight) inFlight = null
  }
}

/** 赤の帯の文言 */
const bandText = computed(() =>
  arrangeBand.value === 'conflict' ? M.conflict : arrangeBand.value === 'notfound' ? M.notFound : arrangeBand.value === 'badinfo' ? M.badInfo : '',
)
</script>

<template>
  <!-- 親が見つからない（番号が読めない・存在しない・削除済み）：入力欄は出さない（親なしの投稿に化けさせない） -->
  <div v-if="phase === 'notfound'" ref="notFoundBox">
    <RouterLink :to="backTo">← 戻る</RouterLink>
    <p class="banner banner-notice" role="status">{{ M.notFound }}</p>
    <p v-if="handedOver" class="banner banner-notice" role="status">{{ M.handedOver }}</p>
    <RouterLink to="/recipes/new" class="btn btn-block">{{ M.newLink }}</RouterLink>
  </div>

  <!-- 親の読み込みの失敗（500・通信切れ・読めない返事）：やり直せば直るかもしれないので「見つかりません」とは言わない -->
  <div v-else-if="phase === 'error'" ref="errorBox">
    <RouterLink :to="backTo">← 戻る</RouterLink>
    <p class="banner banner-error" role="alert">{{ M.loadFail }}</p>
    <!-- 預かりの入力を戻したが親を読めない：入力は預かりに残っていることを伝える（この画面から別の画面へ移っても、黙って消えたと思わせない。推奨 4） -->
    <p v-if="keepInput" class="banner banner-notice" role="status">{{ M.keptOnError }}</p>
    <button type="button" class="btn btn-block" @click="retry">{{ M.retry }}</button>
  </div>

  <!-- 親を読み込んでいる間：入力欄は出さない（読み込めたら親の中身で上書きするため）。「投稿する」は押せない形 -->
  <div v-else-if="phase === 'loading'">
    <RouterLink :to="backTo">← 戻る</RouterLink>
    <h1>レシピを投稿する</h1>
    <p class="muted" role="status">{{ M.loading }}</p>
    <button type="button" class="btn btn-primary btn-block" aria-disabled="true">投稿する</button>
  </div>

  <template v-else>
    <RouterLink :to="backTo">← 戻る</RouterLink>
    <h1>レシピを投稿する</h1>
    <!-- 橙の帯（アレンジのあいだ常に出す）。色だけに頼らず「🌱」と文言で伝える -->
    <!-- リベンジ版の印（青紫。色だけに頼らず「🔁 リベンジ版」の文字つき）。橙の「アレンジ版」の印・帯は出さない（G8）。いま送る本文に revengeOf があるときだけ -->
    <p v-if="arranging && parent && revengeOf !== null"><span class="kind-revenge">{{ KIND_REVENGE_MARK }}</span></p>
    <!-- revenge を使えなかった（parent がない・読めない・預かりが revengeOf なしだった）：一言を 1 つ（G4） -->
    <p v-if="revengeIgnored" class="banner banner-notice" role="status">{{ RV.ignored }}</p>
    <!-- 預かりに revengeOf があり、URL に別の番号の revenge がある：預かりのまま戻したことを一言（静的な帯。G9）。URL に revenge がない・読めないときは「別の」と言わない文言（2 つは同時に出ない） -->
    <p v-if="draftOtherRevenge" class="banner banner-notice" role="status">{{ RV.draftOther }}</p>
    <p v-else-if="draftRevengeNoUrl" class="banner banner-notice" role="status">{{ RV.draftRestored }}</p>
    <p v-if="arranging && parent && revengeOf === null" class="arrange-band" role="status">🌱「{{ parent.title }}」をアレンジして作ります</p>
    <!-- 409・404・400（親の情報）の赤の帯。ボタンは帯の中（押す場所の近く） -->
    <div v-if="arrangeBand" ref="bandEl" class="banner banner-error arrange-fail" role="alert">
      <p class="banner-line">{{ bandText }}</p>
      <div class="arrange-fail-actions">
        <template v-if="arrangeBand === 'conflict'">
          <button type="button" class="btn btn-block" :aria-disabled="rewriting ? 'true' : undefined" @click="rewrite">{{ M.rewrite }}</button>
          <button type="button" class="btn btn-block" @click="quit">{{ M.quit }}</button>
        </template>
        <template v-else-if="arrangeBand === 'badinfo'">
          <button type="button" class="btn btn-block" :aria-disabled="reloading ? 'true' : undefined" @click="reloadParent">{{ reloading ? M.loading : M.reloadParent }}</button>
          <button type="button" class="btn btn-block" @click="postAsNew">{{ M.postAsNew }}</button>
        </template>
        <button v-else type="button" class="btn btn-block" @click="postAsNew">{{ M.postAsNew }}</button>
      </div>
    </div>
    <!-- 親の読み直しの失敗（赤の帯はそのまま） -->
    <p v-if="reloadFail" class="banner banner-error" role="alert">{{ M.loadFail }}</p>
    <!-- 400／404 の fields.revengeOf（リベンジ版にできなかった）の赤の帯。サーバーの文言はそのまま出し、ボタンは「アレンジ版として投稿する」（revengeOf だけを外して送る。入力は消さない）。押すまでは、リベンジ版のまま -->
    <div v-if="revengeBand !== null" ref="revengeBandEl" class="banner banner-error arrange-fail" role="alert">
      <p class="banner-line">{{ RV.band }}</p>
      <p v-if="revengeBand !== ''" class="banner-line">{{ revengeBand }}</p>
      <div class="arrange-fail-actions">
        <button type="button" class="btn btn-block" @click="postAsArrange">{{ RV.asArrange }}</button>
      </div>
    </div>
    <form ref="formEl" class="form recipe-form" novalidate @submit.prevent="submit()">
      <div v-if="banner" class="banner" :class="`banner-${banner.kind}`" :role="banner.kind === 'error' ? 'alert' : 'status'">
        <p v-for="(line, i) in banner.lines" :key="i" class="banner-line">{{ line }}</p>
      </div>
      <RecipeFields :form="form" :errors="errors" :disabled="sending" id-prefix="new" />
      <!-- 世代の上限：対応する欄がないので、「投稿する」のすぐ上にサーバーの文言のまま出す（決めたこと 2） -->
      <!-- 先へ進む道として、文言のそばに「新しいレシピとして投稿する」（押すと親の欄を外す。送るのは「投稿する」。推奨 1） -->
      <div v-if="genLimit" class="arrange-gen-limit">
        <p class="field-error" role="alert">{{ genLimit }}</p>
        <button type="button" class="btn btn-block" @click="postAsNew">{{ M.postAsNew }}</button>
      </div>
      <div class="form-actions">
        <!-- 送っている間は disabled にせず aria-disabled（disabled にすると印がページの先頭へ飛ぶ）。2 回押しは submit() の sending で止める -->
        <button ref="submitBtn" type="submit" class="btn btn-primary btn-block" :aria-disabled="blocked ? 'true' : undefined">{{ sending ? '送っています…' : '投稿する' }}</button>
        <button type="button" class="btn btn-block" @click="quit">やめる</button>
      </div>
    </form>
    <!-- 置きかえる前の入力（「最新の元に合わせて書き直す」）。コピーして使えるよう、文字で残す（新しいものが先） -->
    <details v-if="previous.length" class="arrange-prev">
      <summary>{{ M.previous }}</summary>
      <!-- 中身はユーザーが書いた文：共通の class（user-text）で改行と長い字の折り返しをそろえる（チェックリスト C7。src/user-text-static.test.ts が見る） -->
      <div v-for="(p, i) in previous" :key="i" class="arrange-prev-item user-text">
        <p>タイトル：{{ p.title }}</p>
        <p v-if="p.description">説明：{{ p.description }}</p>
        <p v-if="p.minutes">調理時間：{{ p.minutes }}</p>
        <p v-if="p.servings">人数分：{{ p.servings }}</p>
        <p>材料：</p>
        <ul>
          <li v-for="(r, j) in p.ingredients" :key="j">{{ r.name }} {{ r.amount }}</li>
        </ul>
        <p>手順：</p>
        <ol>
          <li v-for="(s, j) in p.steps" :key="j">{{ s }}</li>
        </ol>
      </div>
    </details>
  </template>
  <LeaveConfirm v-if="leave.asking.value" :kept="isHeld()" @leave="leave.leave" @stay="leave.stay" />
</template>
