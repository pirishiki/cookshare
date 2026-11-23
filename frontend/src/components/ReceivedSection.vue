<script setup lang="ts">
// 届いたこと（元の投稿者の詳細だけ。第 3 段階 3-2。docs/screen-design-stage3.md の 2 節の 7・2.1 節「届いたこと」・6 節の SC91）。
// サーバーの道は api-design-stage3.md の 4 節「届いたこと」の `GET /api/me/received?recipe={id}`。
// 静かに出るだけ（数の強調・新着の印・催促・role の帯はしない）。0 件・作者でない人・ログインなしには、欄ごと出さない。
// 文言は tipText.ts の関数が返す文だけを使う。
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useCookShare } from '../context'
import { localDate } from '../format'
import UserText from './UserText.vue'
import { RECEIVED_HEADING, RECEIVED_LOAD_FAIL, receivedLine } from '../tipText'

const props = defineProps<{ recipe: { id: number; author: { id: number } } }>()

const cs = useCookShare()
const rid = props.recipe.id
const me = () => cs.session.state.user?.id ?? null
let alive = true
onBeforeUnmount(() => {
  alive = false
})
const uid = Math.random().toString(36).slice(2, 8)
const headingId = `received-heading-${uid}`

type Item = { cookId: number; name: string; date: string }
/** none＝出さない（作者でない・ログインなし・読んでいる途中・0 件）／ready＝行がある／error＝読めなかった（静かに一言だけ） */
const phase = ref<'none' | 'ready' | 'error'>('none')
const items = ref<Item[]>([])
const shown = computed(() => phase.value === 'error' || (phase.value === 'ready' && items.value.length > 0))

const isPosInt = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 1
class Unreadable extends Error {}
function readItems(data: unknown): Item[] {
  const d = data as Record<string, unknown> | null
  if (!d || typeof d !== 'object' || !Array.isArray(d.items)) throw new Unreadable()
  return d.items.map((x: unknown) => {
    const o = x as Record<string, unknown> | null
    const who = o?.cooker as Record<string, unknown> | null | undefined
    if (!o || typeof o !== 'object' || !isPosInt(o.cookId) || !who || typeof who.displayName !== 'string' || typeof o.createdAt !== 'string') throw new Unreadable()
    return { cookId: o.cookId, name: who.displayName, date: localDate(o.createdAt) }
  })
}

// 読むたびに増やす。古い読み込みの返事（前の人・前の読み込み）を、いまの欄に混ぜない
let gen = 0
async function load() {
  const my = ++gen
  const user = me()
  items.value = []
  phase.value = 'none'
  // 作者本人だけが読む（作者でない人・ログインなしは、読みにも行かない）
  if (user === null || user !== props.recipe.author.id) return
  try {
    const { data } = await cs.session.call('GET', `/api/me/received?recipe=${rid}`, { auth: true })
    if (!alive || my !== gen || me() !== user) return
    items.value = readItems(data)
    phase.value = 'ready'
  } catch {
    if (!alive || my !== gen || me() !== user) return
    phase.value = 'error' // 勝手に読み直さない・ボタンも付けない
  }
}
void load()
// 別の人に変わったら読み直す（作者でなければ欄を消す）
watch(me, () => {
  if (alive) void load()
})
</script>

<template>
  <section v-if="shown" class="received-section" data-testid="received-section" :aria-labelledby="headingId">
    <h2 :id="headingId">{{ RECEIVED_HEADING }}</h2>
    <p v-if="phase === 'error'" class="muted">{{ RECEIVED_LOAD_FAIL }}</p>
    <ul v-else class="received-list">
      <!-- 作った人の表示名は利用者が書いた文なので、改行・長い英数字の折り返しを共通の部品で（C7） -->
      <UserText v-for="it in items" :key="it.cookId" tag="li" :data-testid="`received-${it.cookId}`" :text="receivedLine(it.name, it.date)" />
    </ul>
  </section>
</template>
