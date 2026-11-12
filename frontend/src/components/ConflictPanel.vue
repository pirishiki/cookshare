<script setup lang="ts">
// 409（同時編集）の食いちがいの画面（画面設計書 5.1 節）。
// パソコンは「自分の入力」と「先に保存された内容」を左右に並べ、スマホは食いちがう欄だけを縦に出す。
// どちらを選ぶかは、この部品は決めない（押されたことを親に伝えるだけ）。送っている間は両方とも押せない
import { computed, ref } from 'vue'
import { FIELDS, diffFields, fieldLines, filledFields, isEmptyField, lookAlikeFields } from '../conflictDiff'
import { useDesktop } from '../media'
import type { RecipeForm } from '../validate'

const props = defineProps<{ mine: RecipeForm; theirs: RecipeForm; sending: boolean }>()
const emit = defineEmits<{ (e: 'save-mine'): void; (e: 'use-theirs'): void }>()

const desktop = useDesktop()
const differing = computed(() => FIELDS.filter((f) => diffFields(props.mine, props.theirs).includes(f.key)))
/** 見せる字が左右で同じなのに、値がちがう欄（一言出す） */
const lookAlike = computed(() =>
  lookAlikeFields(
    props.mine,
    props.theirs,
    differing.value.map((f) => f.key),
  ),
)
/** 先に保存された内容の全体（折りたたみ）。開いているか */
const showAll = ref(false)

// 2 回押しを止める：送っている間は、どちらのボタンも何もしない（aria-disabled だけでは押せてしまうので、ここでも止める）
function saveMine() {
  if (props.sending) return
  emit('save-mine')
}
function useTheirs() {
  if (props.sending) return
  emit('use-theirs')
}
</script>

<template>
  <section class="conflict" aria-label="編集が重なりました">
    <h2 class="conflict-title">{{ desktop ? '保存する前に、別の場所で変更されました' : '別の場所で変更されました' }}</h2>

    <p v-if="!differing.length" class="conflict-note">画面に出る欄には、ちがいがありません。「先に保存された内容を全部見る」で確かめてください。</p>
    <!-- パソコン：食いちがう欄を左右に並べる -->
    <div v-else-if="desktop" class="conflict-cols">
      <div class="conflict-col">
        <h3>自分の入力</h3>
        <dl>
          <template v-for="f in differing" :key="f.key">
            <dt>{{ f.label }}</dt>
            <dd>
              <template v-if="f.key === 'ingredients' || f.key === 'steps'">
                <ul class="conflict-lines" :role="f.key === 'steps' ? 'list' : undefined" :class="{ 'conflict-steps': f.key === 'steps', 'conflict-empty': isEmptyField(mine, f.key) }"><li v-for="(l, i) in fieldLines(mine, f.key)" :key="i">{{ l }}</li></ul>
              </template>
              <span v-else :class="{ 'conflict-empty': isEmptyField(mine, f.key) }">{{ fieldLines(mine, f.key)[0] }}</span>
            </dd>
          </template>
        </dl>
      </div>
      <div class="conflict-col">
        <h3>先に保存された内容</h3>
        <dl>
          <template v-for="f in differing" :key="f.key">
            <dt>{{ f.label }}</dt>
            <dd>
              <template v-if="f.key === 'ingredients' || f.key === 'steps'">
                <ul class="conflict-lines" :role="f.key === 'steps' ? 'list' : undefined" :class="{ 'conflict-steps': f.key === 'steps', 'conflict-empty': isEmptyField(theirs, f.key) }"><li v-for="(l, i) in fieldLines(theirs, f.key)" :key="i">{{ l }}</li></ul>
              </template>
              <span v-else :class="{ 'conflict-empty': isEmptyField(theirs, f.key) }">{{ fieldLines(theirs, f.key)[0] }}</span>
            </dd>
          </template>
        </dl>
      </div>
    </div>

    <!-- スマホ：食いちがう欄だけを縦に（自分／先に保存） -->
    <dl v-else class="conflict-list">
      <template v-for="f in differing" :key="f.key">
        <dt>{{ f.label }}</dt>
        <dd>
          <span class="conflict-who">自分：</span>
          <template v-if="f.key === 'ingredients' || f.key === 'steps'">
            <ul class="conflict-lines" :role="f.key === 'steps' ? 'list' : undefined" :class="{ 'conflict-steps': f.key === 'steps', 'conflict-empty': isEmptyField(mine, f.key) }"><li v-for="(l, i) in fieldLines(mine, f.key)" :key="i">{{ l }}</li></ul>
          </template>
          <span v-else :class="{ 'conflict-empty': isEmptyField(mine, f.key) }">{{ fieldLines(mine, f.key)[0] }}</span>
        </dd>
        <dd>
          <span class="conflict-who">先に保存：</span>
          <template v-if="f.key === 'ingredients' || f.key === 'steps'">
            <ul class="conflict-lines" :role="f.key === 'steps' ? 'list' : undefined" :class="{ 'conflict-steps': f.key === 'steps', 'conflict-empty': isEmptyField(theirs, f.key) }"><li v-for="(l, i) in fieldLines(theirs, f.key)" :key="i">{{ l }}</li></ul>
          </template>
          <span v-else :class="{ 'conflict-empty': isEmptyField(theirs, f.key) }">{{ fieldLines(theirs, f.key)[0] }}</span>
        </dd>
      </template>
    </dl>

    <!-- 左右で見せる字が同じなのに値がちがう欄：何がちがうか分からないまま上書きしないように、一言出す -->
    <p v-if="lookAlike.length" class="conflict-note">{{ lookAlike.map((k) => FIELDS.find((f) => f.key === k)?.label).join('・') }}は、見た目は同じですが、ちがいがあります。</p>

    <!-- 先に保存された内容の全体（食いちがわない欄も含む）。ふだんは折りたたむ -->
    <button type="button" class="btn-link" :aria-expanded="showAll ? 'true' : 'false'" @click="showAll = !showAll">
      {{ showAll ? '▼' : '▶' }} 先に保存された内容を全部見る
    </button>
    <dl v-if="showAll" class="conflict-all">
      <template v-for="f in filledFields(theirs)" :key="f.key">
        <dt>{{ f.label }}</dt>
        <dd>
          <ul class="conflict-lines" :role="f.key === 'steps' ? 'list' : undefined" :class="{ 'conflict-steps': f.key === 'steps', 'conflict-empty': isEmptyField(theirs, f.key) }"><li v-for="(l, i) in fieldLines(theirs, f.key)" :key="i">{{ l }}</li></ul>
        </dd>
      </template>
    </dl>

    <div class="conflict-actions">
      <!-- 送っている間は disabled にせず aria-disabled（disabled にすると印がページの先頭へ飛ぶ）。2 回押しは saveMine() の sending で止める -->
      <button type="button" class="btn btn-primary btn-block" :aria-disabled="sending ? 'true' : undefined" @click="saveMine">
        {{ sending ? '送っています…' : '自分の入力で保存する' }}
      </button>
      <p class="conflict-note">先に保存された内容は上書きされます</p>
      <button type="button" class="btn btn-block" :aria-disabled="sending ? 'true' : undefined" @click="useTheirs">先に保存された内容を使う</button>
      <p class="conflict-note">自分の入力は破棄されます</p>
    </div>
  </section>
</template>
