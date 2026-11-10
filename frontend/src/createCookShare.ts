// 画面の入口（frontend-test-contract.md 1 節）。本物の main.ts もテストも、これを通して画面を作る。
import { createApp } from 'vue'
import { createRouter } from 'vue-router'
import type { App, } from 'vue'
import type { Router, RouterHistory } from 'vue-router'
import AppRoot from './App.vue'
import { createSession } from './session'
import { createFlash } from './flash'
import { createDraftStore } from './draft'
import { COOKSHARE } from './context'
import type { CookShare } from './context'
import Placeholder from './views/PlaceholderView.vue'
import LoginView from './views/LoginView.vue'
import RegisterView from './views/RegisterView.vue'

export type Deps = {
  fetch: typeof fetch // API の呼び出し。テストでは偽のサーバーに差しかえる
  localStorage: Storage // リフレッシュトークン（画面設計書 2.4 節）
  sessionStorage: Storage // ログイン画面へ移るときの入力の預かり
  history: RouterHistory // テストでは createMemoryHistory()
  randomId: () => string // 投稿の Idempotency-Key を作る
}

export function createCookShare(deps: Deps): { app: App; router: Router } {
  const session = createSession({ fetch: deps.fetch, localStorage: deps.localStorage })
  const draft = createDraftStore(deps.sessionStorage)

  const router = createRouter({
    history: deps.history,
    routes: [
      // 一覧・詳細・投稿・編集の中身は、次の PR で作る（いまは入れ物だけ）
      { path: '/', component: Placeholder },
      { path: '/recipes/new', component: Placeholder, meta: { requiresAuth: true } },
      { path: '/recipes/:id([0-9]+)', component: Placeholder },
      { path: '/recipes/:id([0-9]+)/edit', component: Placeholder, meta: { requiresAuth: true } },
      { path: '/register', component: RegisterView },
      { path: '/login', component: LoginView },
      // 知らない URL は一覧へ
      { path: '/:rest(.*)*', redirect: '/' },
    ],
  })
  const flash = createFlash(router)

  // ログインが要る画面：取り直しの完了を待ち、札がまだ使えるか確かめてから開く（使えなければログイン画面へ）
  router.beforeEach(async (to) => {
    if (!to.meta.requiresAuth) return true
    await session.whenReady()
    if (await session.verify()) return true
    if (!session.state.user) {
      // 確かめている間に札が使えなくなった／最初からログインしていない
      return { path: '/login', query: { redirect: to.fullPath } }
    }
    return true
  })

  const cs: CookShare = {
    session,
    flash,
    draft,
    router,
    randomId: deps.randomId,
    prefill: { email: '' },
    async goLogin() {
      flash.show('もう一度ログインしてください', 'notice', { navigating: true })
      await router.replace({ path: '/login', query: { redirect: router.currentRoute.value.fullPath } })
    },
  }

  const app = createApp(AppRoot)
  app.use(router)
  app.provide(COOKSHARE, cs)
  // 取り直しは画面を作ったらすぐ始める（ログインなしで見られる画面は、これを待たずに開く）
  void session.whenReady()
  return { app, router }
}
