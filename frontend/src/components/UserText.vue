<script setup lang="ts">
// ユーザーが書いた文（説明・手順・作ってみたのメモなど）を出す共通の部品（チェックリスト C7）。
// 改行は改行のまま（white-space: pre-wrap）、長い英数字は枠の中で折り返す（overflow-wrap: anywhere。360px で横にはみ出さない）。
// 書いた文を出す所は、この部品か、同じ class（user-text）を使う（所ごとに書くと、どこかで漏れる。回 4・回 6・回 18）
// style をその場にも書くのは、画面のテスト（jsdom は style.css を読まない）が getComputedStyle で確かめられるようにするため
withDefaults(defineProps<{ text: string; tag?: 'p' | 'li' | 'div' | 'span' }>(), { tag: 'p' })
</script>

<template>
  <component :is="tag" class="user-text" style="white-space: pre-wrap; overflow-wrap: anywhere">{{ text }}</component>
</template>
