<script setup lang="ts">
import { reactive, ref } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { useCookShare } from '../context'
import { ApiError, NetworkError } from '../session'
import { checkRegister } from '../validate'
import { finishLogin } from '../afterLogin'
import TextField from '../components/TextField.vue'
import PasswordField from '../components/PasswordField.vue'

const cs = useCookShare()
const route = useRoute()

const form = reactive({ email: '', username: '', displayName: '', password: '' })
const shown = ref(false)
const sending = ref(false)
type Key = 'email' | 'username' | 'displayName' | 'password'
const errors = reactive<Partial<Record<Key, string>>>({})
const banner = ref('')
// メールが重なったとき、理由の下に「ログインはこちら」を出す
const emailTaken = ref(false)

const redirectQuery = () => (typeof route.query.redirect === 'string' ? { redirect: route.query.redirect } : {})
const loginTo = () => (typeof route.query.redirect === 'string' ? { path: '/login', query: redirectQuery() } : '/login')

function resetMessages() {
  errors.email = errors.username = errors.displayName = errors.password = undefined
  banner.value = ''
  emailTaken.value = false
}

async function submit() {
  if (sending.value) return // 2 回押し
  shown.value = false // 送るときは隠した形に戻す
  resetMessages()
  // 送る前に、サーバーと同じ規則で確かめる。だめなら送らず、その欄の下に理由を出す（入力は消さない）
  const checked = checkRegister(form)
  if (Object.keys(checked.errors).length > 0) {
    Object.assign(errors, checked.errors)
    return
  }
  sending.value = true
  try {
    await cs.session.register(checked.value)
  } catch (e) {
    // 登録に失敗：続くログインは呼ばない。パスワード以外の入力は残す
    form.password = ''
    showError(e)
    sending.value = false
    return
  }
  // 登録はできた。続けてログインする。ここからの失敗では「登録」を二度と送らない
  try {
    const user = await cs.session.login(checked.value.email, checked.value.password)
    await finishLogin(cs, user.id)
  } catch {
    cs.prefill.email = checked.value.email
    cs.flash.show('登録できました。ログインしてください', 'notice', { navigating: true })
    await cs.router.replace({ path: '/login', query: redirectQuery() })
  } finally {
    sending.value = false
  }
}

function showError(e: unknown) {
  if (e instanceof ApiError) {
    const rest: string[] = []
    for (const [k, v] of Object.entries(e.fields)) {
      if (k === 'email' || k === 'username' || k === 'displayName' || k === 'password') errors[k] = v
      else rest.push(v) // 対応する欄がない理由は、捨てずに赤の帯へ
    }
    emailTaken.value = e.status === 409 && !!e.fields.email
    banner.value = rest.length ? rest.join(' ') : Object.keys(e.fields).length ? '' : e.detail || '登録できませんでした'
  } else if (e instanceof NetworkError) {
    // 通信が途中で切れたとき（30 秒の時間切れも）、サーバーでは登録が済んでいることがある。「届かなかった」と言い切らず、
    // ログインを試してもらう（済んでいれば入れる。済んでいなければ、ログインできない理由が出るので、もう一度登録できる）
    banner.value = '通信が途中で切れました。ログインを試してください'
  } else {
    banner.value = '登録できませんでした。もう一度お試しください'
  }
}
</script>

<template>
  <h1>登録</h1>
  <form class="form" novalidate @submit.prevent="submit">
    <p v-if="banner" class="banner banner-error" role="alert">{{ banner }}</p>
    <TextField id="reg-email" v-model="form.email" label="メールアドレス" :error="errors.email" autocomplete="email" inputmode="email">
      <template #after>
        <p v-if="emailTaken"><RouterLink :to="loginTo()">ログインはこちら</RouterLink></p>
      </template>
    </TextField>
    <TextField id="reg-username" v-model="form.username" label="ユーザー名（半角英数字と _）" :error="errors.username" autocomplete="username" />
    <TextField id="reg-display" v-model="form.displayName" label="表示名" :error="errors.displayName" autocomplete="off" />
    <PasswordField id="reg-password" v-model="form.password" v-model:shown="shown" label="パスワード" :error="errors.password" autocomplete="new-password" />
    <!-- 送っている間は disabled にせず aria-disabled（disabled にすると印がページの先頭へ飛ぶ）。2 回押しは submit() の sending で止める -->
    <button type="submit" class="btn btn-primary btn-block" :aria-disabled="sending ? 'true' : undefined">{{ sending ? '送っています…' : '登録する' }}</button>
  </form>
  <p><RouterLink :to="loginTo()">登録済みの方はログイン</RouterLink></p>
</template>
