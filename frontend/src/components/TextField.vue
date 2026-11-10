<script setup lang="ts">
// ラベル・入力欄・その下の赤字の理由、をひとまとめにした部品。理由は入力欄のすぐ下に出す（画面設計書 2.2 節）
defineProps<{ id: string; label: string; modelValue: string; error?: string; type?: string; autocomplete?: string; inputmode?: 'email' | 'text' }>()
defineEmits<{ 'update:modelValue': [string] }>()
</script>

<template>
  <div class="field">
    <label :for="id">{{ label }}</label>
    <!-- HTML の maxlength は使わない（UTF-16 の単位で黙って切るため）。字数の上限は validate.ts が数える -->
    <input
      :id="id"
      :type="type ?? 'text'"
      :value="modelValue"
      :autocomplete="autocomplete"
      :inputmode="inputmode"
      :aria-invalid="error ? 'true' : undefined"
      @input="$emit('update:modelValue', ($event.target as HTMLInputElement).value)"
    />
    <p v-if="error" class="field-error">{{ error }}</p>
    <slot name="after" />
  </div>
</template>
