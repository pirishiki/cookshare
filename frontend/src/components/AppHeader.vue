<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { focusAfter, takeFocusTicket } from '../focus'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { useCookShare } from '../context'
import { useDesktop } from '../media'
import { MINE_HEADER_LINK } from '../mineText'

const { session, flash } = useCookShare()
const route = useRoute()
const router = useRouter()

// パソコン幅の判定は、この 1 つの問い合わせだけ（契約書 4 節）。フォームの「⋮⋮」と同じ部品を使う
const desktop = useDesktop()

const user = computed(() => session.state.user)
const menuOpen = ref(false)
// 画面を移ったらメニューを閉じる
watch(() => route.fullPath, () => (menuOpen.value = false))

const navEl = ref<HTMLElement | null>(null)

async function logout() {
  // 押した時点の控え（待っている間に別の場所をクリックしていたら、終わっても印を奪わない。focus.ts）
  const ticket = takeFocusTicket()
  menuOpen.value = false
  const told = await session.logout()
  // ログインが要る画面にいたら、一覧へ（札がないまま開いておかない）
  if (route.meta.requiresAuth) await router.replace('/')
  if (!told) flash.show('ログアウトしました。ただし、サーバーに伝えられませんでした（7 日で自動的に使えなくなります）', 'notice')
  // 押した「ログアウト」はメニューごと消えるので、印がページの先頭へ飛ばないよう、上の帯の「ログイン」へ移す
  await nextTick()
  focusAfter(ticket, navEl.value?.querySelector<HTMLElement>('a.btn-primary') ?? null)
}
</script>

<template>
  <header class="header">
    <RouterLink to="/" class="brand">CookShare</RouterLink>
    <!-- 取り直しが終わるまでは、ログイン中かどうか分からないので、ボタンを出さない（一瞬ログアウトに見えるのを防ぐ） -->
    <nav v-if="session.state.ready" ref="navEl" class="header-actions">
      <template v-if="user">
        <RouterLink to="/recipes/new" class="btn btn-primary">＋ 投稿</RouterLink>
        <!-- マイ記録（3-3）：ログイン中だけ。パソコン幅は上の帯、スマホ幅は下のメニューの中（帯を詰めない） -->
        <RouterLink v-if="desktop" to="/me" class="btn">{{ MINE_HEADER_LINK }}</RouterLink>
        <button v-if="desktop" type="button" class="btn" aria-label="アカウントのメニュー" :aria-expanded="menuOpen" @click="menuOpen = !menuOpen">
          {{ user.displayName }} ▾
        </button>
        <button v-else type="button" class="btn" aria-label="メニュー" :aria-expanded="menuOpen" @click="menuOpen = !menuOpen">☰</button>
      </template>
      <template v-else>
        <RouterLink to="/login" class="btn btn-primary">ログイン</RouterLink>
        <RouterLink v-if="desktop" to="/register" class="btn">登録</RouterLink>
        <button v-else type="button" class="btn" aria-label="メニュー" :aria-expanded="menuOpen" @click="menuOpen = !menuOpen">☰</button>
      </template>
    </nav>
    <div v-if="menuOpen" class="menu">
      <RouterLink v-if="user && !desktop" to="/me" class="btn">{{ MINE_HEADER_LINK }}</RouterLink>
      <button v-if="user" type="button" class="btn" @click="logout">ログアウト</button>
      <RouterLink v-else to="/register" class="btn">登録</RouterLink>
    </div>
  </header>
</template>
