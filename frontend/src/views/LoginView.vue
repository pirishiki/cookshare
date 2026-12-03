<script setup lang="ts">
import { onBeforeUnmount, reactive, ref } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { useCookShare } from '../context'
import { ApiError, NetworkError } from '../session'
import { MSG, trimEdges } from '../validate'
import { lateError, lateDropped, LATE_DROPPED } from '../errorsOnEdit'
import { finishLogin, showLoginSettle } from '../afterLogin'
import TextField from '../components/TextField.vue'
import PasswordField from '../components/PasswordField.vue'

const cs = useCookShare()
const route = useRoute()

// 登録のあと続くログインに失敗して移ってきたときは、メールを入れておく（パスワードは入れない）
const email = ref(cs.prefill.email)
cs.prefill.email = ''
const password = ref('')
const shown = ref(false)
const sending = ref(false)
const errors = reactive<{ email?: string; password?: string }>({})
const banner = ref('')

const registerTo = () => (typeof route.query.redirect === 'string' ? { path: '/register', query: { redirect: route.query.redirect } } : '/register')

/** 送っている間に離れて、成功の返事が届いた（押したときからログインの状態が変わっていない）：ログインは使い、離れた先は移さない */
const LEFT_DONE = 'ログインしました'
/** 送っている間に離れ、その間に別の人がログイン・ログアウトした：切りかえない（docs/screen-design.md の 6 節） */
const NOT_USED = 'ログインの返事が届く前にログインの状態が変わったため、このログインは使いませんでした。必要なら、もう一度ログインしてください'

// 送っている間に別の画面へ移ったか（移っていたら、帯ではなく、いまの画面の上の知らせで結果を伝える。RegisterView と同じ形）
let alive = true
onBeforeUnmount(() => {
  alive = false
})

/** 失敗の理由を、欄の下（fields）と帯（banner）に分ける。離れたあとは、両方を 1 つの一言にまとめて出す */
function failureOf(e: unknown): { fields: { email?: string; password?: string }; banner: string } {
  if (e instanceof ApiError) {
    // 欄に対応する理由は欄の下に。対応する欄がないものは、赤の帯にまとめる
    const fields: { email?: string; password?: string } = {}
    const rest: string[] = []
    for (const [k, v] of Object.entries(e.fields)) {
      if (k === 'email' || k === 'password') fields[k] = v
      else rest.push(v)
    }
    // メールかパスワードのまちがい（どちらかは言わない）：パスワード欄の下にそのまま出す（画面設計書 2.4 節）
    if (e.code === 'bad_credentials') return { fields: { ...fields, password: e.detail }, banner: '' }
    return { fields, banner: rest.length ? rest.join(' ') : Object.keys(e.fields).length ? '' : e.detail || 'ログインできませんでした' }
  }
  // 通信切れ・時間切れ（既定の理由）だけ「届きませんでした」。ほかの理由（2xx なのに返事を読めない、など）は、その理由を出す
  // （保存の画面の describeFailure と同じ言い分け。2026-12-02、4-1 の画面の小さい C-F11）
  if (e instanceof NetworkError)
    return {
      fields: {},
      banner: e.message === 'サーバーに届きませんでした' ? 'サーバーに届きませんでした。通信を確かめて、もう一度お試しください' : `${e.message}。もう一度お試しください`,
    }
  return { fields: {}, banner: 'ログインできませんでした。もう一度お試しください' }
}

async function submit() {
  if (sending.value) return // 2 回押し
  shown.value = false // 送るときは隠した形に戻す
  errors.email = errors.password = undefined
  banner.value = ''
  const mail = trimEdges(email.value)
  if (mail === '') errors.email = MSG.emailEmpty
  if (password.value === '') errors.password = MSG.passwordEmpty
  if (errors.email || errors.password) return
  sending.value = true
  const sentEmail = email.value // 送った時点の、欄の字そのまま（届いた理由を出すかを決めるのに比べる）
  const sentPassword = password.value
  // 押したときのログインの状態（人と、明示のログアウトの通し番号）。返事のときに、離れていたら、これと比べる
  const startUser = cs.session.state.user?.id ?? null
  const startLogout = cs.session.state.logoutSeq
  const unchanged = () => (cs.session.state.user?.id ?? null) === startUser && cs.session.state.logoutSeq === startLogout
  try {
    // まだこの画面なら、押した人の意思どおりにログインする（ログイン中の人が押したときも、今までどおり切りかえる）。
    // 離れていたら、押したときから状態が変わっていないときだけ使う（待っている間にログインした別の人を、黙って切りかえない）
    const user = await cs.session.loginIf(mail, password.value, () => alive || unchanged())
    if (!user) {
      cs.flash.show(NOT_USED, 'notice')
      return
    }
    if (alive) {
      await finishLogin(cs)
      return
    }
    // 離れた先の画面を移さず、知らせも消さない。預かりの片づけ（別の人の預かりを捨てる。ログインが通ったときに受付の中で済んでいる）の一言を出して、ログインしたことを伝える
    showLoginSettle(cs)
    cs.flash.show(LEFT_DONE, 'done')
  } catch (e) {
    // 送ったパスワードのままなら空にする（今までどおり）。送っている間に打ち直したパスワードは消さない（打った字を黙って消さない）
    const passwordEdited = password.value !== sentPassword
    if (!passwordEdited) password.value = ''
    const f = failureOf(e)
    if (alive) {
      // 送っている間も欄を打ち直せる。届いた理由は送った値へのものなので、打ち直していた欄には出さない（lateError）。
      // パスワードは、打ち直していなければ（上で画面が空にしただけなら）理由をそのまま出す
      errors.email = lateError(f.fields.email, sentEmail, email.value) || undefined
      errors.password = passwordEdited ? undefined : f.fields.password
      // 理由を出さなかった欄があるときは、代わりの一言を帯へ（失敗したのに何も出ない、にしない）
      const dropped = lateDropped(f.fields.email, errors.email) || lateDropped(f.fields.password, errors.password)
      banner.value = [f.banner, dropped ? LATE_DROPPED : ''].filter((s) => s).join(' ')
    } else {
      // 送っている間に離れた：いまの画面の上に出す（何も出ずに終わらせない）
      cs.flash.show([f.fields.email, f.fields.password, f.banner].filter((s) => s).join(' '), 'error')
    }
  } finally {
    sending.value = false
  }
}
</script>

<template>
  <h1>ログイン</h1>
  <form class="form" novalidate @submit.prevent="submit">
    <p v-if="banner" class="banner banner-error" role="alert">{{ banner }}</p>
    <TextField id="login-email" v-model="email" label="メールアドレス" :error="errors.email" @update:model-value="errors.email = undefined" autocomplete="email" inputmode="email" />
    <PasswordField id="login-password" v-model="password" v-model:shown="shown" label="パスワード" :error="errors.password" @update:model-value="errors.password = undefined" autocomplete="current-password" />
    <!-- 送っている間は disabled にせず aria-disabled（disabled にすると印がページの先頭へ飛ぶ）。2 回押しは submit() の sending で止める -->
    <button type="submit" class="btn btn-primary btn-block" :aria-disabled="sending ? 'true' : undefined">{{ sending ? '送っています…' : 'ログイン' }}</button>
  </form>
  <p><RouterLink :to="registerTo()">登録はこちら</RouterLink></p>
</template>
