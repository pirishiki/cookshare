<script setup lang="ts">
import { ref, onMounted } from 'vue'

type Recipe = { id: number; title: string; createdAt: string }

const hello = ref('')
const recipes = ref<Recipe[]>([])
const title = ref('')
const error = ref('')
const sending = ref(false) // 送信中は true。2 回押しを防ぐ

// サーバーのエラー文（{ "error": "..." }）を取り出す。取れなければ状態番号を出す
async function errorText(res: Response): Promise<string> {
  try {
    const body: { error?: string } = await res.json()
    if (body.error) return body.error
  } catch {
    // JSON でなければ、下の既定の文を使う
  }
  return `HTTP ${res.status}`
}

async function loadRecipes() {
  const res = await fetch('/api/recipes')
  if (!res.ok) throw new Error(await errorText(res))
  recipes.value = await res.json()
}

onMounted(async () => {
  try {
    const res = await fetch('/api/hello')
    if (!res.ok) throw new Error(await errorText(res))
    hello.value = (await res.json()).message
    await loadRecipes()
  } catch (e) {
    error.value = `サーバーに届きませんでした（${e instanceof Error ? e.message : e}）`
  }
})

async function add() {
  if (sending.value) return
  const t = title.value.trim()
  if (!t) {
    error.value = 'タイトルを入れてください'
    return
  }
  sending.value = true
  error.value = ''
  try {
    const res = await fetch('/api/recipes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: t }),
    })
    if (!res.ok) throw new Error(await errorText(res))
    // 成功したときだけ入力欄を空にする（失敗したら書いた文字を残す）
    title.value = ''
    await loadRecipes()
  } catch (e) {
    error.value = `保存できませんでした（${e instanceof Error ? e.message : e}）`
  } finally {
    sending.value = false
  }
}
</script>

<template>
  <main style="font-family: sans-serif; padding: 24px; max-width: 480px">
    <h1>CookShare 試し</h1>
    <p v-if="hello">{{ hello }}</p>

    <form @submit.prevent="add" style="display: flex; gap: 8px">
      <input
        v-model="title"
        placeholder="レシピのタイトル"
        maxlength="100"
        aria-label="レシピのタイトル"
        style="flex: 1; padding: 8px"
      />
      <button type="submit" :disabled="sending" style="padding: 8px 16px">保存</button>
    </form>

    <p v-if="error" role="alert" style="color: #b3362b">{{ error }}</p>

    <h2>保存したレシピ</h2>
    <p v-if="recipes.length === 0">まだありません</p>
    <ul>
      <li v-for="r in recipes" :key="r.id">{{ r.title }}（{{ r.createdAt }}）</li>
    </ul>
  </main>
</template>
