// パソコン幅（ドラッグの「⋮⋮」を出す）かどうかの判定（frontend-test-contract.md 4 節）。
// 画面はこの 1 つの問い合わせだけで判定する（上の帯・投稿と編集のフォームで共通）
import { onBeforeUnmount, ref } from 'vue'
import type { Ref } from 'vue'

export const DESKTOP_QUERY = '(min-width: 481px) and (pointer: fine)'

/** 部品の setup の中で呼ぶ。幅が変わったら追いかけ、部品が外れたら待ち受けをやめる */
export function useDesktop(): Ref<boolean> {
  const mql = window.matchMedia(DESKTOP_QUERY)
  const desktop = ref(mql.matches)
  const onChange = (e: { matches: boolean }) => (desktop.value = e.matches)
  mql.addEventListener('change', onChange)
  onBeforeUnmount(() => mql.removeEventListener('change', onChange))
  return desktop
}
