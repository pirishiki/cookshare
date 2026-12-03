<script setup lang="ts">
// 「📌 作りたい」「⭐ 定番にする」の押しボタン 1 つ（第 3 段階 3-3 の ②-1。docs/screen-design-stage3.md の 2.2 節「付ける・外す」）。
// 状態と動き（押す・送っている間・失敗・離れた・人が変わった）は持ち主が作って渡す toggle（src/mineToggle.ts）にあり、ここは見せるだけ。
// 名前（ボタンの名前・aria-pressed・aria-disabled・role="alert"）の一覧の本体は src/testing/mineScenes.ts の先頭のコメント。
import { toggleTexts, type MineToggle, type ToggleKind } from '../mineToggle'
import { FAVORITE_COUNT_FAIL, favoriteCountDetail } from '../socialText'

defineProps<{ kind: ToggleKind; toggle: MineToggle }>()
</script>

<template>
  <span class="mine-toggle">
    <!-- 押した状態は aria-pressed と、緑の塗り（style.css の「押したボタンの見た目」）と、見える文字の印（✓ 作りたい・✓ 定番・♥ お気に入り）で分かる（色だけに頼らない。印は 1 つだけ）。
         読み上げの名前は付いていても変えない（aria-label。見える文字だけを替える）。
         送っている間は disabled にせず aria-disabled（disabled にすると印がページの先頭へ飛ぶ）。押しても何もしない -->
    <button
      type="button"
      class="btn mine-btn"
      :aria-label="toggleTexts(kind).name"
      :aria-pressed="toggle.pressed ? 'true' : 'false'"
      :aria-disabled="toggle.sending ? 'true' : undefined"
      @click="toggle.press()"
    >
      {{ toggle.pressed ? toggleTexts(kind).pressed : toggleTexts(kind).name }}
    </button>
    <!-- 数（♡ だけ。作りたい・定番は count が null）。画面で足し引きせず、204 のあとの読み直しの数（toggleCount.ts）。形が外れた値は出さない -->
    <span v-if="toggle.count !== null" class="mine-count" data-testid="favorite-count">{{ favoriteCountDetail(toggle.count) }}</span>
    <!-- 読み直しが失敗したときの小さな一言（帯にしない。次に押したとき・新しい読み直しが成功したときに消える） -->
    <span v-if="toggle.countNote" class="mine-count-note" data-testid="favorite-count-note">{{ FAVORITE_COUNT_FAIL }}</span>
    <!-- 失敗の帯（結果が分からない・429・404）。次に押したら消える -->
    <span v-if="toggle.band" class="banner banner-error mine-band" role="alert">{{ toggle.band }}</span>
  </span>
</template>
