// 画面の入口（frontend-test-contract.md 1 節）。本物の main.ts もテストも、これを通して画面を作る。
import { createApp, reactive } from 'vue'
import { createRouter } from 'vue-router'
import type { App, } from 'vue'
import type { Router, RouterHistory } from 'vue-router'
import AppRoot from './App.vue'
import { createSession } from './session'
import { createFlash } from './flash'
import { DRAFT_UNREADABLE, PENDING_DROPPED, PENDING_NOT_STORED, createDraftStore, createPendingEditStore, createPendingPostStore } from './draft'
import type { Draft, DraftStore } from './draft'
import { readDraftForm } from './recipeForm'
import { screenOf } from './arrangeForm'
import { COOKSHARE } from './context'
import type { CookShare } from './context'
import ListView from './views/ListView.vue'
import DetailView from './views/DetailView.vue'
import NewEntry from './views/NewEntry.vue'
import EditView from './views/EditView.vue'
import LoginView from './views/LoginView.vue'
import RegisterView from './views/RegisterView.vue'
import DiffView from './views/DiffView.vue'
import FamilyView from './views/FamilyView.vue'
import MineView from './views/MineView.vue'
import FavoritesView from './views/FavoritesView.vue'
import UserView from './views/UserView.vue'
import FollowListView from './views/FollowListView.vue'
import { parseRecipeId } from './recipeId'
import { isTimeout } from './saveError'
import { emptySignal, raiseSignal } from './listSignal'
import { emptyChanges } from './changeLedger'
import { createCookStore } from './cookStore'
import { createCommentStore } from './commentStore'
import { loggedOutSince } from './tipsLoadGuard'
import { canvasCodec, preparePhotoWith } from './photoPrepare'
import type { PreparePhoto } from './photoPrepare'

export type Deps = {
  fetch: typeof fetch // API の呼び出し。テストでは偽のサーバーに差しかえる
  localStorage: Storage // リフレッシュトークン（画面設計書 2.4 節）
  sessionStorage: Storage // ログイン画面へ移るときの入力の預かり
  history: RouterHistory // テストでは createMemoryHistory()
  randomId: () => string // 投稿の Idempotency-Key を作る
  now?: () => number // いまの時刻（ミリ秒）。預かりの期限（6 日）の判定用。省略すると Date.now。テストでは差しかえる
  preparePhoto?: PreparePhoto // 写真を送る前に縮める部品。省略すると本物の canvas。テストでは差しかえる
}

export function createCookShare(deps: Deps): { app: App; router: Router } {
  const session = createSession({ fetch: deps.fetch, localStorage: deps.localStorage })
  const now = deps.now ?? (() => Date.now())
  // 結果が分からない失敗のあとの預かりは、ログイン画面へ移るときの預かりと別の置き場（片方が、もう片方を上書きして消さないように）。
  // 投稿は番号札ごとの一覧（U14）、編集はレシピごとに 1 つ（U13）
  const pendingPost = createPendingPostStore(deps.sessionStorage)
  const pendingEdit = createPendingEditStore(deps.sessionStorage)
  const rawDraft = createDraftStore(deps.sessionStorage)
  // 作ってみた（3-1）の送信中の旗・番号札・預かり。詳細の画面の部品の外に置く（離れて戻っても 2 回送らない）
  const cooks = createCookStore(deps.sessionStorage, deps.randomId)
  // コメント（3-4）の書きかけの置き場。アプリに 1 つ（書けないときのメモリの分を、詳細を離れて戻っても失わない）
  const comments = createCommentStore(deps.sessionStorage, deps.randomId, now)

  /**
   * ログイン画面へ移るときの預かり（1 件だけ）が、別の画面の預かりで上書きされるとき、前の預かりを一覧の預かりへ移す（推奨 5）。
   * 例：アレンジ画面の預かりが、親を読めるまで残っている間に、別のレシピの編集で札が切れた。
   * 同じ画面（同じ人・同じ種類・投稿は同じ番号札と同じ URL・編集は同じレシピ）の書き直しは、そのまま上書きしてよい
   */
  /**
   * keepDisplaced の一言の出し方。上書きのすぐあとに、ログイン画面（札切れ）か投稿画面（「投稿し直す」）へ移るので、
   * 移ったあとも出し続ける（flash.ts：navs＝あと何回の移動まで残すか）。
   * ログイン画面への道は 2（移った先と、そこからもう 1 回移った先まで。ログインしたあとは finishLogin が知らせを消し直すので、ログイン画面で読める）、
   * 「投稿し直す」の道は 1（移った投稿画面で入力を受け取るので、その先へは持ちこさない）。呼ぶ側が draft.save の opts.navs で決める
   */
  function keepDisplaced(next: Draft, navs: number) {
    const MOVING = { navigating: true, navs } as const
    const old = rawDraft.peek()
    if (!old) return
    const sameScreen =
      old.userId === next.userId &&
      old.kind === next.kind &&
      (old.kind === 'new'
        ? (old.idempotencyKey ?? '') === (next.idempotencyKey ?? '') && screenOf(old).target === screenOf(next).target
        : old.recipeId === next.recipeId)
    if (sameScreen) return
    const form = readDraftForm(old.form)
    if (!form) {
      // 読めない預かり（形がちがう・壊れた）：移せるものがない。黙って上書きせず、戻せなかったと伝える
      flash.show(DRAFT_UNREADABLE, 'notice', MOVING)
      return
    }
    if (old.kind === 'new') {
      // 番号札がない預かり（「新しいレシピとして投稿し直す」の引き継ぎ）は、まだ送っていないので新しい札で預ける
      const key = typeof old.idempotencyKey === 'string' && old.idempotencyKey !== '' ? old.idempotencyKey : deps.randomId()
      const cur = pendingPost.find(key)
      const { arrangeOf, detached, parentRecipeId, parentVersion, parentCopy, parentTitle, revengeOf, revengeDropped } = old
      const { dropped, stored } = pendingPost.upsert({
        userId: old.userId,
        idempotencyKey: key,
        // 同じ番号札の預かりがもうあれば、その預けた時刻のまま（期限を延ばさない）
        savedAt: cur ? cur.savedAt : now(),
        form,
        ...(arrangeOf !== undefined ? { arrangeOf } : {}),
        ...(detached !== undefined ? { detached } : {}),
        ...(parentRecipeId !== undefined ? { parentRecipeId, parentVersion, parentCopy, parentTitle } : {}),
        // revengeOf も親の欄と同じ組として移す（置きかえられた預かりが、リベンジ版でなくなって戻らないように）
        ...(revengeOf !== undefined ? { revengeOf } : {}),
        ...(revengeDropped !== undefined ? { revengeDropped } : {}),
      })
      if (dropped > 0) flash.show(PENDING_DROPPED, 'notice', MOVING)
      // sessionStorage に書けず、メモリにしか移せなかった：画面を閉じると消えることを伝える
      if (!stored) flash.show(PENDING_NOT_STORED, 'error', MOVING)
    } else if (typeof old.recipeId === 'number' && typeof old.version === 'number' && pendingEdit.get(old.recipeId) === null) {
      const stored = pendingEdit.save({ userId: old.userId, recipeId: old.recipeId, version: old.version, savedAt: now(), form, alreadySaved: old.alreadySaved })
      if (!stored) flash.show(PENDING_NOT_STORED, 'error', MOVING)
    } else {
      // そのレシピの編集の預かりがもうある：上書きせず、移せなかったことを伝える（黙って消さない）
      flash.show(PENDING_DROPPED, 'notice', MOVING)
    }
  }
  const draft: DraftStore = {
    ...rawDraft,
    save(d: Draft, opts?: { navs?: number }) {
      keepDisplaced(d, opts?.navs ?? 2)
      return rawDraft.save(d)
    },
  }

  const router = createRouter({
    history: deps.history,
    routes: [
      { path: '/', component: ListView },
      { path: '/recipes/new', component: NewEntry, meta: { requiresAuth: true } },
      // 番号として読めない URL（/recipes/abc・/recipes/abc/edit）も、詳細・編集の画面が受けて
      // 「このレシピは見つかりませんでした」を出す（番号の判定は recipeId.ts の 1 か所）
      { path: '/recipes/:id', component: DetailView },
      // 読む画面（差分・家系図。ログイン不要）。番号として読めない URL も、画面が「見つかりませんでした」を出す
      { path: '/recipes/:id/diff', component: DiffView },
      { path: '/recipes/:id/family', component: FamilyView },
      { path: '/recipes/:id/edit', component: EditView, meta: { requiresAuth: true, recipeIdParam: true } },
      // マイ記録（3-3）：ログインが要る。?tab=revenge|staples|wants|stories（既定はリベンジ待ち。②-2 で 4 タブにした）。ログインなしは /login?redirect=<同じ fullPath>
      { path: '/me', component: MineView, meta: { requiresAuth: true } },
      // お気に入りの一覧（3-4）：ログインが要る。入口はマイ記録の上のリンク（タブにしない）
      { path: '/me/favorites', component: FavoritesView, meta: { requiresAuth: true } },
      // ユーザーの画面と人の一覧（3-6）：ログインなしでも読める（F1）。番号として読めない URL も、画面が「このユーザーは見つかりません」を出す
      { path: '/users/:id', component: UserView },
      { path: '/users/:id/followers', component: FollowListView, props: { kind: 'followers' } },
      { path: '/users/:id/following', component: FollowListView, props: { kind: 'following' } },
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
    // 番号として読めない編集の URL は、ログインを求めずに「見つかりませんでした」を出す（ログインさせてから「ない」と言わない）。
    // サーバーとの関係：abc・0・符号つき・2^63 以上（int64 に入らない）は、サーバーも札を確かめる前に 404。
    // 2^53 以上 2^63 未満は、サーバーは番号として読み、札を確かめてから（そのレシピがないので）404。
    // 画面はこの範囲も「読めない」とする（JS の数では正確に表せず、別の番号に化けるため。recipeId.ts）
    if (to.meta.recipeIdParam && parseRecipeId(to.params.id) === null) return true
    await session.whenReady()
    const hadUser = !!session.state.user
    const seq0 = session.state.logoutSeq // 確かめる前の、明示のログアウトの通し番号（確かめている間にログアウトを押したかを見分ける）
    const ok = await session.verify()
    // 確かめている間にログアウト・別の人のログインがあった場合もあるので、確かめたあとにもう一度ログイン中か見る
    if (ok && session.state.user) return true
    // 確かめている間に別の人がログインした：その人をログイン画面へ追い出さず、この移動をやめる（一言も出さない）
    if (!ok && session.state.user) return false
    // 札が使えなくなっていたなら、そのことを伝える（最初からログインしていない・自分でログアウトしたときは、何も言わない）
    // 確かめている間にログアウトを押した（窓の中・済んだあと）なら、札が切れたのではないので、ログイン画面へは移すが一言は出さない
    if (hadUser && !ok && !loggedOutSince(seq0, session.state.logoutSeq)) flash.show('もう一度ログインしてください', 'notice', { navigating: true })
    return { path: '/login', query: { redirect: to.fullPath } }
  })

  let loginMove: Promise<void> | null = null

  // 時間切れのあとの「少しあとの読み直し」のタイマー。アプリを外すときに全部止める（外したあとに古い読み直しをしない）
  // 合図には「子の数が変わったかもしれないレシピの番号」を付ける（listSignal.ts。screen-design-arrange.md 9 節の「合図の番号」）
  const listVersion = reactive(emptySignal())
  const listCheck = reactive(emptySignal())
  const rereadTimers = new Set<ReturnType<typeof setTimeout>>()
  let unmounted = false
  const REREAD_LATER_MS = [5_000, 15_000]

  const cs: CookShare = {
    session,
    flash,
    draft,
    pendingPost,
    pendingEdit,
    cooks,
    comments,
    router,
    randomId: deps.randomId,
    preparePhoto: deps.preparePhoto ?? ((file) => preparePhotoWith(file, canvasCodec)),
    now,
    prefill: { email: '' },
    listVersion,
    listCheck,
    photoSignal: reactive(emptySignal()),
    changes: reactive(emptyChanges()),
    later(ms, fn) {
      if (unmounted) return
      // 一覧の遅れた確かめと同じタイマーの集まりに置く（アプリを外したら、まとめて止める）
      const t = setTimeout(() => {
        rereadTimers.delete(t)
        if (!unmounted) fn()
      }, ms)
      rereadTimers.add(t)
    },
    gone: reactive({ ids: [] as number[], n: 0 }),
    notifyList(ids = []) {
      raiseSignal(listVersion, ids)
    },
    rereadListAfter(e, ids = [], photoIds = []) {
      if (unmounted) return
      raiseSignal(listVersion, ids)
      // 一覧のそっと確かめは、時間切れのときだけ。写真の番号があるとき（写真の結果が分からない）は、時間切れでなくても出し直す
      // （途中の機械の 504・通信切れでも、サーバーがあとで保存を終えることがある）
      const listLater = isTimeout(e)
      if (!listLater && photoIds.length === 0) return
      // 画面が返事をあきらめた時点から 5 秒後と 15 秒後に 1 回ずつ。タイマーは今、同時に 2 つ置く
      // （2 回目は 1 回目の 10 秒後になる）。番号は、もとの合図と同じものを付ける（サーバーの処理が合図のあとに済むことがあるため）
      const sameIds = [...ids]
      // 写真の番号があれば、写真の合図も同じときに出し直す。一覧の帯は写真を比べないので、これがないと、
      // 時間切れのあとでサーバーが保存を終えても、開いている詳細と読み進めたカードが古い写真のままになる
      const samePhotoIds = [...photoIds]
      for (const ms of REREAD_LATER_MS) {
        const t = setTimeout(() => {
          rereadTimers.delete(t)
          // 遅れた分は、そっと確かめるだけ（読み進めた分を置きかえない・失敗しても帯を出さない）
          if (unmounted) return
          if (listLater) raiseSignal(listCheck, sameIds)
          if (samePhotoIds.length > 0) raiseSignal(cs.photoSignal, samePhotoIds)
        }, ms)
        rereadTimers.add(t)
      }
    },
    goLogin() {
      // 並んで走った 2 つの操作が、どちらも札切れになったとき、2 回目は何もしない
      // （2 回目は戻り先が「ログイン画面そのもの」になり、ログイン後に元の画面へ戻れなくなる）
      if (loginMove) return loginMove
      if (router.currentRoute.value.path === '/login') return Promise.resolve()
      // 待っている間に別の人がログインしていたら、その人をログイン画面へ追い出さない（操作だけが送られなかったと伝える）
      if (session.state.user) {
        flash.show('ログインが切りかわったため、操作は送られませんでした。もう一度お試しください', 'error')
        return Promise.resolve()
      }
      flash.show('もう一度ログインしてください', 'notice', { navigating: true })
      loginMove = router
        .replace({ path: '/login', query: { redirect: router.currentRoute.value.fullPath } })
        .then(() => undefined)
        .finally(() => {
          loginMove = null
        })
      return loginMove
    },
  }

  const app = createApp(AppRoot)
  app.use(router)
  app.provide(COOKSHARE, cs)
  app.onUnmount(() => {
    unmounted = true
    for (const t of rereadTimers) clearTimeout(t)
    rereadTimers.clear()
  })
  // 取り直しは画面を作ったらすぐ始める（ログインなしで見られる画面は、これを待たずに開く）
  void session.whenReady().then(() => {
    // 開いたとき、通信切れ・500 でログインの状態を確かめられなかったら、黙らずに伝える（札は捨てていない）
    if (session.state.restoreFailed) {
      flash.show('ログインの状態を確かめられませんでした。通信を確かめて、ページを開き直してください', 'error', {
        // 最初の画面を開く移動が終わる前後どちらでも消えないよう、1 回の移動までは出し続ける
        navigating: true,
      })
    }
  })
  return { app, router }
}
