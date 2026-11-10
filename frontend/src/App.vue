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
    <p v-for="f in flash.state.items" :key="f.text" class="banner" :class="`banner-${f.kind}`" :role="f.kind === 'error' ? 'alert' : 'status'">
      {{ f.text }}
    </p>
    <RouterView />
  </main>
</template>
