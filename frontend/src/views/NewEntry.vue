<script setup lang="ts">
// 「/recipes/new」の入口。
// 「?parent=」があるときは、アレンジして作る画面（親の中身を入れて開く投稿画面）のつもりで開かれている。
// PR⑬ で本物のアレンジ画面に置きかえる。それまでは、parent を無視した普通の投稿画面にしない
// （押した操作が黙って使われず、親なしの新規レシピとして保存されてしまうため）。入力欄は出さず、準備中の帯だけを出す。
// ?parent= がないときは、今までの投稿画面（NewView）
import { computed } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { parseRecipeId } from '../recipeId'
import NewView from './NewView.vue'

const route = useRoute()
// 値が空・配列・abc でも「parent を持っている」として扱う（普通の投稿画面にしない）
const hasParent = computed(() => route.query.parent !== undefined)
// 「← 戻る」の行き先：親の詳細。parent が正の整数でなければ一覧
const backTo = computed(() => {
  const id = parseRecipeId(route.query.parent)
  return id === null ? '/' : `/recipes/${id}`
})
</script>

<template>
  <div v-if="hasParent">
    <RouterLink :to="backTo">← 戻る</RouterLink>
    <p class="arrange-band" role="status">アレンジして作る画面は準備中です。もうしばらくお待ちください</p>
  </div>
  <NewView v-else />
</template>
