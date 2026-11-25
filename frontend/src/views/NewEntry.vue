<script setup lang="ts">
// 「/recipes/new」の入口。
// 「?parent=」があるときは、アレンジして作る画面（親の中身を入れて開く投稿画面。screen-design-arrange.md 3 節）。
// 「?revenge=<記録の番号>」も付いていれば、リベンジ版を作る入口（revengeOf つきで投稿する。screen-design-stage3.md の 2.3 節）。
// 新しい画面は作らず、今の投稿画面（NewView）の別の開き方として開く。
// ?parent= の値が変わったら（別の親へ移る・親なしの投稿画面へ移る）、画面を作り直す
// （前の親の読み込みの返事・入力・番号札を、別の親の画面に持ちこまない。古い返事は、作り直した前の画面が捨てる）
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import NewView from './NewView.vue'

const route = useRoute()
// 値が空・配列・abc でも「parent を持っている」として扱う（普通の投稿画面にしない。読めない番号は「見つかりませんでした」）
const hasParent = computed(() => route.query.parent !== undefined)
// 作り直しの印：親なしは 1 つ、親ありは ?parent= の値ごと
// ?revenge= の値もそのまま印に入れる：同じ親で別の記録（?revenge=8）へ移ったとき・revenge を付けた／外したときに、前の画面の revengeOf・入力・番号札を持ちこさない
const viewKey = computed(() => `${hasParent.value ? `arrange:${JSON.stringify(route.query.parent)}` : 'new'}:revenge:${JSON.stringify(route.query.revenge)}`)
</script>

<template>
  <NewView :key="viewKey" :arrange="hasParent" :parent-param="route.query.parent" :revenge-param="route.query.revenge" />
</template>
