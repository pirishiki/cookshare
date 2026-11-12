<script setup lang="ts">
// 投稿（画面設計書 2.4 節・5 節）：番号札（Idempotency-Key）で 2 回押しを防ぎ、書きかけで離れるときは確認する
import { onBeforeUnmount, reactive, ref } from 'vue'
import { RouterLink, isNavigationFailure, useRouter } from 'vue-router'
import { useCookShare } from '../context'
import { ApiError, NetworkError, SessionExpiredError } from '../session'
import { DRAFT_MISMATCH, DRAFT_UNREADABLE } from '../draft'
import { checkRecipe, formFingerprint, sameRecipe } from '../validate'
import { emptyForm, fromPlain, plainForm, readDraftForm } from '../recipeForm'
import type { RecipeDetail } from '../recipeForm'
import { DELETED_NOTICE, DIFFERENT_NOTICE, describeFailure, isUncertain, leftSaveMessage, noErrors } from '../saveError'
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

// ログイン画面へ移る前に預けた入力を戻す（画面設計書 2.4 節）。
// 預けた人とログイン中の人を、ここでも比べる（別のアカウントの入力を、別の人の画面に戻さない）
const d = cs.draft.peek()
if (d && d.kind === 'new' && ownerId !== null) {
  const saved = readDraftForm(d.form)
  if (d.userId !== ownerId) {
    cs.flash.show(DRAFT_MISMATCH, 'notice')
  } else if (saved) {
    Object.assign(form, fromPlain(saved))
    if (typeof d.idempotencyKey === 'string' && d.idempotencyKey !== '') key = d.idempotencyKey
  } else {
    // 同じ人の預かりなのに読めない（形がちがう）：黙って捨てず、戻せなかったと伝える
    cs.flash.show(DRAFT_UNREADABLE, 'notice')
  }
  cs.draft.clear()
}
if (!key) key = cs.randomId()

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
    if (!alive) {
      // 送っている間に別の画面へ移った：引き戻さず、いまの画面の上に知らせだけ出す
      cs.flash.show(`「${body.title}」を投稿しました`, 'done')
      return
    }
    leave.release()
    let nav
    if (res.status === 200 && !sameRecipe(body, saved)) {
      // 前の送信がすでに保存されていて、中身が入力とちがう：保存されたほうを編集して直してもらう（黙って捨てない）
      cs.flash.show(DIFFERENT_NOTICE, 'notice', { navigating: true })
      nav = await router.replace(`/recipes/${saved.id}/edit`)
    } else {
      nav = await router.replace(`/recipes/${saved.id}`)
    }
    // 移れなかった（別の移動が先に入った、など）：入力が残っているのに、確認なしで離れられる状態にしない
    if (isNavigationFailure(nav) && alive) leave.hold()
  } catch (e) {
    if (!alive) {
      // 送っている間に別の画面へ移った（「移る」を選んだ）。結果だけは黙らずに伝える。
      // 通信切れ・5xx は保存が済んでいることがあるので「確かめられませんでした」と言い、いまの一覧も読み直させる
      // （「一覧で確かめて」と言ったとき、開いている一覧が古いままにならないように）
      if (isUncertain(e)) cs.rereadListAfter(e)
      cs.flash.show(leftSaveMessage(e, body.title, 'new'), 'error')
      return
    }
    if (e instanceof SessionExpiredError) {
      // 取り直しもだめ：入力と番号札を預けて、ログイン画面へ（この強制的な移動では確認を出さない）
      if (ownerId !== null) cs.draft.save({ userId: ownerId, kind: 'new', idempotencyKey: key, form: plainForm(form) })
      leave.release()
      await cs.goLogin()
      if (alive && router.currentRoute.value.path === '/recipes/new') {
        // 移らなかった（待っている間に別の人がログインしていた）：入力は画面に残っているので、預かりは捨てる
        leave.hold()
        cs.draft.clear()
      }
    } else if (e instanceof ApiError && e.status === 404) {
      // 同じ番号札のレシピが削除されていた：新しい番号札に変え、自動では送らない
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
  <LeaveConfirm v-if="leave.asking.value" @leave="leave.leave" @stay="leave.stay" />
</template>
