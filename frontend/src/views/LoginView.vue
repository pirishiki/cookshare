<script setup lang="ts">
import { reactive, ref } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { useCookShare } from '../context'
import { ApiError, NetworkError } from '../session'
import { MSG, trimEdges } from '../validate'
import { finishLogin } from '../afterLogin'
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
  try {
    const user = await cs.session.login(mail, password.value)
    await finishLogin(cs, user.id)
  } catch (e) {
    password.value = ''
    if (e instanceof ApiError) {
      // 欄に対応する理由は欄の下に。対応する欄がないものは、赤の帯にまとめる
      const rest: string[] = []
      for (const [k, v] of Object.entries(e.fields)) {
        if (k === 'email' || k === 'password') errors[k] = v
        else rest.push(v)
      }
      if (e.code === 'bad_credentials') {
        // メールかパスワードのまちがい（どちらかは言わない）：パスワード欄の下にそのまま出す（画面設計書 2.4 節）
        errors.password = e.detail
      } else {
        banner.value = rest.length ? rest.join(' ') : Object.keys(e.fields).length ? '' : e.detail || 'ログインできませんでした'
      }
    } else if (e instanceof NetworkError) {
      banner.value = 'サーバーに届きませんでした。通信を確かめて、もう一度お試しください'
    } else {
      banner.value = 'ログインできませんでした。もう一度お試しください'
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
    <TextField id="login-email" v-model="email" label="メールアドレス" :error="errors.email" autocomplete="email" inputmode="email" />
    <PasswordField id="login-password" v-model="password" v-model:shown="shown" label="パスワード" :error="errors.password" autocomplete="current-password" />
    <!-- 送っている間は disabled にせず aria-disabled（disabled にすると印がページの先頭へ飛ぶ）。2 回押しは submit() の sending で止める -->
    <button type="submit" class="btn btn-primary btn-block" :aria-disabled="sending ? 'true' : undefined">{{ sending ? '送っています…' : 'ログイン' }}</button>
  </form>
  <p><RouterLink :to="registerTo()">登録はこちら</RouterLink></p>
</template>
