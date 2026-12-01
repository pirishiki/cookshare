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
    <!-- 画面の部品はパス（道の番号をふくむ）で作り直す：/recipes/1/edit → 2 → 1 でも部品を使い回さない。
         預かりの受付の守りは「画面を離れた＝部品が外れた（leave）」を前提にするため（2026-12-01、4-1 の C-F6 の再レビュー 2 回目の必須 F1・
         ユーザー決定 B。docs/screen-design.md の 2.4 節「預かりの受付（離れた画面の後始末）」）。同じパスの中の ? の切りかえ（一覧の ?sort・
         マイ記録の ?tab）では作り直さない。投稿の ?parent・?revenge は NewEntry が作り直す。確かめは src/remount-on-path.test.ts -->
    <RouterView v-slot="{ Component, route }">
      <component :is="Component" :key="route.path" />
    </RouterView>
  </main>
</template>
