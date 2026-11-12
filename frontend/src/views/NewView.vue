<script setup lang="ts">
// 投稿（画面設計書 2.4 節・5 節）：番号札（Idempotency-Key）で 2 回押しを防ぎ、書きかけで離れるときは確認する
import { onBeforeUnmount, reactive, ref, watch } from 'vue'
import { RouterLink, isNavigationFailure, useRouter } from 'vue-router'
import { useCookShare } from '../context'
import { ApiError, NetworkError, SessionExpiredError } from '../session'
import { DRAFT_MISMATCH, DRAFT_UNREADABLE, PENDING_DROPPED, PENDING_EXPIRED, PENDING_NOT_STORED, PENDING_RESTORED, isPendingExpired } from '../draft'
import { checkRecipe, formFingerprint, sameRecipe } from '../validate'
import type { RecipeForm } from '../validate'
import { emptyForm, fromPlain, plainForm, readDraftForm } from '../recipeForm'
import type { RecipeDetail } from '../recipeForm'
import { DELETED_NOTICE, DIFFERENT_BLOCKED, DIFFERENT_LEFT, DIFFERENT_NOTICE, describeFailure, isUncertain, leftSaveMessage, noErrors } from '../saveError'
import type { FormBanner } from '../saveError'
import { useLeaveGuard } from '../leaveGuard'
import { moveFocusToSubmit } from '../focus'
import RecipeFields from '../components/RecipeFields.vue'
import LeaveConfirm from '../components/LeaveConfirm.vue'

const cs = useCookShare()
const router = useRouter()

// この画面を開いた人（入力の持ち主）。ログインの期限切れで預けるとき、この人の id を一緒に預ける
// （ログインが要る画面なので、開いた時点では必ずログインしている）
const ownerId = cs.session.state.user?.id ?? null

const form = reactive(emptyForm())
const errors = ref(noErrors())
const banner = ref<FormBanner>(null)
const sending = ref(false)

// 番号札：画面を開いたときに 1 つ作る（押すたびには作らない）。結果が分からない失敗のあとも、同じ札で送り直す
let key = ''
/**
 * 結果が分からない失敗のあと、いまの番号札を預けている（cs.pendingPost）ときの「預けた時刻」。null なら預けていない。
 * 同じ番号札で 2 回目・3 回目に失敗しても、最初に預けた時刻のまま保つ（サーバーの番号札の 7 日は、最初の保存から数えるので、
 * 新しい時刻に書きかえると、6 日の期限が実際より遅れて、期限切れの札で 2 件になることがある）
 */
let heldSince: number | null = null

// ① ログイン画面へ移る前に預けた入力を戻す（画面設計書 2.4 節）。
// 預けた人とログイン中の人を、ここでも比べる（別のアカウントの入力を、別の人の画面に戻さない）
let restored = false
const d = cs.draft.peek()
if (d && d.kind === 'new' && ownerId !== null) {
  const saved = readDraftForm(d.form)
  if (d.userId !== ownerId) {
    cs.flash.show(DRAFT_MISMATCH, 'notice')
  } else if (saved) {
    Object.assign(form, fromPlain(saved))
    restored = true
    if (typeof d.idempotencyKey === 'string' && d.idempotencyKey !== '') key = d.idempotencyKey
  } else {
    // 同じ人の預かりなのに読めない（形がちがう）：黙って捨てず、戻せなかったと伝える
    cs.flash.show(DRAFT_UNREADABLE, 'notice')
  }
  cs.draft.clear()
}

// ② 結果が分からない失敗のあとの投稿の預かり（U1〜U10・U14・U16）を戻す。預かりは番号札ごとの一覧。
// 再読み込み・開き直しのあとも、入力と同じ番号札で送れるように。起こりうる組み合わせ：
// - ① で何も戻していない → その人のいちばん新しい預かりを戻し、「前に書いていた内容を戻しました」を出す（残りは次に開いたとき）
// - ① で同じ番号札の入力を戻した（預けたあと札が切れてログインし直した）→ 入力は ① のもの（新しいほう）で、札の期限だけ預かりで決める
// - ① で別の入力（「新しいレシピとして投稿し直す」の引き継ぎ＝札なし など）を戻した → 預かりには触らない（U16）
//   （いま開いた入力を優先する。預かりは消さずに残し、次に投稿画面を開いたときに一言つきで戻る＝黙って消さない）
let pendingNotice: FormBanner = null
if (ownerId !== null) {
  // 別の人の預かり：戻さずに捨てる（ログインしたときにも捨てているが、すり抜けた場合のため）
  if (cs.pendingPost.discardIfOtherUser(ownerId)) cs.flash.show(DRAFT_MISMATCH, 'notice')
  const sameKey = restored && key !== '' && cs.pendingPost.has(key)
  // ① で同じ番号札を戻したときは、その札の預かりを見る。何も戻していないときは、いちばん新しい預かりを見る
  const p = sameKey ? cs.pendingPost.find(key) : restored ? null : cs.pendingPost.newestFor(ownerId, readDraftForm)
  if (p) {
    const saved = restored ? plainForm(form) : readDraftForm(p.form)
    if (saved) {
      if (!restored) Object.assign(form, fromPlain(saved))
      if (isPendingExpired(p.savedAt, cs.now())) {
        // 6 日を過ぎた・時計が戻った：サーバーで番号札が切れているかもしれないので使わない（入力は戻したまま）。
        // 番号札は新しく作り、前の投稿が保存されたかを一覧で確かめてもらう（古い札は置き場からも外す。ほかの札の預かりは残す）
        cs.pendingPost.remove(p.idempotencyKey)
        key = ''
        pendingNotice = { kind: 'notice', lines: [PENDING_EXPIRED] }
      } else {
        key = p.idempotencyKey
        heldSince = p.savedAt
        // 預かりから戻した（① の引き継ぎではない）：黙って出さず、一言を付ける（U16）
        if (!restored) cs.flash.show(PENDING_RESTORED, 'notice')
      }
    }
  }
  // 預かりの中身が壊れていた（全体・1 件）：黙って捨てず、戻せなかったと伝える
  if (cs.pendingPost.takeBroken() || cs.draft.takeBroken()) cs.flash.show(DRAFT_UNREADABLE, 'notice')
}
if (!key) key = cs.randomId()
if (pendingNotice) banner.value = pendingNotice

/** いまの入力と番号札を、投稿の預かりに書く（結果が分からない失敗の「その場」と、そのあと入力を直したとき） */
function writePending(k: string) {
  if (ownerId === null) return
  if (heldSince === null) heldSince = cs.now()
  const { dropped, stored } = cs.pendingPost.upsert({ userId: ownerId, idempotencyKey: k, savedAt: heldSince, form: plainForm(form) })
  // 上限（5 件）を超えて、最も古い書きかけを捨てた：黙って捨てない（U14）
  if (dropped > 0) cs.flash.show(PENDING_DROPPED, 'notice')
  // sessionStorage に書けず、この画面のメモリにしか預けられなかった：「預かってあります」と黙って思わせない
  if (!stored) cs.flash.show(PENDING_NOT_STORED, 'error')
}
/** 番号札を捨てるとき（成功・404）：その札の預かりだけを外す。別の札の預かり（② で残したもの）は消さない */
function dropPending(k: string) {
  cs.pendingPost.remove(k)
  if (k === key) heldSince = null
}
/**
 * 送っている間に離れた画面の後始末で、その札の預かりを外すとき：預かりの中身が、この画面が送った中身のままのときだけ外す。
 * 新しく開いた画面が同じ札の預かりを戻して直していたら、その直しを消さない（同じ札なので、送ると「中身がちがう」として編集に引き継がれる）
 */
function dropPendingIfUnchanged(k: string, sent: RecipeForm) {
  const cur = cs.pendingPost.find(k)
  const f = cur ? readDraftForm(cur.form) : null
  if (!cur || (f && formFingerprint(f) === formFingerprint(sent))) cs.pendingPost.remove(k)
}
/**
 * U3：前の送信がすでに保存されていて、中身が入力とちがう。入力を、そのレシピの編集の預かりに引き継ぐ（alreadySaved）。
 * ログイン画面へ移るときの預かり（cs.draft・1 件だけ）は使わない（札切れで預けた編集の直しかけを上書きして消さないため）。
 * 編集画面は、開いたときに読んだ内容を「先に保存された内容」、入力を「自分の入力」として 2 択で見せる。
 * 送る version は開いたときに読んだ version なので、返事に version がなくても入力は戻る。
 * そのレシピに、結果が分からなかった編集の預かりがすでにあるときは、上書きしない（前の編集の入力が黙って消えるため）。
 * そのときは false を返す（呼ぶ側は、投稿の入力を投稿の預かりに残して、どうすればよいかを伝える）。
 * ただし、すでにある預かりが、この引き継ぎと同じ入力の引き継ぎ（移れなかったあと押し直した）なら、書き直してよい
 */
function handOffAlreadySaved(saved: RecipeDetail, f: RecipeForm): boolean {
  if (ownerId === null) return false
  const cur = cs.pendingEdit.get(saved.id) as { alreadySaved?: unknown; form?: unknown } | null
  if (cur !== null) {
    const curForm = cur && typeof cur === 'object' ? readDraftForm(cur.form) : null
    const sameHandOff = !!cur && cur.alreadySaved === true && !!curForm && formFingerprint(curForm) === formFingerprint(f)
    if (!sameHandOff) return false
  }
  const stored = cs.pendingEdit.save({
    userId: ownerId,
    recipeId: saved.id,
    version: typeof saved.version === 'number' ? saved.version : 0,
    savedAt: cs.now(),
    form: f,
    alreadySaved: true,
  })
  if (!stored) cs.flash.show(PENDING_NOT_STORED, 'error')
  return true
}
/** いまの入力を預かってあるか（離れる確認の文言を「入力は預かってあります」にするか。U15）。メモリだけのときは「消えます」側に倒す */
const isHeld = () => heldSince !== null && cs.pendingPost.persisted() && cs.pendingPost.has(key)
// 預けているあいだに入力を直したら、預かりも直す（直したあとで再読み込みしても、直した入力が戻るように）
watch(
  form,
  () => {
    if (heldSince !== null && !sending.value) writePending(key)
  },
  { deep: true },
)

// 何も入れていない形と比べて「入力があるか」を決める（空の行を足しただけは数えない）
const EMPTY = formFingerprint(plainForm(emptyForm()))
const dirty = () => formFingerprint(plainForm(form)) !== EMPTY
const leave = useLeaveGuard(dirty)

let alive = true
onBeforeUnmount(() => {
  alive = false
})

// 送っている間も、印（フォーカス）が行き場を失わないように使う（focus.ts）
const formEl = ref<HTMLFormElement | null>(null)
const submitBtn = ref<HTMLButtonElement | null>(null)

async function submit() {
  if (sending.value) return // 2 回押し
  const { body, errors: found, ok } = checkRecipe(plainForm(form))
  errors.value = found
  banner.value = null
  if (!ok) return
  moveFocusToSubmit(formEl.value, submitBtn.value)
  sending.value = true
  const sentKey = key
  // 送った時点の入力（送っている間は入力欄を押せないので、画面の入力と同じ。離れたあとの後始末で比べるのに使う）
  const sentForm = plainForm(form)
  try {
    const res = await cs.session.call<{ recipe: RecipeDetail }>('POST', '/api/recipes', {
      auth: true,
      body,
      headers: { 'Idempotency-Key': sentKey },
    })
    const saved = res.data?.recipe
    // 2xx でも、返事にできたレシピがない（途中の機械が別の JSON を返した、など）：保存できたか分からない失敗として扱う
    if (!saved || typeof saved.id !== 'number') throw new NetworkError('サーバーの返事を読めませんでした')
    cs.listVersion.n++ // 一覧が開いていても古くならないよう、読み直させる
    const differs = res.status === 200 && !sameRecipe(body, saved)
    if (!alive) {
      // 送っている間に別の画面へ移った：引き戻さず、いまの画面の上に知らせだけ出す。
      if (differs) {
        // 前の送信がすでに保存されていて、中身が送った入力とちがう（U3）：「投稿しました」とは言わない（送った内容は保存されていない）。
        // 直した入力は、そのレシピの編集の預かりに引き継ぎ、開いて直してもらう（黙って捨てない）
        if (!handOffAlreadySaved(saved, sentForm)) {
          // そのレシピに前の編集の預かりがあって引き継げない：投稿の預かりに残す（同じ札の預かりがもうあれば書きかえない）
          if (!cs.pendingPost.has(sentKey)) writePending(sentKey)
          cs.flash.show(`「${saved.title}」は、${DIFFERENT_BLOCKED}`, 'notice')
          return
        }
        cs.flash.show(`「${saved.title}」は、${DIFFERENT_LEFT}`, 'notice')
      } else {
        cs.flash.show(`「${body.title}」を投稿しました`, 'done')
      }
      // 番号札は使い終えたので、預かりも外す（新しく開いた画面が同じ札で直していたら、その直しは消さない）
      dropPendingIfUnchanged(sentKey, sentForm)
      return
    }
    if (differs && !handOffAlreadySaved(saved, sentForm)) {
      // 中身がちがう（U3）が、そのレシピに前の編集の預かりがあって引き継げない：どちらの入力も失わないよう、
      // 編集の預かりは上書きせず、この入力は画面と投稿の預かり（同じ番号札）に残す。編集の書きかけを先に片づけてもらう
      writePending(sentKey)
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
      nav = await router.replace(`/recipes/${saved.id}`)
    }
    // 成功した分は、移れたかどうかに関わらず預かりから外す（U14「成功した分だけ外す」）。
    // 同じ札で押し直しても、サーバーは前の保存を返すだけなので 2 件にはならない。
    // 中身がちがう（U3）ときの入力は、上で編集の預かりに引き継いであるので、移れなくても消えない
    dropPending(sentKey)
    if (isNavigationFailure(nav)) {
      // 移れなかった（別の移動が先に入った、など）：入力が残っているのに、確認なしで離れられる状態にしない
      if (alive) leave.hold()
      // 何も出ずに終わらせない：保存できたことを伝える（中身がちがうときは、上の「前の送信がすでに保存されていました…」が出ている）
      if (!differs) cs.flash.show(`「${body.title}」を投稿しました`, 'done')
    }
  } catch (e) {
    if (!alive) {
      // 送っている間に別の画面へ移った（「移る」を選んだ）。結果だけは黙らずに伝える。
      // 通信切れ・5xx は保存が済んでいることがあるので「確かめられませんでした」と言い、いまの一覧も読み直させる
      // （「一覧で確かめて」と言ったとき、開いている一覧が古いままにならないように）
      if (isUncertain(e)) {
        cs.rereadListAfter(e)
        // 入力と番号札も預ける（このあと投稿画面を開き直して書き直しても、同じ札で送れて 2 件にならない）。
        // ただし、同じ札の預かりがもうあれば書きかえない（新しく開いた画面がそれを戻して直していたら、古い中身で上書きしない）
        if (!cs.pendingPost.has(sentKey)) writePending(sentKey)
      }
      // 404（番号札のレシピが削除されていた）：預かりは外さない。この画面の入力は、もう預かりにしか残っていない
      // （次に投稿画面を開くと戻り、送ると 404 で新しい番号札に変わる＝黙って消さない）
      cs.flash.show(leftSaveMessage(e, body.title, 'new'), 'error')
      return
    }
    // 結果が分からない失敗：その場で、入力・番号札・預けた時刻を預ける（再読み込み・開き直しのあとも同じ札で送れる）。
    // 400 などサーバーが断ったと確かな失敗では預けない（札は使い切られず、入力も画面に残っている）
    if (isUncertain(e)) writePending(sentKey)
    if (e instanceof SessionExpiredError) {
      // 取り直しもだめ：入力と番号札を預けて、ログイン画面へ（この強制的な移動では確認を出さない）
      // sessionStorage に書けなかったら（メモリだけ）、画面を閉じると消えることを伝える（ログイン画面と戻った画面まで出す）
      if (ownerId !== null && !cs.draft.save({ userId: ownerId, kind: 'new', idempotencyKey: key, form: plainForm(form) })) {
        cs.flash.show(PENDING_NOT_STORED, 'error', { navigating: true, navs: 2 })
      }
      leave.release()
      await cs.goLogin()
      if (alive && router.currentRoute.value.path === '/recipes/new') {
        // 移らなかった（待っている間に別の人がログインしていた）：入力は画面に残っているので、預かりは捨てる
        leave.hold()
        cs.draft.clear()
      }
    } else if (e instanceof ApiError && e.status === 404) {
      // 同じ番号札のレシピが削除されていた：新しい番号札に変え、自動では送らない（古い札の預かりも捨てる）
      dropPending(sentKey)
      key = cs.randomId()
      banner.value = { kind: 'notice', lines: [DELETED_NOTICE] }
    } else {
      const r = describeFailure(e, 'new')
      errors.value = r.errors
      banner.value = r.banner
    }
  } finally {
    if (alive) sending.value = false
  }
}
</script>

<template>
  <RouterLink to="/">← 戻る</RouterLink>
  <h1>レシピを投稿する</h1>
  <form ref="formEl" class="form recipe-form" novalidate @submit.prevent="submit">
    <div v-if="banner" class="banner" :class="`banner-${banner.kind}`" :role="banner.kind === 'error' ? 'alert' : 'status'">
      <p v-for="(line, i) in banner.lines" :key="i" class="banner-line">{{ line }}</p>
    </div>
    <RecipeFields :form="form" :errors="errors" :disabled="sending" id-prefix="new" />
    <div class="form-actions">
      <!-- 送っている間は disabled にせず aria-disabled（disabled にすると印がページの先頭へ飛ぶ）。2 回押しは submit() の sending で止める -->
      <button ref="submitBtn" type="submit" class="btn btn-primary btn-block" :aria-disabled="sending ? 'true' : undefined">{{ sending ? '送っています…' : '投稿する' }}</button>
      <button type="button" class="btn btn-block" @click="router.push('/')">やめる</button>
    </div>
  </form>
  <LeaveConfirm v-if="leave.asking.value" :kept="isHeld()" @leave="leave.leave" @stay="leave.stay" />
</template>
