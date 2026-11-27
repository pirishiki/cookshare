<script setup lang="ts">
// お気に入りの一覧（`/me/favorites`。第 3 段階 3-4。決まりの本体は docs/screen-design-social.md の 1 節の「マイ記録に『♡ お気に入り』のタブは足さない」の箇条）。
// ログインが要る（createCookShare.ts のルートの meta.requiresAuth。ログインなしは /login?redirect=/me/favorites）。
// 入口はマイ記録の上のリンク（3-6 のあとは、ユーザー画面の自分の画面にも）。一覧の状態・読み込み・外す・戻すは、マイ記録の一覧と同じ部品（MineTabPanel）に任せる。
import MineTabPanel from '../components/MineTabPanel.vue'
import { FAVORITES_TITLE } from '../socialText'
</script>

<template>
  <section class="mine-page">
    <h1>{{ FAVORITES_TITLE }}</h1>
    <MineTabPanel tab="favorites" :active="true" />
  </section>
</template>
