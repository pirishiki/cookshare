<script setup lang="ts">
import { RouterView } from 'vue-router'
import AppHeader from './components/AppHeader.vue'
import { useCookShare } from './context'

const { flash } = useCookShare()
</script>

<template>
  <AppHeader />
  <main class="page">
    <!-- お知らせの帯：失敗は赤（読み上げもすぐ）、注意・完了は静かに -->
    <p v-if="flash.state.text" class="banner" :class="`banner-${flash.state.kind}`" :role="flash.state.kind === 'error' ? 'alert' : 'status'">
      {{ flash.state.text }}
    </p>
    <RouterView />
  </main>
</template>
