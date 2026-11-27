<script setup lang="ts">
// マイ記録（`/me?tab=revenge|staples|wants|stories`。第 3 段階 3-3 の ②-1・②-2。決まりの本体は docs/screen-design-stage3.md の 2.2 節「マイ記録の『自分の定番』『作りたい』（`/me`）」と 2.3 節「タブ（4 つにする）」）。
// ログインが要る（createCookShare.ts のルートの meta.requiresAuth。ログインなしは /login?redirect=<同じ fullPath>）。
// ここはタブの帯とタブの切りかえだけ。一覧の状態・読み込み・外す・戻すは、タブごとの部品（components/MineTabPanel.vue）が持つ。
import { computed } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import MineTabPanel from '../components/MineTabPanel.vue'
import { FAVORITES_TITLE } from '../socialText'
import { MINE_HEADER_LINK, MINE_TABS, mineTabName, mineTabOf, type MineTab } from '../mineText'

const route = useRoute()
const router = useRouter()
/** 開いているタブ。?tab= がない・知らない値（空・配列・大文字を含む）は「リベンジ待ち」（②-2 で 4 タブにしたとき、既定を替えた） */
const active = computed(() => mineTabOf(route.query.tab))
/** タブを替える：?tab= を置きかえる（router.replace。戻るボタンでタブを往復しない）。選んだタブが既定でも ?tab= を置く */
function select(t: MineTab) {
  void router.replace({ path: route.path, query: { ...route.query, tab: t } })
}
</script>

<template>
  <section class="mine-page">
    <h1>{{ MINE_HEADER_LINK }}</h1>
    <!-- お気に入りの一覧への入口（3-4。タブにしない＝S2。3-6 のあとも残す） -->
    <p class="mine-favorites-link"><RouterLink to="/me/favorites">{{ FAVORITES_TITLE }}</RouterLink></p>
    <!-- タブの帯。押した状態（aria-selected）は、色だけでなく太字・下線でも分かる（style.css の .mine-tab） -->
    <div role="tablist" :aria-label="MINE_HEADER_LINK" class="mine-tabs">
      <button
        v-for="t in MINE_TABS"
        :id="`mine-tab-${t}`"
        :key="t"
        type="button"
        role="tab"
        class="btn mine-tab"
        :aria-selected="active === t ? 'true' : 'false'"
        :aria-controls="`mine-panel-${t}`"
        @click="select(t)"
      >
        {{ mineTabName(t) }}
      </button>
    </div>
    <!-- タブごとに部品を 1 つずつ（一覧の状態は部品の中。見えていないタブも状態を捨てない） -->
    <MineTabPanel v-for="t in MINE_TABS" :key="t" :tab="t" :active="active === t" />
  </section>
</template>
