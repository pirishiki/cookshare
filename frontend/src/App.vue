<script setup lang="ts">
import { RouterView } from 'vue-router'
import AppHeader from './components/AppHeader.vue'
import UserText from './components/UserText.vue'
import { useCookShare } from './context'

const { flash } = useCookShare()
</script>

<template>
  <AppHeader />
  <main class="page">
    <!-- お知らせの帯：失敗は赤（読み上げもすぐ）、注意・完了は静かに。
         一言には利用者の文（コツ・題）が入るので、改行を残し長い英数字を折り返す共通の部品（UserText）で出す（C7。再レビュー指摘 2） -->
    <UserText
      v-for="f in flash.state.items"
      :key="f.text"
      :text="f.text"
      class="banner"
      :class="`banner-${f.kind}`"
      :role="f.kind === 'error' ? 'alert' : 'status'"
    />
    <RouterView />
  </main>
</template>
