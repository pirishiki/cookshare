<script setup lang="ts">
// 書きかけで離れるときの確認の枠（画面設計書 10 節：画面の中の枠。ブラウザの確認ダイアログは使わない）。
// 「← 戻る」は画面の上、「やめる」は下にあるので、どちらから押しても見えるよう、画面の下に重ねて出す
import { nextTick, onMounted, ref } from 'vue'

const emit = defineEmits<{ leave: []; stay: [] }>()
const stayBtn = ref<HTMLButtonElement | null>(null)
// 出たらすぐ「このまま書く」に入力の印を置く（Enter で、書いたものが消える側を選ばないように）
onMounted(() => nextTick(() => stayBtn.value?.focus()))
</script>

<template>
  <div class="leave-confirm" role="alertdialog" aria-labelledby="leave-confirm-text" @keydown.esc="emit('stay')">
    <p id="leave-confirm-text"><strong>入力が消えます。移りますか？</strong></p>
    <button type="button" class="btn btn-danger btn-block" @click="emit('leave')">移る</button>
    <button ref="stayBtn" type="button" class="btn btn-block" @click="emit('stay')">このまま書く</button>
  </div>
</template>
