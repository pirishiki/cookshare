import { createWebHistory } from 'vue-router'
import { createCookShare } from './createCookShare'
import { makeRandomId } from './randomId'
import './style.css'

// ブラウザの設定で保存が禁止されていると、window.localStorage を読むだけで例外になる。
// そのときは、このタブの間だけ覚える入れ物に差しかえる（開き直すとログアウトになるが、画面は動く）
function pickStorage(name: 'localStorage' | 'sessionStorage'): Storage {
  try {
    const s = window[name]
    s.getItem('cookshare.probe')
    return s
  } catch {
    const m = new Map<string, string>()
    return {
      get length() {
        return m.size
      },
      clear: () => m.clear(),
      getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
      key: (i: number) => Array.from(m.keys())[i] ?? null,
      removeItem: (k: string) => void m.delete(k),
      setItem: (k: string, v: string) => void m.set(k, String(v)),
    }
  }
}

// 本物のブラウザの部品を渡す。fetch は window から切り離すと動かない（Illegal invocation）ので bind しておく
const { app } = createCookShare({
  fetch: window.fetch.bind(window),
  localStorage: pickStorage('localStorage'),
  sessionStorage: pickStorage('sessionStorage'),
  history: createWebHistory(),
  // randomUUID は HTTPS・localhost でしか使えないので、使えないときは getRandomValues で作る（randomId.ts）
  randomId: makeRandomId(globalThis.crypto),
})
app.mount('#app')
