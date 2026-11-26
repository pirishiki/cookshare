<script setup lang="ts">
// レシピの写真の表示（詳細と一覧のカードで同じ部品。決まりの本体は docs/photo-design.md の 5 節と PE7）
import { computed, ref, watch } from 'vue'
import { PHOTO_BROKEN, validPhoto } from '../photo'

const props = defineProps<{ photo: unknown; title: string; card?: boolean }>()
const shown = computed(() => validPhoto(props.photo))
// 読めなかったかどうか。URL が変わったら、印を戻して読み直す
const broken = ref(false)
watch(
  () => shown.value?.url,
  () => {
    broken.value = false
  },
)
</script>

<template>
  <template v-if="shown">
    <!-- span：一覧ではリンクの中に置くので、段落や div にしない -->
    <span v-if="broken" data-testid="photo-broken" class="muted photo-broken">{{ PHOTO_BROKEN }}</span>
    <!-- width・height を付けて、読み込みの前から場所を取る（読み込みで画面が動かないように） -->
    <img
      v-else
      :key="shown.url"
      :src="shown.url"
      :width="shown.width"
      :height="shown.height"
      :alt="`${title} の写真`"
      :class="card ? 'card-photo' : 'recipe-photo'"
      :loading="card ? 'lazy' : undefined"
      :data-testid="card ? undefined : 'recipe-photo'"
      @error="broken = true"
    />
  </template>
</template>
