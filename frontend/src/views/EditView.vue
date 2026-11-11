<script setup lang="ts">
// 編集（画面設計書 1 節・2.4 節・5 節）：開いたときに詳細を読み、作者だけが直せる。読んだ version を持って保存する。
// 409（同時編集）の画面は次の段階で作る。いまは入力を消さずに、赤の帯で理由を出す（黙って上書きしない）
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { focusAfter, moveFocusToSubmit, takeFocusTicket } from '../focus'
import { RouterLink, isNavigationFailure, useRoute, useRouter } from 'vue-router'
import { useCookShare } from '../context'
import { ApiError, NetworkError, SessionExpiredError } from '../session'
import { DRAFT_MISMATCH } from '../draft'
import { checkRecipe, formFingerprint } from '../validate'
import { emptyForm, formFromRecipe, fromPlain, plainForm, readDraftForm } from '../recipeForm'
import type { RecipeDetail } from '../recipeForm'
import { CANNOT_EDIT, DELETED_WHILE_EDITING, describeFailure, isUncertain, leftSaveMessage, noErrors } from '../saveError'
import type { FormBanner } from '../saveError'
import { parseRecipeId } from '../recipeId'
import { useLeaveGuard } from '../leaveGuard'
import RecipeFields from '../components/RecipeFields.vue'
import LeaveConfirm from '../components/LeaveConfirm.vue'

const cs = useCookShare()
const route = useRoute()
const router = useRouter()

const idParam = computed(() => route.params.id)
const phase = ref<'loading' | 'ready' | 'notfound' | 'error'>('loading')
const form = reactive(emptyForm())
const errors = ref(noErrors())
const banner = ref<FormBanner>(null)
const sending = ref(false)
/** 保存しようとしたら（または開いている間に）削除されていた。入力は残す（次の段階で「新しいレシピとして投稿し直す」を足す） */
const deleted = ref(false)
/** 409 のときの「いまの詳細」（次の段階の、食いちがいの画面で使う） */
const conflict = ref<RecipeDetail | null>(null)

// 読んだレシピの番号・version と、読んだ内容（「変えたか」を比べる元）
let recipeId = 0
let version = 0
let baseline = ''
// 入力の持ち主（ログインの期限切れで預けるとき、この人の id を一緒に預ける）
let ownerId: number | null = null

// 返事が来たとき「いま開いているレシピの読み込みと同じか」を確かめる番号。
// 番号を変えて続けて開いたとき、前のレシピの内容を別のレシピの画面に入れたり、別のレシピへ保存したりしない
let loadId = 0
let alive = true
onBeforeUnmount(() => {
  alive = false
  loadId++
})

// 印（フォーカス）が行き場を失わないように使う（focus.ts）
const formEl = ref<HTMLFormElement | null>(null)
const submitBtn = ref<HTMLButtonElement | null>(null)
const heading = ref<HTMLElement | null>(null)
/** 「もう一度読み込む」：押したボタンは読み込むと消えるので、読めたら見出しへ、見つからなければ「← 一覧へ」へ印を移す */
async function retry() {
  // 押した時点の控え（待っている間に別の場所をクリックしていたら、終わっても印を奪わない。focus.ts）
  const ticket = takeFocusTicket()
  await load()
  await nextTick()
  // また失敗したときは、出し直した「もう一度読み込む」へ
  focusAfter(ticket,heading.value ?? notFoundBox.value?.querySelector('a') ?? errorBox.value?.querySelector('button') ?? null)
}
const notFoundBox = ref<HTMLElement | null>(null)
const errorBox = ref<HTMLElement | null>(null)

// 編集画面は開いた時点で入力が入っているので、「読み込んだ内容から変えたか」で判定する
const dirty = () => phase.value === 'ready' && formFingerprint(plainForm(form)) !== baseline
const leave = useLeaveGuard(dirty)

const backTo = computed(() => (parseRecipeId(idParam.value) === null ? '/' : `/recipes/${parseRecipeId(idParam.value)}`))

async function load() {
  const my = ++loadId
  sending.value = false
  deleted.value = false
  conflict.value = null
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
    version = r.version
    ownerId = me.id
    let values = formFromRecipe(r)
    baseline = formFingerprint(values)
    // ログイン画面へ移る前に預けた、このレシピの直しかけを戻す。預けた人とログイン中の人を、ここでも比べる
    const d = cs.draft.peek()
    if (d && d.kind === 'edit' && d.recipeId === r.id) {
      const saved = readDraftForm(d.form)
      if (d.userId !== me.id) {
        cs.flash.show(DRAFT_MISMATCH, 'notice')
      } else if (saved && typeof d.version === 'number') {
        values = saved
        // 預けたときに読んでいた version で送る（ログイン画面にいる間に別の場所で直されていたら 409 になり、黙って上書きしない）
        version = d.version
      }
      cs.draft.clear()
    }
    Object.assign(form, fromPlain(values))
    phase.value = 'ready'
  } catch (e) {
    if (!alive || my !== loadId) return
    phase.value = e instanceof ApiError && e.status === 404 ? 'notfound' : 'error'
  }
}
watch(idParam, () => void load(), { immediate: true })

// 削除の合図（詳細の画面で削除が成功・404 になった）。開いているレシピなら、読み直して「見つかりませんでした」にする。
// ただし、直しかけの入力があるときは、読み直すと入力が黙って消えるので、画面に残して「削除されました」と出す
watch(
  () => cs.gone.n,
  (now, before) => {
    const id = parseRecipeId(idParam.value)
    const fresh = cs.gone.ids.slice(-(now - before))
    if (id === null || !fresh.includes(id)) return
    if (sending.value) return // 保存を送っている間：その返事（404）が「削除されました」を出す
    if (dirty()) {
      deleted.value = true
      banner.value = { kind: 'error', lines: [DELETED_WHILE_EDITING] }
    } else {
      void load()
    }
  },
)

async function save() {
  if (sending.value || phase.value !== 'ready') return // 2 回押し
  const { body, errors: found, ok } = checkRecipe(plainForm(form))
  errors.value = found
  banner.value = null
  if (!ok) return
  moveFocusToSubmit(formEl.value, submitBtn.value)
  sending.value = true
  const myLoad = loadId
  const same = () => alive && myLoad === loadId
  const id = recipeId
  const sentVersion = version
  try {
    const res = await cs.session.call<{ recipe: RecipeDetail }>('PUT', `/api/recipes/${id}`, { auth: true, body: { ...body, version: sentVersion } })
    // 2xx でも、返事が「このレシピ」でない（途中の機械が別の JSON を返した、など）：保存できたか分からない失敗として扱う
    // （「保存しました」と言って、実は届いていなかった、にしない）
    if (res.data?.recipe?.id !== id) throw new NetworkError('サーバーの返事を読めませんでした')
    cs.listVersion.n++
    if (!same()) {
      // 送っている間に別の画面へ移った：引き戻さず、いまの画面の上に知らせだけ出す
      cs.flash.show(`「${body.title}」を保存しました`, 'done')
      return
    }
    leave.release()
    const nav = await router.replace(`/recipes/${id}`)
    if (isNavigationFailure(nav) && same()) leave.hold()
  } catch (e) {
    if (!same()) {
      // 送っている間に別の画面へ移った：通信切れ・5xx は保存が済んでいることがあるので「確かめられませんでした」と言い分け、
      // いまの一覧も読み直させる（済んでいたなら、直したタイトルが一覧に出る）
      if (isUncertain(e)) cs.rereadListAfter(e)
      cs.flash.show(leftSaveMessage(e, body.title, 'edit'), 'error')
      return
    }
    if (e instanceof SessionExpiredError) {
      // 取り直しもだめ：直しかけと、読んだ version を預けて、ログイン画面へ（確認は出さない）
      if (ownerId !== null) cs.draft.save({ userId: ownerId, kind: 'edit', recipeId: id, version: sentVersion, form: plainForm(form) })
      leave.release()
      const path = route.path
      await cs.goLogin()
      if (same() && route.path === path) {
        leave.hold()
        cs.draft.clear()
      }
    } else if (e instanceof ApiError && e.status === 403) {
      cs.flash.show(CANNOT_EDIT, 'error', { navigating: true })
      leave.release()
      await router.replace(`/recipes/${id}`)
    } else if (e instanceof ApiError && e.status === 404) {
      // 先に削除されていた：入力は画面に残す（「見つかりませんでした」のページに切りかえない）
      cs.listVersion.n++
      deleted.value = true
      banner.value = { kind: 'error', lines: [DELETED_WHILE_EDITING] }
    } else if (e instanceof ApiError && e.status === 409) {
      // 別の場所で先に直されていた：入力は消さず、version も進めない（もう一度押しても 409 のまま。黙って上書きしない）
      conflict.value = (e.body?.recipe as RecipeDetail) ?? null
      banner.value = { kind: 'error', lines: [e.detail || 'ほかの画面で先に変更されました。開き直してください'] }
    } else {
      const r = describeFailure(e)
      errors.value = r.errors
      banner.value = r.banner
    }
  } finally {
    if (same()) sending.value = false
  }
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
    <RouterLink :to="backTo">← 戻る</RouterLink>
    <!-- tabindex="-1"：「もう一度読み込む」が消えたあと、印をここへ移せるように（Tab の順には入れない） -->
    <h1 ref="heading" tabindex="-1">レシピを編集する</h1>
    <form ref="formEl" class="form recipe-form" novalidate @submit.prevent="save">
      <div v-if="banner" class="banner" :class="`banner-${banner.kind}`" :role="banner.kind === 'error' ? 'alert' : 'status'">
        <p v-for="(line, i) in banner.lines" :key="i" class="banner-line">{{ line }}</p>
      </div>
      <RecipeFields :form="form" :errors="errors" :disabled="sending" id-prefix="edit" />
      <div class="form-actions">
        <!-- 送っている間は disabled にせず aria-disabled（disabled にすると印がページの先頭へ飛ぶ）。2 回押しは save() の sending で止める -->
        <button ref="submitBtn" type="submit" class="btn btn-primary btn-block" :aria-disabled="sending ? 'true' : undefined">{{ sending ? '送っています…' : '保存する' }}</button>
        <button type="button" class="btn btn-block" @click="router.push(backTo)">やめる</button>
      </div>
    </form>
  </template>
  <LeaveConfirm v-if="leave.asking.value" @leave="leave.leave" @stay="leave.stay" />
</template>
