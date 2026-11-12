<script setup lang="ts">
// 書きかけで離れるときの確認の枠（画面設計書 10 節：画面の中の枠。ブラウザの確認ダイアログは使わない）。
// 「← 戻る」は画面の上、「やめる」は下にあるので、どちらから押しても見えるよう、画面の下に重ねて出す
import { nextTick, onMounted, onUnmounted, ref } from 'vue'
import { focusAfter, focusQuietly, takeFocusTicket } from '../focus'
import type { FocusTicket } from '../focus'

const emit = defineEmits<{ leave: []; stay: [] }>()
// kept：いまの入力を預かってある（結果が分からない失敗のあと）。文言を「入力は預かってあります」にする（U15）
defineProps<{ kept?: boolean }>()
const box = ref<HTMLElement | null>(null)
const stayBtn = ref<HTMLButtonElement | null>(null)
// 枠を出す前に印があった場所（「やめる」「← 戻る」など）。「このまま書く」・Esc で閉じたら、そこへ印を戻す
// （枠が消えると、印がページの先頭へ飛ぶため）。「移る」で画面が変わったときは、その要素はもうないので何もしない
const before = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null
// 閉じると決めた時点の控え（印が枠の中にあったときだけ戻す。外をクリックして印を外していたら戻さない。focus.ts）
let closing: FocusTicket | null = null
function stay() {
  closing = takeFocusTicket(box.value)
  emit('stay')
}
// 出たらすぐ「このまま書く」に入力の印を置く（Enter で、書いたものが消える側を選ばないように）
onMounted(() => nextTick(() => focusQuietly(stayBtn.value)))
onUnmounted(() => {
  const ticket = closing
  if (!ticket) return // 「移る」や、別の移動で閉じられた：印は動かさない
  void nextTick(() => {
    if (before?.isConnected) focusAfter(ticket, before)
  })
})
</script>

<template>
  <div ref="box" class="leave-confirm" role="alertdialog" aria-labelledby="leave-confirm-text" @keydown.esc="stay">
    <p id="leave-confirm-text"><strong>{{ kept ? '入力は預かってあります。移りますか？' : '入力が消えます。移りますか？' }}</strong></p>
    <button type="button" class="btn btn-danger btn-block" @click="emit('leave')">移る</button>
    <button ref="stayBtn" type="button" class="btn btn-block" @click="stay">このまま書く</button>
  </div>
</template>
