<script setup lang="ts">
// 投稿・編集で共通の入力欄（画面設計書 5 節・10 節）。
// - 入力の中身（form）は親の画面が持ち、この部品は中身を直接書きかえる（行を足す・消す・並べかえる）。
// - HTML の maxlength は使わない（UTF-16 の単位で黙って切るため）。字数はコードポイントで数えて「12 / 100」で出す。
// - 並べかえ：パソコン幅はドラッグ（「⋮⋮」）と「↑ ↓」、スマホ幅・指で触る端末は「↑ ↓」だけ。
import { computed, nextTick, ref } from 'vue'
import { useDesktop } from '../media'
import { cleanText, cpLen, RECIPE_LIMITS as L } from '../validate'
import type { RecipeErrors } from '../validate'
import { newKey } from '../recipeForm'
import { focusQuietly } from '../focus'
import type { FormState } from '../recipeForm'

const props = defineProps<{
  form: FormState
  errors: RecipeErrors
  /** 送っている間は、入力を変えられないようにする（送った中身と画面がずれて、保存後に黙って消えないように） */
  disabled: boolean
  /** 入力欄の id の頭（同じ画面に 2 つ置いても id が重ならないように） */
  idPrefix: string
}>()

const desktop = useDesktop()
const f = props.form
const id = (s: string) => `${props.idPrefix}-${s}`

// ---- 字数の表示 ----
// 送るときと同じく、前後の空白・見えない字を取ってから数える（送れるのに赤字になる・数がずれるのを防ぐ）
const count = (s: string) => cpLen(cleanText(s))
const over = (s: string, max: number) => count(s) > max

// ---- 行の上限（増やせない形にする。送るときに止めるのではない） ----
const ingFull = computed(() => f.ingredients.length >= L.ingredients)
const stepFull = computed(() => f.steps.length >= L.steps)

// ---- 読み上げ用の一言と、動かしたあとのフォーカス ----
const announce = ref('')
type Kind = 'ingredient' | 'step'
// 行の印ごとの「↑」「↓」「✕」ボタン（動かしたあと、同じ行のボタンに入力の印を戻すため）
const buttons = new Map<string, HTMLButtonElement>()
const setBtn = (kind: Kind, key: number, which: 'up' | 'down' | 'remove') => (el: unknown) => {
  const k = `${kind}:${key}:${which}`
  if (el) buttons.set(k, el as HTMLButtonElement)
  else buttons.delete(k)
}
// 空かどうか・名前の前後の字は、送るときと同じ cleanText で見る（見えない字〔U+200B など〕・全角の空白だけの行は「空の行」。
// 前は String.prototype.trim で、見えない字だけの行を『​』と読み上げた。2026-12-02、4-1 の画面の小さい C-F10）
const shortName = (s: string) => {
  const t = cleanText(s)
  // 手順は長いことがあるので、読み上げは先頭だけにする
  return Array.from(t).length > 20 ? Array.from(t).slice(0, 20).join('') + '…' : t
}
function tell(kind: Kind, label: string, pos: number) {
  const what = kind === 'ingredient' ? '材料' : '手順'
  const name = cleanText(label) === '' ? '（空の行）' : `『${shortName(label)}』`
  announce.value = `${what}${name}を ${pos + 1} 番目へ動かしました`
}

function list(kind: Kind): { key: number }[] {
  return kind === 'ingredient' ? f.ingredients : f.steps
}
function labelOf(kind: Kind, row: any): string {
  return kind === 'ingredient' ? row.name : row.text
}

/** i 番目の行を、dir（-1＝上・+1＝下）へ 1 つ動かす。ボタンから呼ぶ */
async function move(kind: Kind, i: number, dir: -1 | 1) {
  if (props.disabled) return
  const rows = list(kind)
  const j = i + dir
  if (j < 0 || j >= rows.length) return
  const [row] = rows.splice(i, 1)
  rows.splice(j, 0, row as any)
  tell(kind, labelOf(kind, row), j)
  await nextTick()
  // 押したのと同じ向きのボタンに印を戻す。端に着いてそのボタンが押せないときは、反対側へ（10 節）
  const atEdge = (dir === -1 && j === 0) || (dir === 1 && j === rows.length - 1)
  const which = (dir === -1) !== atEdge ? 'up' : 'down'
  focusQuietly(buttons.get(`${kind}:${row.key}:${which}`))
}

// 行の印ごとの最初の入力欄（材料は名前、手順は本文）。「✕」が押せなくなった行へ、入力の印を移すため
const inputs = new Map<string, HTMLInputElement | HTMLTextAreaElement>()
const setInput = (kind: Kind, key: number) => (el: unknown) => {
  const k = `${kind}:${key}`
  if (el) inputs.set(k, el as HTMLInputElement)
  else inputs.delete(k)
}

async function remove(kind: Kind, i: number) {
  const rows = list(kind)
  if (props.disabled || rows.length <= 1) return // 最後の 1 行は消せない（F8）
  rows.splice(i, 1)
  await nextTick()
  // 消した場所の行（なければ 1 つ上の行）の「✕」に印を移す（印が画面の外へ飛ばないように）。
  // 1 行だけ残ったときは、その「✕」は押せない（押せないボタンには印を置けず、印がページの先頭へ飛ぶ）ので、その行の入力欄へ移す
  const next = rows[Math.min(i, rows.length - 1)]
  const btn = buttons.get(`${kind}:${next.key}:remove`)
  if (btn && !btn.disabled) focusQuietly(btn)
  else focusQuietly(inputs.get(`${kind}:${next.key}`))
}

function addIngredient() {
  if (props.disabled || ingFull.value) return
  f.ingredients.push({ key: newKey(), name: '', amount: '' })
}
function addStep() {
  if (props.disabled || stepFull.value) return
  f.steps.push({ key: newKey(), text: '' })
}

// ---- ドラッグ（パソコン幅だけ。jsdom では確かめられないので、ブラウザで確かめる） ----
// つかんでいる行。上を通った行の位置へ、その場で入れかえていく（離したところが行き先）
const dragging = ref<{ kind: Kind; key: number; from: number; dropped: boolean } | null>(null)
function onDragStart(kind: Kind, i: number, e: DragEvent) {
  if (props.disabled) {
    e.preventDefault()
    return
  }
  const row = list(kind)[i]
  // from：つかむ前の位置（取り消されたら、ここへ戻す）。dropped：行の上に落としたか（毎回 false から始める）
  dragging.value = { kind, key: row.key, from: i, dropped: false }
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move'
    // Firefox は何か入れないとドラッグが始まらない
    e.dataTransfer.setData('text/plain', '')
    // つかんだのは「⋮⋮」だけなので、見た目の影は行全体にする
    const li = (e.target as HTMLElement).closest('li')
    if (li) e.dataTransfer.setDragImage(li, 16, 16)
  }
}
function onDragOver(kind: Kind, i: number, e: DragEvent) {
  const d = dragging.value
  if (!d || d.kind !== kind) return // 材料の行を手順の一覧へ落とすことはできない
  e.preventDefault()
  // ここは落とせる場所（「動かす」）。dragend で「落としたか、取り消したか」を見分けられるように明示する
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
  const rows = list(kind)
  const at = rows.findIndex((r) => r.key === d.key)
  if (at < 0 || at === i) return
  const [row] = rows.splice(at, 1)
  rows.splice(i, 0, row as any)
}
/** 行と行のすき間（一覧の中）も落とせる場所にする（すき間で離して、入れかえた並びが戻らないように） */
function onListOver(kind: Kind, e: DragEvent) {
  const d = dragging.value
  if (!d || d.kind !== kind) return
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
}
/** 行の上（または一覧の中）に落とした：その場で入れかえた並びのまま決める（dragend で戻さない） */
function onDrop(kind: Kind) {
  const d = dragging.value
  if (d && d.kind === kind) d.dropped = true
}
function onDragEnd() {
  const d = dragging.value
  dragging.value = null
  if (!d) return
  const rows = list(d.kind)
  const at = rows.findIndex((r) => r.key === d.key)
  if (at < 0) return
  // 上を通った行の位置へ、その場で入れかえているので、落とさずに終わった（Esc で取り消した・落とせない所で離した）ときは、
  // つかむ前の位置へ戻す。「落としたか」は drop の出来事で決める（dragend の dropEffect は、Safari などでは落としたあとも
  // 'none' になることがあり、それで判断すると、落とした並びが毎回黙って戻ってしまう）
  if (!d.dropped) {
    if (at !== d.from) {
      const [row] = rows.splice(at, 1)
      rows.splice(Math.min(d.from, rows.length), 0, row as any)
    }
    return
  }
  if (at !== d.from) tell(d.kind, labelOf(d.kind, rows[at]), at)
}
</script>

<template>
  <fieldset class="plain" :disabled="disabled">
    <div class="field">
      <label :for="id('title')">タイトル（必須）</label>
      <input :id="id('title')" v-model="f.title" type="text" autocomplete="off" :aria-invalid="errors.title || over(f.title, L.title) ? 'true' : undefined" />
      <p class="counter" :class="{ 'counter-over': over(f.title, L.title) }">{{ count(f.title) }} / {{ L.title }}</p>
      <p v-if="errors.title" class="field-error">{{ errors.title }}</p>
    </div>

    <div class="field">
      <label :for="id('description')">説明</label>
      <textarea
        :id="id('description')"
        v-model="f.description"
        rows="3"
        :aria-invalid="errors.description || over(f.description, L.description) ? 'true' : undefined"
      ></textarea>
      <p class="counter" :class="{ 'counter-over': over(f.description, L.description) }">{{ count(f.description) }} / {{ L.description }}</p>
      <p v-if="errors.description" class="field-error">{{ errors.description }}</p>
    </div>

    <div class="numbers">
      <div class="field">
        <!-- type="number" は、数として読めない字（1.5e や全角）を黙って空にするので使わない。数字の鍵盤だけ出す -->
        <label :for="id('minutes')">調理時間（分）</label>
        <input :id="id('minutes')" v-model="f.minutes" type="text" inputmode="numeric" autocomplete="off" :aria-invalid="errors.cookingMinutes ? 'true' : undefined" />
        <p v-if="errors.cookingMinutes" class="field-error">{{ errors.cookingMinutes }}</p>
      </div>
      <div class="field">
        <label :for="id('servings')">人数分</label>
        <input :id="id('servings')" v-model="f.servings" type="text" inputmode="numeric" autocomplete="off" :aria-invalid="errors.servings ? 'true' : undefined" />
        <p v-if="errors.servings" class="field-error">{{ errors.servings }}</p>
      </div>
    </div>

    <!-- 読み上げ用：行を動かしたことを伝える（見た目には出さない） -->
    <p class="visually-hidden" aria-live="polite">{{ announce }}</p>

    <!--
      行の中は、入れ物の要素を重ねず、格子（grid）で並べる（30 行あっても、画面が重くならないように）。
      行の入力欄の名前（「材料 1 の名前」など。10 節）は aria-label で持つ（番号は行の位置で、動かすと付けなおす）
    -->
    <h2 class="rows-heading">材料</h2>
    <template v-if="desktop">
      <p class="muted drag-hint">⋮⋮ をつかんで上下に動かすと、並びを変えられます</p>
      <p class="muted drag-hint">（↑ ↓ ボタンでも動かせます）</p>
    </template>
    <ol class="rows" @dragover="onListOver('ingredient', $event)" @drop.prevent="onDrop('ingredient')">
      <li
        v-for="(row, i) in f.ingredients"
        :key="row.key"
        class="row ing-row"
        :class="{ 'row-dragging': dragging?.key === row.key, 'has-grip': desktop }"
        @dragover="onDragOver('ingredient', i, $event)"
        @drop.prevent="onDrop('ingredient')"
      >
        <span
          v-if="desktop"
          class="grip"
          draggable="true"
          title="つかんで上下に動かせます"
          aria-hidden="true"
          @dragstart="onDragStart('ingredient', i, $event)"
          @dragend="onDragEnd"
        >⋮⋮</span>
        <input
          :ref="setInput('ingredient', row.key)"
          v-model="row.name"
          class="ing-name"
          name="ingredientName"
          type="text"
          placeholder="名前"
          autocomplete="off"
          :aria-label="`材料 ${i + 1} の名前`"
          :aria-invalid="errors.ingredientRows[i] || over(row.name, L.ingredientName) ? 'true' : undefined"
        />
        <input
          v-model="row.amount"
          class="ing-amount"
          name="ingredientAmount"
          type="text"
          placeholder="量"
          autocomplete="off"
          :aria-label="`材料 ${i + 1} の量`"
          :aria-invalid="over(row.amount, L.ingredientAmount) ? 'true' : undefined"
        />
        <button :ref="setBtn('ingredient', row.key, 'up')" type="button" class="icon-btn b-up" :aria-label="`材料 ${i + 1} を上へ`" :disabled="disabled || i === 0" @click="move('ingredient', i, -1)">↑</button>
        <button :ref="setBtn('ingredient', row.key, 'down')" type="button" class="icon-btn b-down" :aria-label="`材料 ${i + 1} を下へ`" :disabled="disabled || i === f.ingredients.length - 1" @click="move('ingredient', i, 1)">↓</button>
        <button :ref="setBtn('ingredient', row.key, 'remove')" type="button" class="icon-btn b-remove" :aria-label="`材料 ${i + 1} を消す`" :disabled="disabled || f.ingredients.length <= 1" @click="remove('ingredient', i)">✕</button>
        <!-- 材料の字数は、行が多くて見づらくなるので、上限を超えたときだけ出す（題・説明・手順はいつも出す） -->
        <p v-if="over(row.name, L.ingredientName)" class="counter counter-over c-name">{{ count(row.name) }} / {{ L.ingredientName }}</p>
        <p v-if="over(row.amount, L.ingredientAmount)" class="counter counter-over c-amount">{{ count(row.amount) }} / {{ L.ingredientAmount }}</p>
        <p v-if="errors.ingredientRows[i]" class="field-error row-error">{{ errors.ingredientRows[i] }}</p>
      </li>
    </ol>
    <div class="add-row">
      <button type="button" class="btn" :disabled="disabled || ingFull" @click="addIngredient">＋ 材料を足す</button>
      <span v-if="ingFull" class="muted">上限です（{{ L.ingredients }} 行まで）</span>
    </div>
    <p v-if="errors.ingredients" class="field-error">{{ errors.ingredients }}</p>

    <h2 class="rows-heading">手順</h2>
    <template v-if="desktop">
      <p class="muted drag-hint">⋮⋮ をつかんで上下に動かすと、並びを変えられます</p>
      <p class="muted drag-hint">（↑ ↓ ボタンでも動かせます）</p>
    </template>
    <ol class="rows" @dragover="onListOver('step', $event)" @drop.prevent="onDrop('step')">
      <li
        v-for="(row, i) in f.steps"
        :key="row.key"
        class="row step-row"
        :class="{ 'row-dragging': dragging?.key === row.key, 'has-grip': desktop }"
        @dragover="onDragOver('step', i, $event)"
        @drop.prevent="onDrop('step')"
      >
        <span
          v-if="desktop"
          class="grip"
          draggable="true"
          title="つかんで上下に動かせます"
          aria-hidden="true"
          @dragstart="onDragStart('step', i, $event)"
          @dragend="onDragEnd"
        >⋮⋮</span>
        <span class="step-num" aria-hidden="true">{{ i + 1 }}</span>
        <textarea
          :ref="setInput('step', row.key)"
          v-model="row.text"
          class="step-text"
          name="step"
          rows="2"
          :aria-label="`手順 ${i + 1}`"
          :aria-invalid="errors.stepRows[i] || over(row.text, L.step) ? 'true' : undefined"
        ></textarea>
        <button :ref="setBtn('step', row.key, 'up')" type="button" class="icon-btn b-up" :aria-label="`手順 ${i + 1} を上へ`" :disabled="disabled || i === 0" @click="move('step', i, -1)">↑</button>
        <button :ref="setBtn('step', row.key, 'down')" type="button" class="icon-btn b-down" :aria-label="`手順 ${i + 1} を下へ`" :disabled="disabled || i === f.steps.length - 1" @click="move('step', i, 1)">↓</button>
        <button :ref="setBtn('step', row.key, 'remove')" type="button" class="icon-btn b-remove" :aria-label="`手順 ${i + 1} を消す`" :disabled="disabled || f.steps.length <= 1" @click="remove('step', i)">✕</button>
        <p class="counter c-step" :class="{ 'counter-over': over(row.text, L.step) }">{{ count(row.text) }} / {{ L.step }}</p>
        <p v-if="errors.stepRows[i]" class="field-error row-error">{{ errors.stepRows[i] }}</p>
      </li>
    </ol>
    <div class="add-row">
      <button type="button" class="btn" :disabled="disabled || stepFull" @click="addStep">＋ 手順を足す</button>
      <span v-if="stepFull" class="muted">上限です（{{ L.steps }} 個まで）</span>
    </div>
    <p v-if="errors.steps" class="field-error">{{ errors.steps }}</p>
  </fieldset>
</template>
