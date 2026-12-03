<script setup lang="ts">
import { onBeforeUnmount, reactive, ref } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { useCookShare } from '../context'
import { ApiError } from '../session'
import { isLimitError, isUncertain } from '../saveError'
import { checkRegister } from '../validate'
import { lateError, lateDropped, LATE_DROPPED } from '../errorsOnEdit'
import { finishLogin, showLoginSettle } from '../afterLogin'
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

/** 登録の結果が分からず、自動のログインも 401 だった（画面設計書 6 節・U6） */
const REGISTER_NOT_DONE = '登録できていませんでした。もう一度「登録する」を押してください'
/** 登録の結果が分からず、自動のログインも通信切れ・429 などだった（U7） */
const REGISTER_UNSURE = '通信が途中で切れました。ログインを試してください'
/** 登録はできたが、自動ではログインしなかった（できなかった）とき */
const REGISTERED_LOGIN = '登録できました。ログインしてください'

// 送っている間に別の画面へ移ったか（移っていたら、帯ではなく、いまの画面の上の知らせで結果を伝える）
let alive = true
onBeforeUnmount(() => {
  alive = false
})

const redirectQuery = () => (typeof route.query.redirect === 'string' ? { redirect: route.query.redirect } : {})
const loginTo = () => (typeof route.query.redirect === 'string' ? { path: '/login', query: redirectQuery() } : '/login')

/**
 * 利用者が欄を打ったら、その欄の赤い理由を消す（押し直すまで残さない。決まりの本体は docs/screen-design.md の 5 節の項目「理由は、直したら消す」）。
 * メールを打ち直したら、「使われているメール」の案内（ログインはこちら）も一緒に消す（別のメールにはもう当てはまらない）
 */
function clearOnInput(key: Key) {
  errors[key] = undefined
  if (key === 'email') emailTaken.value = false
}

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
  const sent = { ...form } // 送った時点の、欄の字そのまま（届いた理由を出すかを決めるのに比べる）
  try {
    await cs.session.register(checked.value)
  } catch (e) {
    if (isUncertain(e)) {
      // 結果が分からない失敗（通信切れ・30 秒の時間切れ・5xx・読めない返事。U5〜U7）：サーバーで登録が済んでいることがある。
      // ただし、送っている間に画面を離れた・だれかがログインしている：自動のログインはしない
      // （離れた先の画面を勝手に移さない・ログイン中の別の人を切りかえない・その画面の知らせを消さない）。ログインを試してもらう
      if (!canAutoLogin()) {
        if (alive) banner.value = REGISTER_UNSURE
        else cs.flash.show(REGISTER_UNSURE, 'error')
        sending.value = false
        return
      }
      await tryLoginOnce(checked.value.email, checked.value.password)
      return
    }
    // サーバーが断ったと確かな失敗（400・409 など）：続くログインは呼ばない。パスワード以外の入力は残す
    // 上限（429）は、入力のまちがいではなく待てば通るので、パスワードも残す（打ち直させない。画面設計書 6 節）
    // 空にするのは、送ったパスワードのままのときだけ。送っている間に打ち直したパスワードは消さない（打った字を黙って消さない）
    const passwordEdited = form.password !== sent.password
    if (!isLimitError(e) && !passwordEdited) form.password = ''
    if (alive) showError(e, sent, passwordEdited)
    // 送っている間に離れた：黙って終わらせない。上限（429）は理由（detail）をそのまま出す
    else cs.flash.show(isLimitError(e) ? e.detail : '登録できませんでした。もう一度お試しください', 'error')
    sending.value = false
    return
  }
  // 登録はできた。続けてログインする。ここからの失敗では「登録」を二度と送らない。
  // 送っている間に画面を離れた・だれかがログインしている：自動のログインはせず（上と同じ理由）、登録できたことだけ伝える
  if (!canAutoLogin()) {
    cs.prefill.email = checked.value.email
    const current = cs.session.state.user
    if (alive && current) {
      // ログイン中の人が、この画面（ログイン中でも開ける）から別のアカウントを登録した：切りかえない。
      // 「ログインしてください」だけだと、いまの人のままなのか分かりにくいので、だれでログイン中かと、切りかえ方を伝える。
      // もう一度「登録する」を押しても、メールが使われている（409）の理由が出るだけで、2 件にはならない
      cs.flash.show(`登録できました。いまは「${current.displayName}」でログイン中です。新しいアカウントで使うには、ログアウトしてからログインしてください`, 'notice')
    } else {
      cs.flash.show(REGISTERED_LOGIN, 'notice')
    }
    sending.value = false
    return
  }
  try {
    const user = await cs.session.loginIfNone(checked.value.email, checked.value.password)
    await afterAutoLogin(user)
  } catch {
    cs.prefill.email = checked.value.email
    if (alive) {
      cs.flash.show('登録できました。ログインしてください', 'notice', { navigating: true })
      await cs.router.replace({ path: '/login', query: redirectQuery() })
    } else {
      // ログインを待っている間に離れた：離れた先の画面を移さず、知らせだけ出す
      cs.flash.show('登録できました。ログインしてください', 'notice')
    }
  } finally {
    sending.value = false
  }
}

/**
 * 登録の結果が分からないとき：送ったときと同じメール・パスワードで、1 回だけ自動でログインを試す（画面設計書 6 節・U5〜U7）。
 * パスワードは新しく持たない（引数は送ったときの値で、この関数が終われば捨てる。sessionStorage などにも書かない。
 * 欄の値は画面の入力欄にあるだけ）。この試しは、ログインのロック（5 回）の回数に数えられるので、2 回目は自動ではしない。
 * - 入れた → 登録できていた。ふつうのログインのあとと同じく、開こうとしていた画面（なければ一覧）へ
 * - 401 → 登録できていなかった。入力はパスワード欄もふくめて残し、打ち直さずに「登録する」を押せるようにする
 * - それ以外（通信切れ・429・5xx など）→ 登録の結果は分からないまま。登録画面に留まり、入力は残してログインを試してもらう
 */
async function tryLoginOnce(email: string, password: string) {
  try {
    const user = await cs.session.loginIfNone(email, password)
    await afterAutoLogin(user)
  } catch (e) {
    // 本物のサーバーの 401 だけを「登録できていなかった」とする（code のない 4xx は session が NetworkError にしている）
    const msg = e instanceof ApiError && e.status === 401 ? REGISTER_NOT_DONE : REGISTER_UNSURE
    if (alive) banner.value = msg
    else cs.flash.show(msg, 'error') // 送っている間に離れた：いまの画面の上に出す（何も出ずに終わらせない）
  } finally {
    sending.value = false
  }
}

/** 自動でログインしてよいか：この画面にまだいて、だれもログインしていないときだけ */
function canAutoLogin(): boolean {
  return alive && !cs.session.state.user
}

/**
 * 自動のログインが通ったあと。
 * - user が null：返事を待っている間に別の人がログインしていた（loginIfNone がその人を切りかえず、札を捨てた）。
 *   登録はできているので、そのことだけ伝える（何も出ずに終わらせない）
 * - ログインを待っている間に画面を離れていた：離れた先の画面を移さず、預かりの片づけ（別の人の預かりを捨てる。ログインが通ったときに受付の中で済んでいる）の一言を出して、
 *   ログインしたことを伝える
 */
async function afterAutoLogin(user: { id: number } | null) {
  if (!user) {
    cs.prefill.email = form.email
    cs.flash.show(REGISTERED_LOGIN, 'notice')
    return
  }
  if (alive) {
    await finishLogin(cs)
    return
  }
  showLoginSettle(cs)
  cs.flash.show('登録できました。ログインしました', 'done')
}

function showError(e: unknown, sent: { email: string; username: string; displayName: string }, passwordEdited: boolean) {
  if (e instanceof ApiError) {
    const rest: string[] = []
    let dropped = false
    for (const [k, v] of Object.entries(e.fields)) {
      // 送っている間も欄を打ち直せる。届いた理由は送った値へのものなので、打ち直していた欄には出さない（lateError）。
      // パスワードは、打ち直していなければ（画面が空にしただけなら）理由をそのまま出す
      if (k === 'password') errors[k] = passwordEdited ? undefined : v
      else if (k === 'email' || k === 'username' || k === 'displayName') errors[k] = lateError(v, sent[k], form[k]) || undefined
      else {
        rest.push(v) // 対応する欄がない理由は、捨てずに赤の帯へ
        continue
      }
      if (lateDropped(v, errors[k])) dropped = true
    }
    // 理由を出さなかった欄があるときは、代わりの一言を帯へ（失敗したのに何も出ない、にしない）
    if (dropped) rest.push(LATE_DROPPED)
    // 「使われているメール」の案内（ログインはこちら）も、メールの理由を出したときだけ（打ち直したメールには当てはまらない）
    emailTaken.value = e.status === 409 && !!errors.email
    banner.value = rest.length ? rest.join(' ') : Object.keys(e.fields).length ? '' : e.detail || '登録できませんでした'
  } else {
    // ここに来るのは確かな失敗だけ（結果が分からない失敗は tryLoginOnce へ回している）。念のため黙らずに出す
    banner.value = '登録できませんでした。もう一度お試しください'
  }
}
</script>

<template>
  <h1>登録</h1>
  <form class="form" novalidate @submit.prevent="submit">
    <p v-if="banner" class="banner banner-error" role="alert">{{ banner }}</p>
    <TextField id="reg-email" v-model="form.email" label="メールアドレス" :error="errors.email" @update:model-value="clearOnInput('email')" autocomplete="email" inputmode="email">
      <template #after>
        <p v-if="emailTaken"><RouterLink :to="loginTo()">ログインはこちら</RouterLink></p>
      </template>
    </TextField>
    <TextField id="reg-username" v-model="form.username" label="ユーザー名（半角英数字と _）" :error="errors.username" @update:model-value="clearOnInput('username')" autocomplete="username" />
    <TextField id="reg-display" v-model="form.displayName" label="表示名" :error="errors.displayName" @update:model-value="clearOnInput('displayName')" autocomplete="off" />
    <PasswordField id="reg-password" v-model="form.password" v-model:shown="shown" label="パスワード" :error="errors.password" @update:model-value="clearOnInput('password')" autocomplete="new-password" />
    <!-- 送っている間は disabled にせず aria-disabled（disabled にすると印がページの先頭へ飛ぶ）。2 回押しは submit() の sending で止める -->
    <button type="submit" class="btn btn-primary btn-block" :aria-disabled="sending ? 'true' : undefined">{{ sending ? '送っています…' : '登録する' }}</button>
  </form>
  <p><RouterLink :to="loginTo()">登録済みの方はログイン</RouterLink></p>
</template>
