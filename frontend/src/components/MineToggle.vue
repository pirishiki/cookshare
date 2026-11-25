<script setup lang="ts">
// 「📌 作りたい」「⭐ 定番にする」の押しボタン 1 つ（第 3 段階 3-3 の ②-1。docs/screen-design-stage3.md の 2.2 節「付ける・外す」）。
// 状態と動き（押す・送っている間・失敗・離れた・人が変わった）は持ち主が作って渡す toggle（src/mineToggle.ts）にあり、ここは見せるだけ。
// 名前（ボタンの名前・aria-pressed・aria-disabled・role="alert"）の一覧の本体は src/testing/mineScenes.ts の先頭のコメント。
import { mineButtonName, type MineKind } from '../mineText'
import type { MineToggle } from '../mineToggle'

defineProps<{ kind: MineKind; toggle: MineToggle }>()
</script>

<template>
  <span class="mine-toggle">
    <!-- 押した状態は aria-pressed と、✓ の字・太い枠でも分かる（色だけに頼らない。style.css の .mine-btn。✓ は content の代替文字を空にしてあり、ボタンの名前には入らない）。名前は付いていても変えない。
         送っている間は disabled にせず aria-disabled（disabled にすると印がページの先頭へ飛ぶ）。押しても何もしない -->
    <button
      type="button"
      class="btn mine-btn"
      :aria-pressed="toggle.pressed ? 'true' : 'false'"
      :aria-disabled="toggle.sending ? 'true' : undefined"
      @click="toggle.press()"
    >
      {{ mineButtonName(kind) }}
    </button>
    <!-- 失敗の帯（結果が分からない・429・404）。次に押したら消える -->
    <span v-if="toggle.band" class="banner banner-error mine-band" role="alert">{{ toggle.band }}</span>
  </span>
</template>
