<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { useCookShare } from '../context'

const { session, flash } = useCookShare()
const route = useRoute()
const router = useRouter()

// パソコン幅の判定は、この 1 つの問い合わせだけ（契約書 4 節）
const DESKTOP_QUERY = '(min-width: 481px) and (pointer: fine)'
const mql = window.matchMedia(DESKTOP_QUERY)
const desktop = ref(mql.matches)
const onChange = (e: { matches: boolean }) => (desktop.value = e.matches)
mql.addEventListener('change', onChange)
onBeforeUnmount(() => mql.removeEventListener('change', onChange))

const user = computed(() => session.state.user)
const menuOpen = ref(false)
// 画面を移ったらメニューを閉じる
watch(() => route.fullPath, () => (menuOpen.value = false))

async function logout() {
  menuOpen.value = false
  const told = await session.logout()
  // ログインが要る画面にいたら、一覧へ（札がないまま開いておかない）
  if (route.meta.requiresAuth) await router.replace('/')
  if (!told) flash.show('ログアウトしました。ただし、サーバーに伝えられませんでした（7 日で自動的に使えなくなります）', 'notice')
}
</script>

<template>
  <header class="header">
    <RouterLink to="/" class="brand">CookShare</RouterLink>
    <!-- 取り直しが終わるまでは、ログイン中かどうか分からないので、ボタンを出さない（一瞬ログアウトに見えるのを防ぐ） -->
    <nav v-if="session.state.ready" class="header-actions">
      <template v-if="user">
        <RouterLink to="/recipes/new" class="btn btn-primary">＋ 投稿</RouterLink>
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
      <button v-if="user" type="button" class="btn" @click="logout">ログアウト</button>
      <RouterLink v-else to="/register" class="btn">登録</RouterLink>
    </div>
  </header>
</template>
