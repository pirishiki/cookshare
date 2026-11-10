<script setup lang="ts">
// パスワードの欄と、目のボタン（画面設計書 6 節）。見えるかどうかは親が持つ（送るとき隠した形に戻すため）
defineProps<{ id: string; label: string; modelValue: string; shown: boolean; error?: string; autocomplete: string }>()
defineEmits<{ 'update:modelValue': [string]; 'update:shown': [boolean] }>()

// 目の絵（隠れているときは 👁、見えているときは 🙈）。コードポイントで書く
const EYE = String.fromCodePoint(0x1f441)
const MONKEY = String.fromCodePoint(0x1f648)
</script>

<template>
  <div class="field">
    <label :for="id">{{ label }}</label>
    <div class="row">
      <input
        :id="id"
        :type="shown ? 'text' : 'password'"
        :value="modelValue"
        :autocomplete="autocomplete"
        :aria-invalid="error ? 'true' : undefined"
        @input="$emit('update:modelValue', ($event.target as HTMLInputElement).value)"
      />
      <button type="button" class="eye" aria-label="パスワードを表示する" :aria-pressed="shown ? 'true' : 'false'" @click="$emit('update:shown', !shown)">
        {{ shown ? MONKEY : EYE }}
      </button>
    </div>
    <p v-if="error" class="field-error">{{ error }}</p>
  </div>
</template>
